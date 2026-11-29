"""Step 21.9: the event log of a run, following one run, and the keyed start."""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import cast

import pytest
from test_modes import serve_home
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon
from test_workflows_server import SLOW, TWO_STEPS
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

from golem.server.dispatcher import INVALID_PARAMS
from golem.store.database import Database
from golem.store.workflow_runs import (
    IDEMPOTENCY_KEEP,
    IdempotencyConflictError,
    IdempotentReplayError,
    WorkflowRuns,
)
from golem.workflows.run_events import ENDING, ERROR_EVENT, LOGGED

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}

FAILS = """\
from golem.workflow import workflow, Run


async def boom():
    raise ValueError("no luck")


@workflow()
async def fails(run: Run):
    await run.step("boom", boom)
"""


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


async def _app_client(app_paths_socket: Path, owner: RpcClient, name: str) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app_paths_socket)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


def _events(result: dict[str, object]) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], result["events"])


async def _ended(peer: RpcClient, run_id: str, principal: str | None) -> dict[str, object]:
    for _ in range(200):
        params: dict[str, object] = {"workflow_run_id": run_id}
        if principal is not None:
            params["principal"] = principal
        got = rpc_result(await peer.call("workflow.events", params))
        if got["ended"]:
            return got
        await asyncio.sleep(0.05)
    raise AssertionError("the run never ended")


def test_every_logged_name_is_a_daemon_notification() -> None:
    from golem.workflows.service import _NOTIFICATIONS  # pyright: ignore[reportPrivateUsage]

    assert set(_NOTIFICATIONS) >= LOGGED
    assert set(_NOTIFICATIONS) - LOGGED == {"workflow.run.updated", "workflow.step.progress"}
    assert ENDING <= LOGGED


