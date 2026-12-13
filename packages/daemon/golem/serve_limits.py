"""What one app user and one app key may use in a serve deployment (ADR-064, step 21.12).

The counts of runs at once are kept here, in memory, and checked where a run or a chat turn starts,
so a second gateway or a retry storm cannot pass them. A slot is taken in one step with no
``await`` in it (one event loop), and given back when the run's task or the chat turn ends. A run
that waits for a review has no task, so it holds no slot.

Money is read from the usage the daemon already records, per UTC day, for one user and for one key.
It is checked before a run or a turn starts (:meth:`ServeLimits.check_start`) and before each paid
model call (:meth:`ServeLimits.check_call`, which the budget hook of the chat graph and of
``run.llm`` calls). Requests per minute and open streams are the gateway's, not kept here.
"""

from __future__ import annotations

from collections.abc import Callable
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta

from golem.config import ServeLimits as ServeLimitsSettings
from golem.models.errors import BudgetExceeded
from golem.sessions.usage import Usage

CURRENT_RUN: ContextVar[str | None] = ContextVar("golem_workflow_run", default=None)
"""The workflow run whose ``run.llm`` step is calling a model: a call with no session of its own is
attributed to the run's user and key by it."""

RETRY_SECONDS = 3
"""What a refused start tells the caller to wait. A run in progress ends in seconds or minutes; a
short wait is a polite retry, not a promise."""

_EPSILON = 1e-9


class LimitRefused(Exception):
    """A start is refused. ``code`` is ``rate_limited`` or ``budget_exceeded``, ``limit`` the name
    of the setting that was reached and ``retry_after`` the seconds to wait."""

    def __init__(self, code: str, limit: str, message: str, retry_after: int) -> None:
        super().__init__(message)
        self.code = code
        self.limit = limit
        self.message = message
        self.retry_after = retry_after


class Slot:
    """One run or chat turn that counts as executing. :meth:`release` is safe to call twice."""

    def __init__(self, owner: ServeLimits, principal: str) -> None:
        self._owner: ServeLimits | None = owner
        self.principal = principal

    def release(self) -> None:
        owner, self._owner = self._owner, None
        if owner is not None:
            owner.give_back(self.principal)


