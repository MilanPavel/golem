"""Claude Code's live state and permission questions in golem (step 24.7)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from test_claude_mirror import LINES, _Rig  # pyright: ignore[reportPrivateUsage]

from golem.claude_code import hooks, live
from golem.claude_code.questions import (
    DENY_MESSAGE,
    SOURCE,
    ClaudeQuestions,
    QuestionNotFoundError,
)
from golem.claude_code.transcript import TranscriptEvent
from golem.config import ClaudeCodeSettings
from golem.sessions.approvals import pending_approval
from golem.sessions.summaries import summarize
from golem.store.database import Database
from golem_protocol.events import ChatEvent

SOURCE_ID = "5d1c0a52-7e4b-4c1a-9a0e-0b1f2c3d4e5f"
ASK: dict[str, Any] = {
    "session_id": SOURCE_ID,
    "hook_event_name": "PermissionRequest",
    "tool_name": "Bash",
    "tool_input": {"command": "git push origin main"},
}


@pytest.fixture(autouse=True)
def _clean_live() -> None:
    live.clear()


class _Setup:
    def __init__(self, rig: _Rig, settings: ClaudeCodeSettings) -> None:
        self.rig = rig
        rig.settings = settings
        self.mirror = rig.mirror()
        self.questions = ClaudeQuestions(rig.sources, rig.log, self.mirror, lambda: rig.settings)
        self.path = rig.write("c0ffee.jsonl", LINES)
        self.payload = {**ASK, "transcript_path": str(self.path)}

    async def session_id(self) -> str:
        await self.mirror.scan()
        [found] = await self.rig.sessions()
        return found.session.session_id

    async def events(self, session_id: str) -> list[ChatEvent]:
        return await self.rig.log.stored(session_id)

    async def open_question(self) -> tuple[asyncio.Task[Any], str, str]:
        """Start the hook, wait until the question is in the log: the task, session, call id."""
        sid = await self.session_id()
        task = asyncio.create_task(self.questions.hook("PermissionRequest", self.payload))
        for _ in range(200):
            await asyncio.sleep(0.01)
            found = pending_approval(await self.events(sid))
            if found is not None:
                return task, sid, found.call_id
        raise AssertionError("the question never opened")


@pytest.fixture
async def setup(tmp_path: Path) -> AsyncIterator[_Setup]:
    async with Database.open(tmp_path / "golem.db") as database:
        rig = _Rig(database, tmp_path / "home", ClaudeCodeSettings(wait_seconds=30))
        (rig.home / ".claude").mkdir(parents=True)
        yield _Setup(rig, ClaudeCodeSettings(wait_seconds=30))


async def _summary(setup: _Setup, sid: str) -> Any:
    activity = await setup.rig.records.activity(sid)
    assert activity is not None
    pending = await setup.rig.log.pending(activity)
    return summarize(activity, pending=pending, now=setup.rig.now)


async def _resolved(setup: _Setup, sid: str) -> Any:
    return [e for e in await setup.events(sid) if e.type == "approval.resolved"][-1].data


async def test_a_question_becomes_a_pending_approval_and_allow_answers_it(setup: _Setup) -> None:
    task, sid, call_id = await setup.open_question()
    found = pending_approval(await setup.events(sid))
    assert found is not None
    assert (found.name, found.subject, found.source) == ("Bash", "git push origin main", SOURCE)
    summary = await _summary(setup, sid)
    assert summary.status == "waiting"
    assert summary.pending is not None and summary.pending.kind == "approval"
    assert summary.external is not None and summary.external.live == "waiting"
    await setup.questions.respond(sid, call_id, "allow", None)
    result = await task
    assert result.decision == "allow"
    kinds = [e.type for e in await setup.events(sid)][-3:]
    assert kinds == ["approval.needed", "approval.resolved", "run.completed"]
    assert (await _resolved(setup, sid)).answered_in is None
    after = await _summary(setup, sid)
    assert after.pending is None and after.status == "idle"


async def test_deny_answers_with_the_message(setup: _Setup) -> None:
    task, sid, call_id = await setup.open_question()
    await setup.questions.respond(sid, call_id, "deny", None)
    result = await task
    assert (result.decision, result.message) == ("deny", DENY_MESSAGE)


async def test_always_writes_the_rule_once(setup: _Setup) -> None:
    folder = setup.rig.home / ".claude"
    for _ in range(2):
        task, sid, call_id = await setup.open_question()
        await setup.questions.respond(sid, call_id, "allow_always", None)
        assert (await task).decision == "allow"
        resolved = [e for e in await setup.events(sid) if e.type == "approval.resolved"][-1]
        assert getattr(resolved.data, "rule", None) == "Bash(git push:*)"
    settings = json.loads((folder / "settings.json").read_text())
    assert settings["permissions"]["allow"] == ["Bash(git push:*)"]


async def test_always_follows_the_configured_folder(setup: _Setup, tmp_path: Path) -> None:
    other = tmp_path / "claude-personal"
    other.mkdir()
    setup.rig.settings = ClaudeCodeSettings(config_dir=str(other), wait_seconds=30)
    (other / "projects").mkdir()
    setup.mirror = setup.rig.mirror()
    setup.questions = ClaudeQuestions(
        setup.rig.sources, setup.rig.log, setup.mirror, lambda: setup.rig.settings
    )
    project = other / "projects" / "-Users-me-shop"
    project.mkdir()
    path = project / "c0ffee.jsonl"
    path.write_bytes(b"".join(LINES))
    setup.payload = {**ASK, "transcript_path": str(path)}
    task, sid, call_id = await setup.open_question()
    await setup.questions.respond(sid, call_id, "allow_always", None)
    await task
    assert json.loads((other / "settings.json").read_text())["permissions"]["allow"]
    assert not (setup.rig.home / ".claude" / "settings.json").exists()


async def test_a_timeout_answers_nothing_and_resolves_the_event(setup: _Setup) -> None:
    setup.rig.settings = ClaudeCodeSettings(wait_seconds=15)
    sid = await setup.session_id()
    loop = asyncio.get_running_loop()
    real = asyncio.wait

    async def quick(fs: Any, *, timeout: float | None = None, return_when: Any = None) -> Any:
        del timeout
        return await real(fs, timeout=0.05, return_when=return_when)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("golem.claude_code.questions.asyncio.wait", quick)
        result = await setup.questions.hook("PermissionRequest", setup.payload)
    del loop
    assert result.decision is None
    events = await setup.events(sid)
    assert [e.type for e in events][-3:] == [
        "approval.needed",
        "approval.resolved",
        "run.completed",
    ]
    assert pending_approval(events) is None
    assert (await _summary(setup, sid)).pending is None
    assert (await _resolved(setup, sid)).answered_in == "terminal"


async def test_the_terminal_answering_first_resolves_the_event(setup: _Setup) -> None:
    task, sid, _ = await setup.open_question()
    # The tool ran in the terminal: its result is the next transcript line (line 8 of the fixture).
    setup.rig.append(setup.path, [])
    await setup.questions.progressed(sid, [_completed()])
    assert (await task).decision is None
    assert pending_approval(await setup.events(sid)) is None
    assert (await _resolved(setup, sid)).answered_in == "terminal"


async def test_a_hook_that_went_away_ends_the_question(setup: _Setup) -> None:
    sid = await setup.session_id()
    gone = asyncio.Event()
    task = asyncio.create_task(setup.questions.hook("PermissionRequest", setup.payload, gone))
    await asyncio.sleep(0.2)
    assert pending_approval(await setup.events(sid)) is not None
    gone.set()
    assert (await task).decision is None
    assert pending_approval(await setup.events(sid)) is None
    assert (await _resolved(setup, sid)).answered_in == "terminal"


async def test_a_restart_while_waiting_ends_the_question_cleanly(setup: _Setup) -> None:
    task, sid, _ = await setup.open_question()
    # The daemon stops: the hook's process dies with its socket, and a new daemon starts.
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    fresh = ClaudeQuestions(
        setup.rig.sources, setup.rig.log, setup.mirror, lambda: setup.rig.settings
    )
    # A second question that the first process left open in the log.
    await setup.rig.log.emit(sid, "r_left", "run.started", _empty())
    await setup.rig.log.emit(sid, "r_left", "approval.needed", _needed())
    assert await fresh.recover() == 1
    assert pending_approval(await setup.events(sid)) is None
    assert (await _resolved(setup, sid)).answered_in == "terminal"
    activity = await setup.rig.records.activity(sid)
    assert activity is not None and not activity.waiting


async def test_an_answer_with_no_open_question_is_not_found(setup: _Setup) -> None:
    sid = await setup.session_id()
    with pytest.raises(QuestionNotFoundError):
        await setup.questions.respond(sid, "c_nope", "allow", None)


async def test_answer_questions_off_asks_nothing(setup: _Setup) -> None:
    setup.rig.settings = ClaudeCodeSettings(answer_questions=False)
    sid = await setup.session_id()
    result = await setup.questions.hook("PermissionRequest", setup.payload)
    assert result.decision is None
    assert pending_approval(await setup.events(sid)) is None


async def test_live_state_follows_the_hooks(setup: _Setup) -> None:
    sid = await setup.session_id()
    for event, expected in (
        ("UserPromptSubmit", "working"),
        ("Stop", "idle"),
        ("SessionEnd", "ended"),
        ("SessionStart", "working"),
    ):
        await setup.questions.hook(event, {**setup.payload, "hook_event_name": event})
        shown = await _summary(setup, sid)
        assert shown.external.live == expected, event


async def test_a_new_session_is_read_in_by_its_first_hook(setup: _Setup) -> None:
    await setup.questions.hook("UserPromptSubmit", {**setup.payload, "hook_event_name": "x"})
    assert len(await setup.rig.sessions()) == 1


async def test_a_transcript_outside_the_config_folder_is_not_read(
    setup: _Setup, tmp_path: Path
) -> None:
    stray = tmp_path / "stray.jsonl"
    stray.write_bytes(b"".join(LINES))
    result = await setup.questions.hook("PermissionRequest", {**ASK, "transcript_path": str(stray)})
    assert result.decision is None
    assert await setup.rig.sessions() == []


def test_allow_rules() -> None:
    assert hooks.allow_rule("Bash", {"command": "git push origin main"}) == "Bash(git push:*)"
    assert hooks.allow_rule("Bash", {"command": "ls"}) == "Bash(ls:*)"
    assert hooks.allow_rule("Bash", {"command": "cd x && rm -rf y"}) == "Bash(cd x && rm -rf y)"
    assert hooks.allow_rule("Edit", {"file_path": "/a"}) == "Edit"


def test_config_dir_prefers_the_setting_then_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "env"))
    assert hooks.claude_config_dir(str(tmp_path / "set")) == tmp_path / "set"
    assert hooks.claude_config_dir(None) == tmp_path / "env"
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    assert hooks.claude_config_dir(" ") == Path.home() / ".claude"


def _completed() -> Any:
    from golem_protocol.events import ToolCompletedData

    data = ToolCompletedData(call_id="x", summary="ok", preview="", truncated=False)
    return TranscriptEvent("tool.completed", data, None)


def _empty() -> Any:
    from golem_protocol.events import EmptyEventData

    return EmptyEventData()


def _needed() -> Any:
    from golem_protocol.events import ApprovalNeededData

    return ApprovalNeededData(call_id="c_left", name="Bash", args={}, source=SOURCE)


async def test_a_phone_hears_nothing_of_claude_sessions_without_send_to_phone(
    setup: _Setup,
) -> None:
    from golem.server.connection import ClientConnection

    class _Out:
        def __init__(self) -> None:
            self.sent: list[bytes] = []
            self.transport = self

        def abort(self) -> None: ...

        def write(self, data: bytes) -> None:
            self.sent.append(data)

        async def drain(self) -> None: ...

    sid = await setup.session_id()
    summary = await _summary(setup, sid)
    out = _Out()
    phone = ClientConnection(out)
    phone.device = "a" * 32
    phone.phone_sees_claude = lambda: False
    mac = ClientConnection(_Out())
    phone.deliver_summary(summary)
    assert phone._queue.qsize() == 0  # pyright: ignore[reportPrivateUsage]
    phone.phone_sees_claude = lambda: True
    phone.deliver_summary(summary)
    assert phone._queue.qsize() == 1  # pyright: ignore[reportPrivateUsage]
    mac.deliver_summary(summary)
    assert mac._queue.qsize() == 1  # pyright: ignore[reportPrivateUsage]
    phone.close()
    mac.close()


async def test_no_connection_is_pushed_a_claude_summary_while_show_sessions_is_off(
    setup: _Setup,
) -> None:
    from golem.server.connection import ClientConnection

    class _Out:
        def __init__(self) -> None:
            self.transport = self

        def abort(self) -> None: ...

        def write(self, data: bytes) -> None: ...

        async def drain(self) -> None: ...

    summary = await _summary(setup, await setup.session_id())
    assert summary.external is not None
    mac = ClientConnection(_Out())
    shown = False
    mac.shows_claude = lambda: shown
    mac.deliver_summary(summary)
    assert mac._queue.qsize() == 0  # pyright: ignore[reportPrivateUsage]
    shown = True
    mac.deliver_summary(summary)
    assert mac._queue.qsize() == 1  # pyright: ignore[reportPrivateUsage]
    mac.close()
