"""Step 27.27: pictures in ``serve.chat.run``, on a real daemon with fake models.

The gateway sends the base64 of each picture of the last user message. The daemon reads the first
bytes, counts the limits, keeps each picture in the file store bound to the new session, and the
model call is built from the store as for any picture.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import base64
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import HumanMessage
from test_files import gif, png
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import GolemSettings, ServeLimits
from golem.models.router import ModelRouter
from golem.server.dispatcher import INVALID_PARAMS

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _home(home: Path, config: str = "") -> None:
    serve_home(home)
    folder = home / "agents"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "coach.md").write_text(
        "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nYou are the coach.\n",
        encoding="utf-8",
    )
    if config:
        with (home / "config.toml").open("a", encoding="utf-8") as f:
            f.write(f"\n{config}\n")


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _chat(text: str, images: list[str], principal: str = "u1") -> dict[str, object]:
    message: dict[str, object] = {"role": "user", "text": text}
    if images:
        message["images"] = images
    return {"model": "coach", "messages": [message], "principal": principal}


async def _peer(app_socket: Path, owner: RpcClient) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": "shop"}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app_socket)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


def _refusal(reply: dict[str, object]) -> tuple[str, str | None, str]:
    """``(code, limit, words)`` of an ``image`` refusal."""
    error = cast(dict[str, Any], reply["error"])
    assert error["code"] == INVALID_PARAMS, error
    assert error["data"]["reason"] == "image", error
    return error["data"]["code"], error["data"]["limit"], str(error["message"])


def _sessions(db: Path) -> int:
    return int(sqlite3.connect(db).execute("SELECT COUNT(*) FROM sessions").fetchone()[0])


def _user_content(model: ToolCallingChatModel) -> object:
    (seen,) = model.seen
    return [m for m in seen if isinstance(m, HumanMessage)][-1].content


async def _run(
    home: Path, calls: list[dict[str, object]], *, sees: bool = False
) -> tuple[list[dict[str, object]], ToolCallingChatModel, list[tuple[str, str, int]]]:
    """Run ``calls`` in order on one daemon. Returns the replies, the model, and the files kept."""
    model = ToolCallingChatModel(replies=["ok"] * 10)
    app, task = await start_daemon(home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _peer(app.paths.socket_path, owner)
        assert app.state.sessions is not None
        app.state.sessions._runtime.vision_of = lambda _profile: sees
        replies = [await peer.call("serve.chat.run", call, timeout=10) for call in calls]
        await peer.close()
        rows = sqlite3.connect(app.paths.database_file).execute(
            "SELECT f.name, f.mime, f.size FROM files f JOIN file_sessions s USING (file_id)"
            " ORDER BY f.rowid"
        )
        return replies, model, [(str(a), str(b), int(c)) for a, b, c in rows.fetchall()]
    finally:
        await owner.close()
        await stop_daemon(app, task)


def test_the_limits_have_defaults() -> None:
    limits = GolemSettings().serve.limits
    assert (limits.max_body_mb, limits.user_files, limits.user_file_mb) == (25, 200, 500)
    with pytest.raises(ValueError):
        ServeLimits(max_body_mb=0)


async def test_a_model_that_sees_gets_the_picture_block_and_the_file_is_kept(
    short_home: Path,
) -> None:
    _home(short_home)
    data = png(40, 30)
    replies, model, files = await _run(
        short_home, [_chat("what is this?", [_b64(data)])], sees=True
    )
    assert rpc_result(replies[0])["text"] == "ok"
    blocks = cast("list[dict[str, Any]]", _user_content(model))
    assert blocks[0] == {"type": "text", "text": "what is this?"}
    assert blocks[1] == {"type": "image", "base64": _b64(data), "mime_type": "image/png"}
    assert files == [("picture-1.png", "image/png", len(data))]


async def test_a_model_that_cannot_see_gets_the_reading_as_usual(short_home: Path) -> None:
    _home(short_home)
    replies, model, files = await _run(
        short_home, [_chat("what is this?", [_b64(gif())])], sees=False
    )
    assert rpc_result(replies[0])["text"] == "ok"
    content = _user_content(model)
    assert isinstance(content, str)
    assert content.startswith("what is this?")
    assert "picture-1.gif" in content and "cannot see" in content
    assert files[0][:2] == ("picture-1.gif", "image/gif")


async def test_the_bytes_decide_the_kind_and_a_picture_may_come_alone(short_home: Path) -> None:
    _home(short_home)
    replies, _model, files = await _run(
        short_home, [_chat("", [_b64(png()), _b64(gif())])], sees=True
    )
    assert rpc_result(replies[0])["text"] == "ok"
    assert [(n, m) for n, m, _ in files] == [
        ("picture-1.png", "image/png"),
        ("picture-2.gif", "image/gif"),
    ]


async def test_a_message_without_pictures_is_unchanged(short_home: Path) -> None:
    _home(short_home)
    replies, model, files = await _run(short_home, [_chat("hello", [])])
    assert rpc_result(replies[0])["text"] == "ok"
    assert _user_content(model) == "hello"
    assert files == []


async def test_bad_base64_and_a_file_that_is_not_a_picture_are_refused_with_no_session(
    short_home: Path,
) -> None:
    _home(short_home)
    text = _b64(b"just some words, not a picture at all")
    replies, model, files = await _run(
        short_home,
        [
            _chat("x", ["this is not base64 !!"]),
            _chat("x", [text]),
            _chat("x", [_b64(png()), _b64(b"\x89PNG\r\n\x1a\n")]),
            _chat("x", [""]),
        ],
    )
    codes = [_refusal(r) for r in replies]
    assert [c[0] for c in codes] == ["invalid"] * 4
    assert "not valid base64" in codes[0][2]
    assert "not one" in codes[1][2]
    assert "cut off" in codes[2][2]
    assert "empty" in codes[3][2]
    assert model.seen == [] and files == []


async def test_nothing_is_made_for_a_refused_picture(short_home: Path) -> None:
    _home(short_home)
    model = ToolCallingChatModel(replies=["ok"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _peer(app.paths.socket_path, owner)
        reply = await peer.call("serve.chat.run", _chat("x", [_b64(b"nope nope")]), timeout=10)
        assert _refusal(reply)[0] == "invalid"
        assert _sessions(app.paths.database_file) == 0
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_picture_over_the_cap_of_one_file_is_refused_with_its_setting(
    short_home: Path,
) -> None:
    _home(short_home, "[files]\nmax_file_mb = 0.001")
    big = png(10, 10, extra=b"x" * 2000)
    replies, _model, files = await _run(
        short_home, [_chat("x", [_b64(big)]), _chat("x", [_b64(png())])]
    )
    code, limit, words = _refusal(replies[0])
    assert (code, limit) == ("invalid", "max_file_mb")
    assert "max_file_mb" in words
    assert rpc_result(replies[1])["text"] == "ok"
    assert len(files) == 1


async def test_more_pictures_than_one_message_may_name_is_refused(short_home: Path) -> None:
    _home(short_home, "[files]\nmax_per_message = 2")
    three = [_b64(png(n + 1, 2)) for n in range(3)]
    replies, _model, files = await _run(short_home, [_chat("x", three)])
    assert _refusal(replies[0])[:2] == ("too_many", "max_per_message")
    assert files == []


async def test_one_user_may_keep_so_many_pictures_and_others_are_not_counted(
    short_home: Path,
) -> None:
    _home(short_home, "[serve.limits]\nuser_files = 2")
    one = _b64(png(5, 5))
    replies, _model, files = await _run(
        short_home,
        [
            _chat("a", [one]),
            _chat("b", [one]),
            _chat("c", [one]),
            _chat("d", [one, one], principal="u2"),
            _chat("e", [one, one, one], principal="u2"),
        ],
    )
    assert [("error" in r) for r in replies] == [False, False, True, False, True]
    assert _refusal(replies[2])[:2] == ("quota", "user_files")
    assert _refusal(replies[4])[:2] == ("quota", "user_files")
    assert "2" in _refusal(replies[2])[2]
    assert len(files) == 4


async def test_one_user_may_keep_so_many_bytes(short_home: Path) -> None:
    _home(short_home, "[serve.limits]\nuser_file_mb = 0.002")
    first = _b64(png(5, 5, extra=b"y" * 1000))
    second = _b64(png(6, 6, extra=b"z" * 1500))
    replies, _model, files = await _run(
        short_home, [_chat("a", [first]), _chat("b", [second]), _chat("c", [second], "u9")]
    )
    assert [("error" in r) for r in replies] == [False, True, False]
    assert _refusal(replies[1])[:2] == ("quota", "user_file_mb")
    assert len(files) == 2


async def test_a_body_over_the_old_megabyte_line_reaches_the_daemon(short_home: Path) -> None:
    _home(short_home)
    big = png(10, 10, extra=b"q" * 3_000_000)
    replies, _model, files = await _run(short_home, [_chat("x", [_b64(big)])], sees=True)
    assert rpc_result(replies[0])["text"] == "ok"
    assert files[0][2] == len(big)


async def test_the_line_limit_follows_max_body_mb(short_home: Path) -> None:
    _home(short_home, "[serve.limits]\nmax_body_mb = 40")
    app, task = await start_daemon(
        short_home, router=ModelRouter(model=ToolCallingChatModel(replies=[]))
    )
    try:
        assert app._line_limit() == 41 * 1024 * 1024
    finally:
        await stop_daemon(app, task)
