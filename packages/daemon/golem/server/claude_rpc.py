"""The ``claude.*`` methods of Claude Code support (ADR-065, Phase 24).

Step 24.1 fixes the names and shapes. Each handler answers one clear "not ready yet" error until
the ticket that builds it lands: 24.4 settings, 24.6 hooks, 24.7 live questions, 24.10 continue.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, NoReturn

from golem.claude_code import hooks
from golem.server.dispatcher import INTERNAL_ERROR, NOT_READY, RequestContext, RpcCallError
from golem_protocol.commands import (
    ClaudeContinueParams,
    ClaudeContinueResult,
    ClaudeHookParams,
    ClaudeHookResult,
    ClaudeHooksInstallParams,
    ClaudeHooksInstallResult,
    ClaudeHooksRemoveParams,
    ClaudeHooksRemoveResult,
    ClaudeHooksStatus,
    ClaudeHooksStatusParams,
    ClaudeHooksStatusResult,
    ClaudeSettingsGetParams,
    ClaudeSettingsGetResult,
    ClaudeSettingsSetParams,
    ClaudeSettingsSetResult,
)


def _run(action: Callable[[], dict[str, Any]]) -> ClaudeHooksStatus:
    try:
        return ClaudeHooksStatus(**action())
    except hooks.HooksError as error:
        raise RpcCallError(INTERNAL_ERROR, str(error)) from error


def _not_ready(method: str) -> NoReturn:
    raise RpcCallError(
        NOT_READY,
        f"{method} is not ready yet: Claude Code support is still being built.",
        {"reason": "not_ready"},
    )


async def claude_hook(ctx: RequestContext, params: ClaudeHookParams) -> ClaudeHookResult:
    del ctx, params
    _not_ready("claude.hook")


async def claude_settings_get(
    ctx: RequestContext, params: ClaudeSettingsGetParams
) -> ClaudeSettingsGetResult:
    del ctx, params
    _not_ready("claude.settings.get")


async def claude_settings_set(
    ctx: RequestContext, params: ClaudeSettingsSetParams
) -> ClaudeSettingsSetResult:
    del ctx, params
    _not_ready("claude.settings.set")


async def claude_hooks_status(
    ctx: RequestContext, params: ClaudeHooksStatusParams
) -> ClaudeHooksStatusResult:
    del ctx, params
    return ClaudeHooksStatusResult(status=_run(hooks.status))


async def claude_hooks_install(
    ctx: RequestContext, params: ClaudeHooksInstallParams
) -> ClaudeHooksInstallResult:
    del ctx, params
    return ClaudeHooksInstallResult(status=_run(hooks.install))


async def claude_hooks_remove(
    ctx: RequestContext, params: ClaudeHooksRemoveParams
) -> ClaudeHooksRemoveResult:
    del ctx, params
    return ClaudeHooksRemoveResult(status=_run(hooks.remove))


async def claude_continue(
    ctx: RequestContext, params: ClaudeContinueParams
) -> ClaudeContinueResult:
    del ctx, params
    _not_ready("claude.continue")


__all__ = [
    "claude_continue",
    "claude_hook",
    "claude_hooks_install",
    "claude_hooks_remove",
    "claude_hooks_status",
    "claude_settings_get",
    "claude_settings_set",
]
