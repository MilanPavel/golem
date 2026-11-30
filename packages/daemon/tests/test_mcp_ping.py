"""A server that does not do ``ping`` is alive, and a slow HTTP server keeps its tools (B.110)."""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from golem.config import McpServerSettings
from golem.mcp import McpSupervisor, Timing
from golem.mcp.client import McpClient
from golem.mcp.transport import HttpTransport
from golem.tools.registry import ToolContext, ToolError, ToolRegistry, ToolScope
from golem_protocol.commands import McpServer

URL = "https://mcp.example.com/mcp"
SERVER = str(Path(__file__).with_name("fake_mcp_server.py"))
FAST = Timing(
    backoff_first=0.05,
    backoff_max=0.2,
    health_seconds=0.05,
    ping_seconds=0.1,
    reload_seconds=60,
    reconnect_seconds=3,
)


class _Http:
    """An HTTP server. ``ping`` is ``"ok"``, ``"404"`` (JSON-RPC error in a 404) or ``"slow"``."""

    def __init__(self, ping: str = "ok") -> None:
        self.ping = ping
        self.initialized = 0
        self.pings = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.method == "DELETE":
            return httpx.Response(200)
        message: dict[str, Any] = json.loads(request.content)
        method, rid = message.get("method"), message.get("id")
        if method is None or rid is None:
            return httpx.Response(202)
        if method == "initialize":
            self.initialized += 1
            result: dict[str, Any] = {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "serverInfo": {"name": "x"},
            }
        elif method == "tools/list":
            result = {"tools": [{"name": "search", "inputSchema": {"type": "object"}}]}
        elif method == "tools/call":
            result = {"content": [{"type": "text", "text": "found"}]}
        elif method == "ping":
            self.pings += 1
            if self.ping == "404":
                error = {"code": -32601, "message": "Method not found"}
                return httpx.Response(404, json={"jsonrpc": "2.0", "id": rid, "error": error})
            if self.ping == "slow":
                await asyncio.sleep(5)
            result = {}
        else:
            result = {}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": rid, "result": result})


@pytest.fixture
async def made() -> AsyncIterator[list[McpSupervisor]]:
    supervisors: list[McpSupervisor] = []
    yield supervisors
    for supervisor in supervisors:
        await supervisor.aclose()


async def _until(check: Callable[[], bool]) -> None:
    async with asyncio.timeout(10):
        while not check():
            await asyncio.sleep(0.02)


def _state(supervisor: McpSupervisor, name: str) -> McpServer:
    return next(status for status in supervisor.statuses() if status.name == name)


async def test_a_ping_answered_with_an_error_proves_the_server_is_alive() -> None:
    client = McpClient(HttpTransport(URL, transport=httpx.MockTransport(_Http("404"))))
    await client.start(5)
    try:
        assert await client.ping(5) is False
    finally:
        await client.close()


async def test_an_http_server_without_ping_is_never_restarted(made: list[McpSupervisor]) -> None:
    fake = _Http("404")
    supervisor = McpSupervisor(
        {"web": McpServerSettings.model_validate({"url": URL})},
        timing=FAST,
        http=httpx.MockTransport(fake),
    )
    made.append(supervisor)
    supervisor.start()
    await _until(lambda: _state(supervisor, "web").state == "running")
    await _until(lambda: fake.pings >= 1)
    await asyncio.sleep(0.5)
    assert _state(supervisor, "web").state == "running"
    assert fake.initialized == 1
    assert fake.pings == 1  # asked once, then left alone


async def test_a_stdio_server_without_ping_is_never_restarted(made: list[McpSupervisor]) -> None:
    settings = McpServerSettings.model_validate(
        {"command": sys.executable, "args": [SERVER, "--no-ping"]}
    )
    supervisor = McpSupervisor({"fake": settings}, timing=FAST)
    made.append(supervisor)
    supervisor.start()
    await _until(lambda: _state(supervisor, "fake").state == "running")
    await asyncio.sleep(0.5)
    assert _state(supervisor, "fake").state == "running"


async def test_a_slow_http_server_keeps_its_tools_and_a_call_waits_for_the_reconnect(
    made: list[McpSupervisor],
) -> None:
    fake = _Http("slow")
    supervisor = McpSupervisor(
        {"web": McpServerSettings.model_validate({"url": URL})},
        timing=FAST,
        http=httpx.MockTransport(fake),
    )
    made.append(supervisor)
    supervisor.start()
    scope = ToolScope()
    await _until(lambda: _state(supervisor, "web").state == "running")
    await _until(lambda: fake.initialized >= 2)  # three misses, then it reconnected
    assert fake.pings >= 3
    await _until(lambda: _state(supervisor, "web").state == "failed")
    # Down for now, yet its tool is still registered, and a call waits for the next connection.
    tool = next(tool for tool in supervisor.tools(scope) if tool.name == "mcp__web__search")
    result = await tool.call({}, ToolContext(root=None))
    assert "found" in result.summary or "found" in result.output


async def test_a_call_to_a_server_that_is_down_says_so(made: list[McpSupervisor]) -> None:
    settings = McpServerSettings.model_validate(
        {"command": sys.executable, "args": [SERVER, "--exit-at-start"]}
    )
    supervisor = McpSupervisor({"fake": settings}, timing=FAST, broadcast=lambda _note: None)
    made.append(supervisor)
    supervisor.start()
    await _until(lambda: _state(supervisor, "fake").state == "failed")
    registry = ToolRegistry([], supervisor).scoped(ToolScope())
    with pytest.raises(ToolError) as caught:
        await registry.call("mcp__fake__echo", {}, ToolContext(root=None))
    text = str(caught.value)
    assert text.startswith("MCP server 'fake' is not connected: ")
    assert "unknown tool" not in text
