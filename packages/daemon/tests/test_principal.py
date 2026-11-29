"""Step 21.8: a run and a session belong to someone, and the daemon keeps them apart."""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from fakes import ToolCallingChatModel
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from test_modes import serve_home
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon
from test_workflows_server import TWO_STEPS
from test_workflows_server import _until as _until  # pyright: ignore[reportPrivateUsage]
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

from golem.graphs.chat import open_chat
from golem.models.router import ModelRouter
from golem.modes import APP_METHODS
from golem.secrets import MemorySecrets
from golem.server.app import DaemonApp
from golem.server.dispatcher import (
    INVALID_PARAMS,
    SESSION_NOT_FOUND,
    RequestContext,
    RpcCallError,
    principal_of,
)
from golem.sessions.bus import EventBus
from golem.sessions.log import SessionLog
from golem.sessions.manager import SessionManager, SessionNotFoundError
from golem.store.database import Database
from golem.store.events import EventLog
from golem.store.migrations import MIGRATIONS
from golem.store.records import RunRecords, SessionRecords
from golem.store.workflow_runs import WorkflowRuns
from golem.tools.registry import ToolRegistry

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}

# The methods of the app list that name a run, with the extra params each needs.
RUN_METHODS: dict[str, dict[str, object]] = {
    "workflow.status": {},
    "workflow.events": {"subscribe": True},
    "workflow.read_output": {"index": 0},
    "workflow.cancel": {},
    "workflow.resume": {},
    "workflow.review.answer": {"key": "k", "verdict": "approve"},
    "workflow.review.answer_all": {"answers": [{"key": "k", "verdict": "approve"}]},
    "workflow.start": {"from_key": "second"},
}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _params(method: str, run_id: str, principal: str | None) -> dict[str, object]:
    body: dict[str, object] = dict(RUN_METHODS[method])
    body["from_run" if method == "workflow.start" else "workflow_run_id"] = run_id
    if principal is not None:
        body["principal"] = principal
    return body


def _message(reply: dict[str, object]) -> str:
    return str(cast(dict[str, object], reply["error"])["message"])


class _AsPrincipal:
    """Adds a principal to every call, so the shared ``_until`` poller can read an app's run."""

    def __init__(self, peer: RpcClient, principal: str) -> None:
        self._peer = peer
        self._principal = principal

    async def call(self, method: str, params: dict[str, object]) -> dict[str, object]:
        return await self._peer.call(method, {**params, "principal": self._principal})


async def _app_client(app: DaemonApp, owner: RpcClient, name: str) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app.paths.socket_path)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


LIST_METHODS = {"workflow.runs"}
"""The app methods that list a principal's runs instead of naming one."""


def test_every_app_method_that_names_a_run_is_covered() -> None:
    named = {m for m in APP_METHODS if m.startswith("workflow.")} - LIST_METHODS
    assert named == set(RUN_METHODS)


