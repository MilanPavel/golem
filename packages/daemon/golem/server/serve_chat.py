"""``serve.chat.run``: one stateless chat completion of an app's agent (ADR-064, step 21.11).

The call makes a short session owned by the principal, seeds it with the history the caller sent,
runs the last user message, and answers when the turn ends. The text the assistant writes goes to
the calling connection only, as ``event`` notifications of type ``message.delta``. An app
connection gets no other event (``ClientConnection.deliver``), so this handler attaches its own
target to the session and forwards just those. A connection that closes cancels the turn.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from typing import Literal

from golem.models.router import CALL_OPTION, STOP_OPTION, ModelConfigError
from golem.serve_limits import LimitRefused
from golem.server import serve_pictures
from golem.server.agents_edit import agent_infos
from golem.server.dispatcher import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    MODEL_NOT_CONFIGURED,
    RequestContext,
    RpcCallError,
    principal_of,
)
from golem.server.serve_rpc import limit_refusal
from golem.sessions.manager import RunNotFoundError, SessionBusyError
from golem.tools.registry import ToolError
from golem_protocol.commands import (
    ServeChatRunParams,
    ServeChatRunResult,
    ServeChatUsage,
)
from golem_protocol.events import ChatEvent, MessageDeltaData, MessageDeltaEvent
from golem_protocol.rpc import RpcNotification

log = logging.getLogger("golem.server")

LENGTH_STOPS = frozenset({"length", "max_tokens", "max_output_tokens"})
"""The ``stop_reason`` values of a model call that ran out of output."""


class _Turn:
    """Where the events of one session go: the text to the connection, the rest into counts."""

    def __init__(self, ctx: RequestContext) -> None:
        self._connection = ctx.connection
        self.done = asyncio.Event()
        self.text = ""
        self.input_tokens = 0
        self.output_tokens = 0
        self.stop_reason: str | None = None
        self.failure: str | None = None
        self.failure_code: str | None = None
        self.cancelled = False
        self._message: str | None = None
        self._seen: set[str] = set()

    def deliver(self, event: ChatEvent) -> None:
        match event.type:
            case "message.delta":
                self._say(event.data.message_id, event.data.text, event)
            case "message.completed":
                # A model that does not stream sends its whole answer here, once.
                if event.data.role == "assistant" and event.data.message_id not in self._seen:
                    self._say(event.data.message_id, event.data.text, event)
            case "model.call.completed":
                usage = event.data.usage
                if usage is not None:
                    self.input_tokens += sum(
                        n or 0 for n in (usage.input, usage.cache_read, usage.cache_write)
                    )
                    self.output_tokens += usage.output or 0
                self.stop_reason = event.data.stop_reason
            case "run.completed":
                self.done.set()
            case "run.failed":
                self.failure = event.data.message
                self.failure_code = event.data.code
                self.done.set()
            case "run.cancelled":
                self.cancelled = True
                self.done.set()
            case _:
                pass

    def _say(self, message_id: str, text: str, event: ChatEvent) -> None:
        """Send ``text`` of assistant message ``message_id`` to the caller as a delta."""
        if text == "":
            return
        # Two assistant messages of one turn (a reply before a tool call, and after) read as two
        # paragraphs.
        gap = "\n\n" if self._message not in (None, message_id) else ""
        self._message = message_id
        self._seen.add(message_id)
        self.text += gap + text
        delta = MessageDeltaEvent(
            seq=event.seq,
            session_id=event.session_id,
            run_id=event.run_id or "none",
            ts=event.ts,
            type="message.delta",
            data=MessageDeltaData(message_id=message_id, text=gap + text),
        )
        self._connection.enqueue(RpcNotification(params=delta))


def _history(
    params: ServeChatRunParams,
) -> tuple[list[tuple[Literal["user", "assistant"], str]], str, str]:
    """The seeded turns, the text of the turn to run, and the caller's instructions."""
    last = params.messages[-1]
    if last.role != "user":
        raise RpcCallError(
            INVALID_PARAMS, "the last message must be a user message", {"reason": "last_not_user"}
        )
    turns: list[tuple[Literal["user", "assistant"], str]] = []
    system: list[str] = []
    for message in params.messages[:-1]:
        if message.role == "system":
            system.append(message.text)
        else:
            turns.append((message.role, message.text))
    return turns, last.text, "\n\n".join(t for t in system if t != "")


def _call_options(
    ctx: RequestContext, params: ServeChatRunParams, agent_max_tokens: int | None
) -> dict[str, float | str]:
    """The caller's ``temperature``, ``top_p``, ``max_tokens`` and ``stop`` as session options.

    The smaller of the caller's ``max_tokens`` and the agent's own ``max-tokens`` is the limit
    of each model call. A field this model cannot take is refused, naming the field.
    """
    given = {
        "temperature": params.temperature,
        "top_p": params.top_p,
        "max_tokens": params.max_tokens,
        "stop": params.stop,
    }
    names = [name for name, value in given.items() if value is not None]
    sessions = ctx.state.sessions
    if names and sessions is not None:
        router = sessions.router
        refused = router.unsupported_call_option(router.profile_name, names)
        if refused is not None:
            field, why = refused
            raise RpcCallError(
                INVALID_PARAMS,
                f"{field}: {why}",
                {"reason": "unsupported_parameter", "field": field},
            )
    options: dict[str, float | str] = {}
    if names:
        options[CALL_OPTION] = "1"
    if params.temperature is not None:
        options["temperature"] = params.temperature
    if params.top_p is not None:
        options["top_p"] = params.top_p
    limits = [n for n in (params.max_tokens, agent_max_tokens) if n is not None]
    if params.max_tokens is not None and limits:
        options["num_predict"] = min(limits)
    if params.stop:
        options[STOP_OPTION] = json.dumps(params.stop)
    return options


