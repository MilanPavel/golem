"""JSON-RPC dispatch. Handlers run as tasks, so a slow command does not block the next line."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, cast

from pydantic import BaseModel, ValidationError

from golem.app_keys import key_active
from golem.modes import REFUSED_FOR_APP, REFUSED_IN_SERVE, refused, refused_for_app
from golem.server.connection import ClientConnection
from golem.server.state import DaemonState
from golem_protocol.rpc import RpcErrorBody, RpcFailure, RpcRequest, RpcSuccess

log = logging.getLogger("golem.server")

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
PROTOCOL_MISMATCH = -32001
HELLO_REQUIRED = -32002
SESSION_NOT_FOUND = -32003
SESSION_BUSY = -32004
MODEL_NOT_CONFIGURED = -32005
RUN_NOT_FOUND = -32006
MESSAGE_NOT_FOUND = -32007
KEYCHAIN_UNAVAILABLE = -32008
MODEL_PULL_FAILED = -32009
APPROVAL_NOT_FOUND = -32010
INVALID_TOOL_ARGS = -32011
ARTIFACT_NOT_FOUND = -32012
SKILL_NOT_FOUND = -32013
KEY_REJECTED = -32014
KEY_UNCHECKED = -32015
OLLAMA_FAILED = -32016
BUDGET_SPENT = -32017
LOCAL_ONLY = -32018
DEVICE_REFUSED = -32021
"""An unknown or revoked device: ``connection.identify``, or any call on its connection."""
NOT_LOCAL = -32022
"""``fs.choose_folder`` or ``fs.reveal`` from a page that is not on the daemon's Mac."""
UNSUPPORTED = -32023
"""``fs.choose_folder`` or ``fs.reveal`` on a platform that is not macOS."""
BUSY = -32024
"""``fs.choose_folder`` while another folder dialog is open."""
NOT_A_REPO = -32025
"""``session.create`` with a ``branch`` for a folder that is not in a git repository."""
BRANCH_SWITCH_FAILED = -32026
"""``session.create`` with a ``branch`` that git could not switch to."""
HELPER_CONFLICT = -32027
"""``helper.apply`` for a file that changed since the worker copied it; ``data.path`` names it."""

ASK_CANCELLED = -32028
"""``workflow.propose`` stopped by ``workflow.propose.cancel``; the page does not show an error."""

NOT_READY = -32030
"""A ``claude.*`` method whose ticket has not landed yet (ADR-065).

``data.reason`` is ``not_ready``.
"""

DRAIN_TIMEOUT_SECONDS = 5.0
REVOKED_FLUSH_SECONDS = 1.0


