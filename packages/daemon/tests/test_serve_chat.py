"""Step 21.11: ``serve.chat.run``, one stateless completion of an app's agent, on a real daemon."""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from fakes import GatedChatModel, ToolCallingChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field
from test_modes import serve_home
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon
from timeouts import scaled

from golem.config import GolemSettings
from golem.models.router import CALL_OPTION, ModelRouter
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


class CallRecordingModel(ToolCallingChatModel):
    """Keeps what each call was given besides the messages, and cuts its reply at ``max_tokens``."""

    requests: list[dict[str, object]] = Field(default_factory=list[dict[str, object]])

    def _generate(  # type: ignore[override]
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: object = None,
        **kwargs: object,
    ) -> ChatResult:
        del run_manager
        self.requests.append({"stop": stop, **kwargs})
        text = str(self.replies.pop(0))
        limit = kwargs.get("max_tokens")
        words = text.split()
        meta: dict[str, object] = {}
        if isinstance(limit, int) and len(words) > limit:
            text = " ".join(words[:limit])
            meta = {"finish_reason": "length"}
        message = AIMessage(content=text, response_metadata=meta)
        return ChatResult(generations=[ChatGeneration(message=message)])


async def test_the_call_options_reach_the_model_and_the_smaller_limit_wins(
    short_home: Path,
) -> None:
    serve_home(short_home)
    folder = short_home / "agents"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "capped.md").write_text(
        "---\ndescription: Capped.\nmodel: cheapest\ntools: read_file\n"
        "max-tokens: 3\n---\nBe brief.\n",
        encoding="utf-8",
    )
    _agent(short_home, "coach")
    model = CallRecordingModel(replies=["one two three four five", "a b c", "x y z", "plain"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        every = {"temperature": 0.0, "top_p": 0.5, "max_tokens": 2, "stop": ["END", "STOP"]}
        first = rpc_result(
            await peer.call("serve.chat.run", {**_chat([("user", "hi")]), **every}, timeout=10)
        )
        # Each field is in the request, and the limit cut the answer.
        assert model.requests[0] == {
            "stop": ["END", "STOP"],
            "temperature": 0.0,
            "top_p": 0.5,
            "max_tokens": 2,
        }
        assert first["text"] == "one two"
        assert first["finish_reason"] == "length"

        # The agent's own max-tokens is a ceiling: 3 beats the caller's 100.
        capped = rpc_result(
            await peer.call(
                "serve.chat.run",
                {**_chat([("user", "hi")], model="capped"), "max_tokens": 100},
                timeout=10,
            )
        )
        assert model.requests[1]["max_tokens"] == 3
        assert capped["finish_reason"] == "stop"
        # And the caller's smaller one wins over the agent's.
        await peer.call(
            "serve.chat.run",
            {**_chat([("user", "hi")], model="capped"), "max_tokens": 2},
            timeout=10,
        )
        assert model.requests[2]["max_tokens"] == 2

        # A call that sets nothing sends nothing.
        rpc_result(await peer.call("serve.chat.run", _chat([("user", "hi")]), timeout=10))
        assert model.requests[3] == {"stop": None}
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_call_option_the_model_cannot_take_is_refused_with_its_field(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    router = ModelRouter(GolemSettings(default_model="anthropic/claude-test"))
    app, task = await start_daemon(short_home, router=router)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        reply = await peer.call(
            "serve.chat.run",
            {**_chat([("user", "hi")]), "temperature": 0.2, "top_p": 0.5},
            timeout=10,
        )
        assert error_code(reply) == INVALID_PARAMS
        data = cast(dict[str, object], reply["error"])["data"]
        assert data == {"reason": "unsupported_parameter", "field": "top_p"}
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


def test_a_model_that_cannot_take_an_option_says_which() -> None:
    claude = ModelRouter(GolemSettings(default_model="anthropic/claude-test"))
    profile = claude.profile_name
    assert claude.unsupported_call_option(profile, ["temperature", "stop"]) is None
    refused = claude.unsupported_call_option(profile, ["temperature", "top_p"])
    assert refused is not None and refused[0] == "top_p"
    reasoning = ModelRouter(GolemSettings(default_model="openai/o3-mini"))
    refused = reasoning.unsupported_call_option(reasoning.profile_name, ["max_tokens", "stop"])
    assert refused is not None and refused[0] == "stop"
    assert reasoning.unsupported_call_option(reasoning.profile_name, ["max_tokens"]) is None
    double = ModelRouter(model=ToolCallingChatModel(replies=[]))
    assert double.unsupported_call_option(double.profile_name, ["temperature", "top_p"]) is None


def test_a_hosted_model_gets_the_options_on_the_call_and_ollama_only_the_stop() -> None:
    options: dict[str, float | str] = {
        CALL_OPTION: "1",
        "temperature": 0.1,
        "top_p": 0.9,
        "num_predict": 40,
        "stop": '["END"]',
    }
    openai = ModelRouter(GolemSettings(default_model="openai/gpt-4o"))
    assert openai.call_kwargs(openai.profile_name, options) == {
        "stop": ["END"],
        "temperature": 0.1,
        "top_p": 0.9,
        "max_tokens": 40,
    }
    local = ModelRouter(GolemSettings(default_model="ollama/m"))
    assert local.call_kwargs(local.profile_name, options) == {"stop": ["END"]}
    assert local.ollama_options("m", options) == {
        "temperature": 0.1,
        "top_p": 0.9,
        "num_predict": 40,
    }


def test_a_personal_session_sends_no_call_option_to_a_model_that_is_not_ollama() -> None:
    """Only ``serve.chat.run`` marks its session; the test double counts as not-Ollama here."""
    personal: dict[str, float | str] = {"temperature": 0.1, "top_p": 0.9, "num_predict": 40}
    openai = ModelRouter(GolemSettings(default_model="openai/gpt-4o"))
    assert openai.call_kwargs(openai.profile_name, personal) == {}
    double = ModelRouter(model=ToolCallingChatModel(replies=[]))
    assert double.call_kwargs(double.profile_name, personal) == {}
    assert double.call_kwargs(double.profile_name, {**personal, CALL_OPTION: "1"}) == {
        "temperature": 0.1,
        "top_p": 0.9,
        "max_tokens": 40,
    }
    local = ModelRouter(GolemSettings(default_model="ollama/m"))
    assert local.call_kwargs(local.profile_name, personal) == {}
    assert local.ollama_options("m", personal) == personal


class ProviderRefusal(Exception):
    """What a provider SDK raises for an HTTP 400."""

    status_code = 400


class RefusingModel(ToolCallingChatModel):
    message: str = ""

    def _generate(  # type: ignore[override]
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: object = None,
        **kwargs: object,
    ) -> ChatResult:
        raise ProviderRefusal(self.message)


async def test_a_provider_400_that_names_a_call_option_is_unsupported_parameter(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _agent(short_home, "coach")
    model = RefusingModel(replies=[], message="400: `temperature` is deprecated for this model.")
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app(app.paths.socket_path, owner)
        reply = await peer.call(
            "serve.chat.run", {**_chat([("user", "hi")]), "temperature": 0.3}, timeout=10
        )
        assert error_code(reply) == INVALID_PARAMS
        data = cast(dict[str, object], reply["error"])["data"]
        assert data == {"reason": "unsupported_parameter", "field": "temperature"}
        # A 400 that names none of the options sent is a plain model failure.
        model.message = "400: the prompt is bad"
        other = await peer.call(
            "serve.chat.run", {**_chat([("user", "hi")]), "temperature": 0.3}, timeout=10
        )
        assert cast(dict[str, object], other["error"])["data"] != data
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
        await asyncio.wait_for(model.started.wait(), timeout=scaled(5))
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
