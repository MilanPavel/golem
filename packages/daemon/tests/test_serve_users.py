"""Step 21.14: delete a user, export a user, and the sweep of ``keep_days``.

The delete test fills a user under two keys, and two other users, with a row in every table
that can hold a user's data, deletes one, and then reads every table of ``golem.db`` and the
outputs to prove nothing of that user is left and everything else is whole.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from test_modes import serve_home
from test_principal import HELLO, _app_client  # pyright: ignore[reportPrivateUsage]
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon
from test_workflows_server import SLOW, TWO_STEPS
from test_workflows_server import _until as _until  # pyright: ignore[reportPrivateUsage]
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

from golem.logging import ServeFormatter
from golem.memory.records import MemoryRecord
from golem.modes import APP_METHODS
from golem.serve_users import COUNT_NAMES, SHARED_TABLES, USER_TABLES
from golem.server.app import DaemonApp
from golem.server.dispatcher import INVALID_PARAMS
from golem.store.migrations import MIGRATIONS

NOW = datetime.now(UTC).isoformat()
DAY = NOW[:10]


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _tables() -> set[str]:
    schema = sqlite3.connect(":memory:")
    for step in MIGRATIONS:
        for statement in step:
            schema.execute(statement)
    names = {str(r[0]) for r in schema.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    schema.close()
    return names


def test_every_table_of_the_state_database_is_decided() -> None:
    """A new table must be put in the user tables (and deleted from) or the shared ones."""
    assert _tables() == USER_TABLES | SHARED_TABLES
    assert USER_TABLES.isdisjoint(SHARED_TABLES)


def test_the_user_methods_are_app_methods() -> None:
    assert {"serve.user.delete", "serve.user.export"} <= APP_METHODS


# The state database, read as a whole.


def _connect(app: DaemonApp) -> sqlite3.Connection:
    con = sqlite3.connect(app.paths.database_file, timeout=20)
    con.row_factory = sqlite3.Row
    return con


def _dump(con: sqlite3.Connection) -> dict[str, set[str]]:
    """Every row of every table, each as one JSON text."""
    out: dict[str, set[str]] = {}
    names = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    for name in names:
        out[name] = {
            json.dumps(list(row), default=str) for row in con.execute(f'SELECT * FROM "{name}"')
        }
    return out


def _seed(con: sqlite3.Connection, key: str, user: str, home: Path, tag: str) -> dict[str, Any]:
    """One row of everything a user can have, all carrying ``SECRET-<tag>``."""
    secret = f"SECRET-{tag}"
    chat, helper = f"s_{tag}_chat", f"s_{tag}_helper"
    chat_run = f"r_{tag}"
    shared_prompt = "shared-prompt-sha"
    own_prompt, own_file = f"prompt-{tag}", f"file-{tag}"
    for session, principal, origin, extra in (
        (chat, user, f"app:{key}", ""),
        (helper, "", "helper", f"{chat}"),
    ):
        con.execute(
            "INSERT INTO sessions (session_id, model_profile, title, created_at, updated_at,"
            " origin, principal, parent_session_id, root_session_id) VALUES (?,?,?,?,?,?,?,?,?)",
            (session, "p", secret, NOW, NOW, origin, principal, extra or None, extra or None),
        )
        con.execute(
            "INSERT INTO events (session_id, seq, ts, type, run_id, message_id, data)"
            " VALUES (?,?,?,?,?,?,?)",
            (
                session,
                1,
                NOW,
                "message.completed",
                chat_run,
                f"m_{session}",
                json.dumps({"role": "user", "text": secret, "message_id": f"m_{session}"}),
            ),
        )
        con.execute(
            "INSERT INTO events (session_id, seq, ts, type, run_id, message_id, data)"
            " VALUES (?,?,?,?,?,?,?)",
            (
                session,
                2,
                NOW,
                "model.call.started",
                chat_run,
                None,
                json.dumps({"system_prompt_sha": shared_prompt, "tools_sha": own_prompt}),
            ),
        )
        con.execute(
            "INSERT INTO artifacts (artifact_id, session_id, kind, size, created_at, data)"
            " VALUES (?,?,?,?,?,?)",
            (f"a_{session}", session, "table", 1, NOW, secret),
        )
        con.execute(
            "INSERT INTO files (file_id, sha256, name, mime, size, created_at)"
            " VALUES (?,?,?,?,?,?)",
            (f"f_{session}", "0" * 64, "pic.png", "image/png", 1, NOW),
        )
        con.execute(
            "INSERT INTO file_sessions (file_id, session_id) VALUES (?,?)",
            (f"f_{session}", session),
        )
        con.execute(
            "INSERT INTO readings (file_id, kind, model, text, tokens, created_at)"
            " VALUES (?,?,?,?,?,?)",
            (f"f_{session}", "description", "ollama/vl", secret, 3, NOW),
        )
        con.execute(
            "INSERT INTO file_changes (change_id, session_id, seq, path, before_sha, after_sha,"
            " added, removed, source, ts) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (f"c_{session}", session, 1, f"/x/{secret}", None, own_file, 1, 0, "tool", NOW),
        )
        con.execute(
            "INSERT INTO model_calls (call_id, session_id, run_id, started_at, day, input, output,"
            " cost_usd) VALUES (?,?,?,?,?,?,?,?)",
            (f"call_{tag}_{origin[:3]}", session, chat_run, NOW, DAY, 10, 5, 0.25),
        )
    con.execute(
        "INSERT INTO runs (run_id, session_id, status, started_at) VALUES (?,?,?,?)",
        (chat_run, chat, "done", NOW),
    )
    con.execute(
        "INSERT INTO model_outcomes (run_id, provider, model, outcome, at) VALUES (?,?,?,?,?)",
        (chat_run, "prov", "mod", "ok", NOW),
    )
    for sha, text in ((own_prompt, secret), (own_file, secret)):
        con.execute(
            "INSERT OR IGNORE INTO blobs (sha256, kind, size, created_at, text) VALUES (?,?,?,?,?)",
            (sha, "x", len(text), NOW, text),
        )
    con.execute(
        "INSERT OR IGNORE INTO blobs (sha256, kind, size, created_at, text) VALUES (?,?,?,?,?)",
        (shared_prompt, "prompt", 1, NOW, "the same for all"),
    )
    con.commit()
    return {"secret": secret, "chat": chat, "helper": helper, "chat_run": chat_run}


def _seed_runs(
    con: sqlite3.Connection, key: str, user: str, home: Path, tag: str, outside: Path
) -> dict[str, Any]:
    """Rows around the runs of the user that a plain run does not make."""
    secret = f"SECRET-{tag}"
    runs = [
        str(r[0])
        for r in con.execute(
            "SELECT workflow_run_id FROM workflow_runs WHERE principal = ? AND app_key_id = ?",
            (user, key),
        )
    ]
    made = home / "outputs" / f"{tag}.txt"
    made.parent.mkdir(parents=True, exist_ok=True)
    made.write_text(secret, encoding="utf-8")
    kept = outside / f"{tag}-outside.txt"
    kept.write_text(secret, encoding="utf-8")
    run = runs[0]
    for position, path in enumerate((made, kept), start=90):
        con.execute(
            "INSERT INTO workflow_outputs (workflow_run_id, position, title, value_json, summary)"
            " VALUES (?,?,?,?,?)",
            (run, position, secret, json.dumps(str(path)), secret),
        )
    con.execute(
        "INSERT INTO workflow_reviews (workflow_run_id, step_key, pending_json, answer_json,"
        " created_at) VALUES (?,?,?,?,?)",
        (run, "review", json.dumps({"ask": secret, "draft": secret}), None, NOW),
    )
    con.execute(
        "INSERT INTO idempotency_keys (app_key_id, key, digest, workflow_run_id, created_at)"
        " VALUES (?,?,?,?,?)",
        (key, f"idem-{tag}", "d", run, NOW),
    )
    con.execute(
        "INSERT INTO webhook_deliveries (delivery_id, app_key_id, workflow_run_id, type, body,"
        " created_at, state) VALUES (?,?,?,?,?,?,?)",
        (
            f"msg_{tag}",
            key,
            run,
            "run.completed",
            json.dumps({"user": user, "s": secret}),
            NOW,
            "delivered",
        ),
    )
    con.execute(
        "INSERT INTO model_calls (call_id, run_id, started_at, day, input, output, cost_usd)"
        " VALUES (?,?,?,?,?,?,?)",
        (f"call_run_{tag}", run, NOW, DAY, 1, 1, 0.5),
    )
    con.execute(
        "INSERT INTO routine_runs (routine_run_id, routine, scope, trigger, status,"
        " workflow_run_id) VALUES (?,?,?,?,?,?)",
        (f"rr_{tag}", "r", "s", "t", "done", run),
    )
    con.commit()
    return {"runs": runs, "made": made, "kept": kept, "secret": secret}


async def _start(peer: RpcClient, user: str, workflow: str = "adder") -> str:
    started = rpc_result(
        await peer.call("workflow.start", {"name": workflow, "principal": user, "inputs": {}})
    )
    return str(started["workflow_run_id"])


async def _status(peer: RpcClient, run_id: str, user: str) -> str:
    got = rpc_result(
        await peer.call("workflow.status", {"workflow_run_id": run_id, "principal": user})
    )
    return str(cast(dict[str, object], got["run"])["status"])


async def _done(peer: RpcClient, run_id: str, user: str, status: str = "done") -> None:
    for _ in range(200):
        if await _status(peer, run_id, user) == status:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"run {run_id} never became {status}")


def _holds(row: str, markers: list[str]) -> bool:
    return any(marker in row for marker in markers)


class _Lines(logging.Handler):
    """What the audit logger says, as the JSON line of a serve container's log."""

    def __init__(self) -> None:
        super().__init__(logging.INFO)
        self.lines: list[dict[str, Any]] = []
        self.setFormatter(ServeFormatter())

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(json.loads(self.format(record)))


