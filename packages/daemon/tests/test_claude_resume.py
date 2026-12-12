"""Step 24.10: continue an ended Claude Code session, in Claude Code or as a golem chat."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from test_file_upload_rpc import _upload  # pyright: ignore[reportPrivateUsage]
from test_files import png
from test_server import HELLO, RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.claude_code.resume import resumer_for
from golem.config import ClaudeCodeSettings
from golem.models.router import ModelRouter
from golem.server.app import DaemonApp
from golem.server.dispatcher import INVALID_PARAMS, SESSION_BUSY

FIXTURE = Path(__file__).parent / "fixtures" / "claude_code" / "coding_turn.jsonl"
SOURCE_ID = "5d1c0a52-7e4b-4c1a-9a0e-0b1f2c3d4e5f"

FAKE_CLAUDE = """#!/bin/sh
{
  printf 'cwd=%s\\n' "$(pwd -P)"
  printf 'config=%s\\n' "$CLAUDE_CONFIG_DIR"
  for a in "$@"; do printf 'arg=%s\\n' "$a"; done
} > "$FAKE_CLAUDE_LOG"
if [ -n "$FAKE_CLAUDE_FAIL" ]; then echo "$FAKE_CLAUDE_FAIL" >&2; exit 3; fi
exit 0
"""

FAKE_CLAUDE_PY = """import os, sys
with open(os.environ["FAKE_CLAUDE_LOG"], "w", newline="\\n") as log:
    log.write("cwd=" + os.getcwd() + "\\n")
    log.write("config=" + os.environ.get("CLAUDE_CONFIG_DIR", "") + "\\n")
    for a in sys.argv[1:]:
        log.write("arg=" + a + "\\n")
if os.environ.get("FAKE_CLAUDE_FAIL"):
    print(os.environ["FAKE_CLAUDE_FAIL"], file=sys.stderr)
    sys.exit(3)
