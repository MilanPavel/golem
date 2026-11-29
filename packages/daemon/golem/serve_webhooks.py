"""Webhooks of a serve deployment: golem tells the app that a run ended or needs an answer
(ADR-064, step 21.13). It follows the Standard Webhooks 1.0 spec.

A delivery is a row of ``webhook_deliveries`` (the outbox). The row is written in the same
transaction that changes the run's state (:meth:`Outbox.enqueue`, called by
``WorkflowRuns.set_run_status``), so a crash cannot lose it or send one for a state that was not
saved. :class:`WebhookSender` sends the due rows after that, one at a time, with back-off, and
picks up where it left off after a restart. The body is thin on purpose: the run's id, workflow,
status and user. The app reads the run with ``GET /v1/runs/{id}``.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import httpx

from golem.config import WEBHOOK_EVENTS
from golem.net_tls import tls_context
from golem.sessions.ids import new_id
from golem.store.database import Database, Transaction
from golem.tools.registry import Network, ToolError
from golem_protocol.commands import ServeWebhookDelivery, WebhookDeliveryStatus

log = logging.getLogger(__name__)

EVENT_OF_STATUS = {
    "done": "run.completed",
    "failed": "run.failed",
    "cancelled": "run.canceled",
    "waiting": "run.input_required",
}
"""The event of the golem run state that causes it."""

API_STATUS = {
    "done": "completed",
    "failed": "failed",
    "cancelled": "canceled",
    "waiting": "input-required",
}
"""The run states of the API (ADR-064), as the body names them."""

SECRET_PREFIX = "whsec_"
RETRY_DELAYS = (5, 30, 120, 600, 3600)
"""Seconds to wait after the first, second, ... failed try."""
LATER_DELAY = 6 * 3600
"""After the delays above, a try every six hours."""
GIVE_UP_AFTER = timedelta(days=3)
"""A delivery that has not gone through this long after it was made is given up."""
SEND_TIMEOUT = 10.0
IDLE_SECONDS = 60.0
"""The longest the sender sleeps without looking at the outbox."""
KEEP_DELIVERED = timedelta(days=7)
KEEP_GIVEN_UP = timedelta(days=30)
USER_AGENT = "golem-webhooks"
BATCH = 20
ERROR_CHARS = 200

PRIVATE_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")


def stamp(moment: datetime) -> str:
    """A time as the outbox keeps it: UTC, always the same length, so text order is time order."""
    return moment.astimezone(UTC).isoformat(timespec="milliseconds")


def _unix(moment: datetime) -> int:
    return int(moment.timestamp())


def is_private_name(host: str) -> bool:
    """A host that is on the deployment's own network: ``localhost``, a private or loopback
    address, a name with no dot (a compose service) or one ending in ``.local``, ``.internal``
    and the like."""
    name = host.lower().rstrip(".")
    if not name:
        return False
    try:
        ip = ipaddress.ip_address(name.strip("[]"))
    except ValueError:
        return name == "localhost" or "." not in name or name.endswith(PRIVATE_SUFFIXES)
    return ip.is_loopback or ip.is_private or ip.is_link_local


def url_problem(url: str) -> str | None:
    """Why ``url`` cannot be a webhook receiver, or None. Plain ``http`` passes only for a private
    name (see :func:`is_private_name`); anything else must be ``https``."""
    parts = urlsplit(url)
    try:
        host = parts.hostname
        parts.port  # noqa: B018  (raises ValueError for a bad port)
    except ValueError:
        return f"{url!r} is not a web address"
    if parts.scheme not in ("http", "https") or not host:
        return f"{_shown(url)} is not an http or https address"
    if parts.username is not None or parts.password is not None:
        return "the url has a user name or password in it; the signature is what proves golem"
    if parts.scheme == "http" and not is_private_name(host):
        return f"{_shown(url)} is not https; plain http is for localhost and private names only"
    return None


def uses_plain_http(url: str) -> bool:
    return urlsplit(url).scheme == "http"


def _shown(url: str) -> str:
    """The address without a query, which may hold a token."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc.rpartition('@')[2]}{parts.path}"