async def test_the_log_has_every_event_in_order_with_numbers_from_one(short_home: Path) -> None:
    serve_home(short_home)
    path = _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")
        started = rpc_result(
            await peer.call(
                "workflow.start",
                {"name": "adder", "principal": "u1", "inputs": {"n": 2}, "metadata": {"a": "b"}},
            )
        )
        run_id = str(started["workflow_run_id"])
        assert started["replayed"] is False
        got = await _ended(peer, run_id, "u1")
        events = _events(got)
        assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
        names = [e["name"] for e in events]
        assert names[0] == "workflow.run.started"
        assert names[-1] == "workflow.run.done"
        assert names.count("workflow.step.started") == 2 == names.count("workflow.step.done")
        assert got["first_seq"] == 1 and got["last_seq"] == len(events)

        # after a number: no gap, no repeat
        cut = len(events) - 2
        rest = rpc_result(
            await peer.call(
                "workflow.events", {"workflow_run_id": run_id, "principal": "u1", "after_seq": cut}
            )
        )
        assert [e["seq"] for e in _events(rest)] == [cut + 1, cut + 2]
        assert rest["ended"] is True

        # paging: a page that stops short is not ended and does not subscribe
        page = rpc_result(
            await peer.call(
                "workflow.events",
                {"workflow_run_id": run_id, "principal": "u1", "limit": 2, "subscribe": True},
            )
        )
        assert len(_events(page)) == 2 and page["more"] is True
        assert page["subscribed"] is False and page["ended"] is False

        # the run as the app reads it
        status = rpc_result(
            await peer.call("workflow.status", {"workflow_run_id": run_id, "principal": "u1"})
        )
        run = cast(dict[str, object], status["run"])
        assert run["metadata"] == {"a": "b"} and run["created_at"] and run["updated_at"]
        assert run["cost_usd"] == 0 and path.exists()
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_failed_run_logs_its_error_before_its_end(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "fails.py", FAILS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")
        started = rpc_result(
            await peer.call("workflow.start", {"name": "fails", "principal": "u1"})
        )
        got = await _ended(peer, str(started["workflow_run_id"]), "u1")
        names = [e["name"] for e in _events(got)]
        assert names[-2:] == [ERROR_EVENT, "workflow.run.failed"]
        error = cast(dict[str, object], _events(got)[-2]["params"])["error"]
        assert "no luck" in str(error)
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_following_a_run_delivers_to_that_connection_only(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "slow.py", SLOW)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        one = await _app_client(app.paths.socket_path, owner, "one")
        two = await _app_client(app.paths.socket_path, owner, "two")
        mine = rpc_result(await one.call("workflow.start", {"name": "slow", "principal": "u1"}))
        run_id = str(mine["workflow_run_id"])
        # another user's run on the same key, and another key's run: neither is followed
        theirs = rpc_result(await one.call("workflow.start", {"name": "adder", "principal": "u2"}))
        other = rpc_result(await two.call("workflow.start", {"name": "adder", "principal": "u1"}))

        # a user that does not own the run cannot follow it, and the answer is the unknown one
        denied = await one.call(
            "workflow.events", {"workflow_run_id": run_id, "principal": "u2", "subscribe": True}
        )
        assert error_code(denied) == INVALID_PARAMS
        assert app.state.workflows is not None
        assert app.state.workflows.events.following() == 0

        followed = rpc_result(
            await one.call(
                "workflow.events", {"workflow_run_id": run_id, "principal": "u1", "subscribe": True}
            )
        )
        assert followed["subscribed"] is True and followed["ended"] is False
        assert app.state.workflows.events.following() == 1
        last = int(cast(int, followed["last_seq"]))
        assert rpc_result(await owner.call("workflow.cancel", {"workflow_run_id": run_id}))
        for _ in range(100):
            await one.take_events()
            if any(
                cast(dict[str, dict[str, object]], n["params"])["event"]["name"]
                == "workflow.run.cancelled"
                for n in one.notices
                if n["method"] == "workflow.run.event"
            ):
                break
            await asyncio.sleep(0.05)
        seqs = [
            cast(int, cast(dict[str, dict[str, object]], n["params"])["event"]["seq"])
            for n in one.notices
            if n["method"] == "workflow.run.event"
        ]
        assert seqs and seqs == list(range(last + 1, last + 1 + len(seqs)))
        # only that run: the notifications name no other run
        assert {
            cast(dict[str, object], n["params"])["workflow_run_id"]
            for n in one.notices
            if n["method"] == "workflow.run.event"
        } == {run_id}
        assert theirs["workflow_run_id"] != run_id
        await _ended(one, str(theirs["workflow_run_id"]), "u2")
        await _ended(two, str(other["workflow_run_id"]), "u1")
        # the end of the run unsubscribed it, and the other key's connection heard nothing
        assert app.state.workflows.events.following() == 0
        await two.take_events()
        assert two.notices == [] and two.events == []
        await one.close()
        await two.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_dropped_connection_stops_following(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "slow.py", SLOW)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")
        started = rpc_result(await peer.call("workflow.start", {"name": "slow", "principal": "u1"}))
        run_id = str(started["workflow_run_id"])
        got = rpc_result(
            await peer.call(
                "workflow.events", {"workflow_run_id": run_id, "principal": "u1", "subscribe": True}
            )
        )
        assert got["subscribed"] is True
        assert app.state.workflows is not None
        assert app.state.workflows.events.following() == 1
        await peer.close()
        for _ in range(100):
            if app.state.workflows.events.following() == 0:
                break
            await asyncio.sleep(0.05)
        assert app.state.workflows.events.following() == 0
        await owner.call("workflow.cancel", {"workflow_run_id": run_id})
        await _ended(owner, run_id, None)
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_start_by_name_checks_the_inputs_and_the_name(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")

        def data(reply: dict[str, object]) -> dict[str, object]:
            return cast(dict[str, object], cast(dict[str, object], reply["error"])["data"])

        missing = await peer.call("workflow.start", {"name": "nope", "principal": "u1"})
        assert error_code(missing) == INVALID_PARAMS
        assert data(missing)["code"] == "workflow_not_found"
        wrong = await peer.call(
            "workflow.start", {"name": "adder", "principal": "u1", "inputs": {"n": "two"}}
        )
        assert data(wrong) == {"code": "input_invalid", "field": "n"}
        unknown = await peer.call(
            "workflow.start", {"name": "adder", "principal": "u1", "inputs": {"zz": 1}}
        )
        assert data(unknown)["field"] == "zz"
        nobody = await peer.call("workflow.start", {"name": "adder"})
        assert error_code(nobody) == INVALID_PARAMS
        rows = sqlite3.connect(app.paths.database_file).execute(
            "SELECT COUNT(*) FROM workflow_runs"
        )
        assert rows.fetchone()[0] == 0
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_key_starts_one_run_even_when_the_retries_race(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")
        params = {
            "name": "adder",
            "principal": "u1",
            "idempotency_key": "k1",
            "request_digest": "d1",
        }
        replies = await asyncio.gather(*(peer.call("workflow.start", params) for _ in range(8)))
        results = [rpc_result(r) for r in replies]
        assert len({r["workflow_run_id"] for r in results}) == 1
        assert sorted(bool(r["replayed"]) for r in results) == [False] + [True] * 7

        again = rpc_result(await peer.call("workflow.start", params))
        assert again["replayed"] is True

        other = await peer.call("workflow.start", {**params, "request_digest": "d2"})
        assert error_code(other) == INVALID_PARAMS
        assert cast(dict[str, dict[str, object]], other["error"])["data"] == {
            "code": "idempotency_conflict"
        }
        # the same key of another app key is another key
        second = await _app_client(app.paths.socket_path, owner, "second")
        mine = rpc_result(await second.call("workflow.start", params))
        assert mine["replayed"] is False
        count = sqlite3.connect(app.paths.database_file).execute(
            "SELECT COUNT(*) FROM workflow_runs"
        )
        assert count.fetchone()[0] == 2
        await peer.close()
        await second.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_key_is_forgotten_after_a_day(database: Database) -> None:
    runs = WorkflowRuns(database)
    then = datetime(2026, 12, 1, tzinfo=UTC)

    async def make(at: datetime, digest: str = "d") -> str:
        return await runs.create_run(
            "w", "n", "/p", at.isoformat(), idempotency=("key_a", "k", digest)
        )

    first = await make(then)
    with pytest.raises(IdempotentReplayError) as same:
        await make(then + IDEMPOTENCY_KEEP - timedelta(minutes=1))
    assert same.value.run_id == first
    with pytest.raises(IdempotencyConflictError):
        await make(then + timedelta(hours=1), "other")
    later = await make(then + IDEMPOTENCY_KEEP + timedelta(minutes=1))
    assert later != first
    # a rolled-back start leaves nothing: the conflict wrote no run
    rows = await database.fetch_all("SELECT COUNT(*) AS n FROM workflow_runs")
    assert rows[0]["n"] == 2


async def test_runs_are_listed_for_one_principal_newest_first(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    _write(short_home / "workflows", "fails.py", FAILS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app.paths.socket_path, owner, "newmonday")
        ids: list[str] = []
        for who, name in (("u1", "adder"), ("u2", "adder"), ("u1", "fails"), ("u1", "adder")):
            made = rpc_result(await peer.call("workflow.start", {"name": name, "principal": who}))
            ids.append(str(made["workflow_run_id"]))
            await _ended(peer, ids[-1], who)

        listed = rpc_result(await peer.call("workflow.runs", {"principal": "u1"}))
        got = [
            cast(dict[str, object], r)["workflow_run_id"]
            for r in cast(list[object], listed["runs"])
        ]
        assert got == [ids[3], ids[2], ids[0]]
        assert listed["next"] is None

        first = rpc_result(await peer.call("workflow.runs", {"principal": "u1", "limit": 2}))
        assert len(cast(list[object], first["runs"])) == 2 and first["next"]
        second = rpc_result(
            await peer.call(
                "workflow.runs", {"principal": "u1", "limit": 2, "after": first["next"]}
            )
        )
        assert [
            cast(dict[str, object], r)["workflow_run_id"]
            for r in cast(list[object], second["runs"])
        ] == [ids[0]]
        assert second["next"] is None

        failed = rpc_result(
            await peer.call("workflow.runs", {"principal": "u1", "where": [{"status": "failed"}]})
        )
        assert [
            cast(dict[str, object], r)["workflow_run_id"]
            for r in cast(list[object], failed["runs"])
        ] == [ids[2]]
        none = rpc_result(await peer.call("workflow.runs", {"principal": "u3"}))
        assert none["runs"] == []

        assert error_code(await peer.call("workflow.runs", {})) == INVALID_PARAMS
        assert (
            error_code(await peer.call("workflow.runs", {"principal": "u1", "after": "zz"}))
            == INVALID_PARAMS
        )
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