async def serve_chat_run(ctx: RequestContext, params: ServeChatRunParams) -> ServeChatRunResult:
    """The turn, under the limits of ``[serve.limits]``: a place among the runs at once, taken
    before anything is made and given back when the turn ends, and the money limits, checked
    before it starts and again when it failed on a spent budget."""
    limits = ctx.state.serve_limits
    user = principal_of(ctx, params.principal)
    if limits is None or user is None:
        return await _chat_turn(ctx, params)
    try:
        await limits.check_start(user, ctx.connection.app)
        slot = limits.reserve(user)
    except LimitRefused as refused:
        raise limit_refusal(refused) from refused
    try:
        return await _chat_turn(ctx, params)
    except RpcCallError as error:
        if error.data is not None and error.data.get("code") == "budget_spent":
            # A money limit was reached between two model calls of the turn.
            try:
                await limits.check_start(user, ctx.connection.app)
            except LimitRefused as refused:
                raise limit_refusal(refused) from refused
        raise
    finally:
        slot.release()


async def _chat_turn(ctx: RequestContext, params: ServeChatRunParams) -> ServeChatRunResult:
    principal = principal_of(ctx, params.principal)
    if principal is None:
        raise RpcCallError(INVALID_PARAMS, "principal is required")
    sessions = ctx.state.sessions
    if sessions is None:
        raise RpcCallError(INTERNAL_ERROR, "sessions are not ready")
    # The same filter as GET /v1/models: an agent of the app itself, valid and trusted.
    found = next(
        (
            (info, agent)
            for info, agent in await agent_infos(ctx, None)
            if info.name == params.model
            and info.origin == "user"
            and not info.errors
            and info.trusted
        ),
        None,
    )
    if found is None:
        raise RpcCallError(
            INVALID_PARAMS, f"there is no agent named {params.model}", {"reason": "model_not_found"}
        )
    info, agent = found
    turns, text, extra = _history(params)
    pictures = await serve_pictures.check(ctx, principal, params.messages[-1].images)
    options = _call_options(ctx, params, agent.limits.max_tokens)
    origin = f"app:{ctx.connection.app}"
    try:
        session_id = await sessions.start_agent_chat(
            agent,
            info.origin,
            turns,
            extra=extra,
            principal=principal,
            origin=origin,
            traceparent=params.traceparent,
            options=options,
        )
    except ModelConfigError as exc:
        raise RpcCallError(MODEL_NOT_CONFIGURED, str(exc)) from exc
    except ToolError as exc:
        raise RpcCallError(
            INVALID_PARAMS, str(exc), {"reason": "model_not_found", "unavailable": True}
        ) from exc
    turn = _Turn(ctx)
    try:
        await sessions.attach(session_id, 0, turn, principal)
        try:
            files = await serve_pictures.keep(ctx, session_id, pictures)
            run_id = await sessions.send(session_id, text, files=files)
        except ModelConfigError as exc:
            raise RpcCallError(MODEL_NOT_CONFIGURED, str(exc)) from exc
        except SessionBusyError as exc:
            raise RpcCallError(INTERNAL_ERROR, "the session is busy") from exc
        waiting = asyncio.ensure_future(turn.done.wait())
        gone = asyncio.ensure_future(ctx.connection.gone.wait())
        try:
            await asyncio.wait({waiting, gone}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            waiting.cancel()
            gone.cancel()
        if not turn.done.is_set():
            # The caller hung up (or this task was cancelled): stop the turn, keep the session.
            with contextlib.suppress(RunNotFoundError):
                await asyncio.shield(sessions.cancel(run_id))
            raise RpcCallError(INTERNAL_ERROR, "the caller went away")
    finally:
        sessions.detach(session_id, turn)
    if turn.failure is not None:
        if turn.failure_code == "unsupported_parameter":
            field = turn.failure.partition(":")[0]
            raise RpcCallError(
                INVALID_PARAMS,
                turn.failure,
                {"reason": "unsupported_parameter", "field": field},
            )
        raise RpcCallError(
            INTERNAL_ERROR, turn.failure, {"reason": "run_failed", "code": turn.failure_code}
        )
    if turn.cancelled:
        raise RpcCallError(INTERNAL_ERROR, "the turn was cancelled", {"reason": "cancelled"})
    return ServeChatRunResult(
        session_id=session_id,
        text=turn.text,
        finish_reason="length" if turn.stop_reason in LENGTH_STOPS else "stop",
        usage=ServeChatUsage(prompt_tokens=turn.input_tokens, completion_tokens=turn.output_tokens),
    )


__all__ = ["serve_chat_run"]