async def test_delete_removes_one_user_from_every_table_and_nothing_else(
    short_home: Path, tmp_path: Path
) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    _write(short_home / "workflows", "slow.py", SLOW)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        first = await _app_client(app, owner, "first")
        second = await _app_client(app, owner, "second")
        keys = {
            str(k["name"]): str(k["id"])
            for k in cast(
                list[dict[str, object]], rpc_result(await owner.call("serve.key.list", {}))["keys"]
            )
        }
        a, b = keys["first"], keys["second"]
        # gone is a user of the app under both keys and goes whole; keep and other stay whole.
        people = [
            (first, a, "gone"),
            (first, a, "keep"),
            (second, b, "gone"),
            (second, b, "other"),
        ]
        for peer, _key, user in people:
            for _ in range(2):
                await _done(peer, await _start(peer, user), user)
        # and a run of the user that is still going when the delete comes
        busy = await _start(first, "gone", "slow")
        await _done(first, busy, "gone", "running")
        # the owner's own run, even if it names the same user, is not an app user's
        yours = rpc_result(
            await owner.call("workflow.start", {"name": "adder", "principal": "gone", "inputs": {}})
        )
        await _until(owner, str(yours["workflow_run_id"]), "done")

        con = _connect(app)
        seeded: dict[tuple[str, str], dict[str, Any]] = {}
        for _peer, key, user in people:
            tag = f"{'a' if key == a else 'b'}_{user}"
            seeded[(key, user)] = {
                **_seed(con, key, user, short_home, tag),
                **_seed_runs(con, key, user, short_home, tag, outside),
            }
        memory = app.state.memory
        assert memory is not None
        for (key, user), found in seeded.items():
            await memory.store.add(
                MemoryRecord(
                    id=f"m_{key}_{user}",
                    scope="history",
                    title=found["secret"],
                    text=found["secret"],
                    author="lead",
                    state="kept",
                    created_at=NOW,
                    updated_at=NOW,
                    session_id=found["chat"],
                )
            )
        before = _dump(con)
        # every table of the state database was filled for the user, but the shared ones
        for table in USER_TABLES:
            mine = seeded[(a, "gone")]
            own = [mine["secret"], mine["chat"], mine["chat_run"], *mine["runs"]]
            assert any(_holds(row, own) for row in before[table]), (
                f"the test put nothing of the user in {table}"
            )

        target = seeded[(a, "gone")]
        second_target = seeded[(b, "gone")]
        assert str(yours["workflow_run_id"]) not in target["runs"] + second_target["runs"]
        ids: list[str] = [busy]
        for found in (target, second_target):
            ids += [*found["runs"], found["chat"], found["helper"], found["chat_run"]]
        markers = [*ids, target["secret"], second_target["secret"]]

        audit_log = logging.getLogger("golem.serve.audit")
        lines = _Lines()
        audit_log.addHandler(lines)
        gone = rpc_result(await first.call("serve.user.delete", {"principal": "gone"}))
        assert gone["user"] == "gone"
        counts = cast(dict[str, int], gone["counts"])
        assert set(counts) == set(COUNT_NAMES)
        assert counts["runs"] == 5 and counts["sessions"] == 4 and counts["files"] == 2
        assert counts["memories"] == 2 and counts["idempotency_keys"] == 2
        assert counts["reviews"] == 2 and counts["webhook_deliveries"] == 2
        assert counts["run_events"] > 0 and counts["session_events"] >= 4

        # the audit line has the key, the user and the counts, never the content
        audit_log.removeHandler(lines)
        assert len(lines.lines) == 1
        line = lines.lines[0]
        assert {k: line[k] for k in ("event", "key", "user")} == {
            "event": "user.delete",
            "key": a,
            "user": "gone",
        }
        assert {name: line[name] for name in COUNT_NAMES} == counts
        assert target["secret"] not in json.dumps(line)

        after = _dump(con)
        # 1. nothing of the user is left in any table of the state database
        for table, rows in after.items():
            for row in rows:
                assert not _holds(row, markers), f"{table} still holds {row}"
        # 2. everything else is whole: each table lost exactly the rows that held the user
        loose = {"model_calls", "model_outcomes"}
        for table, rows in before.items():
            if table in loose:
                continue
            kept = {row for row in rows if not _holds(row, markers)}
            assert after[table] == kept, f"{table} changed more than the user's rows"
        # model calls stay as numbers: same count, same cost, no session, no run, the key kept
        assert len(after["model_calls"]) == len(before["model_calls"])
        calls = con.execute(
            "SELECT session_id, run_id, app_key_id, cost_usd FROM model_calls"
            " WHERE call_id IN (?, ?, ?)",
            ("call_a_gone_app", "call_a_gone_hel", "call_run_a_gone"),
        ).fetchall()
        assert len(calls) == 3
        assert all(c[0] is None and c[1] is None and c[2] == a for c in calls)
        assert sum(c[3] for c in calls) == 1.0
        # the same user's calls under the second key stay with the second key, whoever deleted
        calls = con.execute(
            "SELECT session_id, run_id, app_key_id, cost_usd FROM model_calls"
            " WHERE call_id IN (?, ?, ?)",
            ("call_b_gone_app", "call_b_gone_hel", "call_run_b_gone"),
        ).fetchall()
        assert len(calls) == 3
        assert all(c[0] is None and c[1] is None and c[2] == b for c in calls)
        assert con.execute("SELECT COUNT(*) FROM model_outcomes").fetchone()[0] == 4
        # blobs: the user's own are gone, the one two sessions share stays
        names = {r[0] for r in con.execute("SELECT sha256 FROM blobs")}
        assert "shared-prompt-sha" in names and "prompt-a_gone" not in names
        # 3. outputs: the file under the state folder went; one outside it, and the others', stay
        for found in (target, second_target):
            assert not found["made"].exists()
            assert found["kept"].exists()
        for key_user, found in seeded.items():
            if key_user not in ((a, "gone"), (b, "gone")):
                assert found["made"].exists() and found["kept"].exists()
        # 4. memories of the user's sessions went, the others stay
        assert await memory.store.get(f"m_{a}_gone") is None
        assert await memory.store.get(f"m_{a}_keep") is not None
        assert await memory.store.get(f"m_{b}_gone") is None
        assert await memory.store.get(f"m_{b}_other") is not None
        # 5. each key still counts what it spent today, deleted user or not
        for peer in (first, second):
            usage = rpc_result(await peer.call("serve.usage", {}))
            assert cast(float, usage["cost_usd"]) == pytest.approx(2.0)

        # a second call answers the same, with nothing to delete
        again = rpc_result(await first.call("serve.user.delete", {"principal": "gone"}))
        assert again["user"] == "gone"
        assert set(cast(dict[str, int], again["counts"]).values()) == {0}
        assert _dump(con) == after
        # the owner's run is whole
        assert (
            con.execute(
                "SELECT COUNT(*) FROM workflow_runs WHERE workflow_run_id = ?",
                (yours["workflow_run_id"],),
            ).fetchone()[0]
            == 1
        )
        con.close()
        await first.close()
        await second.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_export_has_the_runs_events_chats_and_usage_of_one_user(short_home: Path) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        first = await _app_client(app, owner, "first")
        second = await _app_client(app, owner, "second")
        keys = {
            str(k["name"]): str(k["id"])
            for k in cast(
                list[dict[str, object]], rpc_result(await owner.call("serve.key.list", {}))["keys"]
            )
        }
        a, b = keys["first"], keys["second"]
        mine = [await _start(first, "u1") for _ in range(3)]
        await _start(first, "u2")
        await _start(second, "u1")
        for run_id in mine:
            await _done(first, run_id, "u1")
        assert app.state.workflows is not None
        await app.state.workflows.events.flush()
        con = _connect(app)
        _seed(con, a, "u1", short_home, "export")
        _seed(con, b, "u1", short_home, "other")

        async def read(peer: RpcClient, part: str, limit: int) -> list[dict[str, Any]]:
            items: list[dict[str, Any]] = []
            after: str | None = None
            while True:
                got = rpc_result(
                    await peer.call(
                        "serve.user.export",
                        {"principal": "u1", "part": part, "after": after, "limit": limit},
                    )
                )
                items += cast(list[dict[str, Any]], got["items"])
                after = cast("str | None", got["next"])
                if after is None:
                    return items

        runs = await read(first, "runs", 2)  # two pages
        assert len(runs) == 4 and set(mine) < {r["id"] for r in runs}
        for run in runs:
            if run["id"] not in mine:
                continue
            counted = con.execute(
                "SELECT COUNT(*) FROM workflow_events WHERE workflow_run_id = ?", (run["id"],)
            ).fetchone()[0]
            assert len(run["events"]) == counted > 0
            assert [e["seq"] for e in run["events"]] == list(range(1, counted + 1))
            assert run["status"] == "done" and len(run["steps"]) == 2
        chats = await read(first, "chats", 5)
        assert [c["id"] for c in chats] == ["s_export_chat", "s_other_chat"]
        assert chats[0]["messages"] == [{"role": "user", "text": "SECRET-export", "at": NOW}]
        usage = (await read(first, "usage", 1))[0]
        assert usage["calls"] == 4 and usage["cost_usd"] == 1.0
        # a user is the app's, across its keys: the second key exports the same document
        theirs = await read(second, "runs", 10)
        assert len(theirs) == 4 and set(mine) < {r["id"] for r in theirs}
        assert sorted(c["id"] for c in await read(second, "chats", 10)) == [
            "s_export_chat",
            "s_other_chat",
        ]
        # nothing was removed by exporting
        assert con.execute("SELECT COUNT(*) FROM workflow_runs").fetchone()[0] == 5
        bad = await first.call(
            "serve.user.export", {"principal": "u1", "part": "runs", "after": "nonsense"}
        )
        assert error_code(bad) == INVALID_PARAMS
        con.close()
        await first.close()
        await second.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_the_sweep_removes_ended_runs_older_than_keep_days_with_a_moved_clock(
    short_home: Path,
) -> None:
    serve_home(short_home)
    with (short_home / "config.toml").open("a", encoding="utf-8") as f:
        f.write("\n[serve]\nkeep_days = 30\n")
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    _write(short_home / "workflows", "slow.py", SLOW)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "first")
        ended = [await _start(peer, user) for user in ("u1", "u2")]
        for run_id, user in zip(ended, ("u1", "u2"), strict=True):
            await _done(peer, run_id, user)
        going = await _start(peer, "u1", "slow")
        await _done(peer, going, "u1", "running")
        yours = rpc_result(await owner.call("workflow.start", {"name": "adder", "inputs": {}}))
        yours_id = str(yours["workflow_run_id"])
        await _until(owner, yours_id, "done")

        data = app.state.user_data
        assert data is not None
        # 29 days on: nothing is old enough
        data.clock = lambda: datetime.now(UTC) + timedelta(days=29)
        assert set((await data.sweep(30)).values()) == {0}
        # 31 days on: the runs that ended go, the one still going and yours stay
        data.clock = lambda: datetime.now(UTC) + timedelta(days=31)
        gone = await data.sweep(30)
        assert gone["runs"] == 2 and gone["run_events"] > 0
        con = _connect(app)
        left = {str(r[0]) for r in con.execute("SELECT workflow_run_id FROM workflow_runs")}
        assert left == {going, yours_id}
        assert not any(
            r[0] in ended for r in con.execute("SELECT workflow_run_id FROM workflow_events")
        )
        con.close()
        # a sweep with keep_days 0 does nothing
        assert set((await data.sweep(0)).values()) == {0}
        assert await _status(peer, going, "u1") == "running"
        await peer.call("workflow.cancel", {"workflow_run_id": going, "principal": "u1"})
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_data_made_under_a_revoked_key_is_deleted_through_another_key(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        old = await _app_client(app, owner, "old")
        run_id = await _start(old, "u1")
        await _done(old, run_id, "u1")
        rpc_result(await owner.call("serve.key.revoke", {"key": "old"}))
        new = await _app_client(app, owner, "new")
        exported = rpc_result(
            await new.call("serve.user.export", {"principal": "u1", "part": "runs"})
        )
        assert [r["id"] for r in cast(list[dict[str, Any]], exported["items"])] == [run_id]
        counts = cast(
            dict[str, int],
            rpc_result(await new.call("serve.user.delete", {"principal": "u1"}))["counts"],
        )
        assert counts["runs"] == 1
        con = _connect(app)
        assert con.execute("SELECT COUNT(*) FROM workflow_runs").fetchone()[0] == 0
        con.close()
        await old.close()
        await new.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_file_that_another_run_marks_too_is_kept_until_the_last_one_goes(
    short_home: Path,
) -> None:
    serve_home(short_home)
    _write(short_home / "workflows", "adder.py", TWO_STEPS)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "first")
        shared = short_home / "outputs" / "report.txt"
        shared.parent.mkdir(parents=True)
        shared.write_text("for two", encoding="utf-8")
        runs: dict[str, str] = {}
        for user in ("u1", "u2"):
            runs[user] = await _start(peer, user)
            await _done(peer, runs[user], user)
        yours = rpc_result(await owner.call("workflow.start", {"name": "adder", "inputs": {}}))
        await _until(owner, str(yours["workflow_run_id"]), "done")
        con = _connect(app)
        for run_id in (*runs.values(), str(yours["workflow_run_id"])):
            con.execute(
                "INSERT INTO workflow_outputs (workflow_run_id, position, title, value_json)"
                " VALUES (?, 1, 't', ?)",
                (run_id, json.dumps(str(shared))),
            )
        con.commit()
        # u1 and u2 mark it, and so does your own run: deleting one user keeps it
        rpc_result(await peer.call("serve.user.delete", {"principal": "u1"}))
        assert shared.exists()
        gone = rpc_result(await peer.call("serve.user.delete", {"principal": "u2"}))
        assert shared.exists()  # your own run still marks it
        assert cast(dict[str, int], gone["counts"])["files"] == 0
        con.execute(
            "DELETE FROM workflow_outputs WHERE workflow_run_id = ?", (yours["workflow_run_id"],)
        )
        con.commit()
        # two users only: the first delete keeps it, the second removes it
        again: dict[str, str] = {}
        for user in ("u3", "u4"):
            again[user] = await _start(peer, user)
            await _done(peer, again[user], user)
            con.execute(
                "INSERT INTO workflow_outputs (workflow_run_id, position, title, value_json)"
                " VALUES (?, 1, 't', ?)",
                (again[user], json.dumps(str(shared))),
            )
            con.commit()
        rpc_result(await peer.call("serve.user.delete", {"principal": "u3"}))
        assert shared.exists()
        last = rpc_result(await peer.call("serve.user.delete", {"principal": "u4"}))
        assert not shared.exists()
        assert cast(dict[str, int], last["counts"])["files"] == 1
        con.close()
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
