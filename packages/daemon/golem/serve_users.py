"""What golem holds about an app user: delete, export, and old data (ADR-064, step 21.14).

One user is one ``principal``, the app's own id for a person, across every key of the app: keys are
interchangeable credentials and get rotated, so data made under a revoked key is still the user's.
Their things are found by two sets: the runs (``workflow_runs`` with that principal and a key) and
the sessions (their chats, whose origin is ``app:<key>``, the headless session of each run, the
sessions of the run's steps, and every helper of those). Every other table is reached from these
two ids.

:data:`USER_TABLES` and :data:`SHARED_TABLES` name every table of ``golem.db``, and a test fails for
a table in neither, so a new table cannot hold a user's data without a decision here. The page
"What golem stores about a user" in ``docs/api/serve.md`` lists the same.

The deletion goes in this order, so a failure leaves something that a second call finishes:
the runs that are not over are cancelled, what lives outside ``golem.db`` goes (sessions are closed,
checkpoints, memories and output files), then one transaction removes the rows. Model calls stay as
numbers: they lose their session and run and keep the key, so a key's spend of the day does not drop
when a user goes.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from base64 import urlsafe_b64decode, urlsafe_b64encode
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from golem.store.database import Database, Transaction
from golem.workflows.service import WorkflowService

log = logging.getLogger("golem.serve.audit")

USER_TABLES: frozenset[str] = frozenset(
    {
        "workflow_runs",
        "workflow_steps",
        "workflow_outputs",
        "workflow_reviews",
        "workflow_events",
        "idempotency_keys",
        "webhook_deliveries",
        "sessions",
        "events",
        "runs",
        "artifacts",
        "file_changes",
        "files",
        "file_sessions",
        "readings",
        "model_calls",
        "model_outcomes",
        "routine_runs",
        "blobs",
    }
)
"""The tables of ``golem.db`` that can hold something of a user. Rows are removed, or for
``model_calls`` and ``model_outcomes`` cut loose from the user."""

SHARED_TABLES: frozenset[str] = frozenset(
    {
        "app_keys",
        "chat_suggestions",
        "claude_sources",
        "device_state",
        "devices",
        "dismissed_suggestions",
        "inbox_posts",
        "library_versions",
        "model_check_seeds",
        "model_picture_checks",
        "model_score_resets",
        "rule_origins",
        "schema_version",
        "session_groups",
        "sqlite_sequence",
    }
)
"""The tables of ``golem.db`` that hold nothing of a user: the app's keys, your own devices and
suggestions, the owner's groups of sessions (a name each; ``sessions.group_id`` goes with its
session row), and versions."""

_CHUNK = 400
SWEEP_EVERY_SECONDS = 24 * 3600
ENDED = ("done", "failed", "cancelled")
LIVE = ("pending", "running", "waiting")

Reader = Database | Transaction

_ROOT = (
    "COALESCE((SELECT h.root_session_id FROM sessions h"
    " WHERE h.session_id = model_calls.session_id), model_calls.session_id)"
)
CUT_CALLS = (
    "UPDATE model_calls SET session_id = NULL, run_id = NULL, app_key_id = COALESCE("
    "(SELECT substr(s.origin, 5) FROM sessions s WHERE s.origin LIKE 'app:%'"
    f" AND s.session_id = {_ROOT}),"
    f" (SELECT r.app_key_id FROM workflow_runs r WHERE r.session_id = {_ROOT}),"
    " (SELECT r.app_key_id FROM workflow_runs r WHERE r.workflow_run_id = model_calls.run_id),"
    " (SELECT substr(s.origin, 5) FROM runs c JOIN sessions s ON s.session_id = c.session_id"
    " WHERE c.run_id = model_calls.run_id AND s.origin LIKE 'app:%'),"
    " app_key_id)"
)
"""Cuts a call loose from its user and writes the key that made it, found through its session (or
that session's lead) or its run. Add a ``WHERE``."""


def _marks(count: int) -> str:
    return ", ".join("?" for _ in range(count))


def _chunks(items: Sequence[str]) -> Iterable[list[str]]:
    for start in range(0, len(items), _CHUNK):
        yield list(items[start : start + _CHUNK])


async def _column(reader: Reader, sql: str, params: tuple[object, ...] = ()) -> list[str]:
    return [str(row[0]) for row in await reader.fetch_all(sql, params) if row[0] is not None]


async def _in(reader: Reader, sql: str, ids: Sequence[str], *more: object) -> list[str]:
    """First column of ``sql`` (which has one ``{}`` for the marks) for each chunk of ``ids``."""
    found: list[str] = []
    for chunk in _chunks(ids):
        found.extend(await _column(reader, sql.format(_marks(len(chunk))), (*chunk, *more)))
    return found


@dataclass(slots=True)
class Scope:
    """The things of one user, or of the old data of the app."""

    runs: list[str] = field(default_factory=list[str])
    chats: list[str] = field(default_factory=list[str])
    """The user's chat sessions (origin ``app:<key>``)."""
    sessions: list[str] = field(default_factory=list[str])
    """Every session: the chats, those of the runs and the helpers of all of them."""

    @property
    def empty(self) -> bool:
        return not self.runs and not self.sessions


async def _closure(reader: Reader, seeds: Iterable[str]) -> list[str]:
    """``seeds`` and every session below them: helpers hang from their lead by root or parent."""
    seen = dict.fromkeys(seeds)
    frontier = list(seen)
    while frontier:
        below: list[str] = []
        for chunk in _chunks(frontier):
            marks = _marks(len(chunk))
            below.extend(
                await _column(
                    reader,
                    "SELECT session_id FROM sessions WHERE root_session_id IN"
                    f" ({marks}) OR parent_session_id IN ({marks})",
                    (*chunk, *chunk),
                )
            )
        frontier = [s for s in dict.fromkeys(below) if s not in seen]
        seen.update(dict.fromkeys(frontier))
    return list(seen)


async def _widen(reader: Reader, scope: Scope) -> Scope:
    """Fill ``scope.sessions`` from its runs and chats."""
    seeds = list(scope.chats)
    seeds += await _in(
        reader,
        "SELECT session_id FROM workflow_runs WHERE session_id IS NOT NULL"
        " AND workflow_run_id IN ({})",
        scope.runs,
    )
    seeds += await _in(
        reader,
        "SELECT child_session_id FROM workflow_steps WHERE child_session_id IS NOT NULL"
        " AND workflow_run_id IN ({})",
        scope.runs,
    )
    scope.sessions = await _closure(reader, seeds)
    return scope


async def scope_of_user(reader: Reader, principal: str) -> Scope:
    """The runs and sessions of ``principal`` under any key. What you started yourself (no key) is
    not in it."""
    scope = Scope(
        runs=await _column(
            reader,
            "SELECT workflow_run_id FROM workflow_runs WHERE principal = ?"
            " AND app_key_id IS NOT NULL ORDER BY created_at, workflow_run_id",
            (principal,),
        ),
        chats=await _column(
            reader,
            "SELECT session_id FROM sessions WHERE principal = ? AND origin LIKE 'app:%'"
            " ORDER BY created_at, session_id",
            (principal,),
        ),
    )
    return await _widen(reader, scope)


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat()


async def scope_older_than(reader: Reader, cutoff: datetime) -> Scope:
    """The runs of any key that ended, and the app chats last used, before ``cutoff``."""
    scope = Scope()
    runs = await reader.fetch_all(
        "SELECT workflow_run_id FROM workflow_runs WHERE app_key_id IS NOT NULL"
        f" AND status IN ({_marks(len(ENDED))}) AND finished_at IS NOT NULL"
        " AND datetime(finished_at) < datetime(?)",
        (*ENDED, _stamp(cutoff)),
    )
    scope.runs = [str(row[0]) for row in runs]
    chats = await reader.fetch_all(
        "SELECT session_id FROM sessions WHERE origin LIKE 'app:%'"
        " AND datetime(updated_at) < datetime(?)",
        (_stamp(cutoff),),
    )
    scope.chats = [str(row[0]) for row in chats]
    return await _widen(reader, scope)


class UserData:
    """Deletes, exports and sweeps the things of app users."""

    def __init__(
        self,
        database: Database,
        workflows: WorkflowService,
        *,
        home: Path,
        keep: Callable[[], Iterable[Path]],
        close_session: Callable[[str], Awaitable[object]] | None = None,
        forget_thread: Callable[[str], Awaitable[object]] | None = None,
        forget_memories: Callable[[Sequence[str]], Awaitable[int]] | None = None,
        forget_files: Callable[[Sequence[str]], Awaitable[int]] | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._database = database
        self._workflows = workflows
        self._home = home
        self._keep = keep
        self._close_session = close_session
        self._forget_thread = forget_thread
        self._forget_memories = forget_memories
        self._forget_files = forget_files
        self.clock: Callable[[], datetime] = clock or (lambda: datetime.now(UTC))
        """The time; a test moves it to see the sweep."""
        self._sweeping: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        """One delete or sweep at a time, so two never fight over the same rows."""

    # Delete

    async def delete_user(self, key: str, principal: str) -> dict[str, int]:
        """Everything of ``principal``, under any key, is gone. ``key`` is the key that made the
        call, for the audit line. Idempotent: counts of 0 when nothing is left. The runs that have
        not ended are cancelled first."""
        async with self._lock:
            await self._cancel_runs(
                await self._column_of_live(principal)
            )  # then look again: a run may have started
            scope = await scope_of_user(self._database, principal)
            counts = await self._erase(scope)
        log.info(
            "user deleted",
            extra={"audit": {"event": "user.delete", "key": key, "user": principal, **counts}},
        )
        return counts

    async def _column_of_live(self, principal: str) -> list[str]:
        return await _column(
            self._database,
            "SELECT workflow_run_id FROM workflow_runs WHERE principal = ?"
            f" AND app_key_id IS NOT NULL AND status IN ({_marks(len(LIVE))})",
            (principal, *LIVE),
        )

    async def _cancel_runs(self, run_ids: Sequence[str]) -> None:
        """Cancel runs that have not ended (a waiting one too), then let their events be written."""
        for run_id in run_ids:
            try:
                await self._workflows.cancel(run_id)
            except Exception:
                log.exception("a run of a deleted user could not be cancelled")
        if run_ids:
            await self._workflows.events.flush()

    async def _erase(self, scope: Scope) -> dict[str, int]:
        counts = _zeros()
        if scope.empty:
            return counts
        # What is outside golem.db first. Each step can be done again, so a failure here leaves the
        # rows in place and a second call finishes the work.
        for session_id in scope.sessions:
            await self._close(session_id)
        files = await self._output_files(scope.runs)
        for session_id in scope.sessions:
            if self._forget_thread is not None:
                try:
                    await self._forget_thread(session_id)
                except Exception:
                    log.exception("a checkpoint of a deleted user was not removed")
        if self._forget_memories is not None and scope.sessions:
            counts["memories"] = await self._forget_memories(scope.sessions)
        if self._forget_files is not None and scope.sessions:
            await self._forget_files(scope.sessions)
        for path in files:
            with contextlib.suppress(OSError):
                path.unlink()
                counts["files"] += 1
        async with self._database.transaction() as tx:
            await self._rows(tx, scope, counts)
        return counts

    async def _close(self, session_id: str) -> None:
        """Stop a session's run, remove its copies and query results (``SessionManager.close``)."""
        if self._close_session is None:
            return
        # A session that is gone or never was is not a failure of the delete.
        with contextlib.suppress(Exception):
            await self._close_session(session_id)

    async def _output_files(self, run_ids: Sequence[str]) -> list[Path]:
        """The files the runs marked as outputs (``run.output``) that golem may delete: a file
        under the state folder, and not a definition, a database or a log."""
        found: list[Path] = []
        mine = set(run_ids)
        for value in await _in(
            self._database,
            "SELECT value_json FROM workflow_outputs WHERE workflow_run_id IN ({})",
            run_ids,
        ):
            try:
                marked = json.loads(value)
            except ValueError:
                continue
            path = self._deletable(marked)
            if path is not None and path not in found and not await self._shared(path, mine):
                found.append(path)
        return found

    async def _shared(self, path: Path, mine: set[str]) -> bool:
        """Whether a run outside ``mine`` (another user's, or yours) marks ``path`` as an output
        too. Such a file is kept."""
        rows = await self._database.fetch_all(
            "SELECT workflow_run_id, value_json FROM workflow_outputs WHERE value_json LIKE ?",
            (f"%{path.name}%",),
        )
        for row in rows:
            if str(row[0]) in mine:
                continue
            try:
                other = self._resolved(json.loads(row[1]))
            except ValueError:
                continue
            if other == path:
                return True
        return False

    @staticmethod
    def _resolved(marked: object) -> Path | None:
        if not isinstance(marked, str) or not Path(marked).is_absolute():
            return None
        try:
            return Path(marked).resolve()
        except (OSError, RuntimeError):
            return None

    def _deletable(self, marked: object) -> Path | None:
        target = self._resolved(marked)
        if target is None:
            return None
        try:
            home = self._home.resolve()
            protected = [p.resolve() for p in self._keep()]
        except (OSError, RuntimeError):
            return None
        if not target.is_relative_to(home) or not target.is_file():
            return None
        if any(target == p or target.is_relative_to(p) for p in protected):
            return None
        return target

    async def _rows(self, tx: Transaction, scope: Scope, counts: dict[str, int]) -> None:
        runs, sessions = scope.runs, scope.sessions
        chat_runs = await _in(tx, "SELECT run_id FROM runs WHERE session_id IN ({})", sessions)

        async def remove(
            table: str, column: str, ids: Sequence[str], name: str | None = None
        ) -> None:
            for chunk in _chunks(ids):
                gone = await tx.execute(
                    f"DELETE FROM {table} WHERE {column} IN ({_marks(len(chunk))})", tuple(chunk)
                )
                if name is not None:
                    counts[name] += max(gone, 0)

        # Blobs the sessions point at: asked before their rows go, removed after if nothing else
        # points at them.
        candidates = set(
            await _in(
                tx,
                "SELECT before_sha FROM file_changes WHERE before_sha IS NOT NULL"
                " AND session_id IN ({})",
                sessions,
            )
            + await _in(
                tx,
                "SELECT after_sha FROM file_changes WHERE after_sha IS NOT NULL"
                " AND session_id IN ({})",
                sessions,
            )
            + await _in(
                tx,
                "SELECT json_extract(data, '$.system_prompt_sha') FROM events"
                " WHERE type = 'model.call.started' AND session_id IN ({})",
                sessions,
            )
            + await _in(
                tx,
                "SELECT json_extract(data, '$.tools_sha') FROM events"
                " WHERE type = 'model.call.started' AND session_id IN ({})",
                sessions,
            )
        )
        # Model calls stay as numbers: no session, no run, and the key that made each call.
        for column, ids in (("run_id", runs), ("session_id", sessions), ("run_id", chat_runs)):
            for chunk in _chunks(ids):
                await tx.execute(
                    f"{CUT_CALLS} WHERE {column} IN ({_marks(len(chunk))})", tuple(chunk)
                )
        for chunk in _chunks(chat_runs):
            await tx.execute(
                f"UPDATE model_outcomes SET run_id = NULL WHERE run_id IN ({_marks(len(chunk))})",
                tuple(chunk),
            )
        await remove("webhook_deliveries", "workflow_run_id", runs, "webhook_deliveries")
        await remove("idempotency_keys", "workflow_run_id", runs, "idempotency_keys")
        await remove("workflow_events", "workflow_run_id", runs, "run_events")
        await remove("workflow_reviews", "workflow_run_id", runs, "reviews")
        await remove("workflow_outputs", "workflow_run_id", runs)
        await remove("workflow_steps", "workflow_run_id", runs)
        await remove("routine_runs", "workflow_run_id", runs)
        await remove("routine_runs", "session_id", sessions)
        await remove("workflow_runs", "workflow_run_id", runs, "runs")
        await remove("artifacts", "session_id", sessions)
        await remove("file_changes", "session_id", sessions)
        held = await _in(tx, "SELECT file_id FROM file_sessions WHERE session_id IN ({})", sessions)
        await remove("file_sessions", "session_id", sessions)
        for chunk in _chunks(held):
            await tx.execute(
                f"DELETE FROM files WHERE file_id IN ({_marks(len(chunk))}) AND NOT EXISTS"
                " (SELECT 1 FROM file_sessions s WHERE s.file_id = files.file_id)",
                tuple(chunk),
            )
            await tx.execute(
                f"DELETE FROM readings WHERE file_id IN ({_marks(len(chunk))}) AND NOT EXISTS"
                " (SELECT 1 FROM files f WHERE f.file_id = readings.file_id)",
                tuple(chunk),
            )
        await remove("events", "session_id", sessions, "session_events")
        await remove("runs", "session_id", sessions)
        await remove("sessions", "session_id", sessions, "sessions")
        for chunk in _chunks(sorted(candidates)):
            marks = _marks(len(chunk))
            await tx.execute(
                f"DELETE FROM blobs WHERE sha256 IN ({marks})"
                " AND sha256 NOT IN (SELECT before_sha FROM file_changes"
                " WHERE before_sha IS NOT NULL)"
                " AND sha256 NOT IN (SELECT after_sha FROM file_changes"
                " WHERE after_sha IS NOT NULL)"
                " AND sha256 NOT IN (SELECT json_extract(data, '$.system_prompt_sha') FROM events"
                " WHERE type = 'model.call.started'"
                " AND json_extract(data, '$.system_prompt_sha') IS NOT NULL)"
                " AND sha256 NOT IN (SELECT json_extract(data, '$.tools_sha') FROM events"
                " WHERE type = 'model.call.started'"
                " AND json_extract(data, '$.tools_sha') IS NOT NULL)",
                tuple(chunk),
            )

    # The sweep of keep_days

    def start(self, keep_days: int) -> None:
        """Sweep once now and then every day. ``keep_days`` 0 does nothing."""
        if keep_days > 0 and self._sweeping is None:
            self._sweeping = asyncio.get_running_loop().create_task(
                self._sweep_loop(keep_days), name="golem-serve-sweep"
            )

    async def aclose(self) -> None:
        task, self._sweeping = self._sweeping, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _sweep_loop(self, keep_days: int) -> None:
        while True:
            try:
                await self.sweep(keep_days)
            except Exception:
                log.exception("the sweep of old runs failed")
            await asyncio.sleep(SWEEP_EVERY_SECONDS)

    async def sweep(self, keep_days: int) -> dict[str, int]:
        """Remove the runs that ended more than ``keep_days`` ago, with what belongs to them, and
        the app chats last used before then. Returns the total of what went."""
        total = _zeros()
        if keep_days <= 0:
            return total
        async with self._lock:
            cutoff = self.clock() - timedelta(days=keep_days)
            counts = await self._erase(await scope_older_than(self._database, cutoff))
            for name, number in counts.items():
                total[name] += number
            if any(counts.values()):
                log.info("old data removed", extra={"audit": {"event": "sweep", **counts}})
        return total

    # Export

    def audit_export(self, key: str, principal: str, counts: dict[str, int]) -> None:
        log.info(
            "user exported",
            extra={"audit": {"event": "user.export", "key": key, "user": principal, **counts}},
        )

    async def counts_of(self, principal: str) -> dict[str, int]:
        """How many runs, run events and chats a user has: what an export of them holds."""
        scope = await scope_of_user(self._database, principal)
        events = 0
        for chunk in _chunks(scope.runs):
            row = await self._database.fetch_one(
                "SELECT COUNT(*) FROM workflow_events"
                f" WHERE workflow_run_id IN ({_marks(len(chunk))})",
                tuple(chunk),
            )
            events += 0 if row is None else int(row[0])
        return {"runs": len(scope.runs), "run_events": events, "chats": len(scope.chats)}

    async def export_runs(
        self, principal: str, after: str | None, limit: int
    ) -> tuple[list[dict[str, Any]], str | None]:
        """One page of the user's runs, oldest first, each with what belongs to it."""
        where, params = "principal = ? AND app_key_id IS NOT NULL", [principal]
        if after is not None:
            created, run_id = _from_cursor(after)
            where += " AND (created_at, workflow_run_id) > (?, ?)"
            params += [created, run_id]
        rows = await self._database.fetch_all(
            "SELECT workflow_run_id, name, status, created_at, started_at, finished_at, error,"
            " inputs_json, result_json, metadata_json, model, trigger FROM workflow_runs"
            f" WHERE {where} ORDER BY created_at, workflow_run_id LIMIT ?",
            (*params, limit + 1),
        )
        items = [await self._run_item(row) for row in rows[:limit]]
        more = len(rows) > limit
        last = rows[limit - 1] if more else None
        return items, None if last is None else _cursor(
            str(last["created_at"]), str(last["workflow_run_id"])
        )

    async def _run_item(self, row: Any) -> dict[str, Any]:
        run_id = str(row["workflow_run_id"])
        db = self._database
        steps = await db.fetch_all(
            "SELECT step_key, kind, title, status, attempts, result_json, error, cost_usd,"
            " started_at, finished_at FROM workflow_steps WHERE workflow_run_id = ? ORDER BY seq",
            (run_id,),
        )
        outputs = await db.fetch_all(
            "SELECT position, title, value_json, summary FROM workflow_outputs"
            " WHERE workflow_run_id = ? ORDER BY position",
            (run_id,),
        )
        reviews = await db.fetch_all(
            "SELECT step_key, pending_json, answer_json, created_at, answered_at"
            " FROM workflow_reviews WHERE workflow_run_id = ? ORDER BY created_at",
            (run_id,),
        )
        events = await db.fetch_all(
            "SELECT seq, name, params_json, created_at FROM workflow_events"
            " WHERE workflow_run_id = ? ORDER BY seq",
            (run_id,),
        )
        hooks = await db.fetch_all(
            "SELECT delivery_id, type, body, created_at, state, attempts, last_status, last_error"
            " FROM webhook_deliveries WHERE workflow_run_id = ? ORDER BY created_at, rowid",
            (run_id,),
        )
        return {
            "id": run_id,
            "workflow": row["name"],
            "status": row["status"],
            "trigger": row["trigger"],
            "model": row["model"],
            "created_at": row["created_at"],
            "started_at": row["started_at"],
            "finished_at": row["finished_at"],
            "error": row["error"],
            "input": _load(row["inputs_json"]),
            "result": _load(row["result_json"]),
            "metadata": _load(row["metadata_json"]),
            "steps": [
                {
                    "key": s["step_key"],
                    "kind": s["kind"],
                    "title": s["title"],
                    "status": s["status"],
                    "attempts": s["attempts"],
                    "result": _load(s["result_json"]),
                    "error": s["error"],
                    "cost_usd": s["cost_usd"],
                    "started_at": s["started_at"],
                    "finished_at": s["finished_at"],
                }
                for s in steps
            ],
            "outputs": [
                {
                    "position": o["position"],
                    "title": o["title"],
                    "value": _load(o["value_json"]),
                    "summary": o["summary"],
                }
                for o in outputs
            ],
            "reviews": [
                {
                    "key": r["step_key"],
                    "pending": _load(r["pending_json"]),
                    "answer": _load(r["answer_json"]),
                    "created_at": r["created_at"],
                    "answered_at": r["answered_at"],
                }
                for r in reviews
            ],
            "events": [
                {
                    "seq": e["seq"],
                    "name": e["name"],
                    "at": e["created_at"],
                    "params": _load(e["params_json"]),
                }
                for e in events
            ],
            "webhook_deliveries": [
                {
                    "id": h["delivery_id"],
                    "type": h["type"],
                    "body": _load(h["body"]),
                    "created_at": h["created_at"],
                    "state": h["state"],
                    "attempts": h["attempts"],
                    "last_status": h["last_status"],
                    "last_error": h["last_error"],
                }
                for h in hooks
            ],
        }

    async def export_chats(
        self, principal: str, after: str | None, limit: int
    ) -> tuple[list[dict[str, Any]], str | None]:
        """One page of the user's chats, oldest first, each with its messages."""
        where, params = "principal = ? AND origin LIKE 'app:%'", [principal]
        if after is not None:
            created, session_id = _from_cursor(after)
            where += " AND (created_at, session_id) > (?, ?)"
            params += [created, session_id]
        rows = await self._database.fetch_all(
            "SELECT session_id, title, created_at, updated_at, agent FROM sessions"
            f" WHERE {where} ORDER BY created_at, session_id LIMIT ?",
            (*params, limit + 1),
        )
        items: list[dict[str, Any]] = []
        for row in rows[:limit]:
            messages = await self._database.fetch_all(
                "SELECT ts, data FROM events WHERE session_id = ? AND type = 'message.completed'"
                " ORDER BY seq",
                (row["session_id"],),
            )
            items.append(
                {
                    "id": row["session_id"],
                    "title": row["title"],
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                    "messages": [
                        {"role": data.get("role"), "text": data.get("text"), "at": m["ts"]}
                        for m in messages
                        for data in [_object(m["data"])]
                    ],
                }
            )
        more = len(rows) > limit
        last = rows[limit - 1] if more else None
        return items, None if last is None else _cursor(
            str(last["created_at"]), str(last["session_id"])
        )

    async def export_usage(self, principal: str) -> dict[str, Any]:
        """What the user's recorded model calls add up to, by day."""
        scope = await scope_of_user(self._database, principal)
        chat_runs = await _in(
            self._database, "SELECT run_id FROM runs WHERE session_id IN ({})", scope.sessions
        )
        days: dict[str, dict[str, Any]] = {}
        seen: set[str] = set()
        for column, ids in (("session_id", scope.sessions), ("run_id", [*scope.runs, *chat_runs])):
            for chunk in _chunks(ids):
                rows = await self._database.fetch_all(
                    "SELECT call_id, day, model, input, output, cost_usd FROM model_calls"
                    f" WHERE {column} IN ({_marks(len(chunk))})",
                    tuple(chunk),
                )
                for call in rows:
                    if str(call["call_id"]) in seen:
                        continue
                    seen.add(str(call["call_id"]))
                    day = days.setdefault(
                        str(call["day"]),
                        {
                            "day": str(call["day"]),
                            "calls": 0,
                            "input_tokens": 0,
                            "output_tokens": 0,
                            "cost_usd": 0.0,
                        },
                    )
                    day["calls"] += 1
                    day["input_tokens"] += int(call["input"] or 0)
                    day["output_tokens"] += int(call["output"] or 0)
                    day["cost_usd"] += float(call["cost_usd"] or 0)
        by_day = [days[d] for d in sorted(days)]
        return {
            "calls": sum(d["calls"] for d in by_day),
            "input_tokens": sum(d["input_tokens"] for d in by_day),
            "output_tokens": sum(d["output_tokens"] for d in by_day),
            "cost_usd": sum(d["cost_usd"] for d in by_day),
            "by_day": by_day,
        }


COUNT_NAMES = (
    "runs",
    "run_events",
    "reviews",
    "sessions",
    "session_events",
    "idempotency_keys",
    "webhook_deliveries",
    "memories",
    "files",
)
"""The kinds of things a delete counts, in the order the API shows them."""


def _zeros() -> dict[str, int]:
    return {name: 0 for name in COUNT_NAMES}


def _object(text: object) -> dict[str, Any]:
    """A stored JSON object, or an empty one."""
    found = _load(text)
    return cast("dict[str, Any]", found) if isinstance(found, dict) else {}


def _load(text: object) -> Any:
    if not isinstance(text, str):
        return None
    try:
        return json.loads(text)
    except ValueError:
        return text


def _cursor(created: str, ident: str) -> str:
    return urlsafe_b64encode(json.dumps([created, ident]).encode()).decode().rstrip("=")


def _from_cursor(text: str) -> tuple[str, str]:
    try:
        found = cast(object, json.loads(urlsafe_b64decode(text + "=" * (-len(text) % 4))))
        if isinstance(found, list):
            pair = cast("list[object]", found)
            if len(pair) == 2 and isinstance(pair[0], str) and isinstance(pair[1], str):
                return pair[0], pair[1]
    except ValueError:
        pass
    raise ValueError("the cursor is not one this daemon gave")


__all__ = [
    "COUNT_NAMES",
    "SHARED_TABLES",
    "USER_TABLES",
    "Scope",
    "UserData",
    "scope_of_user",
    "scope_older_than",
]