def secret_problem(secret: str) -> str | None:
    """Why ``secret`` is not a ``whsec_`` signing secret, or None."""
    if not secret.startswith(SECRET_PREFIX):
        return f"the secret does not start with {SECRET_PREFIX}"
    try:
        key = signing_key(secret)
    except ValueError:
        return f"the secret is not {SECRET_PREFIX} and base64"
    if not key:
        return "the secret holds no key"
    return None


def signing_key(secret: str) -> bytes:
    """The key bytes: the base64 part of ``whsec_…``. Raises ``ValueError`` for anything else."""
    if not secret.startswith(SECRET_PREFIX):
        raise ValueError("a signing secret starts with whsec_")
    return base64.b64decode(secret.removeprefix(SECRET_PREFIX).strip(), validate=True)


def sign(key: bytes, delivery_id: str, timestamp: int, body: str) -> str:
    """``v1,<base64 HMAC-SHA256 of "id.timestamp.body">``."""
    signed = f"{delivery_id}.{timestamp}.{body}".encode()
    return "v1," + base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()


def delay_after(attempts: int, delays: tuple[float, ...] = RETRY_DELAYS) -> float:
    """Seconds to wait after ``attempts`` tries that failed (1 or more)."""
    return delays[attempts - 1] if attempts <= len(delays) else LATER_DELAY


def _status_of(state: str, attempts: int) -> WebhookDeliveryStatus:
    if state == "delivered":
        return "delivered"
    return "pending" if state == "pending" and attempts == 0 else "failed"


@dataclass(frozen=True, slots=True)
class Due:
    """One delivery to send."""

    delivery_id: str
    body: str
    created_at: str
    attempts: int


