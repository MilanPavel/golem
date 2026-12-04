"""Claude Code's live state and permission questions in golem (ADR-065, step 24.7).

``golem hook <Event>`` sends each hook to ``claude.hook``. This module answers it:

* ``SessionStart`` and ``UserPromptSubmit`` mean the session works, ``Stop`` that it is idle and
  ``SessionEnd`` that it ended (:mod:`golem.claude_code.live`). The summary is sent again.
* ``PermissionRequest`` becomes a normal pending approval of the mirrored session: a run is
  opened (``run.started``), ``approval.needed`` follows, and the run waits. The web approval bar,
  the TUI band and the iPhone read it like any other, and answer it with ``approval.respond``,
  which the session manager hands to :meth:`ClaudeQuestions.respond`.
* The hook waits up to ``wait_seconds`` for that answer. No answer in time, a hook whose process
  went away, or a later hook or tool result of the same session (the terminal answered) ends the
  question: ``approval.resolved`` and ``run.completed`` are logged, and the hook answers nothing,
  so Claude Code asks in the terminal. The log says ``answered_in="terminal"``, not a denial.

An open question lives in this process only. After a restart :meth:`ClaudeQuestions.recover`
ends the ones left in the log, because the hook that asked is gone.

golem writes nothing to a transcript. ``allow_always`` adds a rule to ``permissions.allow`` of
Claude Code's settings file, through the same backup and atomic write as the hooks.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from golem.claude_code import hooks, live
from golem.claude_code.mirror import ClaudeMirror
from golem.claude_code.transcript import TranscriptEvent
from golem.config import ClaudeCodeSettings
from golem.sessions.approvals import pending_approval
from golem.sessions.ids import new_id
from golem.sessions.log import SessionLog
from golem.store.claude_sources import ClaudeSources
from golem_protocol.commands import ClaudeHookResult
from golem_protocol.events import (
    ApprovalDecision,
    ApprovalNeededData,
    ApprovalResolvedData,
    EmptyEventData,
)

log = logging.getLogger("golem.claude")

SOURCE = "Claude Code's rules"
"""The ``source`` of every question from Claude Code."""

DENY_MESSAGE = "The user denied this from golem."

HOLD_SECONDS = 125.0
"""The longest golem holds a question. ``wait_seconds`` 0 ("Never") holds until this: Claude
Code stops the hook at 130 seconds, and ``golem hook`` gives up at 125."""

_PROGRESS = frozenset({"tool.completed", "tool.failed"})
"""Transcript events that show the session went on, so the terminal answered."""

_HOOK_STATES: dict[str, live.HookState] = {
    "SessionStart": "working",
    "UserPromptSubmit": "working",
    "Stop": "idle",
    "SessionEnd": "ended",
}


class QuestionNotFoundError(Exception):
    """No question of this session waits on this call."""


class QuestionRuleError(Exception):
    """ "Always allow" could not write its rule."""


@dataclass(slots=True)
class _Question:
    session_id: str
    run_id: str
    call_id: str
    name: str
    subject: str | None
    source_id: str
    config_dir: Path
    tool_input: dict[str, Any]
    future: asyncio.Future[ClaudeHookResult | None]
    answered: bool = False


def _str(value: object) -> str | None:
    return value if isinstance(value, str) and value != "" else None


def _subject(tool_input: dict[str, Any]) -> str | None:
    """What a rule matches for this call: the command, or the file."""
    for key in ("command", "file_path", "path", "url", "pattern"):
        found = _str(tool_input.get(key))
        if found is not None:
            return found
    return None


class ClaudeQuestions:
    def __init__(
        self,
        sources: ClaudeSources,
        sessions: SessionLog,
        mirror: ClaudeMirror,
        settings: Callable[[], ClaudeCodeSettings],
    ) -> None:
        self._sources = sources
        self._log = sessions
        self._mirror = mirror
        self._settings = settings
        self._open: dict[str, _Question] = {}
        """The open question of each session, by golem session id."""
        mirror.on_progress = self.progressed

    # -- the hook

    async def hook(
        self, event: str, payload: dict[str, Any], gone: asyncio.Event | None = None
    ) -> ClaudeHookResult:
        """One hook event. ``gone`` is set when the hook's process went away."""
        source_id = _str(payload.get("session_id"))
        if source_id is None:
            return ClaudeHookResult()
        state = _HOOK_STATES.get(event)
        if state is not None:
            live.set_state(source_id, state)
        if event == "PermissionRequest":
            return await self._ask(source_id, payload, gone)
        session_id = await self._find(source_id, _str(payload.get("transcript_path")))
        if session_id is not None:
            await self.moved_on(session_id)
            await self._log.touch(session_id)
        return ClaudeHookResult()

    async def _find(self, source_id: str, transcript_path: str | None) -> str | None:
        """The mirrored session of Claude Code's ``source_id``, read in now when it is new."""
        found = await self._sources.by_source_id(source_id)
        if found is not None and found.session_id is not None:
            return found.session_id
        if transcript_path is None:
            return None
        try:
            return await self._mirror.ingest(Path(transcript_path))
        except Exception:
            log.exception("could not read the Claude Code transcript %s", transcript_path)
            return None

    async def _ask(
        self, source_id: str, payload: dict[str, Any], gone: asyncio.Event | None
    ) -> ClaudeHookResult:
        settings = self._settings()
        name = _str(payload.get("tool_name"))
        raw = payload.get("tool_input")
        tool_input: dict[str, Any] = cast("dict[str, Any]", raw) if isinstance(raw, dict) else {}
        if not settings.answer_questions or name is None:
            return ClaudeHookResult()
        session_id = await self._find(source_id, _str(payload.get("transcript_path")))
        if session_id is None:
            return ClaudeHookResult()
        await self.moved_on(session_id)  # a newer question replaces an older one
        question = _Question(
            session_id=session_id,
            run_id=new_id("r"),
            call_id=new_id("c"),
            name=name,
            subject=_subject(tool_input),
            source_id=source_id,
            config_dir=self._mirror.folder,
            tool_input=tool_input,
            future=asyncio.get_running_loop().create_future(),
        )
        self._open[session_id] = question
        try:
            await self._log.emit(session_id, question.run_id, "run.started", EmptyEventData())
            await self._log.emit(
                session_id,
                question.run_id,
                "approval.needed",
                ApprovalNeededData(
                    call_id=question.call_id,
                    name=name,
                    args=tool_input,
                    source=SOURCE,
                    subject=question.subject,
                ),
            )
        except BaseException:
            self._open.pop(session_id, None)
            raise
        seconds = HOLD_SECONDS if settings.wait_seconds == 0 else float(settings.wait_seconds)
        try:
            result = await self._wait(question, seconds, gone)
        finally:
            if self._open.get(session_id) is question:
                await asyncio.shield(self._end(question))
        return result or ClaudeHookResult()

    async def _wait(
        self, question: _Question, seconds: float, gone: asyncio.Event | None
    ) -> ClaudeHookResult | None:
        watching: list[asyncio.Future[Any]] = [question.future]
        if gone is not None:
            watching.append(asyncio.ensure_future(gone.wait()))
        try:
            await asyncio.wait(watching, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for extra in watching[1:]:
                extra.cancel()
        if question.future.done() and not question.future.cancelled():
            return question.future.result()
        return None

    # -- the answer

    async def respond(
        self, session_id: str, call_id: str, decision: ApprovalDecision, device: str | None
    ) -> str:
        """Answer the open question of ``session_id``. Returns the id of its run.

        ``allow_session`` is not offered for these, and is read as ``allow``.

        Raises :class:`QuestionNotFoundError` and :class:`QuestionRuleError`.
        """
        question = self._open.get(session_id)
        if question is None or question.call_id != call_id or question.future.done():
            raise QuestionNotFoundError(call_id)
        question.answered = True
        rule: str | None = None
        decision = "allow" if decision == "allow_session" else decision
        if decision == "allow_always":
            rule = hooks.allow_rule(question.name, question.tool_input)
            try:
                await asyncio.to_thread(hooks.add_allow_rule, rule, question.config_dir)
            except (hooks.HooksError, OSError) as exc:
                question.answered = False
                raise QuestionRuleError(str(exc)) from exc
        result = (
            ClaudeHookResult(decision="deny", message=DENY_MESSAGE)
            if decision == "deny"
            else ClaudeHookResult(decision="allow")
        )
        await self._end(question, decision, rule, device)
        if not question.future.done():
            question.future.set_result(result)
        return question.run_id

    async def moved_on(self, session_id: str) -> None:
        """The session went on without an answer from golem: the terminal answered it, or the
        hook is gone. Ends the open question, and the hook that waits answers nothing."""
        question = self._open.get(session_id)
        if question is not None and not question.answered:
            await self._end(question)
            if not question.future.done():
                question.future.set_result(None)

    async def progressed(self, session_id: str, events: list[TranscriptEvent]) -> None:
        """The mirror read ``events``: a tool result or a new prompt means the terminal answered."""
        if any(
            e.kind in _PROGRESS
            or (e.kind == "message.completed" and getattr(e.data, "role", None) == "user")
            for e in events
        ):
            await self.moved_on(session_id)

    async def _end(
        self,
        question: _Question,
        decision: ApprovalDecision | None = None,
        rule: str | None = None,
        device: str | None = None,
    ) -> None:
        """Log the end of the question once: ``approval.resolved``, then ``run.completed``.

        With no answer from golem (``decision`` None) the log says ``answered_in="terminal"``,
        with ``deny`` as the decision for a client that does not know the field; the transcript
        lines that follow show what the terminal chose."""
        if self._open.get(question.session_id) is not question:
            return
        del self._open[question.session_id]
        await self._log.emit(
            question.session_id,
            question.run_id,
            "approval.resolved",
            ApprovalResolvedData(
                call_id=question.call_id,
                name=question.name,
                decision="deny" if decision is None else decision,
                subject=question.subject,
                rule=rule,
                device=device,
                answered_in="terminal" if decision is None else None,
            ),
        )
        await self._log.emit(
            question.session_id, question.run_id, "run.completed", EmptyEventData()
        )

    # -- restart

    async def recover(self) -> int:
        """End the questions a stopped daemon left open: the hook that asked is gone."""
        ended = 0
        for session_id, run_id in await self._sources.open_questions():
            if session_id in self._open:
                continue
            try:
                waiting = pending_approval(await self._log.for_run(run_id))
                if waiting is not None:
                    await self._log.emit(
                        session_id,
                        run_id,
                        "approval.resolved",
                        ApprovalResolvedData(
                            call_id=waiting.call_id,
                            name=waiting.name,
                            decision="deny",
                            subject=waiting.subject,
                            answered_in="terminal",
                        ),
                    )
                await self._log.emit(session_id, run_id, "run.completed", EmptyEventData())
                ended += 1
            except Exception:
                log.exception("could not end the Claude Code question of %s", session_id)
        return ended

    async def aclose(self) -> None:
        """The daemon stops: every open question ends, so no hook waits on a daemon that is
        going away."""
        for question in list(self._open.values()):
            with contextlib.suppress(Exception):
                await self._end(question)
            if not question.future.done():
                question.future.set_result(None)


__all__ = [
    "DENY_MESSAGE",
    "HOLD_SECONDS",
    "SOURCE",
    "ClaudeQuestions",
    "QuestionNotFoundError",
    "QuestionRuleError",
]
