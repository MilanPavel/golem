"""``model.loaded``: the models in memory, asked of engines that already answer (26.10)."""

from __future__ import annotations

import asyncio
import time

import httpx

from golem.config import GolemSettings
from golem.models.loaded import loaded_models
from golem.models.router import ModelRouter

PS = {
    "models": [
        {
            "name": "qwen3:8b",
            "size": 6_000_000_000,
            "size_vram": 6_000_000_000,
            "expires_at": "2026-12-09T10:05:00+01:00",
        }
    ]
}
STATUS = {
    "models": [
        {"id": "Qwen3-8B-4bit", "loaded": True, "actual_size": 4_600_000_000},
        {"id": "Llama-3.2-3B", "loaded": False, "estimated_size": 2_000_000_000},
    ]
}


def _router() -> ModelRouter:
    return ModelRouter(GolemSettings())


def _fakes(
    seen: list[tuple[str, str, bool]], *, ollama: bool = True, omlx: bool = True
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, "authorization" in request.headers))
        if request.url.port == 11434 and ollama and request.url.path == "/api/ps":
            return httpx.Response(200, json=PS)
        if request.url.port == 8000 and omlx and request.url.path == "/v1/models/status":
            return httpx.Response(200, json=STATUS)
        raise httpx.ConnectError("down")

    return httpx.MockTransport(handler)


async def test_both_engines_running_give_both_rows() -> None:
    seen: list[tuple[str, str, bool]] = []
    rows = await loaded_models(_router(), transport=_fakes(seen))
    by_ref = {row.ref: row for row in rows}
    assert set(by_ref) == {"ollama/qwen3:8b", "omlx/Qwen3-8B-4bit"}
    ollama = by_ref["ollama/qwen3:8b"]
    assert (ollama.engine, ollama.bytes, ollama.used_at) == ("ollama", 6_000_000_000, None)
    assert ollama.expires_at == "2026-12-09T10:05:00+01:00"
    omlx = by_ref["omlx/Qwen3-8B-4bit"]
    assert (omlx.engine, omlx.bytes, omlx.used_at, omlx.expires_at) == (
        "omlx",
        4_600_000_000,
        None,
        None,
    )
    assert sorted(seen) == [
        ("GET", "/api/ps", False),
        ("GET", "/v1/models/status", False),
    ]


async def test_one_engine_running_gives_its_rows_only() -> None:
    rows = await loaded_models(_router(), transport=_fakes([], ollama=False))
    assert [row.ref for row in rows] == ["omlx/Qwen3-8B-4bit"]


async def test_no_engine_running_gives_no_rows_and_starts_nothing() -> None:
    seen: list[tuple[str, str, bool]] = []
    assert await loaded_models(_router(), transport=_fakes(seen, ollama=False, omlx=False)) == []
    assert all(method == "GET" for method, _path, _auth in seen)
    assert {path for _method, path, _auth in seen} == {"/api/ps", "/v1/models/status"}


class _HangingOllama(httpx.AsyncBaseTransport):
    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.port == 11434:
            await asyncio.sleep(30)
        return httpx.Response(200, json=STATUS)


async def test_an_engine_that_hangs_gives_no_rows_after_a_second() -> None:
    started = time.monotonic()
    rows = await loaded_models(_router(), transport=_HangingOllama())
    assert time.monotonic() - started < 3
    assert [row.ref for row in rows] == ["omlx/Qwen3-8B-4bit"]


async def test_an_engine_that_answers_garbage_gives_no_rows() -> None:
    transport = httpx.MockTransport(lambda _request: httpx.Response(200, text="<html>"))
    assert await loaded_models(_router(), transport=transport) == []