class RpcCallError(Exception):
    """A handler rejected the call with a JSON-RPC error."""

    def __init__(self, code: int, message: str, data: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.data = data


@dataclass(frozen=True, slots=True)
class RequestContext:
    """What a handler may touch."""

    state: DaemonState
    connection: ClientConnection


def principal_of(ctx: RequestContext, sent: str | None) -> str | None:
    """The principal a call acts for: the one place a handler learns it (ADR-064).

    A connection that speaks for an app key must send one, so a missing principal is
    ``invalid params``. The owner's own connection may send one to see only that person's things,
    or none (None) to see everything. Every lookup of a run or a session then takes this value:
    another principal's id answers as an unknown one."""
    if ctx.connection.app is not None and sent is None:
        raise RpcCallError(INVALID_PARAMS, "principal is required")
    return sent


@dataclass(frozen=True, slots=True)
class Method:
    """A typed command handler."""

    name: str
    params_model: type[BaseModel]
    requires_hello: bool
    call: Callable[..., Awaitable[BaseModel]]


def _empty_tasks() -> set[asyncio.Task[None]]:
    return set()


@dataclass
class Dispatcher:
    """Routes one NDJSON line to a :class:`Method` and writes the response."""

    methods: Mapping[str, Method]
    _tasks: set[asyncio.Task[None]] = field(default_factory=_empty_tasks)

    def spawn(self, state: DaemonState, connection: ClientConnection, raw: bytes) -> None:
        task = asyncio.create_task(self._dispatch(state, connection, raw), name="golem-rpc")
        self._tasks.add(task)
        task.add_done_callback(self._finished)

    async def drain(self, timeout: float = DRAIN_TIMEOUT_SECONDS) -> None:
        """Wait for handler tasks, then cancel anything still running."""
        deadline = asyncio.get_running_loop().time() + timeout
        while self._tasks:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                break
            await asyncio.wait(set(self._tasks), timeout=remaining)
        for task in list(self._tasks):
            task.cancel()
        if self._tasks:
            await asyncio.wait(set(self._tasks))

    def _finished(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            log.error("request failed", exc_info=exc)

    async def _dispatch(self, state: DaemonState, connection: ClientConnection, raw: bytes) -> None:
        try:
            await self._handle(state, connection, raw)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("unhandled request error")

    async def _handle(self, state: DaemonState, connection: ClientConnection, raw: bytes) -> None:
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            await send_failure(connection, PARSE_ERROR, "parse error", None)
            return
        request_id = _request_id(payload)
        try:
            request = RpcRequest.model_validate(payload)
        except ValidationError:
            await send_failure(connection, INVALID_REQUEST, "invalid request", request_id)
            return
        if connection.device is not None and not await _device_active(state, connection.device):
            await send_failure(
                connection, DEVICE_REFUSED, "device revoked", request.id, {"reason": "revoked"}
            )
            await connection.flush(REVOKED_FLUSH_SECONDS)
            connection.abort()
            return
        method = self.methods.get(request.method)
        if method is None:
            await send_failure(connection, METHOD_NOT_FOUND, "method not found", request.id)
            return
        if connection.app is not None:
            not_for_app = refused_for_app(request.method)
            if not_for_app is not None:
                await send_failure(connection, REFUSED_FOR_APP, not_for_app, request.id)
                return
            if not await key_active(state.app_keys, connection.app):
                await send_failure(
                    connection, REFUSED_FOR_APP, "key revoked", request.id, {"reason": "revoked"}
                )
                await connection.flush(REVOKED_FLUSH_SECONDS)
                connection.abort()
                return
        why = refused(state.caps, request.method)
        if why is not None:
            await send_failure(connection, REFUSED_IN_SERVE, why, request.id)
            return
        if method.requires_hello and not connection.welcomed:
            await send_failure(connection, HELLO_REQUIRED, "hello required", request.id)
            return
        raw_params: dict[str, Any] = {} if request.params is None else request.params
        try:
            params = method.params_model.model_validate(raw_params)
        except ValidationError:
            await send_failure(connection, INVALID_PARAMS, "invalid params", request.id)
            return
        ctx = RequestContext(state=state, connection=connection)
        try:
            result = await method.call(ctx, params)
        except RpcCallError as exc:
            await send_failure(connection, exc.code, str(exc), request.id, exc.data)
            return
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("handler %s failed", request.method)
            await send_failure(connection, INTERNAL_ERROR, "internal error", request.id)
            return
        success = RpcSuccess(result=result.model_dump(mode="json"), id=request.id)
        try:
            await connection.send(success)
        except (ConnectionError, OSError):
            log.debug("client went away before the response was written")


async def _device_active(state: DaemonState, device: str) -> bool:
    return state.devices is not None and await state.devices.active(device)


def _request_id(payload: object) -> str | int | None:
    if not isinstance(payload, dict):
        return None
    raw = cast(dict[str, object], payload)
    request_id = raw.get("id")
    if isinstance(request_id, bool) or not isinstance(request_id, str | int):
        return None
    return request_id


async def send_failure(
    connection: ClientConnection,
    code: int,
    message: str,
    request_id: str | int | None,
    data: dict[str, Any] | None = None,
) -> None:
    failure = RpcFailure(
        error=RpcErrorBody(code=code, message=message, data=data),
        id=request_id,
    )
    try:
        await connection.send(failure)
    except (ConnectionError, OSError):
        log.debug("client went away before the error was written")
