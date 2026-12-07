"""Claude Code sessions mirrored into golem's Sessions (step 24.4)."""

from __future__ import annotations

import asyncio
import os
import shutil
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.claude_code import mirror as mirror_module
from golem.claude_code.mirror import ClaudeMirror, config_dir
from golem.config import ClaudeCodeSettings
from golem.sessions.bus import EventBus
from golem.sessions.log import SessionLog
from golem.sessions.summaries import summarize
from golem.store.claude_sources import ClaudeSources
from golem.store.database import Database
from golem.store.events import EventLog
from golem.store.records import SessionActivity, SessionRecords
from golem_protocol.events import ChatEvent

FIXTURE = Path(__file__).parent / "fixtures" / "claude_code" / "coding_turn.jsonl"
LINES = FIXTURE.read_bytes().splitlines(keepends=True)
SPLIT = 8  # lines 0..7 end on the Read tool_use; its result is line 8


class _Target:
    def __init__(self) -> None:
        self.events: list[ChatEvent] = []

    def deliver(self, event: ChatEvent) -> None:
        self.events.append(event)


class _Rig:
    def __init__(self, database: Database, home: Path, settings: ClaudeCodeSettings) -> None:
        self.database = database
        self.home = home
        self.settings = settings
        self.bus = EventBus()
        self.records = SessionRecords(database)
        self.log = SessionLog(EventLog(database), self.bus, self.records)
        self.sources = ClaudeSources(database)
        self.now = time.time()

    def mirror(self) -> ClaudeMirror:
        """A new mirror, as after a restart: no read state in memory."""
        return ClaudeMirror(
            self.sources,
            self.log,
            self.records,
            lambda: self.settings,
            env={},
            home=self.home,
            clock=lambda: self.now,
        )

    @property
    def projects(self) -> Path:
        return self.home / ".claude" / "projects" / "-Users-me-shop"

    def write(self, name: str, lines: list[bytes]) -> Path:
        self.projects.mkdir(parents=True, exist_ok=True)
        path = self.projects / name
        with path.open("wb") as handle:
            handle.writelines(lines)
        os.utime(path, (self.now, self.now))
        return path

    def append(self, path: Path, lines: list[bytes]) -> None:
        with path.open("ab") as handle:
            handle.writelines(lines)
        os.utime(path, (self.now + 5, self.now + 5))

    async def sessions(self) -> list[SessionActivity]:
        return await self.records.recent(50)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[_Rig]:
    async with Database.open(tmp_path / "golem.db") as database:
        yield _Rig(database, tmp_path / "home", ClaudeCodeSettings())


def _kinds(target: _Target) -> list[str]:
    return [event.type for event in target.events]


async def test_a_fixture_folder_is_listed_with_origin_title_and_folder(rig: _Rig) -> None:
    rig.write("c0ffee.jsonl", LINES)
    rig.write("agent-abc.jsonl", LINES)  # a sub-agent file is never a session
    await rig.mirror().scan()
    [found] = await rig.sessions()
    session = found.session
    assert session.origin == "claude-code"
    assert session.title is not None and session.title.startswith("Add a quantity field")
    assert session.cwd is not None
    # The times are the transcript's, so the session sorts into its day.
    assert session.created_at.startswith("2026-12-01T09:00:0")
    assert session.updated_at.startswith("2026-12-01T09:00:17")
    summary = summarize(found, now=rig.now)
    assert summary.status == "idle"
    assert summary.external is not None
    assert summary.external.tool == "claude-code"
    assert summary.external.read_only is True
    assert summary.external.live == "working"  # the file changed just now
    assert summary.external.transcript_path.endswith("c0ffee.jsonl")
    later = summarize(found, now=rig.now + 120).external
    assert later is not None and later.live == "idle"


async def test_appended_lines_are_broadcast_to_an_attached_client(rig: _Rig) -> None:
    path = rig.write("c0ffee.jsonl", LINES[:SPLIT])
    mirror = rig.mirror()
    await mirror.scan()
    [found] = await rig.sessions()
    target = _Target()
    await rig.log.attach(found.session.session_id, 0, target)
    seen = len(target.events)
    rig.append(path, LINES[SPLIT:])
    await mirror.scan()
    assert len(target.events) > seen
    assert "tool.completed" in _kinds(target)
    assert "file.changed" in _kinds(target)
    # The session's updated time follows the transcript, not the clock.
    [after] = await rig.sessions()
    assert after.session.updated_at.startswith("2026-12-01T09:00:17")