class Outbox:
    """The ``webhook_deliveries`` table. ``events`` are the ones that make a row."""

    def __init__(self, database: Database, events: frozenset[str]) -> None:
        self._database = database
        self.events = events
        self.on_new: Callable[[], None] | None = None
        """Called after a row was committed, so the sender looks at once."""

    async def enqueue(
        self, tx: Transaction, run_id: str, status: str, at: datetime | str | None
    ) -> bool:
        """Write the delivery for run ``run_id`` reaching golem state ``status``, inside ``tx``.

        Only a run an app key started makes one, and only for an event of ``events``."""
        event = EVENT_OF_STATUS.get(status)
        if event is None or event not in self.events:
            return False
        rows = await tx.fetch_all(
            "SELECT name, principal, app_key_id FROM workflow_runs WHERE workflow_run_id = ?",
            (run_id,),
        )
        if not rows or rows[0]["app_key_id"] is None:
            return False
        moment = datetime.fromisoformat(at) if isinstance(at, str) else (at or datetime.now(UTC))
        body = json.dumps(
            {
                "type": event,
                "timestamp": moment.astimezone(UTC).isoformat(timespec="seconds"),
                "data": {
                    "run": {
                        "id": run_id,
                        "workflow": rows[0]["name"],
                        "status": API_STATUS[status],
                        "user": rows[0]["principal"],
                    }
                },
            },
            separators=(",", ":"),
        )
        created = stamp(moment)
        await tx.execute(
            "INSERT INTO webhook_deliveries (delivery_id, app_key_id, workflow_run_id, type, body,"
            " created_at, next_try_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                new_id("msg"),
                rows[0]["app_key_id"],
                run_id,
                event,
                body,
                created,
                created,
            ),
        )
        return True

    def notify(self) -> None:
        if self.on_new is not None:
            self.on_new()

    # What the sender does

    async def due(self, now: datetime) -> list[Due]:
        rows = await self._database.fetch_all(
            "SELECT delivery_id, body, created_at, attempts FROM webhook_deliveries"
            " WHERE state = 'pending' AND next_try_at <= ? ORDER BY created_at, rowid LIMIT ?",
            (stamp(now), BATCH),
        )
        return [Due(r["delivery_id"], r["body"], r["created_at"], int(r["attempts"])) for r in rows]

    async def next_try(self) -> datetime | None:
        row = await self._database.fetch_one(
            "SELECT MIN(next_try_at) AS at FROM webhook_deliveries WHERE state = 'pending'"
        )
        return None if row is None or row["at"] is None else datetime.fromisoformat(row["at"])

    async def delivered(self, delivery_id: str, status: int, now: datetime) -> None:
        await self._finish(delivery_id, "delivered", status, None, now)

    async def gave_up(self, delivery_id: str, status: int | None, why: str, now: datetime) -> None:
        await self._finish(delivery_id, "given_up", status, why, now)

    async def _finish(
        self, delivery_id: str, state: str, status: int | None, why: str | None, now: datetime
    ) -> None:
        async with self._database.transaction() as tx:
            await tx.execute(
                "UPDATE webhook_deliveries SET state = ?, attempts = attempts + 1,"
                " last_status = ?, last_error = ?, next_try_at = NULL, ended_at = ?"
                " WHERE delivery_id = ?",
                (state, status, why, stamp(now), delivery_id),
            )

    async def failed(
        self, delivery_id: str, status: int | None, why: str, next_try: datetime
    ) -> None:
        async with self._database.transaction() as tx:
            await tx.execute(
                "UPDATE webhook_deliveries SET attempts = attempts + 1, last_status = ?,"
                " last_error = ?, next_try_at = ? WHERE delivery_id = ?",
                (status, why, stamp(next_try), delivery_id),
            )

    async def prune(self, now: datetime) -> None:
        async with self._database.transaction() as tx:
            await tx.execute(
                "DELETE FROM webhook_deliveries WHERE"
                " (state = 'delivered' AND ended_at < ?) OR (state = 'given_up' AND ended_at < ?)",
                (stamp(now - KEEP_DELIVERED), stamp(now - KEEP_GIVEN_UP)),
            )

    # What an operator sees

    async def list_for_key(
        self, key_id: str, status: str | None, limit: int
    ) -> list[ServeWebhookDelivery]:
        """The latest deliveries of runs the key started, newest first."""
        where = ""
        if status == "delivered":
            where = " AND state = 'delivered'"
        elif status == "pending":
            where = " AND state = 'pending' AND attempts = 0"
        elif status == "failed":
            where = " AND ((state = 'pending' AND attempts > 0) OR state = 'given_up')"
        rows = await self._database.fetch_all(
            "SELECT delivery_id, type, workflow_run_id, state, attempts, last_status, last_error,"
            f" created_at, next_try_at FROM webhook_deliveries WHERE app_key_id = ?{where}"
            " ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (key_id, limit),
        )
        return [
            ServeWebhookDelivery(
                id=r["delivery_id"],
                type=r["type"],
                run_id=r["workflow_run_id"],
                status=_status_of(r["state"], int(r["attempts"])),
                attempts=int(r["attempts"]),
                last_status=r["last_status"],
                last_error=r["last_error"],
                created_at=r["created_at"],
                next_try=r["next_try_at"] if r["state"] == "pending" else None,
                gave_up=r["state"] == "given_up",
            )
            for r in rows
        ]


def known_events(names: list[str]) -> list[str]:
    """The names of ``names`` that are not events of :data:`~golem.config.WEBHOOK_EVENTS`."""
    return [name for name in names if name not in WEBHOOK_EVENTS]


