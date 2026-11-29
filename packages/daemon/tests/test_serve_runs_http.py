"""Step 21.9, end to end: the real daemon, the real gateway (a ``bun`` process), and HTTP.

A run is started over HTTP, followed as server-sent events, dropped in the middle, followed again
with ``Last-Event-ID``, and read to its output. The workflow is plain steps, one of which waits
for a file the test makes, so the drop happens in the middle of the run every time; no model is
called. Skipped when ``bun`` is not installed.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import os
import re
import shutil
import sys
from collections.abc import AsyncGenerator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}
GATEWAY = Path(__file__).resolve().parents[2] / "gateway" / "src" / "bun"

pytestmark = pytest.mark.skipif(shutil.which("bun") is None, reason="bun is not installed")

GATED = """\
import asyncio
import os
from golem.workflow import workflow, Run


async def first(n):
    return n + 1


async def gate():
    while not os.path.exists({gate!r}):
        await asyncio.sleep(0.02)
    return "open"


@workflow(inputs={{"n": int}}, description="A run that waits for a file.")
async def gated(run: Run, n: int = 1):
    one = await run.step("first", first, n)
    await run.step("gate", gate)
    await run.output({{"n": one}}, title="Answer", summary="done")
    return {{"answer": one}}
"""

LISTENER = """
import { startServeListener, unixAppDaemon, v1Routes } from "%(serve)s";
const listener = startServeListener({
  host: "127.0.0.1",
  port: 0,
  ready: async () => ({ ok: true }),
  routes: [
    v1Routes({ daemon: unixAppDaemon(process.env.GOLEM_SOCKET!), runs: { keepaliveMs: 200 } }),
  ],
});
console.log(listener.port);
setInterval(() => undefined, 1000);
"""


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


@asynccontextmanager
async def gateway(socket: Path) -> AsyncGenerator[str]:
    script = LISTENER % {"serve": str(GATEWAY / "serve.ts")}
    proc = await asyncio.create_subprocess_exec(
        "bun",
        "-e",
        script,
        env={**os.environ, "GOLEM_SOCKET": str(socket)},
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        assert proc.stdout is not None
        line = await asyncio.wait_for(proc.stdout.readline(), timeout=30)
        yield f"http://127.0.0.1:{int(line)}"
    finally:
        proc.terminate()
        await proc.wait()


def _ids(text: str) -> list[int]:
    return [int(m) for m in re.findall(r"^id: (\d+)$", text, re.M)]


async def _read_until(
    client: httpx.AsyncClient, url: str, headers: dict[str, str], stop: str | None
) -> str:
    """The text of an event stream, read until ``stop`` appears in it (then the stream is dropped)
    or the server ends it."""
    text = ""
    async with client.stream("GET", url, headers=headers, timeout=30) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        async for chunk in response.aiter_text():
            text += chunk
            if stop is not None and stop in text:
                break
    return text


async def test_start_stream_drop_resume_finish_and_read_the_output(
    short_home: Path, tmp_path: Path
) -> None:
    serve_home(short_home)
    gate = tmp_path / "gate"
    _write(short_home / "workflows", "gated.py", GATED.format(gate=str(gate)))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            started = await http.post(
                f"{base}/v1/workflows/gated/runs",
                headers={**auth, "Idempotency-Key": "once"},
                json={"input": {"n": 41}, "user": "u1", "metadata": {"source": "test"}},
            )
            assert started.status_code == 202, started.text
            run = started.json()
            run_id = run["id"]
            assert started.headers["location"] == f"/v1/runs/{run_id}"
            assert run["user"] == "u1" and run["interrupts"] == []

            # the same key and body is the same run
            again = await http.post(
                f"{base}/v1/workflows/gated/runs",
                headers={**auth, "Idempotency-Key": "once"},
                json={"user": "u1", "input": {"n": 41}, "metadata": {"source": "test"}},
            )
            assert again.status_code == 200 and again.json()["id"] == run_id
            assert again.headers["location"] == started.headers["location"]
            other = await http.post(
                f"{base}/v1/workflows/gated/runs",
                headers={**auth, "Idempotency-Key": "once"},
                json={"input": {"n": 1}, "user": "u1"},
            )
            assert other.status_code == 409 and other.json()["code"] == "idempotency_conflict"

            # a bad input names its field; an unknown workflow is a 404
            bad = await http.post(
                f"{base}/v1/workflows/gated/runs",
                headers=auth,
                json={"input": {"n": "x"}, "user": "u1"},
            )
            assert bad.status_code == 422 and "`n`" in bad.json()["detail"]
            nothing = await http.post(
                f"{base}/v1/workflows/nope/runs", headers=auth, json={"input": {}, "user": "u1"}
            )
            assert nothing.status_code == 404 and nothing.json()["code"] == "workflow_not_found"

            # follow the run, and drop the stream while the run waits on its gate
            events_url = f"{base}/v1/runs/{run_id}/events?user=u1"
            first = await _read_until(http, events_url, auth, '"key":"gate"')
            seen = _ids(first)
            assert seen == list(range(1, len(seen) + 1)) and len(seen) >= 3
            assert "event: step.started" in first

            # the run did not stop because the stream did
            mid = (await http.get(f"{base}/v1/runs/{run_id}?user=u1", headers=auth)).json()
            assert mid["status"] == "working" and "output" not in mid

            # another user's run, and a stream of it, are a 404
            for url in (f"{base}/v1/runs/{run_id}?user=u2", f"{events_url[:-2]}u2"):
                denied = await http.get(url, headers=auth)
                assert denied.status_code == 404 and denied.json()["code"] == "not_found"

            gate.write_text("open", encoding="utf-8")

            # resume after the last id: no gap, no repeat, and the stream ends with the run
            rest = await _read_until(
                http, events_url, {**auth, "Last-Event-ID": str(seen[-1])}, None
            )
            more = _ids(rest)
            assert more[0] == seen[-1] + 1
            assert more == list(range(seen[-1] + 1, seen[-1] + 1 + len(more)))
            assert rest.rstrip().endswith('data: {"status":"completed"}')
            assert 'event: run.output\ndata: {"position":0,"title":"Answer"' in rest

            # the same, in one read, from `starting_after`
            whole = await _read_until(http, f"{events_url}&starting_after=0", auth, None)
            assert _ids(whole) == seen + more

            done = (await http.get(f"{base}/v1/runs/{run_id}?user=u1", headers=auth)).json()
            assert done["status"] == "completed"
            assert done["output"]["result"] == {"answer": 42}
            assert done["output"]["items"][0]["value"] == {"n": 42}
            assert done["metadata"] == {"source": "test"}
            assert set(done["usage"]) == {"cost_usd"}

            listed = (
                await http.get(f"{base}/v1/runs?user=u1&status=completed", headers=auth)
            ).json()
            assert [r["id"] for r in listed["data"]] == [run_id]
            assert (await http.get(f"{base}/v1/runs?user=u2", headers=auth)).json()["data"] == []

            # cancel is idempotent: a finished run is returned as it is
            for _ in range(2):
                cancelled = await http.post(f"{base}/v1/runs/{run_id}/cancel?user=u1", headers=auth)
                assert cancelled.status_code == 200 and cancelled.json()["status"] == "completed"

            # the events were written once each, in order, in the state database
            replay = await owner.call(
                "workflow.events", {"workflow_run_id": run_id, "after_seq": 0}
            )
            names = [e["name"] for e in rpc_result(replay)["events"]]  # type: ignore[index]
            assert names[0] == "workflow.run.started" and names[-1] == "workflow.run.done"
            assert json.dumps(names).count("workflow.run.done") == 1
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_the_smoke_check_passes_against_the_real_daemon(short_home: Path) -> None:
    """``scripts/smoke_dist.py`` and ``smoke_image.py`` start the example workflow over HTTP with
    this function; here it runs against a real daemon and gateway."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
    smoke = cast(Any, importlib.import_module("smoke_dist"))
    example = cast(Path, smoke.EXAMPLE_WORKFLOW)

    serve_home(short_home)
    _write(short_home / "workflows", example.name, example.read_text("utf-8"))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "smoke"}))["key"])
        async with gateway(app.paths.socket_path) as base:
            problems = cast(
                list[str], await asyncio.to_thread(smoke.check_run_over_http, base, key)
            )
        assert problems == []
    finally:
        await owner.close()
        await stop_daemon(app, task)