async def test_a_restart_goes_on_from_the_offset_without_repeating_events(rig: _Rig) -> None:
    path = rig.write("c0ffee.jsonl", LINES[:SPLIT])
    await rig.mirror().scan()
    [found] = await rig.sessions()
    session_id = found.session.session_id
    before = [e.seq for e in await rig.log.stored(session_id)]
    row = await rig.sources.get(str(path))
    assert row is not None and row.offset == path.stat().st_size

    rig.append(path, LINES[SPLIT:])
    await rig.mirror().scan()  # a new mirror: the open Read call is not in memory

    events = await rig.log.stored(session_id)
    assert [e.seq for e in events][: len(before)] == before
    types = [e.type for e in events]
    assert types.count("session.created") == 1
    # The result of the Read call that was open at the restart found its call.
    assert types.count("tool.requested") == types.count("tool.completed") + types.count(
        "tool.failed"
    )
    assert len(set(e.seq for e in events)) == len(events)
    assert len(await rig.sessions()) == 1


async def test_a_restart_gives_the_same_log_as_one_uninterrupted_read(
    rig: _Rig, tmp_path: Path
) -> None:
    path = rig.write("c0ffee.jsonl", LINES[:SPLIT])
    await rig.mirror().scan()
    rig.append(path, LINES[SPLIT:])
    await rig.mirror().scan()
    [split] = await rig.sessions()

    async with Database.open(tmp_path / "whole.db") as other:
        whole = _Rig(other, rig.home, ClaudeCodeSettings())
        await whole.mirror().scan()
        [one] = await whole.sessions()
        want = [e.type for e in await whole.log.stored(one.session.session_id)]
    got = [e.type for e in await rig.log.stored(split.session.session_id)]
    assert [t for t in got if t != "session.updated"] == [t for t in want if t != "session.updated"]


async def test_a_restart_with_nothing_new_emits_nothing(rig: _Rig) -> None:
    rig.write("c0ffee.jsonl", LINES)
    await rig.mirror().scan()
    [found] = await rig.sessions()
    count = len(await rig.log.stored(found.session.session_id))
    await rig.mirror().scan()
    assert len(await rig.log.stored(found.session.session_id)) == count


async def test_a_deleted_mirror_is_not_imported_again(rig: _Rig) -> None:
    path = rig.write("c0ffee.jsonl", LINES[:SPLIT])
    mirror = rig.mirror()
    await mirror.scan()
    [found] = await rig.sessions()
    await mirror.delete(found.session.session_id)
    rig.append(path, LINES[SPLIT:])
    before = await rig.database.fetch_all("SELECT session_id FROM sessions", ())
    events = await rig.database.fetch_all("SELECT COUNT(*) AS n FROM events", ())
    await mirror.scan()
    await rig.mirror().scan()
    assert await rig.database.fetch_all("SELECT session_id FROM sessions", ()) == before
    assert await rig.database.fetch_all("SELECT COUNT(*) AS n FROM events", ()) == events
    row = await rig.sources.get(str(path))
    assert row is not None and row.ignored


async def test_only_the_last_thirty_days_are_imported(rig: _Rig) -> None:
    path = rig.write("old.jsonl", LINES)
    old = rig.now - 31 * 86400
    os.utime(path, (old, old))
    rig.write("new.jsonl", LINES)
    await rig.mirror().scan()
    [found] = await rig.sessions()
    summary = summarize(found, now=rig.now)
    assert summary.external is not None
    assert summary.external.transcript_path.endswith("new.jsonl")


async def test_a_bad_file_is_skipped_and_the_rest_are_read(rig: _Rig) -> None:
    rig.write("a-garbage.jsonl", [b"\x00\xff not json\n", b'{"type": 5}\n'])
    rig.write("b-good.jsonl", LINES)
    await rig.mirror().scan()
    assert len(await rig.sessions()) == 1


class _Summaries:
    def __init__(self) -> None:
        self.count = 0

    def deliver_summary(self, summary: object) -> None:
        self.count += 1


BIG = LINES[:3] + LINES[3:] * 150


async def _kinds_of(rig: _Rig, path: Path) -> list[str]:
    row = await rig.sources.get(str(path))
    assert row is not None and row.session_id is not None
    return [event.type for event in await rig.log.stored(row.session_id)]