async def test_another_principals_run_is_not_found_for_every_app_method(
    short_home: Path,
) -> None:
    serve_home(short_home)
    path = _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "newmonday")
        started = rpc_result(
            await peer.call(
                "workflow.start", {"id": f"{path}::adder", "principal": "u1", "inputs": {}}
            )
        )
        run_id = str(started["workflow_run_id"])
        await _until(_AsPrincipal(peer, "u1"), run_id, "done")  # type: ignore[arg-type]

        for method in RUN_METHODS:
            other = await peer.call(method, _params(method, run_id, "u2"))
            unknown = await peer.call(method, _params(method, "wr_nonesuch", "u2"))
            assert error_code(other) == INVALID_PARAMS, method
            # the same answer as an id that does not exist, apart from the id itself
            assert _message(other).replace(run_id, "X") == _message(unknown).replace(
                "wr_nonesuch", "X"
            ), method
            missing = await peer.call(method, _params(method, run_id, None))
            assert error_code(missing) == INVALID_PARAMS, method
            assert _message(missing) == "principal is required", method

        # the run is untouched and its own principal still reads it
        own = rpc_result(
            await peer.call("workflow.status", _params("workflow.status", run_id, "u1"))
        )
        assert cast(dict[str, object], own["run"])["status"] == "done"
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_the_owner_sees_everything_or_filters(short_home: Path) -> None:
    serve_home(short_home)
    path = _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        mine = rpc_result(
            await owner.call("workflow.start", {"id": f"{path}::adder", "inputs": {}})
        )
        theirs = rpc_result(
            await owner.call(
                "workflow.start", {"id": f"{path}::adder", "inputs": {}, "principal": "u1"}
            )
        )
        for run in (mine, theirs):
            await _until(owner, str(run["workflow_run_id"]), "done")
            ok = await owner.call("workflow.status", {"workflow_run_id": run["workflow_run_id"]})
            assert "error" not in ok
        filtered = await owner.call(
            "workflow.status", {"workflow_run_id": mine["workflow_run_id"], "principal": "u1"}
        )
        assert error_code(filtered) == INVALID_PARAMS
        rows = sqlite3.connect(app.paths.database_file).execute(
            "SELECT principal FROM workflow_runs"
        )
        assert sorted(r[0] for r in rows) == ["", "u1"]
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_principal_is_checked_for_its_shape(short_home: Path) -> None:
    serve_home(short_home)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        for bad in ("", "x" * 129, "a\nb", "a\x00b"):
            reply = await owner.call(
                "workflow.status", {"workflow_run_id": "wr_x", "principal": bad}
            )
            assert error_code(reply) == INVALID_PARAMS, repr(bad)
            assert _message(reply) == "invalid params"
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_an_app_connection_gets_no_broadcast(short_home: Path) -> None:
    serve_home(short_home)
    path = _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "newmonday")
        started = rpc_result(
            await owner.call("workflow.start", {"id": f"{path}::adder", "inputs": {}})
        )
        await _until(owner, str(started["workflow_run_id"]), "done")
        await owner.take_events()
        await peer.take_events()
        assert any(str(n["method"]).startswith("workflow.") for n in owner.notices)
        assert peer.notices == [] and peer.events == [] and peer.summaries == []
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


class _Conn:
    def __init__(self, app: str | None) -> None:
        self.app = app


def test_the_session_path_asks_an_app_for_its_principal() -> None:
    """``session.create`` is not on the app list yet, but its handler goes through this check."""
    ctx = RequestContext(state=cast(object, None), connection=cast(object, _Conn("key_x")))  # type: ignore[arg-type]
    with pytest.raises(RpcCallError):
        principal_of(ctx, None)
    assert principal_of(ctx, "u1") == "u1"
    owner = RequestContext(state=cast(object, None), connection=cast(object, _Conn(None)))  # type: ignore[arg-type]
    assert principal_of(owner, None) is None


class _Sink:
    def deliver(self, event: object) -> None:
        del event


async def test_a_session_is_found_only_by_its_principal(database: Database, tmp_path: Path) -> None:
    model = ToolCallingChatModel(replies=["ok"])
    async with AsyncSqliteSaver.from_conn_string(str(tmp_path / "checkpoints.db")) as saver:
        await saver.setup()
        runtime = open_chat(ModelRouter(model=model), saver, ToolRegistry([]), None, None)
        records = SessionRecords(database)
        manager = SessionManager(
            runtime,
            SessionLog(EventLog(database), EventBus(), records),
            records,
            RunRecords(database),
        )
        mine = await manager.create(None, cwd=str(tmp_path))
        one = await manager.create(None, cwd=str(tmp_path), principal="u1")
        two = await manager.create(None, cwd=str(tmp_path), principal="u2")

        for who, other in (("u1", two), ("u2", one), ("u1", mine)):
            assert await records.get(other, who) is None
            assert await records.activity(other, who) is None
            with pytest.raises(SessionNotFoundError):
                await manager.ensure_owned(other, who)
            with pytest.raises(SessionNotFoundError):
                await manager.attach(other, 0, _Sink(), who)
        await manager.ensure_owned(one, "u1")
        await manager.attach(one, 0, _Sink(), "u1")
        found = await records.get(one, "u1")
        assert found is not None and found.principal == "u1"
        owned = await records.get(mine)
        assert owned is not None and owned.principal == ""

        async def listed(principal: str | None) -> set[str]:
            return {a.session.session_id for a in await manager.recent(50, None, principal)}

        assert await listed("u1") == {one}
        assert await listed("u2") == {two}
        assert await listed(None) == {mine, one, two}


