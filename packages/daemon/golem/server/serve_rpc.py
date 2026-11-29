"""The keys of an app and the identity of a connection that speaks for one (ADR-064, step 21.7).

``serve.key.create|list|revoke`` are the owner's: ``golem serve keys`` calls them on the Unix
socket, and an app identity cannot (``APP_METHODS``). ``serve.key.check`` is what the gateway asks
with a presented key, and ``connection.identify_app`` names the key a connection speaks for.
"""

from __future__ import annotations

import sqlite3

from golem import app_keys
from golem.serve_limits import LimitRefused
from golem.serve_users import UserData
from golem.server.dispatcher import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    RequestContext,
    RpcCallError,
    principal_of,
)
from golem.store.app_keys import AppKey, AppKeyStore
from golem_protocol.commands import (
    AppKeyInfo,
    ConnectionIdentifyAppParams,
    ConnectionIdentifyAppResult,
    ServeKeyCheckParams,
    ServeKeyCheckResult,
    ServeKeyCreateParams,
    ServeKeyCreateResult,
    ServeKeyListParams,
    ServeKeyListResult,
    ServeKeyRevokeParams,
    ServeKeyRevokeResult,
    ServeUsageParams,
    ServeUsageResult,
    ServeUserDeleteParams,
    ServeUserDeleteResult,
    ServeUserExportParams,
    ServeUserExportResult,
    ServeWebhookDeliveriesParams,
    ServeWebhookDeliveriesResult,
)


def _store(ctx: RequestContext) -> AppKeyStore:
    store = ctx.state.app_keys
    if store is None:
        raise RpcCallError(INTERNAL_ERROR, "the key store is not ready")
    return store


def _info(key: AppKey) -> AppKeyInfo:
    return AppKeyInfo(
        id=key.id,
        name=key.name,
        kind=key.kind,
        created_at=key.created_at,
        last_used_at=key.last_used_at,
        revoked_at=key.revoked_at,
    )


async def serve_key_create(
    ctx: RequestContext, params: ServeKeyCreateParams
) -> ServeKeyCreateResult:
    store = _store(ctx)
    name = "".join(ch for ch in params.name if ch.isprintable()).strip()
    if not name:
        raise RpcCallError(INVALID_PARAMS, "a key needs a name")
    if await store.named(name):
        raise RpcCallError(INVALID_PARAMS, f"a key called {name} is already in use")
    key = app_keys.new_key()
    try:
        created = await store.add(
            name, app_keys.KIND_APP, app_keys.digest(key), ctx.state.clock().isoformat()
        )
    except sqlite3.IntegrityError as exc:
        raise RpcCallError(INTERNAL_ERROR, "the key could not be saved") from exc
    return ServeKeyCreateResult(key=key, info=_info(created))


async def serve_key_list(ctx: RequestContext, params: ServeKeyListParams) -> ServeKeyListResult:
    del params
    return ServeKeyListResult(keys=[_info(k) for k in await _store(ctx).list()])


async def serve_key_revoke(
    ctx: RequestContext, params: ServeKeyRevokeParams
) -> ServeKeyRevokeResult:
    store = _store(ctx)
    found = await store.get(params.key)
    if found is None:
        named = await store.named(params.key)
        if len(named) > 1:
            raise RpcCallError(INVALID_PARAMS, f"more than one key is called {params.key}")
        found = named[0] if named else None
    if found is None:
        raise RpcCallError(INVALID_PARAMS, f"there is no key {params.key}")
    revoked = await store.revoke(found.id, ctx.state.clock().isoformat())
    after = await store.get(found.id)
    assert after is not None
    return ServeKeyRevokeResult(key=_info(after), revoked=revoked)


async def serve_key_check(ctx: RequestContext, params: ServeKeyCheckParams) -> ServeKeyCheckResult:
    """Is the presented key good? The key is compared by digest and never logged or stored."""
    presented = params.key
    if app_keys.is_env_key(presented):
        return ServeKeyCheckResult(valid=True, id=app_keys.ENV_KEY_ID, kind=app_keys.KIND_APP)
    if not app_keys.well_formed(presented):
        return ServeKeyCheckResult(valid=False)
    store = _store(ctx)
    found = await store.find(app_keys.digest(presented))
    if found is None or found.revoked:
        return ServeKeyCheckResult(valid=False)
    await store.touch(found.id, ctx.state.clock())
    return ServeKeyCheckResult(valid=True, id=found.id, kind=found.kind)


