"""Step 21.11 end to end: the official OpenAI SDK, the gateway's /v1 listener (run by bun) and a
real daemon with the fake model. Skipped where bun, the SDK or the gateway packages are missing."""

from __future__ import annotations

import asyncio
import shutil
import socket
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from fakes import ScriptedChatModel
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.models.router import ModelRouter

openai = pytest.importorskip("openai")

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}
SCRIPT = Path(__file__).with_name("serve_gateway.ts")
REPO = Path(__file__).resolve().parents[3]

pytestmark = pytest.mark.skipif(
    shutil.which("bun") is None or not (REPO / "node_modules").exists(),
    reason="needs bun and the installed gateway packages",
)


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


async def _gateway(socket_path: Path) -> tuple[asyncio.subprocess.Process, int]:
    port = _free_port()
    process = await asyncio.create_subprocess_exec(
        "bun",
        "run",
        str(SCRIPT),
        str(socket_path),
        str(port),
        stdout=asyncio.subprocess.PIPE,
        cwd=str(REPO),
    )
    assert process.stdout is not None
    line = await asyncio.wait_for(process.stdout.readline(), timeout=20)
    assert line.strip() == b"ready"
    return process, port


async def test_the_openai_sdk_chats_with_an_agent_streamed_and_not(short_home: Path) -> None:
    serve_home(short_home)
    (short_home / "agents").mkdir(parents=True, exist_ok=True)
    (short_home / "agents" / "coach.md").write_text(
        "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nYou are the coach.\n",
        encoding="utf-8",
    )
    model = ScriptedChatModel(replies=["Hello there", "Second answer"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    gateway: asyncio.subprocess.Process | None = None
    try:
        await owner.call("hello", HELLO)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "sdk"}))["key"])
        gateway, port = await _gateway(app.paths.socket_path)
        client = openai.AsyncOpenAI(base_url=f"http://127.0.0.1:{port}/v1", api_key=key)

        models = await client.models.list()
        assert [m.id for m in models.data] == ["coach"]

        stream = await client.chat.completions.create(
            model="coach",
            messages=[{"role": "user", "content": "hi"}],
            stream=True,
            stream_options={"include_usage": True},
            user="42",
        )
        parts = [part async for part in stream]
        assert parts[0].choices[0].delta.role == "assistant"
        text = "".join(cast(str, p.choices[0].delta.content or "") for p in parts if p.choices)
        assert text == "Hello there"
        assert [p.choices[0].finish_reason for p in parts if p.choices][-1] == "stop"
        assert parts[-1].usage is not None and not parts[-1].choices

        done = await client.chat.completions.create(
            model="coach",
            messages=[
                {"role": "system", "content": "Be brief."},
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "Hello there"},
                {"role": "user", "content": [{"type": "text", "text": "again"}]},
            ],
            safety_identifier="42",
        )
        assert done.choices[0].message.content == "Second answer"
        assert done.choices[0].finish_reason == "stop"
        # The history went to the model: the agent prompt with the caller's text, then the turns.
        system, *turns = model.seen[1]
        assert system.startswith("You are the coach.") and "Be brief." in system
        assert turns == ["hi", "Hello there", "again"]

        with pytest.raises(openai.BadRequestError) as refused:
            await client.chat.completions.create(
                model="coach", messages=[{"role": "user", "content": "hi"}]
            )
        assert refused.value.code == "user_required"
        with pytest.raises(openai.NotFoundError):
            await client.chat.completions.create(
                model="nobody", messages=[{"role": "user", "content": "hi"}], user="42"
            )
        await client.close()
    finally:
        if gateway is not None:
            gateway.terminate()
            await gateway.wait()
        await owner.close()
        await stop_daemon(app, task)
