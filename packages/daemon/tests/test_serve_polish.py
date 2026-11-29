"""Step 21.18, end to end: what the first caller of the serve API found awkward.

The real daemon, the real gateway (a ``bun`` process) and HTTP; no model is called. Skipped when
``bun`` is not installed.
"""

from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from test_modes import serve_home
from test_serve_runs_http import (
    GATED,
    HELLO,
    _ids,  # pyright: ignore[reportPrivateUsage]
    _read_until,  # pyright: ignore[reportPrivateUsage]
    gateway,
)
from test_serve_runs_http import (
    clean_env as clean_env,  # pyright: ignore[reportUnusedImport]
)
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

from golem.config import ServeSettings

pytestmark = pytest.mark.skipif(shutil.which("bun") is None, reason="bun is not installed")

NEEDS = """\
from golem.workflow import workflow, Run


@workflow(inputs={"ticket": str, "note": str}, required=["ticket"], description="Needs a ticket.")
async def needs(run: Run, ticket: str, note: str = ""):
    await run.output({"ticket": ticket}, title="Answer", summary="done")
    return {"ticket": ticket, "note": note}
"""

TRACEPARENT = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"


def test_the_events_are_kept_for_thirty_days_unless_the_app_says_otherwise() -> None:
    assert ServeSettings().keep_events_days == 30
    assert ServeSettings(keep_events_days=0).keep_events_days == 0
    with pytest.raises(ValueError):
        ServeSettings(keep_events_days=-1)


def test_metrics_is_off_unless_the_app_turns_it_on() -> None:
    assert ServeSettings().metrics is False
    assert ServeSettings(metrics=True).metrics is True


def test_required_names_an_input_the_workflow_declares() -> None:
    from golem.workflow import workflow

    with pytest.raises(ValueError, match="nope"):
        workflow(inputs={"a": str}, required=["nope"])
    assert workflow(inputs={"a": str, "b": str}, required=["a", "a"]) is not None


async def test_a_missing_required_input_is_422_over_http_and_refused_on_the_socket(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "needs.py", NEEDS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        listed = rpc_result(await owner.call("workflow.list", {}, timeout=20))
        entry = next(
            e for e in cast(list[dict[str, Any]], listed["workflows"]) if e["name"] == "needs"
        )
        assert entry["state"] == "ok", entry["error"]
        assert {i["name"]: i["required"] for i in entry["inputs"]} == {
            "ticket": True,
            "note": False,
        }
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            url = f"{base}/v1/workflows/needs/runs"
            for given in ({}, {"note": "x"}, {"ticket": None}):
                refused = await http.post(url, headers=auth, json={"input": given, "user": "u1"})
                assert refused.status_code == 422, refused.text
                body = refused.json()
                assert body["code"] == "input_invalid" and body["field"] == "ticket"
                assert "`ticket`" in body["detail"]
            listing = await http.get(f"{base}/v1/runs?user=u1", headers=auth)
            assert listing.json()["data"] == []  # nothing was written

            # the optional input may be left out; the traceparent goes with the run
            started = await http.post(
                url,
                headers={**auth, "traceparent": TRACEPARENT},
                json={"input": {"ticket": "T-1"}, "user": "u1"},
            )
            assert started.status_code == 202, started.text
            run_id = started.json()["id"]
            assert started.headers["traceparent"] == TRACEPARENT
            info = rpc_result(await owner.call("workflow.status", {"workflow_run_id": run_id}))
            assert cast(dict[str, Any], info["run"])["traceparent"] == TRACEPARENT

        # the socket path says the same, in its own error shape
        error = await owner.call("workflow.start", {"id": entry["id"], "inputs": {}})
        message = str(cast(dict[str, Any], error["error"])["message"])
        assert "ticket" in message and "required" in message
        ok = rpc_result(
            await owner.call("workflow.start", {"id": entry["id"], "inputs": {"ticket": "T-2"}})
        )
        assert ok["workflow_run_id"]
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_cancel_says_who_stopped_the_run_and_the_stream_starts_with_the_state(
    short_home: Path, tmp_path: Path
) -> None:
    serve_home(short_home)
    gate = tmp_path / "never"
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
                f"{base}/v1/workflows/gated/runs", headers=auth, json={"input": {}, "user": "u1"}
            )
            run_id = started.json()["id"]
            events = f"{base}/v1/runs/{run_id}/events?user=u1"

            # a fresh connection starts with the state; it has no id
            first = await _read_until(http, events, auth, '"key":"gate"')
            assert first.startswith("event: run.status\ndata: {")
            assert first.split("\n\n", 1)[0].count("id:") == 0
            stored = _ids(first)
            assert stored[0] == 1

            stopped = await http.post(f"{base}/v1/runs/{run_id}/cancel?user=u1", headers=auth)
            assert stopped.status_code == 200
            assert stopped.json()["status"] == "canceled"
            assert stopped.json()["canceled_by_this_call"] is True
            again = await http.post(f"{base}/v1/runs/{run_id}/cancel?user=u1", headers=auth)
            assert again.status_code == 200 and again.json()["status"] == "canceled"
            assert again.json()["canceled_by_this_call"] is False

            # an ended run: the state, then what is stored, then the end
            whole = await _read_until(http, events, auth, None)
            assert whole.startswith('event: run.status\ndata: {"status":"canceled"}\n\n')
            assert whole.rstrip().endswith('{"status":"canceled"}')
            last = _ids(whole)[-1]
            after = await _read_until(http, events, {**auth, "Last-Event-ID": str(last - 1)}, None)
            assert _ids(after) == [last] and not after.startswith("event:")
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_trimmed_events_are_410_for_a_resume_and_a_fresh_stream_still_works(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "needs.py", NEEDS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            run_id = (
                await http.post(
                    f"{base}/v1/workflows/needs/runs",
                    headers=auth,
                    json={"input": {"ticket": "T"}, "user": "u1"},
                )
            ).json()["id"]
            events = f"{base}/v1/runs/{run_id}/events?user=u1"
            full = await _read_until(http, events + "&starting_after=0", auth, None)
            all_ids = _ids(full)
            assert len(all_ids) >= 3

            workflows = app.state.workflows
            assert workflows is not None
            # a run that has not ended for long enough is not trimmed
            assert (
                await workflows.events.trim((datetime.now(UTC) - timedelta(days=1)).isoformat())
                == 0
            )
            # the daemon trims by days: 0 keeps everything
            assert await workflows.trim_events() == 0
            gone = await workflows.events.trim((datetime.now(UTC) + timedelta(days=1)).isoformat())
            assert gone == len(all_ids) - 1
            assert await workflows.events.trim("9999-01-01T00:00:00+00:00") == 0  # again: nothing

            expired = await http.get(events + "&starting_after=0", headers=auth)
            assert expired.status_code == 410 and expired.json()["code"] == "events_expired"
            kept = all_ids[-1]
            assert expired.json()["first_seq"] == kept
            assert "without Last-Event-ID" in expired.json()["detail"]

            # the recovery: no position gives the state and what is kept
            fresh = await _read_until(http, events, auth, None)
            assert fresh.startswith('event: run.status\ndata: {"status":"completed"}\n\n')
            assert _ids(fresh) == [kept]
            # and the position right before what is kept is not a gap
            edge = await _read_until(http, events, {**auth, "Last-Event-ID": str(kept - 1)}, None)
            assert _ids(edge) == [kept]
            assert json.loads(fresh.split("data: ")[-1].split("\n")[0]) == {"status": "completed"}
    finally:
        await owner.close()
        await stop_daemon(app, task)
