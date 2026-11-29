"""Step 21.11: ``serve.chat.run``, one stateless completion of an app's agent, on a real daemon."""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from fakes import GatedChatModel, ToolCallingChatModel
from test_modes import serve_home
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.models.router import ModelRouter
from golem.modes import APP_METHODS, REFUSED_FOR_APP
from golem.server.dispatcher import INVALID_PARAMS, SESSION_NOT_FOUND

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _agent(home: Path, name: str, body: str = "You are the coach.") -> None:
    folder = home / "agents"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.md").write_text(
        f"---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\n{body}\n",
        encoding="utf-8",
    )


async def _app(app_socket: Path, owner: RpcClient, name: str = "newmonday") -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app_socket)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


def _deltas(peer: RpcClient) -> list[str]:
    out: list[str] = []
    for note in peer.events:
        params = cast(dict[str, object], note["params"])
        if params["type"] == "message.delta":
            out.append(str(cast(dict[str, object], params["data"])["text"]))
    return out


def _types(peer: RpcClient) -> set[str]:
    return {str(cast(dict[str, object], n["params"])["type"]) for n in peer.events}


def _chat(messages: list[tuple[str, str]], principal: str | None = "u1", model: str = "coach"):
    params: dict[str, object] = {
        "model": model,
        "messages": [{"role": r, "text": t} for r, t in messages],
    }
    if principal is not None:
        params["principal"] = principal
    return params


def test_the_chat_method_is_on_the_app_list() -> None:
    assert "serve.chat.run" in APP_METHODS
    assert not {"session.create", "session.send", "message.send"} & APP_METHODS


async def test_a_turn_seeds_the_history_streams_the_text_and_answers_with_usage(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = ToolCallingChatModel(replies=["Go for a run."])
    model.usage = {"input_tokens": 11, "output_tokens": 4, "total_tokens": 15}
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
        reply = await peer.call(
            "serve.chat.run",
            {
                **_chat(
                    [
                        ("system", "Answer in one line."),
                        ("user", "I am tired"),
                        ("assistant", "Rest, then."),
                        ("user", "What now?"),
                    ]
                ),
                "traceparent": traceparent,
            },
            timeout=10,
        )
        result = rpc_result(reply)
        assert result["text"] == "Go for a run."
        assert result["finish_reason"] == "stop"
        assert result["usage"] == {"prompt_tokens": 11, "completion_tokens": 4}
        await peer.take_events()
        assert "".join(_deltas(peer)) == "Go for a run."
        # Text only: no tool, thinking, run or session event reaches the app.
        assert _types(peer) == {"message.delta"}

        # The model read the agent's own prompt with the caller's system text added, then the
        # seeded turns, then the last user message.
        (seen,) = model.seen
        system = str(seen[0].content)
        assert system.startswith("You are the coach.")
        assert "Answer in one line." in system
        assert [str(m.content) for m in seen[1:]] == ["I am tired", "Rest, then.", "What now?"]

        # The session is kept, owned by the principal, marked with the key.
        row = sqlite3.connect(app.paths.database_file).execute(
            "SELECT principal, origin FROM sessions WHERE session_id = ?",
            (result["session_id"],),
        )
        principal, origin = row.fetchone()
        assert principal == "u1" and origin.startswith("app:")

        # The caller's traceparent is stored with the session and shown in its trace.
        trace = rpc_result(await owner.call("trace.get", {"session_id": result["session_id"]}))
        assert trace["traceparent"] == traceparent
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_model_that_stops_on_its_limit_finishes_with_length(short_home: Path) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = ToolCallingChatModel(replies=["Cut o"])
    model.response_metadata = {"finish_reason": "length"}
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        result = rpc_result(await peer.call("serve.chat.run", _chat([("user", "hi")]), timeout=10))
        assert result["finish_reason"] == "length"
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_every_refusal_is_a_plain_error(short_home: Path) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = ToolCallingChatModel(replies=["never"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        unknown = await peer.call("serve.chat.run", _chat([("user", "hi")], model="nobody"))
        assert error_code(unknown) == INVALID_PARAMS
        assert cast(dict[str, object], unknown["error"])["data"] == {"reason": "model_not_found"}
        no_one = await peer.call("serve.chat.run", _chat([("user", "hi")], principal=None))
        assert error_code(no_one) == INVALID_PARAMS
        last = await peer.call("serve.chat.run", _chat([("user", "hi"), ("assistant", "hello")]))
        assert error_code(last) == INVALID_PARAMS
        empty = await peer.call(
            "serve.chat.run", {"model": "coach", "messages": [], "principal": "u"}
        )
        assert error_code(empty) == INVALID_PARAMS
        assert model.seen == []
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_an_agent_with_a_file_error_or_of_the_folder_is_not_a_model(
    short_home: Path,
) -> None:
    serve_home(short_home)
    (short_home / "agents").mkdir(parents=True, exist_ok=True)
    (short_home / "agents" / "broken.md").write_text("no front matter\n", encoding="utf-8")
    model = ToolCallingChatModel(replies=["never"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        for name in ("broken", "explorer"):  # explorer ships with golem: origin is not "user"
            reply = await peer.call("serve.chat.run", _chat([("user", "hi")], model=name))
            assert error_code(reply) == INVALID_PARAMS, name
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_caller_that_hangs_up_cancels_the_turn(short_home: Path) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = GatedChatModel(reply="late", streamed="So")
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        pending = asyncio.ensure_future(
            peer.call("serve.chat.run", _chat([("user", "hi")]), timeout=30)
        )
        await asyncio.wait_for(model.started.wait(), timeout=5)
        await peer.close()
        pending.cancel()
        listed = rpc_result(await owner.call("session.list", {"limit": 10, "principal": "u1"}))
        (session,) = cast(list[dict[str, object]], listed["sessions"])
        await owner.call(
            "session.attach",
            {"session_id": session["session_id"], "after_seq": 0, "principal": "u1"},
        )
        event = await owner.wait_for_event("run.cancelled", timeout=5)
        assert cast(dict[str, object], event["params"])["type"] == "run.cancelled"
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_an_app_cannot_reach_a_session_by_any_other_method(short_home: Path) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = ToolCallingChatModel(replies=["ok"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        result = rpc_result(await peer.call("serve.chat.run", _chat([("user", "hi")]), timeout=10))
        for method in ("session.attach", "session.list", "message.send", "session.create"):
            reply = await peer.call(
                method, {"session_id": result["session_id"], "principal": "u1", "text": "x"}
            )
            assert error_code(reply) == REFUSED_FOR_APP, method
        await peer.close()
        # The owner sees it only as its principal's.
        other = await owner.call(
            "session.attach",
            {"session_id": result["session_id"], "after_seq": 0, "principal": "u2"},
        )
        assert error_code(other) == SESSION_NOT_FOUND
    finally:
        await owner.close()
        await stop_daemon(app, task)
