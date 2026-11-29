"""The log of a workflow run's events, and the connections that follow a run (ADR-064, step 21.9).

The engine's ``workflow.run.*``, ``workflow.step.*`` and ``workflow.output.added`` notifications
are broadcast and forgotten. An app that follows a run over HTTP needs them again after a dropped
connection, in order, with no gap and no repeat. So each one is also written to
``workflow_events`` with the next number of its run (``seq``, from 1), by one task in the order
the engine sent them. A connection that asks to follow a run is sent its events by number and
then only that run's, only after the handler checked that the run is its principal's.

``workflow.step.progress`` and ``workflow.run.updated`` are not logged: one is model text and
the other has nothing for a run's reader.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel

from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns
from golem_protocol.commands import WorkflowLoggedEvent, WorkflowRunEventParams
from golem_protocol.rpc import WorkflowRunEventNotification

log = logging.getLogger("golem.server")

LOGGED = frozenset(
    {
        "workflow.run.started",
        "workflow.run.waiting",
        "workflow.run.resumed",
        "workflow.run.done",
        "workflow.run.failed",
        "workflow.run.cancelled",
        "workflow.step.started",
        "workflow.step.done",
        "workflow.step.failed",
        "workflow.step.waiting",
        "workflow.step.in_doubt",
        "workflow.output.added",
    }
)
"""The notifications that are logged. ``workflow.run.error`` is logged too, after a failed run."""

ERROR_EVENT = "workflow.run.error"
ENDING = frozenset({"workflow.run.done", "workflow.run.failed", "workflow.run.cancelled"})
"""The events after which a run has nothing more to say."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass(slots=True)
class Follower:
    """One connection following one run."""

    connection: Any
    run_id: str
    sent: int
    loading: bool = True
    held: list[WorkflowLoggedEvent] = field(default_factory=list[WorkflowLoggedEvent])


