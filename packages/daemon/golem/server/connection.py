"""One accepted socket and its outbound queue.

Responses and events share the queue, so the wire order is the order they
were queued in. A writer task drains it. A client that falls too far behind
is dropped: it reconnects and attaches again from the last ``seq`` it saw.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from typing import Protocol

from pydantic import BaseModel

from golem_protocol.commands import SessionSummary
from golem_protocol.events import ChatEvent
from golem_protocol.rpc import RpcNotification, SessionSummaryNotification

log = logging.getLogger("golem.server")

MAX_PENDING_FRAMES = 20_000


class _Abortable(Protocol):
    def abort(self) -> None: ...


class StreamOut(Protocol):
    """The part of :class:`asyncio.StreamWriter` a connection writes through."""

    @property
    def transport(self) -> _Abortable: ...

    def write(self, data: bytes) -> None: ...

    async def drain(self) -> None: ...


class ClientConnection:
    """Queues frames for one client. Never blocks the caller on the socket."""

    def __init__(self, writer: StreamOut, *, max_pending: int = MAX_PENDING_FRAMES) -> None:
        self.welcomed = False
        self.device: str | None = None
        """The paired phone this connection speaks for, set by ``connection.identify``."""
        self.app: str | None = None
        """The app key this connection speaks for, set by ``connection.identify_app``. Final."""
        self.phone_sees_claude: Callable[[], bool] = lambda: True
        """Whether a paired phone may hear of Claude Code sessions (``[claude_code]
        send_to_phone``). Asked for each summary a phone connection would get."""
        self.shows_claude: Callable[[], bool] = lambda: True
        """Whether Claude Code sessions are listed at all (``[claude_code] show_sessions``).
        Asked for each mirrored summary: with it off, none is pushed to any connection."""
        self._writer = writer
        self._max_pending = max_pending
        self._queue: asyncio.Queue[bytes] = asyncio.Queue()
        self._closed = False
        self.gone = asyncio.Event()
        """Set when the peer is gone or the connection is closed. A long call watches it."""
        self._pump = asyncio.create_task(self._write_loop(), name="golem-client-writer")

    @property
    def closed(self) -> bool:
        return self._closed

    async def send(self, model: BaseModel) -> None:
        """Queue one response. Raises :class:`ConnectionResetError` once closed."""
        self.enqueue(model)

    def deliver(self, event: ChatEvent) -> None:
        """Queue one event notification. Same errors as :meth:`enqueue`. An app connection gets
        none: it receives responses only."""
        if self.app is not None:
            return
        self.enqueue(RpcNotification(params=event))

    def deliver_summary(self, summary: SessionSummary) -> None:
        """Queue one ``session.summary`` notification. Same errors as :meth:`enqueue`. An app
        connection gets none."""
        if self.app is not None:
            return
        if summary.external is not None:
            if not self.shows_claude():
                return
            if self.device is not None and not self.phone_sees_claude():
                return
        self.enqueue(SessionSummaryNotification(params=summary))

    def enqueue(self, model: BaseModel) -> None:
        """Queue one frame.

        Raises :class:`ConnectionResetError` when the connection is closed,
        or when the queue is full. A full queue also aborts the socket.
        """
        if self._closed:
            raise ConnectionResetError("connection closed")
        if self._queue.qsize() >= self._max_pending:
            log.warning("client fell %d frames behind; dropping it", self._max_pending)
            self.abort()
            raise ConnectionResetError("outbound queue overflow")
        self._queue.put_nowait(model.model_dump_json().encode("utf-8") + b"\n")

    async def flush(self, timeout: float) -> None:
        """Wait until every queued frame is written, or ``timeout`` passes."""
        if self._pump.done():
            return
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._queue.join(), timeout=timeout)

    def abort(self) -> None:
        """Close now. Queued frames are dropped."""
        self._closed = True
        self.gone.set()
        self._pump.cancel()
        self._writer.transport.abort()

    def close(self) -> None:
        """Stop the writer. Frames still queued are dropped."""
        self._closed = True
        self.gone.set()
        self._pump.cancel()

    async def _write_loop(self) -> None:
        try:
            while True:
                payload = await self._queue.get()
                try:
                    self._writer.write(payload)
                    await self._writer.drain()
                finally:
                    self._queue.task_done()
        except (ConnectionError, OSError):
            log.debug("client went away while writing")
            self._closed = True
            self.gone.set()
            _drop_queued(self._queue)


def _drop_queued(queue: asyncio.Queue[bytes]) -> None:
    while not queue.empty():
        queue.get_nowait()
        queue.task_done()


__all__ = ["MAX_PENDING_FRAMES", "ClientConnection", "StreamOut"]