async def connection_identify_app(
    ctx: RequestContext, params: ConnectionIdentifyAppParams
) -> ConnectionIdentifyAppResult:
    if not await app_keys.key_active(ctx.state.app_keys, params.key_id):
        raise RpcCallError(INVALID_PARAMS, "unknown or revoked key", {"reason": "invalid_key"})
    ctx.connection.app = params.key_id
    return ConnectionIdentifyAppResult()


def limit_refusal(refused: LimitRefused) -> RpcCallError:
    """A refused start as the error the gateway maps to ``429``: ``data.code`` is ``rate_limited``
    or ``budget_exceeded``, ``data.limit`` the setting that was reached and ``data.retry_after``
    the seconds to wait."""
    return RpcCallError(
        INVALID_PARAMS,
        refused.message,
        {"code": refused.code, "limit": refused.limit, "retry_after": refused.retry_after},
    )


async def serve_usage(ctx: RequestContext, params: ServeUsageParams) -> ServeUsageResult:
    """What one user, or the key of this connection, spent today (UTC), and the limits.

    The key is the connection's own: an app never reads another key's figures. Without a
    ``principal`` the answer is the key's, so this is the one app method that needs none."""
    limits = ctx.state.serve_limits
    key_id = ctx.connection.app
    if limits is None or key_id is None:
        raise RpcCallError(INVALID_PARAMS, "usage is read by an app key in serve mode")
    day, cost, shown, remaining = await limits.usage_of(params.principal, key_id)
    return ServeUsageResult(
        user=params.principal, day=day, cost_usd=cost, limits=shown, remaining_usd=remaining
    )


async def serve_webhook_deliveries(
    ctx: RequestContext, params: ServeWebhookDeliveriesParams
) -> ServeWebhookDeliveriesResult:
    """The latest webhook deliveries of the runs this key started, newest first, so an operator
    sees what is stuck. A key never reads another key's. No ``principal``: a delivery belongs to
    the key, not to one user."""
    key_id = ctx.connection.app
    runs = None if ctx.state.workflows is None else ctx.state.workflows.runs
    if key_id is None or runs is None:
        raise RpcCallError(INVALID_PARAMS, "deliveries are read by an app key in serve mode")
    outbox = runs.outbox
    if outbox is None:
        return ServeWebhookDeliveriesResult(deliveries=[])
    return ServeWebhookDeliveriesResult(
        deliveries=await outbox.list_for_key(key_id, params.status, params.limit)
    )


def _user_data(ctx: RequestContext) -> tuple[UserData, str]:
    """The user data service and the key of this connection, or the refusal."""
    data = ctx.state.user_data
    key_id = ctx.connection.app
    if data is None or key_id is None:
        raise RpcCallError(INVALID_PARAMS, "users are read and deleted by an app key in serve mode")
    return data, key_id


async def serve_user_delete(
    ctx: RequestContext, params: ServeUserDeleteParams
) -> ServeUserDeleteResult:
    """Delete everything golem holds about one user of this key: their runs (cancelled first), run
    events, reviews, chats, idempotency records, webhook deliveries and output files. Model calls
    stay as numbers with no user. A user of another key is not touched, and a user with nothing
    left answers with counts of 0."""
    data, key_id = _user_data(ctx)
    principal = principal_of(ctx, params.principal)
    assert principal is not None
    return ServeUserDeleteResult(user=principal, counts=await data.delete_user(key_id, principal))


async def serve_user_export(
    ctx: RequestContext, params: ServeUserExportParams
) -> ServeUserExportResult:
    """One page of what golem holds about one user of this key. The first page of ``runs`` writes
    the audit line of the export."""
    data, key_id = _user_data(ctx)
    principal = principal_of(ctx, params.principal)
    assert principal is not None
    try:
        if params.part == "runs":
            if params.after is None:
                data.audit_export(key_id, principal, await data.counts_of(key_id, principal))
            items, more = await data.export_runs(key_id, principal, params.after, params.limit)
        elif params.part == "chats":
            items, more = await data.export_chats(key_id, principal, params.after, params.limit)
        else:
            items, more = [await data.export_usage(key_id, principal)], None
    except ValueError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return ServeUserExportResult(items=items, next=more)


__all__ = [
    "connection_identify_app",
    "serve_key_check",
    "serve_key_create",
    "serve_key_list",
    "serve_key_revoke",
    "serve_usage",
    "serve_user_delete",
    "serve_user_export",
    "serve_webhook_deliveries",
]