class ServeLimits:
    """The limits of ``[serve.limits]`` that the daemon keeps. ``settings`` is read each time."""

    def __init__(
        self,
        settings: Callable[[], ServeLimitsSettings],
        usage: Usage,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._settings = settings
        self._usage = usage
        self._clock = clock or (lambda: datetime.now(UTC))
        self._by_user: dict[str, int] = {}
        self._total = 0

    def settings(self) -> ServeLimitsSettings:
        """The settings now in force."""
        return self._settings()

    # Runs at once

    def reserve(self, principal: str) -> Slot:
        """Take a slot for a run or a turn of ``principal``, or raise :class:`LimitRefused`.

        Checked and counted in one step, so two starts at the limit cannot both pass."""
        limits = self._settings()
        if self._by_user.get(principal, 0) >= limits.runs_at_once:
            raise LimitRefused(
                "rate_limited",
                "runs_at_once",
                f"this user already has {limits.runs_at_once} runs executing",
                RETRY_SECONDS,
            )
        if self._total >= limits.runs_at_once_total:
            raise LimitRefused(
                "rate_limited",
                "runs_at_once_total",
                f"{limits.runs_at_once_total} runs are executing in this deployment",
                RETRY_SECONDS,
            )
        return self.enter(principal)

    def enter(self, principal: str) -> Slot:
        """Count a run that goes on (after a review, after a restart) without refusing it."""
        self._by_user[principal] = self._by_user.get(principal, 0) + 1
        self._total += 1
        return Slot(self, principal)

    def give_back(self, principal: str) -> None:
        left = self._by_user.get(principal, 0) - 1
        if left > 0:
            self._by_user[principal] = left
        else:
            self._by_user.pop(principal, None)
        self._total = max(0, self._total - 1)

    def running(self, principal: str | None = None) -> int:
        """How many runs and turns execute now: one user's, or all."""
        return self._total if principal is None else self._by_user.get(principal, 0)

    # Money

    def utc_day(self) -> str:
        return self._clock().astimezone(UTC).date().isoformat()

    def seconds_to_midnight(self) -> int:
        """Whole seconds to the next UTC midnight, at least 1."""
        now = self._clock().astimezone(UTC)
        midnight = datetime(now.year, now.month, now.day, tzinfo=UTC) + timedelta(days=1)
        return max(1, int((midnight - now).total_seconds()) + 1)

    async def _over(
        self, principal: str | None, key_id: str | None
    ) -> tuple[str, float, float] | None:
        """``(limit name, spent, cap)`` of the first money limit that is reached, or None."""
        limits = self._settings()
        day = self.utc_day()
        if principal and limits.user_usd_per_day is not None:
            spent = await self._usage.spent_serve(day, principal=principal)
            if limits.user_usd_per_day - spent < _EPSILON:
                return "user_usd_per_day", spent, limits.user_usd_per_day
        if key_id and limits.key_usd_per_day is not None:
            spent = await self._usage.spent_serve(day, key_id=key_id)
            if limits.key_usd_per_day - spent < _EPSILON:
                return "key_usd_per_day", spent, limits.key_usd_per_day
        return None

    async def check_start(self, principal: str, key_id: str | None) -> None:
        """Before a run or a turn starts: raise :class:`LimitRefused` on a reached money limit."""
        over = await self._over(principal, key_id)
        if over is not None:
            name, spent, cap = over
            raise LimitRefused(
                "budget_exceeded", name, _words(name, spent, cap), self.seconds_to_midnight()
            )

    async def check_call(self, session_id: str | None, run_id: str | None = None) -> None:
        """Before a paid model call: raise :class:`BudgetExceeded` when the user's or the key's
        money limit is reached. A call that is not an app user's is not checked."""
        limits = self._settings()
        if limits.user_usd_per_day is None and limits.key_usd_per_day is None:
            return
        owner = await self._usage.owner_of(session_id, run_id)
        if owner is None:
            return
        over = await self._over(*owner)
        if over is not None:
            name, spent, cap = over
            raise BudgetExceeded(
                _words(name, spent, cap), limit=name, retry_after=self.seconds_to_midnight()
            )

    async def usage_of(
        self, principal: str | None, key_id: str | None
    ) -> tuple[str, float, dict[str, float], float | None]:
        """``(day, cost today, limits, remaining)`` of one user (``principal``) or of the key.

        ``limits`` names the settings that apply, as they are set. ``remaining`` is what the money
        limit leaves today, None without one."""
        limits = self._settings()
        day = self.utc_day()
        cap: float | None
        shown: dict[str, float]
        if principal is not None:
            cost = await self._usage.spent_serve(day, principal=principal)
            cap = limits.user_usd_per_day
            shown = {"runs_at_once": limits.runs_at_once}
            if cap is not None:
                shown["user_usd_per_day"] = cap
        else:
            assert key_id is not None
            cost = await self._usage.spent_serve(day, key_id=key_id)
            cap = limits.key_usd_per_day
            shown = {
                "requests_per_minute": limits.requests_per_minute,
                "streams_at_once": limits.streams_at_once,
            }
            if cap is not None:
                shown["key_usd_per_day"] = cap
        shown["runs_at_once_total"] = limits.runs_at_once_total
        return day, cost, shown, None if cap is None else max(0.0, cap - cost)


def _words(name: str, spent: float, cap: float) -> str:
    who = "this user" if name == "user_usd_per_day" else "this key"
    return f"the daily limit of {who} is reached: ${spent:.2f} of ${cap:.2f} today (UTC)"
