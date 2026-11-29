"""B.94: cancel ends a run that waits at a review, over the socket and over HTTP. The real daemon,
the real gateway (a ``bun`` process). Skipped without ``bun``.
"""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

import httpx
import pytest
from test_serve_review_http import (
    HELLO,
    _answer,  # pyright: ignore[reportPrivateUsage]
    _home,  # pyright: ignore[reportPrivateUsage]
    _start,  # pyright: ignore[reportPrivateUsage]
    _status,  # pyright: ignore[reportPrivateUsage]
)
from test_serve_review_http import (
    clean_env as clean_env,
)
from test_serve_runs_http import (
    _read_until,  # pyright: ignore[reportPrivateUsage]
    gateway,
)
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

pytestmark = pytest.mark.skipif(shutil.which("bun") is None, reason="bun is not installed")


async def test_cancel_ends_a_run_that_waits_at_a_review_and_stays_cancelled(
    short_home: Path,
) -> None:
    _home(short_home, "app")
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            via_http = await _start(http, base, auth, "solo", "u1")
            via_socket = await _start(http, base, auth, "solo", "u2")
            for run_id, user in ((via_http, "u1"), (via_socket, "u2")):
                await _status(http, base, auth, run_id, "input-required", user)

            # over HTTP
            stopped = await http.post(f"{base}/v1/runs/{via_http}/cancel?user=u1", headers=auth)
            assert stopped.status_code == 200, stopped.text
            assert stopped.json()["status"] == "canceled"
            assert stopped.json()["canceled_by_this_call"] is True
            assert stopped.json()["interrupts"] == []
            again = await http.post(f"{base}/v1/runs/{via_http}/cancel?user=u1", headers=auth)
            assert again.json()["canceled_by_this_call"] is False
            late = await _answer(
                http,
                base,
                auth,
                via_http,
                "u1",
                {"answers": [{"id": "review:reply", "verdict": "approve"}]},
            )
            assert late.status_code == 409 and late.json()["code"] == "run_not_waiting"
            events = f"{base}/v1/runs/{via_http}/events?user=u1"
            text = await _read_until(http, events, auth, None)
            assert text.rstrip().endswith('event: run.status\ndata: {"status":"canceled"}')

            # over the socket
            result = rpc_result(
                await owner.call("workflow.cancel", {"workflow_run_id": via_socket})
            )
            assert result == {"cancelled": True}
            got = await _status(http, base, auth, via_socket, "canceled", "u2")
            assert got["interrupts"] == []
    finally:
        await owner.close()
        await stop_daemon(app, task)

    # after a restart both stay cancelled
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "again"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            await asyncio.sleep(0.5)
            for run_id, user in ((via_http, "u1"), (via_socket, "u2")):
                got = await _status(http, base, auth, run_id, "canceled", user)
                assert got["interrupts"] == []
    finally:
        await owner.close()
        await stop_daemon(app, task)