async def test_a_large_transcript_and_a_later_file_are_read_in_one_pass(rig: _Rig) -> None:
    big = rig.write("a-big.jsonl", BIG)
    later = rig.write("b-later.jsonl", LINES)
    await rig.log.watch(10, _Summaries())  # a client is attached, as in the app
    await asyncio.wait_for(rig.mirror().scan(), 120)
    assert len(await rig.sessions()) == 2
    assert len(await _kinds_of(rig, big)) > 2000
    assert await _kinds_of(rig, later)
    row = await rig.sources.get(str(big))
    assert row is not None and row.size == big.stat().st_size and row.offset == row.size


async def test_an_import_stopped_after_the_first_row_is_read_on_in_the_next_pass(
    rig: _Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = rig.write("a-big.jsonl", BIG)
    monkeypatch.setattr(mirror_module, "CHUNK_EVENTS", 100)
    monkeypatch.setattr(mirror_module, "IMPORT_SECONDS", -1.0)  # stop at the first chunk
    await rig.mirror().scan()
    row = await rig.sources.get(str(path))
    assert row is not None
    # No size and time, so no file matches the row: the next pass reads on.
    assert row.size is None and row.mtime is None
    assert 0 < row.offset < path.stat().st_size
    partial = len(await _kinds_of(rig, path))
    monkeypatch.setattr(mirror_module, "IMPORT_SECONDS", 1000.0)
    for _ in range(100):
        await rig.mirror().scan()
        row = await rig.sources.get(str(path))
        assert row is not None
        if row.size is not None:
            break
    assert row.size == path.stat().st_size and row.offset == row.size
    # The same events as one read from the start, none twice.
    ref = rig.write("z-ref.jsonl", BIG)
    await rig.mirror().scan()
    got, want = await _kinds_of(rig, path), await _kinds_of(rig, ref)
    assert partial < len(got)
    # A pass that stops early may set the title; that is the only difference.
    assert [k for k in got if k != "session.updated"] == [k for k in want if k != "session.updated"]


async def test_a_file_that_hangs_does_not_stop_the_others(
    rig: _Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    hung = rig.write("a-hangs.jsonl", LINES)
    broken = rig.write("b-breaks.jsonl", LINES)
    good = rig.write("c-good.jsonl", LINES)
    monkeypatch.setattr(mirror_module, "HANG_SECONDS", 0.2)
    mirror = rig.mirror()
    follow = mirror._follow  # type: ignore[reportPrivateUsage]

    async def stuck(path: Path, *args: Any) -> None:
        if path == hung:
            await asyncio.Event().wait()
        if path == broken:
            raise RuntimeError("boom")
        await follow(path, *args)

    monkeypatch.setattr(mirror, "_follow", stuck)
    await asyncio.wait_for(mirror.scan(), 10)
    assert await rig.sources.get(str(good)) is not None
    assert [s.session.session_id for s in await rig.sessions()]
    assert len(await rig.sessions()) == 1
    assert "a-hangs.jsonl" in caplog.text and "bytes" in caplog.text


async def test_show_sessions_false_stops_the_watcher(rig: _Rig) -> None:
    rig.write("c0ffee.jsonl", LINES)
    mirror = rig.mirror()
    mirror.apply()
    assert mirror.running
    rig.settings = ClaudeCodeSettings(show_sessions=False)
    mirror.apply()
    assert not mirror.running
    await mirror.aclose()


def test_the_config_dir_follows_the_setting_then_the_environment_then_home(
    tmp_path: Path,
) -> None:
    home = tmp_path / "h"
    plain = ClaudeCodeSettings()
    assert config_dir(plain, {}, home) == home / ".claude"
    assert config_dir(plain, {"CLAUDE_CONFIG_DIR": "/x/claude-work"}, home) == Path(
        "/x/claude-work"
    )
    chosen = ClaudeCodeSettings(config_dir="/y/claude")
    assert config_dir(chosen, {"CLAUDE_CONFIG_DIR": "/x"}, home) == Path("/y/claude")
    assert ClaudeCodeSettings(config_dir="  ").config_dir is None


def _result(response: dict[str, Any]) -> dict[str, Any]:
    return rpc_result(response)


async def _listed(client: RpcClient) -> list[dict[str, Any]]:
    return _result(await client.call("session.list", {}))["sessions"]


async def test_a_mirrored_session_refuses_writes_and_close_deletes_the_mirror(
    short_home: Path,
) -> None:
    projects = short_home / ".claude" / "projects" / "-Users-me-shop"
    projects.mkdir(parents=True)
    shutil.copy(FIXTURE, projects / "c0ffee.jsonl")
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        sessions: list[dict[str, Any]] = []
        deadline = asyncio.get_running_loop().time() + 30
        while asyncio.get_running_loop().time() < deadline:
            sessions = await _listed(client)
            if sessions:
                break
            await asyncio.sleep(0.05)
        [one] = sessions
        assert one["origin"] == "claude-code"
        assert one["external"]["read_only"] is True
        sid = one["session_id"]

        for method, params in (
            ("message.send", {"session_id": sid, "text": "hi"}),
            ("session.rename", {"session_id": sid, "title": "mine"}),
            ("session.fork", {"session_id": sid}),
        ):
            error: dict[str, Any] = (await client.call(method, params))["error"]  # pyright: ignore[reportAssignmentType]
            assert error["message"] == "This session belongs to Claude Code."
            assert error["data"] == {"reason": "read_only"}

        got = _result(await client.call("claude.settings.get", {}))["settings"]
        assert got["show_sessions"] is True and got["config_dir"] is None
        off = {**got, "show_sessions": False}
        saved = _result(await client.call("claude.settings.set", {"settings": off}))
        assert saved["settings"]["show_sessions"] is False
        assert await _listed(client) == []
        assert "show_sessions = false" in (short_home / "config.toml").read_text("utf-8")
        on = {**got, "show_sessions": True}
        await client.call("claude.settings.set", {"settings": on})
        assert len(await _listed(client)) == 1

        _result(await client.call("session.close", {"session_id": sid}))
        assert await _listed(client) == []
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_listing_keeps_only_sessions_under_the_given_folder(rig: _Rig) -> None:
    rig.write("c0ffee.jsonl", LINES)
    await rig.mirror().scan()
    mine = str(rig.home / ".claude" / "projects")
    assert len(await rig.records.recent(50, claude_root=mine)) == 1
    assert len(await rig.records.recent(50, claude_root=mine + "/")) == 1
    other = str(rig.home / ".claude-other" / "projects")
    assert await rig.records.recent(50, claude_root=other) == []
    assert len(await rig.records.recent(50)) == 1


async def test_changing_the_folder_swaps_the_listed_sessions_without_a_restart(
    short_home: Path,
) -> None:
    work = short_home / "work-claude"
    for folder in (short_home / ".claude", work):
        projects = folder / "projects" / "-Users-me-shop"
        projects.mkdir(parents=True)
        shutil.copy(FIXTURE, projects / "c0ffee.jsonl")
    # A second transcript in the work folder only, so the two folders differ.
    shutil.copy(FIXTURE, work / "projects" / "-Users-me-shop" / "decaf.jsonl")
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)

    async def wait_for(count: int) -> list[dict[str, Any]]:
        sessions: list[dict[str, Any]] = []
        # The watcher polls every 2 s, so a slow runner needs a long deadline.
        deadline = asyncio.get_running_loop().time() + 30
        while asyncio.get_running_loop().time() < deadline:
            sessions = await _listed(client)
            if len(sessions) == count:
                break
            await asyncio.sleep(0.05)
        return sessions

    try:
        await client.call("hello", HELLO)
        got = _result(await client.call("claude.settings.get", {}))["settings"]
        home_folder = {**got, "config_dir": str(short_home / ".claude")}
        await client.call("claude.settings.set", {"settings": home_folder})
        [first] = await wait_for(1)
        assert first["external"]["transcript_path"].startswith(str(short_home / ".claude"))

        await client.call("claude.settings.set", {"settings": {**got, "config_dir": str(work)}})
        now = await wait_for(2)
        names = ("c0ffee.jsonl", "decaf.jsonl")
        assert {s["external"]["transcript_path"] for s in now} == {
            str(work / "projects" / "-Users-me-shop" / name) for name in names
        }
        status = _result(await client.call("claude.hooks.status", {}))["status"]
        assert status["found"] is True and status["session_count"] == 2

        await client.call("claude.settings.set", {"settings": home_folder})
        [back] = await wait_for(1)
        assert back["external"]["transcript_path"].startswith(str(short_home / ".claude"))
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_settings_change_during_a_pass_starts_the_next_pass_at_once(rig: _Rig) -> None:
    mirror = rig.mirror()
    passes = 0
    inside = asyncio.Event()
    release = asyncio.Event()

    async def slow_scan() -> None:
        nonlocal passes
        passes += 1
        if passes == 1:
            inside.set()
            await release.wait()

    mirror.scan = slow_scan  # type: ignore[method-assign]
    mirror.start()
    try:
        await asyncio.wait_for(inside.wait(), 5)
        mirror.apply()  # the folder changed while the first pass still listed the old one
        release.set()
        async with asyncio.timeout(5):
            while passes < 2:
                await asyncio.sleep(0.01)
    finally:
        await mirror.aclose()
