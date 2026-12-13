"""``group.*`` and ``session.move``: the groups a person keeps their sessions in (ADR-069)."""

from __future__ import annotations

from datetime import UTC, datetime

from golem.server.dispatcher import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    SESSION_NOT_FOUND,
    RequestContext,
    RpcCallError,
)
from golem.store.groups import (
    MAX_NAME,
    BlankNameError,
    GroupNotFoundError,
    NameTakenError,
    SessionGroupRecord,
    SessionGroups,
    SessionMissingError,
)
from golem_protocol.commands import (
    GroupCreateParams,
    GroupCreateResult,
    GroupDeleteParams,
    GroupDeleteResult,
    GroupListParams,
    GroupListResult,
    GroupRenameParams,
    GroupRenameResult,
    GroupsChanged,
    SessionGroup,
    SessionMoveParams,
    SessionMoveResult,
)
from golem_protocol.rpc import GroupsChangedNotification

__all__ = ["group_create", "group_delete", "group_list", "group_rename", "session_move"]


def _groups(ctx: RequestContext) -> SessionGroups:
    groups = ctx.state.groups
    if groups is None:
        raise RpcCallError(INTERNAL_ERROR, "groups are not ready")
    return groups


def _shape(record: SessionGroupRecord) -> SessionGroup:
    return SessionGroup(id=record.group_id, name=record.name, position=record.position)


async def _announce(ctx: RequestContext) -> None:
    groups = [_shape(record) for record in await _groups(ctx).list()]
    ctx.state.broadcast(GroupsChangedNotification(params=GroupsChanged(groups=groups)))


def _name_error(exc: Exception) -> RpcCallError:
    if isinstance(exc, BlankNameError):
        return RpcCallError(INVALID_PARAMS, "The name is empty.", {"reason": "name_blank"})
    if isinstance(exc, NameTakenError):
        return RpcCallError(
            INVALID_PARAMS, "Another group has this name.", {"reason": "name_taken"}
        )
    return RpcCallError(
        INVALID_PARAMS,
        f"A group name is at most {MAX_NAME} characters.",
        {"reason": "name_too_long"},
    )


def _missing() -> RpcCallError:
    return RpcCallError(INVALID_PARAMS, "group not found", {"reason": "group_not_found"})


async def group_list(ctx: RequestContext, _params: GroupListParams) -> GroupListResult:
    return GroupListResult(groups=[_shape(record) for record in await _groups(ctx).list()])


async def group_create(ctx: RequestContext, params: GroupCreateParams) -> GroupCreateResult:
    try:
        record = await _groups(ctx).create(params.name, datetime.now(UTC).isoformat())
    except (BlankNameError, NameTakenError, ValueError) as exc:
        raise _name_error(exc) from exc
    await _announce(ctx)
    return GroupCreateResult(group=_shape(record))


async def group_rename(ctx: RequestContext, params: GroupRenameParams) -> GroupRenameResult:
    try:
        record = await _groups(ctx).rename(params.group_id, params.name)
    except GroupNotFoundError as exc:
        raise _missing() from exc
    except (BlankNameError, NameTakenError, ValueError) as exc:
        raise _name_error(exc) from exc
    await _announce(ctx)
    return GroupRenameResult(group=_shape(record))


async def group_delete(ctx: RequestContext, params: GroupDeleteParams) -> GroupDeleteResult:
    try:
        members = await _groups(ctx).delete(params.group_id)
    except GroupNotFoundError as exc:
        raise _missing() from exc
    sessions = ctx.state.sessions
    if sessions is not None:
        for session_id in members:
            await sessions.touch(session_id)
    await _announce(ctx)
    return GroupDeleteResult()


async def session_move(ctx: RequestContext, params: SessionMoveParams) -> SessionMoveResult:
    try:
        changed = await _groups(ctx).move(params.session_id, params.group_id)
    except GroupNotFoundError as exc:
        raise _missing() from exc
    except SessionMissingError as exc:
        raise RpcCallError(SESSION_NOT_FOUND, "session not found") from exc
    sessions = ctx.state.sessions
    if changed and sessions is not None:
        await sessions.touch(params.session_id)
    return SessionMoveResult()