"""


@pytest.fixture
def fake_claude(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    if sys.platform == "win32":  # the same fake as a Python script behind a .cmd
        (bin_dir / "fake_claude.py").write_text(FAKE_CLAUDE_PY, encoding="utf-8")
        (bin_dir / "claude.cmd").write_text(
            f'@"{sys.executable}" "%~dp0fake_claude.py" %*\r\n', encoding="utf-8", newline=""
        )
    else:
        script = bin_dir / "claude"
        script.write_text(FAKE_CLAUDE, encoding="utf-8")
        script.chmod(0o755)
    log = tmp_path / "claude.log"
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_CLAUDE_LOG", str(log))
    monkeypatch.delenv("FAKE_CLAUDE_FAIL", raising=False)
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    yield log


def _transcript(home: Path, work: Path, age: float) -> None:
    projects = home / ".claude" / "projects" / "-Users-me-shop"
    projects.mkdir(parents=True)
    text = FIXTURE.read_text("utf-8").replace("/Users/alex/code/shop", json.dumps(str(work))[1:-1])
    path = projects / f"{SOURCE_ID}.jsonl"
    path.write_text(text, encoding="utf-8")
    then = time.time() - age
    os.utime(path, (then, then))


async def _session(client: RpcClient) -> dict[str, Any]:
    for _ in range(100):
        result = rpc_result(await client.call("session.list", {}))
        listed: list[dict[str, Any]] = result["sessions"]  # pyright: ignore[reportAssignmentType]
        if listed:
            return listed[0]
        await asyncio.sleep(0.05)
    raise AssertionError("the transcript was not mirrored")


async def _listed(client: RpcClient) -> list[dict[str, Any]]:
    result = rpc_result(await client.call("session.list", {}))
    return result["sessions"]  # pyright: ignore[reportReturnType]


async def _rig(
    home: Path, tmp_path: Path, age: float, model: ToolCallingChatModel | None = None
) -> tuple[DaemonApp, asyncio.Task[None], RpcClient, Path]:
    work = tmp_path / "work"
    work.mkdir()
    _transcript(home, work, age)
    router = ModelRouter(model=model or ToolCallingChatModel(replies=[]))
    app, task = await start_daemon(home, router=router)
    client = await RpcClient.connect(app.paths.socket_path)
    await client.call("hello", HELLO)
    return app, task, client, work


async def _settled(app: DaemonApp) -> None:
    assert app.state.claude_mirror is not None and app.state.sessions is not None
    await resumer_for(app.state.claude_mirror, app.state.sessions).wait()


async def test_resume_runs_claude_with_the_id_the_text_and_the_config_dir(
    short_home: Path, tmp_path: Path, fake_claude: Path
) -> None:
    app, task, client, work = await _rig(short_home, tmp_path, age=3600)
    try:
        one = await _session(client)
        sid = one["session_id"]
        assert one["external"]["last_via"] is None
        out = rpc_result(
            await client.call(
                "claude.continue", {"session_id": sid, "text": "-go on", "via": "claude-code"}
            )
        )
        assert out == {"session_id": sid}
        await _settled(app)
        lines = fake_claude.read_text("utf-8").splitlines()
        assert f"cwd={work.resolve()}" in lines
        assert f"config={short_home / '.claude'}" in lines
        args = [line[4:] for line in lines if line.startswith("arg=")]
        assert args == [
            "-p",
            "--resume",
            SOURCE_ID,
            "--output-format",
            "stream-json",
            "--verbose",
            "--",
            "-go on",
        ]
        assert (await _session(client))["external"]["last_via"] == "claude-code"
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_session_open_in_a_terminal_is_refused(
    short_home: Path, tmp_path: Path, fake_claude: Path
) -> None:
    app, task, client, _ = await _rig(short_home, tmp_path, age=1)
    try:
        sid = (await _session(client))["session_id"]
        response = await client.call(
            "claude.continue", {"session_id": sid, "text": "hi", "via": "claude-code"}
        )
        assert error_code(response) == SESSION_BUSY
        error: dict[str, Any] = response["error"]  # pyright: ignore[reportAssignmentType]
        assert error["message"] == (
            "This session is open in a terminal. Continue there, or copy it to a golem chat."
        )
        assert not fake_claude.exists()
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_failed_claude_becomes_a_notice_in_the_session(
    short_home: Path, tmp_path: Path, fake_claude: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    del fake_claude
    monkeypatch.setenv("FAKE_CLAUDE_FAIL", "Not logged in")
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600)
    try:
        sid = (await _session(client))["session_id"]
        rpc_result(
            await client.call(
                "claude.continue", {"session_id": sid, "text": "hi", "via": "claude-code"}
            )
        )
        await _settled(app)
        assert app.state.claude_mirror is not None
        events = await app.state.claude_mirror.log.stored(sid)
        failed = [e for e in events if e.type == "run.failed"]
        assert len(failed) == 1
        message = failed[0].data.message  # pyright: ignore[reportAttributeAccessIssue]
        assert "exit code 3" in message and "Not logged in" in message
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_claude_not_installed_is_an_error(
    short_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600)
    try:
        sid = (await _session(client))["session_id"]
        response = await client.call(
            "claude.continue", {"session_id": sid, "text": "hi", "via": "claude-code"}
        )
        assert error_code(response) == INVALID_PARAMS
        error: dict[str, Any] = response["error"]  # pyright: ignore[reportAssignmentType]
        assert error["data"] == {"reason": "not_installed"}
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_golem_copy_has_the_messages_and_sends_the_text(
    short_home: Path, tmp_path: Path
) -> None:
    model = ToolCallingChatModel(replies=["Done, the field is there."])
    # Open in a terminal does not matter: a copy never writes to the transcript.
    app, task, client, work = await _rig(short_home, tmp_path, age=1, model=model)
    try:
        one = await _session(client)
        sid = one["session_id"]
        out = rpc_result(
            await client.call(
                "claude.continue", {"session_id": sid, "text": "Now add tests.", "via": "golem"}
            )
        )
        copy = out["session_id"]
        assert copy != sid
        for _ in range(100):
            if model.seen:
                break
            await asyncio.sleep(0.05)
        (seen,) = model.seen
        texts = [str(m.content) for m in seen]
        assert texts[-1] == "Now add tests."
        assert any("[used Read" in t for t in texts)
        assert len(texts) >= 3
        listed = await _listed(client)
        made = next(s for s in listed if s["session_id"] == copy)
        assert made["title"].endswith(" (from Claude Code)")
        assert made["title"].startswith("Add a quantity field")
        assert len(made["title"]) <= 60
        assert made["cwd"] == str(work)
        assert made["origin"] != "claude-code"
        again = next(s for s in listed if s["session_id"] == sid)
        assert again["external"]["last_via"] == "golem"
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_golem_copy_with_no_text_sends_nothing(short_home: Path, tmp_path: Path) -> None:
    model = ToolCallingChatModel(replies=["ok"])
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600, model=model)
    try:
        sid = (await _session(client))["session_id"]
        # The contract keeps text at least one character; the resumer itself takes "".
        assert app.state.claude_mirror is not None and app.state.sessions is not None
        resumer = resumer_for(app.state.claude_mirror, app.state.sessions)
        started = await resumer.run(ClaudeCodeSettings(), sid, "", "golem", None)
        assert started.session_id != sid
        await asyncio.sleep(0.3)
        assert model.seen == []
        # A later message runs on top of the seeded history.
        rpc_result(
            await client.call("message.send", {"session_id": started.session_id, "text": "go"})
        )
        for _ in range(100):
            if model.seen:
                break
            await asyncio.sleep(0.05)
        assert len(model.seen[0]) >= 3
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_session_a_hook_says_is_working_is_refused(
    short_home: Path, tmp_path: Path, fake_claude: Path
) -> None:
    from golem.claude_code import live

    app, task, client, _ = await _rig(short_home, tmp_path, age=3600)
    live.set_state(SOURCE_ID, "working")
    try:
        sid = (await _session(client))["session_id"]
        response = await client.call(
            "claude.continue", {"session_id": sid, "text": "hi", "via": "claude-code"}
        )
        assert error_code(response) == SESSION_BUSY
        assert not fake_claude.exists()
    finally:
        live.clear()
        await client.close()
        await stop_daemon(app, task)


async def test_a_golem_copy_sends_the_files_with_the_text(short_home: Path, tmp_path: Path) -> None:
    model = ToolCallingChatModel(replies=["A cat."])
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600, model=model)
    try:
        sid = (await _session(client))["session_id"]
        info = await _upload(client, png(4, 3), "cat.png")
        out = rpc_result(
            await client.call(
                "claude.continue",
                {"session_id": sid, "text": "what is this?", "via": "golem", "files": [info["id"]]},
            )
        )
        copy = str(out["session_id"])
        assert app.state.files is not None
        assert [f.file_id for f in await app.state.files.list(copy)] == [info["id"]]
        await client.call("session.attach", {"session_id": copy, "after_seq": 0})
        await client.wait_for_event("run.completed")
        inspected = rpc_result(await client.call("session.inspect", {"session_id": copy}))
        messages = cast(list[dict[str, Any]], inspected["messages"])
        users = [m for m in messages if m["role"] == "user"]
        assert users[-1]["text"] == "what is this?"
        assert users[-1]["files"] == [info]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_golem_copy_takes_files_without_text(short_home: Path, tmp_path: Path) -> None:
    model = ToolCallingChatModel(replies=["A cat."])
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600, model=model)
    try:
        sid = (await _session(client))["session_id"]
        info = await _upload(client, png(4, 3), "cat.png")
        out = rpc_result(
            await client.call(
                "claude.continue",
                {"session_id": sid, "via": "golem", "files": [info["id"]]},
            )
        )
        assert app.state.files is not None
        assert [f.file_id for f in await app.state.files.list(str(out["session_id"]))] == [
            info["id"]
        ]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_bad_files_are_invalid_params_and_make_no_copy(
    short_home: Path, tmp_path: Path
) -> None:
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600)
    try:
        sid = (await _session(client))["session_id"]
        other = rpc_result(await client.call("session.create", {}))["session_id"]
        theirs = await _upload(client, png(), "cat.png", session_id=str(other))
        before = await _listed(client)
        for files in (["f_nope"], [theirs["id"]], [f"f_{i}" for i in range(11)]):
            reply = await client.call(
                "claude.continue", {"session_id": sid, "text": "hi", "via": "golem", "files": files}
            )
            assert error_code(reply) == INVALID_PARAMS
        assert len(await _listed(client)) == len(before)
        assert app.state.files is not None
        assert await app.state.files.list(str(other)) != []
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_files_cannot_go_to_claude_code(short_home: Path, tmp_path: Path) -> None:
    app, task, client, _ = await _rig(short_home, tmp_path, age=3600)
    try:
        sid = (await _session(client))["session_id"]
        info = await _upload(client, png(4, 3), "cat.png")
        reply = await client.call(
            "claude.continue",
            {"session_id": sid, "text": "hi", "via": "claude-code", "files": [info["id"]]},
        )
        assert error_code(reply) == INVALID_PARAMS
        assert reply["error"]["data"] == {"reason": "files"}  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)
