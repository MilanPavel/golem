"""What model calls cost, read from the ``model_calls`` table.

Chat calls reach the table through the projection of ``model.call.*`` events. Calls
outside a run, such as a title, are written by :meth:`Usage.record_role_call`.

"Day" is the user's local day, stored as ``YYYY-MM-DD`` when the row is written. Money is a
float on purpose (sub-cent amounts): it is summed in SQL and rounded only for display.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta, tzinfo

from golem.config import ModelPrice
from golem.models.cost import cost_usd
from golem.store.database import Database
from golem.store.events import EventLog
from golem.store.projection import local_day, project_model_call, project_tool_outcome
from golem_protocol.events import (
    ModelCallCompletedEvent,
    ModelCallStartedEvent,
    ModelRoutedEvent,
    TokenUsage,
    ToolFailedEvent,
    ToolRequestedEvent,
)

EVER = "0000-00-00"
"""A ``since_day`` that reaches every row."""

# A helper's calls count under its lead: the root of a session with no parent is itself.
_BY_ROOT = (
    "COALESCE((SELECT s.root_session_id FROM sessions s"
    " WHERE s.session_id = model_calls.session_id), session_id) = ?"
)
_BY_ROOT_M = (
    "COALESCE((SELECT r.root_session_id FROM sessions r"
    " WHERE r.session_id = m.session_id), m.session_id) = ?"
)
# Calls written before helpers were sessions have the role ``explore``.
_ROLE = "CASE role WHEN 'explore' THEN 'helper' ELSE role END"


@dataclass(frozen=True, slots=True)
class Reference:
    """The model whose price says what local tokens would have cost."""

    ref: str
    price: ModelPrice


@dataclass(frozen=True, slots=True)
class Totals:
    calls: int = 0
    input: int = 0
    output: int = 0
    cost_usd: float = 0.0
    saved_usd: float = 0.0


@dataclass(frozen=True, slots=True)
class ModelUsage:
    provider: str | None
    model: str | None
    tier: str | None
    calls: int
    input: int
    output: int
    cost_usd: float


@dataclass(frozen=True, slots=True)
class RoleUsage:
    role: str
    calls: int
    input: int
    output: int
    cost_usd: float


@dataclass(frozen=True, slots=True)
class AgentUsage:
    agent: str
    calls: int
    input: int
    output: int
    cost_usd: float


@dataclass(frozen=True, slots=True)
class DayUsage:
    day: str
    local_tokens: int
    paid_tokens: int
    cost_usd: float


@dataclass(frozen=True, slots=True)
class UsageSummary:
    """``totals`` cover the rows from ``since_day`` on. ``by_day`` has one entry for each
    local day from ``since_day`` to today, oldest first, and none when ``since_day`` is
    :data:`EVER`."""

    totals: Totals
    by_model: list[ModelUsage] = field(default_factory=list[ModelUsage])
    by_day: list[DayUsage] = field(default_factory=list[DayUsage])
    by_role: list[RoleUsage] = field(default_factory=list[RoleUsage])
    by_agent: list[AgentUsage] = field(default_factory=list[AgentUsage])
    saved_reference: str | None = None


class Usage:
    """Reads and writes the ``model_calls`` table of ``golem.db``.

    ``clock`` gives the current UTC time and ``zone`` is the user's time zone (the machine's
    when None). Both are for tests.
    """

    def __init__(
        self,
        database: Database,
        *,
        clock: Callable[[], datetime] | None = None,
        zone: tzinfo | None = None,
    ) -> None:
        self._database = database
        self._clock = clock or (lambda: datetime.now(UTC))
        self._zone = zone

    def today(self) -> str:
        """The local date now."""
        return local_day(self._clock().isoformat(), self._zone)

    def days_back(self, count: int) -> str:
        """The local date ``count`` days before today."""
        return (datetime.fromisoformat(self.today()) - timedelta(days=count)).date().isoformat()

    async def record_role_call(
        self,
        *,
        session_id: str | None,
        role: str,
        provider: str | None,
        model: str | None,
        tier: str | None,
        usage: TokenUsage | None,
        cost_usd: float | None,
        failed: bool = False,
        run_id: str | None = None,
    ) -> None:
        """Write one call made outside a run, such as a title.

        ``run_id`` is the workflow run a ``run.llm`` step belongs to: a call with no session of
        its own is attributed to the run's user and key by it (:meth:`spent_serve`).

        It is written directly and is not rebuilt from events: no event records it, so
        :func:`backfill` never brings it back.
        """
        now = self._clock().isoformat()
        used = usage or TokenUsage()
        async with self._database.transaction() as tx:
            await tx.execute(
                "INSERT INTO model_calls (call_id, session_id, run_id, role, provider, model, tier,"
                " started_at, day, input, output, cache_read, cache_write, cost_usd, failed)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    f"{role}-{uuid.uuid4().hex}",
                    session_id,
                    run_id,
                    role,
                    provider,
                    model,
                    tier,
                    now,
                    local_day(now, self._zone),
                    used.input,
                    used.output,
                    used.cache_read,
                    used.cache_write,
                    cost_usd,
                    1 if failed else 0,
                ),
            )

    async def spent(self, *, day: str | None = None, session_id: str | None = None) -> float:
        """USD paid, over one local ``day`` and/or one session. Calls with no cost above 0 are
        not counted. One indexed query."""
        where, params = ["cost_usd > 0"], list[object]()
        if day is not None:
            where.append("day = ?")
            params.append(day)
        if session_id is not None:
            where.append(_BY_ROOT)
            params.append(session_id)
        row = await self._database.fetch_one(
            f"SELECT COALESCE(SUM(cost_usd), 0) FROM model_calls WHERE {' AND '.join(where)}",
            tuple(params),
        )
        return 0.0 if row is None else float(row[0])

    async def spent_by_principal(self, principal: str, *, day: str | None = None) -> float:
        """USD paid for one principal's sessions (a helper counts under its lead), over one local
        ``day`` or all time. A run of a workflow counts through its headless session, which has
        the run's principal. Empty ``principal`` is "you"."""
        where, params = ["c.cost_usd > 0"], list[object]()
        if day is not None:
            where.append("c.day = ?")
            params.append(day)
        row = await self._database.fetch_one(
            "SELECT COALESCE(SUM(c.cost_usd), 0) FROM model_calls c WHERE"
            f" {' AND '.join(where)} AND COALESCE((SELECT h.root_session_id FROM sessions h"
            " WHERE h.session_id = c.session_id), c.session_id)"
            " IN (SELECT p.session_id FROM sessions p WHERE p.principal = ?)",
            (*params, principal),
        )
        return 0.0 if row is None else float(row[0])

    async def spent_serve(
        self, utc_day: str, *, principal: str | None = None, key_id: str | None = None
    ) -> float:
        """USD paid on the UTC date ``utc_day`` for one app user (``principal``) or for everything
        started through one app key (``key_id``). Exactly one is given.

        A user's calls are those of the sessions that belong to them (a helper counts under its
        lead) and of the ``run.llm`` steps of their workflow runs. A key's are those of the chat
        sessions with origin ``app:<key>``, of the headless sessions of its runs, and of the
        ``run.llm`` steps of its runs. The day is read from the time of the call, in UTC; the
        stored local ``day`` only narrows the rows looked at.
        """
        if (principal is None) == (key_id is None):
            raise ValueError("give a principal or a key, not both and not neither")
        if principal is not None:
            owned = "s.principal = ?"
            by_run = "r.principal = ?"
            args: tuple[str, ...] = (principal, principal)
        else:
            assert key_id is not None
            owned = (
                "(s.origin = ? OR s.session_id IN (SELECT r.session_id FROM workflow_runs r"
                " WHERE r.app_key_id = ? AND r.session_id IS NOT NULL))"
            )
            by_run = "r.app_key_id = ?"
            args = (f"app:{key_id}", key_id, key_id)
        # A call whose user was deleted has no session or run any more; it keeps its key.
        kept = " OR c.app_key_id = ?" if key_id is not None else ""
        day = datetime.fromisoformat(utc_day).date()
        near = ((day - timedelta(days=1)).isoformat(), (day + timedelta(days=1)).isoformat())
        row = await self._database.fetch_one(
            "SELECT COALESCE(SUM(c.cost_usd), 0) FROM model_calls c WHERE c.cost_usd > 0"
            " AND c.day BETWEEN ? AND ? AND date(c.started_at) = ? AND ("
            "COALESCE((SELECT h.root_session_id FROM sessions h WHERE h.session_id = c.session_id),"
            f" c.session_id) IN (SELECT s.session_id FROM sessions s WHERE {owned})"
            " OR c.run_id IN (SELECT r.workflow_run_id FROM workflow_runs r"
            f" WHERE {by_run}){kept})",
            (*near, utc_day, *args, *([key_id] if key_id is not None else [])),
        )
        return 0.0 if row is None else float(row[0])

    async def owner_of(
        self, session_id: str | None, run_id: str | None
    ) -> tuple[str, str | None] | None:
        """``(principal, key id)`` of whoever a model call is for, or None when it is not an app
        user's. A session is found by its lead's root, a call with no session by its workflow run.
        The key is None when it is not known."""
        if session_id is not None:
            row = await self._database.fetch_one(
                "SELECT s.principal, s.origin, (SELECT r.app_key_id FROM workflow_runs r"
                " WHERE r.session_id = s.session_id) FROM sessions s WHERE s.session_id ="
                " COALESCE((SELECT h.root_session_id FROM sessions h WHERE h.session_id = ?), ?)",
                (session_id, session_id),
            )
            if row is not None and row[0]:
                origin = str(row[1] or "")
                if origin.startswith("app:"):
                    return str(row[0]), origin[4:]
                return str(row[0]), None if row[2] is None else str(row[2])
        if run_id is not None:
            row = await self._database.fetch_one(
                "SELECT principal, app_key_id FROM workflow_runs WHERE workflow_run_id = ?",
                (run_id,),
            )
            if row is not None and row[0]:
                return str(row[0]), None if row[1] is None else str(row[1])
        return None

    async def summary(
        self,
        *,
        since_day: str,
        session_id: str | None = None,
        reference: Reference | None = None,
    ) -> UsageSummary:
        """Totals, calls by model, and tokens by day, from ``since_day`` on.

        ``saved_usd`` prices the tokens of ``local`` calls at ``reference``, and is 0 without one.
        """
        where, params = "day >= ?", [since_day]
        if session_id is not None:
            where += f" AND {_BY_ROOT}"
            params.append(session_id)
        args = tuple(params)
        total = await self._database.fetch_one(
            "SELECT COUNT(*), COALESCE(SUM(input), 0), COALESCE(SUM(output), 0),"
            " COALESCE(SUM(cost_usd), 0),"
            " COALESCE(SUM(CASE WHEN tier = 'local' THEN input END), 0),"
            " COALESCE(SUM(CASE WHEN tier = 'local' THEN output END), 0),"
            " COALESCE(SUM(CASE WHEN tier = 'local' THEN cache_read END), 0),"
            " COALESCE(SUM(CASE WHEN tier = 'local' THEN cache_write END), 0)"
            f" FROM model_calls WHERE {where}",
            args,
        )
        saved = 0.0
        if total is not None and reference is not None:
            saved = (
                cost_usd(
                    {
                        "input": int(total[4]),
                        "output": int(total[5]),
                        "cache_read": int(total[6]),
                        "cache_write": int(total[7]),
                    },
                    reference.price,
                )
                or 0.0
            )
        totals = (
            Totals()
            if total is None
            else Totals(
                calls=int(total[0]),
                input=int(total[1]),
                output=int(total[2]),
                cost_usd=float(total[3]),
                saved_usd=saved,
            )
        )
        models = await self._database.fetch_all(
            "SELECT provider, model, tier, COUNT(*), COALESCE(SUM(input), 0),"
            " COALESCE(SUM(output), 0), COALESCE(SUM(cost_usd), 0) AS spent"
            f" FROM model_calls WHERE {where} GROUP BY provider, model, tier"
            " ORDER BY spent DESC, COUNT(*) DESC, provider, model",
            args,
        )
        roles = await self._database.fetch_all(
            f"SELECT {_ROLE} AS role, COUNT(*), COALESCE(SUM(input), 0),"
            " COALESCE(SUM(output), 0), COALESCE(SUM(cost_usd), 0) AS spent"
            f" FROM model_calls WHERE {where} GROUP BY {_ROLE}"
            " ORDER BY spent DESC, COUNT(*) DESC, role",
            args,
        )
        # The agent type comes from the session a call belongs to, so calls recorded before
        # this was asked for still count. A lead (no parent) is under none.
        agents = await self._database.fetch_all(
            "SELECT s.agent, COUNT(*), COALESCE(SUM(m.input), 0), COALESCE(SUM(m.output), 0),"
            " COALESCE(SUM(m.cost_usd), 0) AS spent"
            " FROM model_calls m JOIN sessions s ON s.session_id = m.session_id"
            f" WHERE {where.replace('day', 'm.day').replace(_BY_ROOT, _BY_ROOT_M)}"
            " AND s.parent_session_id IS NOT NULL AND s.agent IS NOT NULL"
            " GROUP BY s.agent ORDER BY spent DESC, COUNT(*) DESC, s.agent",
            args,
        )
        return UsageSummary(
            totals=totals,
            by_model=[
                ModelUsage(r[0], r[1], r[2], int(r[3]), int(r[4]), int(r[5]), float(r[6]))
                for r in models
            ],
            by_day=await self._by_day(where, args, since_day),
            by_role=[RoleUsage(r[0], int(r[1]), int(r[2]), int(r[3]), float(r[4])) for r in roles],
            by_agent=[
                AgentUsage(r[0], int(r[1]), int(r[2]), int(r[3]), float(r[4])) for r in agents
            ],
            saved_reference=None if reference is None else reference.ref,
        )

    async def _by_day(self, where: str, args: tuple[object, ...], since_day: str) -> list[DayUsage]:
        if since_day == EVER:
            return []
        rows = await self._database.fetch_all(
            "SELECT day,"
            " COALESCE(SUM(CASE WHEN tier = 'local' THEN COALESCE(input, 0) + COALESCE(output, 0)"
            " END), 0),"
            " COALESCE(SUM(CASE WHEN tier IS NOT 'local' THEN COALESCE(input, 0)"
            " + COALESCE(output, 0) END), 0), COALESCE(SUM(cost_usd), 0)"
            f" FROM model_calls WHERE {where} GROUP BY day",
            args,
        )
        found = {r[0]: DayUsage(r[0], int(r[1]), int(r[2]), float(r[3])) for r in rows}
        days: list[DayUsage] = []
        day = datetime.fromisoformat(since_day).date()
        last = datetime.fromisoformat(self.today()).date()
        while day <= last:
            key = day.isoformat()
            days.append(found.get(key, DayUsage(key, 0, 0, 0.0)))
            day += timedelta(days=1)
        return days


async def backfill(database: Database) -> int:
    """Fill an empty ``model_calls`` from the stored model call, tool and routing events.

    Does nothing when the table has a row. Returns the number of events replayed. Old calls
    have no cost, but their tokens count.
    """
    if await database.fetch_one("SELECT 1 FROM model_calls LIMIT 1") is not None:
        return 0
    found = [
        event
        for event in await EventLog(database).of_types(
            (
                "model.call.started",
                "model.call.completed",
                "tool.requested",
                "tool.failed",
                "model.routed",
            )
        )
        if isinstance(
            event,
            ModelCallStartedEvent
            | ModelCallCompletedEvent
            | ToolRequestedEvent
            | ToolFailedEvent
            | ModelRoutedEvent,
        )
    ]
    async with database.transaction() as tx:
        for event in found:
            if isinstance(event, ModelCallStartedEvent | ModelCallCompletedEvent):
                await project_model_call(tx, event)
            else:
                await project_tool_outcome(tx, event)
    return len(found)


__all__ = [
    "EVER",
    "AgentUsage",
    "DayUsage",
    "ModelUsage",
    "Reference",
    "RoleUsage",
    "Totals",
    "Usage",
    "UsageSummary",
    "backfill",
]