async def test_the_migration_gives_every_old_row_the_empty_principal(tmp_path: Path) -> None:
    path = tmp_path / "golem.db"
    previous = len(MIGRATIONS) - 1
    with sqlite3.connect(path) as raw:
        for statements in MIGRATIONS[:previous]:
            for statement in statements:
                raw.execute(statement)
        raw.execute(f"PRAGMA user_version = {previous}")
        raw.execute(
            "INSERT INTO sessions (session_id, model_profile, created_at, updated_at)"
            " VALUES ('s_old', 'p', 't', 't')"
        )
        raw.execute(
            "INSERT INTO workflow_runs (workflow_run_id, workflow_id, name, path, status,"
            " trigger, created_at) VALUES ('wr_old', 'w', 'n', '/p', 'done', 'manual', 't')"
        )
    async with Database.open(path) as database:
        assert await database.user_version() == len(MIGRATIONS)
        old = await WorkflowRuns(database).get_run("wr_old")
        assert old is not None and old.principal == ""
        session = await SessionRecords(database).get("s_old")
        assert session is not None and session.principal == ""
        # an old row is "you": an app principal does not see it
        assert await WorkflowRuns(database).get_run("wr_old", "u1") is None
        assert await SessionRecords(database).get("s_old", "u1") is None


async def test_a_chat_completion_makes_a_session_of_its_own_principal(short_home: Path) -> None:
    """``serve.chat.run`` is the one chat method of the app list: it names no session, so the
    session it makes is the principal's, and the other principal's lookups answer not found."""
    serve_home(short_home)
    agents = short_home / "agents"
    agents.mkdir(parents=True, exist_ok=True)
    (agents / "coach.md").write_text(
        "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nCoach.\n",
        encoding="utf-8",
    )
    model = ToolCallingChatModel(replies=["one", "two"])
    app, task = await start_daemon(short_home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app_client(app, owner, "newmonday")
        params = {"model": "coach", "messages": [{"role": "user", "text": "hi"}]}
        made: dict[str, str] = {}
        for who in ("u1", "u2"):
            ran = rpc_result(
                await peer.call("serve.chat.run", {**params, "principal": who}, timeout=10)
            )
            made[who] = str(ran["session_id"])
        missing = await peer.call("serve.chat.run", params)
        assert error_code(missing) == INVALID_PARAMS
        assert _message(missing) == "principal is required"
        for who, other in (("u1", "u2"), ("u2", "u1")):
            seen = rpc_result(await owner.call("session.list", {"limit": 10, "principal": who}))
            listed = [s["session_id"] for s in cast(list[dict[str, str]], seen["sessions"])]
            assert listed == [made[who]]
            blocked = await owner.call(
                "session.attach", {"session_id": made[who], "after_seq": 0, "principal": other}
            )
            assert error_code(blocked) == SESSION_NOT_FOUND
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_usage_is_one_principals_own_and_the_key_sees_only_its_own_key(
    short_home: Path,
) -> None:
    """``serve.usage`` is the one app method that may leave the principal out: then it reads the
    key. With a principal it reads that person's spend only, and never another key's."""
    serve_home(short_home)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        usage = app.state.usage
        assert usage is not None
        async with usage._database.transaction() as tx:  # pyright: ignore[reportPrivateUsage]
            for session_id, who in (("s_1", "u1"), ("s_2", "u2")):
                await tx.execute(
                    "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
                    " principal, origin) VALUES (?, 'm', '2026-12-01', '2026-12-01', ?,"
                    " 'app:other')",
                    (session_id, who),
                )
        for session_id, cost in (("s_1", 1.0), ("s_2", 2.0)):
            await usage.record_role_call(
                session_id=session_id,
                role="titles",
                provider="p",
                model="m",
                tier="budget",
                usage=None,
                cost_usd=cost,
            )
        peer = await _app_client(app, owner, "newmonday")
        for who, spent in (("u1", 1.0), ("u2", 2.0)):
            got = rpc_result(await peer.call("serve.usage", {"principal": who}))
            assert (got["user"], got["cost_usd"]) == (who, spent)
        # those sessions came through another key: this key has spent nothing
        assert rpc_result(await peer.call("serve.usage", {}))["cost_usd"] == 0.0
        assert error_code(await peer.call("serve.usage", {"principal": ""})) == INVALID_PARAMS
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_webhook_deliveries_are_one_keys_own_and_an_owner_has_no_key(
    short_home: Path,
) -> None:
    """``serve.webhook.deliveries`` is the key's: it lists the runs of every user of that key and
    never another key's, and it needs an app connection. No ``principal`` applies to it."""
    serve_home(short_home)
    with (short_home / "config.toml").open("a", encoding="utf-8") as f:
        f.write(
            '\n[serve.webhooks]\nurl = "http://127.0.0.1:9/hook"\nsecret = "secret:webhook/app"\n'
        )
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    secret = "whsec_" + "dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXk="
    app, task = await start_daemon(short_home, secrets=MemorySecrets({"webhook/app": secret}))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        first = await _app_client(app, owner, "newmonday")
        second = await _app_client(app, owner, "other")
        runs: dict[str, list[str]] = {"first": [], "second": []}
        for peer, label, user in (
            (first, "first", "u1"),
            (first, "first", "u2"),
            (second, "second", "u1"),
        ):
            started = rpc_result(
                await peer.call(
                    "workflow.start", {"name": "adder", "principal": user, "inputs": {}}
                )
            )
            runs[label].append(str(started["workflow_run_id"]))
        for peer, label in ((first, "first"), (second, "second")):
            shown: list[dict[str, object]] = []
            for _ in range(100):
                got = rpc_result(await peer.call("serve.webhook.deliveries", {}))
                shown = cast("list[dict[str, object]]", got["deliveries"])
                if len(shown) == len(runs[label]):
                    break
                await asyncio.sleep(0.05)
            assert sorted(str(d["run_id"]) for d in shown) == sorted(runs[label])
            assert all(d["type"] == "run.completed" for d in shown)
        # you, the owner, hold no key: there is nothing of yours to list
        assert error_code(await owner.call("serve.webhook.deliveries", {})) == INVALID_PARAMS
        assert "serve.webhook.deliveries" in APP_METHODS
        await first.close()
        await second.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_user_delete_and_export_are_one_keys_one_principals_own(short_home: Path) -> None:
    """``serve.user.delete`` and ``serve.user.export`` take one user of the app, whatever key made
    their data: any key of the deployment may do either, another user is untouched and unseen,
    and an owner has no key to act for."""
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        first = await _app_client(app, owner, "newmonday")
        second = await _app_client(app, owner, "other")
        started: dict[tuple[str, str], str] = {}
        for label, peer, user in (
            ("first", first, "u1"),
            ("first", first, "u2"),
            ("second", second, "u1"),
        ):
            got = rpc_result(
                await peer.call(
                    "workflow.start", {"name": "adder", "principal": user, "inputs": {}}
                )
            )
            started[(label, user)] = str(got["workflow_run_id"])
            await _until(_AsPrincipal(peer, user), started[(label, user)], "done")  # type: ignore[arg-type]

        async def export_ids(peer: RpcClient, user: str) -> list[str]:
            got = rpc_result(
                await peer.call("serve.user.export", {"principal": user, "part": "runs"})
            )
            return [str(r["id"]) for r in cast(list[dict[str, object]], got["items"])]

        # the export of u1 holds u1's runs under both keys, from either key, and nothing of u2's
        both = sorted([started[("first", "u1")], started[("second", "u1")]])
        assert sorted(await export_ids(first, "u1")) == both
        assert sorted(await export_ids(second, "u1")) == both
        # deleting u1 through the first key removes it under both and leaves u2 whole
        rpc_result(await first.call("serve.user.delete", {"principal": "u1"}))
        for label, peer, user, kept in (
            ("first", first, "u2", True),
            ("second", second, "u1", False),
            ("first", first, "u1", False),
        ):
            reply = await peer.call(
                "workflow.status", {"workflow_run_id": started[(label, user)], "principal": user}
            )
            assert ("error" not in reply) is kept
        # a principal is required, and an owner (no key) may do neither
        for method, extra in (("serve.user.delete", {}), ("serve.user.export", {"part": "runs"})):
            assert error_code(await first.call(method, extra)) == INVALID_PARAMS
            assert (
                error_code(await owner.call(method, {"principal": "u1", **extra})) == INVALID_PARAMS
            )
        assert {"serve.user.delete", "serve.user.export"} <= APP_METHODS
        await first.close()
        await second.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
