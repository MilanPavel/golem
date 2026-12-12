"""Continue an ended Claude Code session, in Claude Code or as a golem chat (ADR-065, step 24.10).

* ``claude-code``: run ``claude -p --resume <source id> --output-format stream-json --verbose``
  in the session's folder with the user's environment and ``CLAUDE_CONFIG_DIR``. golem reads
  nothing of its output: the reply arrives through the transcript watcher like any other line.
  A failure of the process is stored as a ``run.failed`` event, the notice of the session.
* ``golem``: a new golem session in the same folder, seeded with the conversation's user and
  assistant messages (a tool call is one line in the assistant message), titled
  "<title> (from Claude Code)". The text, when there is one, is sent to it.

golem never writes to a transcript. Two writers on one file break it, so a session that is open
in a terminal is refused.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import time
import weakref
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from golem.claude_code import live
from golem.claude_code.mirror import ClaudeMirror, config_dir
from golem.config import ClaudeCodeSettings
from golem.sessions.ids import new_id
from golem.sessions.manager import SessionManager
from golem.sessions.summaries import HOOK_STALE_SECONDS, WORKING_SECONDS
from golem.sessions.titles import TITLE_MAX_CHARS, first_words
from golem_protocol.events import ChatEvent, RunFailedData, ToolRequestedData

__all__ = ["ContinueError", "Resumer", "history_of", "resumer_for"]

log = logging.getLogger("golem.claude")

OPEN_IN_TERMINAL = "This session is open in a terminal. Continue there, or copy it to a golem chat."
TITLE_SUFFIX = " (from Claude Code)"
UNTITLED = "Claude Code session"
TOOL_ARG_CHARS = 80
OWN_WRITE_SLACK = 2.0
"""Seconds a transcript may be newer than the end of our own run and still count as ours."""

Turn = tuple[Literal["user", "assistant"], str]

_ARG_KEYS = ("command", "file_path", "path", "pattern", "url", "description", "query")


class ContinueError(Exception):
    """A refusal with a ``reason`` the RPC layer maps to an error."""

    def __init__(self, message: str, reason: str) -> None:
        super().__init__(message)
        self.reason = reason


def _tool_line(data: ToolRequestedData) -> str:
    detail = ""
    for key in _ARG_KEYS:
        value = data.args.get(key)
        if isinstance(value, str) and value.strip():
            detail = " ".join(value.split())
            break
    if len(detail) > TOOL_ARG_CHARS:
        detail = detail[: TOOL_ARG_CHARS - 1].rstrip() + "…"
    return f"[used {data.name}: {detail}]" if detail else f"[used {data.name}]"


def history_of(events: Sequence[ChatEvent]) -> list[Turn]:
    """The user and assistant messages of a session's events, in order. A tool call becomes one
    line in the assistant message it belongs to. Neighbours of one role are joined."""
    turns: list[Turn] = []

    def add(role: Literal["user", "assistant"], text: str) -> None:
        if text.strip() == "":
            return
        if turns and turns[-1][0] == role:
            turns[-1] = (role, f"{turns[-1][1]}\n\n{text}")
        else:
            turns.append((role, text))

    for event in events:
        if event.type == "message.completed" and event.data.role in ("user", "assistant"):
            add(event.data.role, event.data.text)
        elif event.type == "tool.requested":
            add("assistant", _tool_line(event.data))
    return turns


@dataclass(frozen=True, slots=True)
class Started:
    session_id: str


class Resumer:
    """Runs the two ways of continuing. One per daemon."""

    def __init__(
        self,
        mirror: ClaudeMirror,
        sessions: SessionManager,
        *,
        env: Mapping[str, str] | None = None,
        home: Path | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._mirror = mirror
        self._sessions = sessions
        self._env = os.environ if env is None else env
        self._home = Path.home() if home is None else home
        self._clock = clock
        self._running: dict[str, asyncio.Task[None]] = {}
        self._finished: dict[str, float] = {}

    async def wait(self) -> None:
        """Wait for the ``claude`` processes started so far (tests)."""
        tasks = list(self._running.values())
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def run(
        self,
        settings: ClaudeCodeSettings,
        session_id: str,
        text: str,
        via: str,
        model_profile: str | None,
        files: Sequence[str] = (),
    ) -> Started:
        source = await self._mirror.sources.by_session(session_id)
        record = await self._mirror.records.get(session_id)
        if source is None or record is None:
            raise ContinueError("This is not a Claude Code session.", "not_claude")
        if via == "golem":
            return Started(await self._copy(session_id, text, model_profile, files))
        if files:
            raise ContinueError(
                "Pictures and files go to a golem chat. Claude Code takes text only here.",
                "files",
            )
        source_id = source.source_id or Path(source.transcript_path).stem
        resumed = await self._resume(
            settings, session_id, source_id, source.transcript_path, record.cwd, text
        )
        return Started(resumed)

    # -- claude-code

    def _refuse_if_open(self, session_id: str, source_id: str, path: str) -> None:
        if session_id in self._running:
            raise ContinueError("Claude Code is already working on this session.", "working")
        hook = live.get_state(source_id)
        if (
            hook is not None
            and hook[0] == "working"
            and self._clock() - hook[1] < HOOK_STALE_SECONDS
        ):
            raise ContinueError(OPEN_IN_TERMINAL, "open_in_terminal")
        try:
            mtime = Path(path).stat().st_mtime
        except OSError:
            return
        own = self._finished.get(session_id)
        if own is not None and mtime <= own + OWN_WRITE_SLACK:
            return
        if self._clock() - mtime < WORKING_SECONDS:
            raise ContinueError(OPEN_IN_TERMINAL, "open_in_terminal")

    async def _resume(
        self,
        settings: ClaudeCodeSettings,
        session_id: str,
        source_id: str,
        path: str,
        cwd: str | None,
        text: str,
    ) -> str:
        if text == "":
            raise ContinueError("Write a message to continue with.", "empty")
        binary = shutil.which("claude")
        if binary is None:
            raise ContinueError(
                "Claude Code is not installed: the claude command was not found.", "not_installed"
            )
        if cwd is None or not Path(cwd).is_dir():
            raise ContinueError(
                f"The session's folder {cwd or '(unknown)'} was not found.", "no_folder"
            )
        self._refuse_if_open(session_id, source_id, path)
        env = dict(self._env)
        env["CLAUDE_CONFIG_DIR"] = str(config_dir(settings, self._env, self._home))
        try:
            process = await asyncio.create_subprocess_exec(
                binary,
                "-p",
                "--resume",
                source_id,
                "--output-format",
                "stream-json",
                "--verbose",
                "--",
                text,
                cwd=cwd,
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except OSError as exc:
            raise ContinueError(
                f"Claude Code could not be started: {exc}", "not_installed"
            ) from exc
        await self._mirror.sources.set_last_via(session_id, "claude-code")
        task = asyncio.create_task(self._watch(session_id, process), name="golem-claude-resume")
        self._running[session_id] = task
        task.add_done_callback(lambda _t: self._done(session_id))
        return session_id

    def _done(self, session_id: str) -> None:
        self._running.pop(session_id, None)
        self._finished[session_id] = self._clock()

    async def _watch(self, session_id: str, process: asyncio.subprocess.Process) -> None:
        try:
            _, err = await process.communicate()
        except asyncio.CancelledError:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            raise
        code = process.returncode
        if code == 0:
            self._mirror.apply()
            return
        lines = err.decode("utf-8", "replace").strip().splitlines()
        why = lines[-1][:300] if lines else ""
        message = f"Claude Code stopped with exit code {code}." + (f" {why}" if why else "")
        if "login" in why.lower() or "api key" in why.lower():
            message += " Run claude in a terminal and log in."
        log.warning("claude --resume of %s failed: %s", session_id, message)
        await self._mirror.log.emit(
            session_id, new_id("r"), "run.failed", RunFailedData(message=message)
        )

    # -- golem

    async def _copy(
        self, session_id: str, text: str, model_profile: str | None, files: Sequence[str]
    ) -> str:
        record = await self._mirror.records.get(session_id)
        assert record is not None
        # Checked before the copy is made, so a bad id leaves no half-made chat behind.
        await self._sessions.check_files(files)
        events = await self._mirror.log.stored(session_id)
        turns = history_of(list(events))
        base = first_words(record.title or UNTITLED, TITLE_MAX_CHARS - len(TITLE_SUFFIX))
        title = (base or UNTITLED) + TITLE_SUFFIX
        new_session = await self._sessions.create(model_profile, cwd=record.cwd)
        await self._sessions.seed(new_session, turns)
        await self._sessions.rename(new_session, title)
        await self._mirror.sources.set_last_via(session_id, "golem")
        if text != "" or files:
            await self._sessions.send(new_session, text, files=files)
        return new_session


_RESUMERS: weakref.WeakKeyDictionary[ClaudeMirror, Resumer] = weakref.WeakKeyDictionary()


def resumer_for(
    mirror: ClaudeMirror, sessions: SessionManager, home: Path | None = None
) -> Resumer:
    """The one :class:`Resumer` of a daemon, made on first use."""
    found = _RESUMERS.get(mirror)
    if found is None:
        found = Resumer(mirror, sessions, home=home)
        _RESUMERS[mirror] = found
    return found