class RunEvents:
    """Writes the events of runs, in order, and delivers them to the connections following."""

    def __init__(self, database: Database, runs: WorkflowRuns) -> None:
        self._database = database
        self._runs = runs
        self._queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue()
        self._task: asyncio.Task[None] | None = None
        self._followers: dict[str, list[Follower]] = {}
        self.on_logged: Callable[[str, WorkflowLoggedEvent], None] | None = None
        """Called after each event is written (tests use it)."""

    def record(self, name: str, payload: dict[str, Any]) -> None:
        """Queue an event of the engine. Not awaited: the engine goes on."""
        if name not in LOGGED or not isinstance(payload.get("workflow_run_id"), str):
            return
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(
                self._write_loop(), name="golem-workflow-events"
            )
        self._queue.put_nowait((name, payload))

    async def flush(self) -> None:
        """Wait until every event queued so far is written and delivered."""
        if self._task is not None and not self._task.done():
            await self._queue.join()

    async def aclose(self) -> None:
        await self.flush()
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._followers.clear()

    async def _write_loop(self) -> None:
        while True:
            name, payload = await self._queue.get()
            try:
                await self._log(name, payload)
            except Exception:
                log.exception("workflow event %s was not logged", name)
            finally:
                self._queue.task_done()

    async def _enriched(self, name: str, payload: dict[str, Any]) -> dict[str, Any]:
        """The payload as it is logged: a waiting run says whether a review is open, and a waiting
        step carries its review's question and draft."""
        run_id = str(payload["workflow_run_id"])
        if name == "workflow.run.waiting":
            reviews = await self._runs.list_open_reviews(run_id)
            return {**payload, "reviewing": bool(reviews)}
        if name == "workflow.step.waiting":
            review = await self._runs.get_review(run_id, str(payload.get("key")))
            if review is not None:
                pending = json.loads(review.pending_json)
                return {**payload, "ask": pending.get("ask") or "", "draft": pending.get("draft")}
        return payload

    async def _log(self, name: str, payload: dict[str, Any]) -> None:
        run_id = str(payload["workflow_run_id"])
        params = await self._enriched(name, payload)
        rows = [(name, params)]
        if name == "workflow.run.failed":
            rows.insert(
                0, (ERROR_EVENT, {"workflow_run_id": run_id, "error": payload.get("error")})
            )
        written: list[WorkflowLoggedEvent] = []
        async with self._database.transaction() as tx:
            for row_name, row_params in rows:
                at = _now()
                found = await tx.fetch_all(
                    "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM workflow_events"
                    " WHERE workflow_run_id = ?",
                    (run_id,),
                )
                seq = int(found[0]["next"])
                await tx.execute(
                    "INSERT INTO workflow_events (workflow_run_id, seq, name, params_json,"
                    " created_at) VALUES (?, ?, ?, ?, ?)",
                    (run_id, seq, row_name, json.dumps(row_params), at),
                )
                written.append(
                    WorkflowLoggedEvent(seq=seq, name=row_name, at=at, params=row_params)
                )
        for event in written:
            self._deliver(run_id, event)
            if self.on_logged is not None:
                self.on_logged(run_id, event)

    # Reading

    async def read(
        self, run_id: str, after: int, limit: int
    ) -> tuple[list[WorkflowLoggedEvent], bool]:
        """Up to ``limit`` events of the run after ``after``, and whether more follow."""
        rows = await self._database.fetch_all(
            "SELECT seq, name, params_json, created_at FROM workflow_events"
            " WHERE workflow_run_id = ? AND seq > ? ORDER BY seq LIMIT ?",
            (run_id, after, limit + 1),
        )
        events = [
            WorkflowLoggedEvent(
                seq=int(r["seq"]),
                name=str(r["name"]),
                at=str(r["created_at"]),
                params=json.loads(r["params_json"]),
            )
            for r in rows[:limit]
        ]
        return events, len(rows) > limit

    async def bounds(self, run_id: str) -> tuple[int, int]:
        """``(first, last)`` seq the log holds for the run; ``(0, 0)`` when it holds none."""
        row = await self._database.fetch_one(
            "SELECT COALESCE(MIN(seq), 0) AS first, COALESCE(MAX(seq), 0) AS last"
            " FROM workflow_events WHERE workflow_run_id = ?",
            (run_id,),
        )
        return (0, 0) if row is None else (int(row["first"]), int(row["last"]))

    async def trim(self, before: str) -> int:
        """Delete the events of runs that ended before ``before`` (an ISO time), except the
        events that end the run. Returns how many were deleted. A run that has not ended is never
        trimmed. What is left starts at a number above 1, so a reader that asks for an earlier
        number is told the events are gone."""
        keep = (*sorted(ENDING), ERROR_EVENT)
        marks = ", ".join("?" for _ in keep)
        async with self._database.transaction() as tx:
            found = await tx.fetch_all(
                "SELECT COUNT(*) AS n FROM workflow_events WHERE name NOT IN (" + marks + ")"
                " AND workflow_run_id IN (SELECT workflow_run_id FROM workflow_runs"
                " WHERE status IN ('done', 'failed', 'cancelled') AND finished_at < ?)",
                (*keep, before),
            )
            await tx.execute(
                "DELETE FROM workflow_events WHERE name NOT IN (" + marks + ")"
                " AND workflow_run_id IN (SELECT workflow_run_id FROM workflow_runs"
                " WHERE status IN ('done', 'failed', 'cancelled') AND finished_at < ?)",
                (*keep, before),
            )
        return int(found[0]["n"])

    async def last_at(self, run_id: str) -> str | None:
        """When the run's latest event was written."""
        row = await self._database.fetch_one(
            "SELECT MAX(created_at) AS at FROM workflow_events WHERE workflow_run_id = ?",
            (run_id,),
        )
        return None if row is None or row["at"] is None else str(row["at"])

    async def has_ending(self, run_id: str) -> bool:
        row = await self._database.fetch_one(
            "SELECT 1 AS found FROM workflow_events WHERE workflow_run_id = ?"
            " AND name IN (?, ?, ?) LIMIT 1",
            (run_id, *sorted(ENDING)),
        )
        return row is not None

    # Following

    def follow(self, connection: Any, run_id: str, after: int) -> Follower:
        """Start holding the run's new events for ``connection``. Call :meth:`catch_up` once the
        events up to now are read, with no ``await`` between that read's end and the call."""
        follower = Follower(connection=connection, run_id=run_id, sent=after)
        self._followers.setdefault(run_id, []).append(follower)
        return follower

    def catch_up(self, follower: Follower, read_up_to: int) -> list[WorkflowLoggedEvent]:
        """The events held while the read ran that it did not reach, and live delivery from now."""
        held = [e for e in follower.held if e.seq > read_up_to]
        follower.held.clear()
        follower.loading = False
        follower.sent = max(follower.sent, read_up_to, *(e.seq for e in held), 0)
        return held

    def unfollow(self, follower: Follower) -> None:
        followers = self._followers.get(follower.run_id)
        if followers is not None and follower in followers:
            followers.remove(follower)
            if not followers:
                del self._followers[follower.run_id]

    def drop(self, connection: Any) -> None:
        """Forget every run ``connection`` was following (it ended)."""
        for run_id in list(self._followers):
            for follower in list(self._followers.get(run_id, [])):
                if follower.connection is connection:
                    self.unfollow(follower)

    def following(self) -> int:
        """How many connections follow a run (tests)."""
        return sum(len(v) for v in self._followers.values())

    def _deliver(self, run_id: str, event: WorkflowLoggedEvent) -> None:
        for follower in list(self._followers.get(run_id, [])):
            if follower.loading:
                follower.held.append(event)
                continue
            if event.seq <= follower.sent:
                continue
            follower.sent = event.seq
            connection = follower.connection
            try:
                if connection.closed:
                    raise ConnectionResetError
                connection.enqueue(self._notification(run_id, event))
            except ConnectionResetError:
                self.unfollow(follower)
                continue
            if event.name in ENDING:
                self.unfollow(follower)

    @staticmethod
    def _notification(run_id: str, event: WorkflowLoggedEvent) -> BaseModel:
        return WorkflowRunEventNotification(
            params=WorkflowRunEventParams(workflow_run_id=run_id, event=event)
        )


__all__ = ["ENDING", "ERROR_EVENT", "LOGGED", "Follower", "RunEvents"]