class WebhookSender:
    """Sends the due rows of the outbox to one URL, one at a time, until it is closed.

    A ``2xx`` ends a delivery. Any other answer, a refused connection and a timeout are tried again
    after :func:`delay_after` seconds, until :data:`GIVE_UP_AFTER`. ``410 Gone`` means the receiver
    does not want any more: nothing is sent to the URL until the daemon restarts. The secret, the
    signature and the query of the URL are never logged.
    """

    def __init__(
        self,
        outbox: Outbox,
        *,
        url: str,
        secret: str,
        allow_private: bool,
        network: Network | None = None,
        clock: Callable[[], datetime] | None = None,
        delays: tuple[float, ...] = RETRY_DELAYS,
    ) -> None:
        self._outbox = outbox
        self._url = url
        self._key = signing_key(secret)
        self._allow_private = allow_private or is_private_name(urlsplit(url).hostname or "")
        self._network = network or Network()
        self._clock = clock or (lambda: datetime.now(UTC))
        self._delays = delays
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._closing = False
        self.gone = False
        """The receiver answered ``410``: nothing is sent until the next start."""
        outbox.on_new = self.wake

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="golem-webhooks")

    def wake(self) -> None:
        """Look at the outbox now."""
        self._wake.set()

    async def aclose(self) -> None:
        self._closing = True
        self._outbox.on_new = None
        self._wake.set()
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _run(self) -> None:
        pruned = 0.0
        while not self._closing:
            try:
                if not self.gone:
                    for due in await self._outbox.due(self._clock()):
                        if self._closing or self.gone:
                            break
                        await self._deliver(due)
                if time.monotonic() - pruned > 3600:
                    pruned = time.monotonic()
                    await self._outbox.prune(self._clock())
                wait = await self._wait()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("the webhook sender hit an error; trying again soon")
                wait = IDLE_SECONDS
            self._wake.clear()
            try:
                async with asyncio.timeout(wait):
                    await self._wake.wait()
            except TimeoutError:
                pass

    async def _wait(self) -> float:
        """Seconds until a delivery is due again, at most :data:`IDLE_SECONDS`."""
        if self.gone:
            return IDLE_SECONDS
        at = await self._outbox.next_try()
        if at is None:
            return IDLE_SECONDS
        return min(IDLE_SECONDS, max(0.05, (at - self._clock()).total_seconds()))

    async def _deliver(self, due: Due) -> None:
        now = self._clock()
        status: int | None = None
        why = ""
        try:
            async with asyncio.timeout(SEND_TIMEOUT):
                status = await self._post(due, now)
        except TimeoutError:
            why = f"no answer in {SEND_TIMEOUT:g} s"
        except (httpx.HTTPError, ToolError, OSError) as exc:
            why = _short(f"{type(exc).__name__}: {exc}")
        if status is not None and 200 <= status < 300:
            await self._outbox.delivered(due.delivery_id, status, self._clock())
            log.info("webhook %s delivered (%d)", due.delivery_id, status)
            return
        if status == 410:
            self.gone = True
            await self._outbox.gave_up(due.delivery_id, 410, "the receiver answered 410", now)
            log.warning(
                "the webhook receiver %s answered 410 Gone; no more deliveries until restart",
                _shown(self._url),
            )
            return
        if status is not None:
            why = f"the receiver answered {status}"
        attempts = due.attempts + 1
        if now - datetime.fromisoformat(due.created_at) >= GIVE_UP_AFTER:
            await self._outbox.gave_up(due.delivery_id, status, why, now)
            log.warning("webhook %s given up after %d tries: %s", due.delivery_id, attempts, why)
            return
        wait = delay_after(attempts, self._delays)
        await self._outbox.failed(due.delivery_id, status, why, now + timedelta(seconds=wait))
        log.info(
            "webhook %s try %d failed (%s); next in %g s", due.delivery_id, attempts, why, wait
        )

    async def _post(self, due: Due, now: datetime) -> int:
        from golem.tools.web import guard_public, pinned_stream

        timestamp = _unix(now)
        headers = {
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "webhook-id": due.delivery_id,
            "webhook-timestamp": str(timestamp),
            "webhook-signature": sign(self._key, due.delivery_id, timestamp, due.body),
        }
        addresses = await guard_public(
            self._url, allow_private=self._allow_private, resolve=self._network.resolve
        )
        async with (
            httpx.AsyncClient(
                transport=self._network.transport,
                follow_redirects=False,
                timeout=SEND_TIMEOUT,
                trust_env=False,
                verify=tls_context(),
            ) as client,
            pinned_stream(
                client, "POST", self._url, addresses, headers=headers, content=due.body.encode()
            ) as response,
        ):
            return response.status_code


def _short(text: str) -> str:
    return text.replace("\n", " ")[:ERROR_CHARS]


__all__ = [
    "API_STATUS",
    "EVENT_OF_STATUS",
    "Outbox",
    "WebhookSender",
    "delay_after",
    "is_private_name",
    "known_events",
    "secret_problem",
    "sign",
    "signing_key",
    "stamp",
    "url_problem",
    "uses_plain_http",
]
