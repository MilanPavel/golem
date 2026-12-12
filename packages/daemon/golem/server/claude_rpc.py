"""The ``claude.*`` methods of Claude Code support (ADR-065, Phase 24).

Step 24.1 fixed the names and shapes. Step 24.4 built the settings, step 24.6 the hooks, step
24.7 the live questions and step 24.10 continue.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

from golem.claude_code import hooks
from golem.claude_code.resume import ContinueError, Resumer, Started, resumer_for
from golem.config import ClaudeCodeSettings, load_settings
from golem.config_edit import RawConflictError, set_keys
from golem.models.router import ModelConfigError
from golem.server.dispatcher import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    MODEL_NOT_CONFIGURED,
    NOT_READY,
    SESSION_BUSY,
    RequestContext,
    RpcCallError,
)
from golem.server.file_rpc import file_failed
from golem.sessions.manager import BudgetSpentError, SessionBusyError
from golem.store.files import FileError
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
    ClaudeSettings,
    ClaudeSettingsGetParams,
    ClaudeSettingsGetResult,
    ClaudeSettingsSetParams,
    ClaudeSettingsSetResult,
)

log = logging.getLogger(__name__)


async def _run(ctx: RequestContext, action: Callable[[Path], dict[str, Any]]) -> ClaudeHooksStatus:
    """Run a hooks action on Claude Code's folder: ``[claude_code].config_dir``, else
    ``CLAUDE_CONFIG_DIR``, else ``~/.claude``."""
    folder = hooks.claude_config_dir((await _read(ctx)).config_dir)
    try:
        return ClaudeHooksStatus(**await asyncio.to_thread(action, folder))
    except hooks.HooksError as error:
        raise RpcCallError(INTERNAL_ERROR, str(error)) from error


async def claude_hook(ctx: RequestContext, params: ClaudeHookParams) -> ClaudeHookResult:
    """One hook event of Claude Code (ADR-065, step 24.7). A permission question waits here for
    its answer, up to ``wait_seconds``. Nothing goes wrong for Claude Code: when golem cannot
    answer, the result has no decision and the terminal asks."""
    questions = ctx.state.claude_questions
    if questions is None:
        return ClaudeHookResult()
    try:
        return await questions.hook(params.event, params.payload, ctx.connection.gone)
    except Exception:
        log.exception("claude.hook %s failed; Claude Code goes on without golem", params.event)
        return ClaudeHookResult()


def _shown(settings: ClaudeCodeSettings) -> ClaudeSettings:
    return ClaudeSettings(**settings.model_dump())


async def _read(ctx: RequestContext) -> ClaudeSettings:
    paths = ctx.state.paths
    loaded = await asyncio.to_thread(load_settings, home=paths.home, project_dir=paths.home)
    return _shown(loaded.claude_code)


async def claude_settings_get(
    ctx: RequestContext, params: ClaudeSettingsGetParams
) -> ClaudeSettingsGetResult:
    del params
    return ClaudeSettingsGetResult(settings=await _read(ctx))


async def claude_settings_set(
    ctx: RequestContext, params: ClaudeSettingsSetParams
) -> ClaudeSettingsSetResult:
    """Write the whole ``[claude_code]`` section, then start or stop the watcher to match.

    ``config_dir`` null removes the key, so ``CLAUDE_CONFIG_DIR`` and ``~/.claude`` apply again.
    """
    values = params.settings.model_dump()
    config_file = ctx.state.paths.config_file
    try:
        await asyncio.to_thread(set_keys, config_file, {"claude_code": values})
    except (RawConflictError, ValueError) as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except OSError as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write {config_file}: {exc}") from exc
    log.info("claude code settings saved")
    if ctx.state.claude_settings_changed is not None:
        ctx.state.claude_settings_changed()
    if ctx.state.claude_mirror is not None:
        ctx.state.claude_mirror.apply()
    return ClaudeSettingsSetResult(settings=await _read(ctx))


async def claude_hooks_status(
    ctx: RequestContext, params: ClaudeHooksStatusParams
) -> ClaudeHooksStatusResult:
    del params
    return ClaudeHooksStatusResult(status=await _run(ctx, hooks.status))


async def claude_hooks_install(
    ctx: RequestContext, params: ClaudeHooksInstallParams
) -> ClaudeHooksInstallResult:
    del params
    return ClaudeHooksInstallResult(status=await _run(ctx, hooks.install))


async def claude_hooks_remove(
    ctx: RequestContext, params: ClaudeHooksRemoveParams
) -> ClaudeHooksRemoveResult:
    del params
    return ClaudeHooksRemoveResult(status=await _run(ctx, hooks.remove))


async def claude_continue(
    ctx: RequestContext, params: ClaudeContinueParams
) -> ClaudeContinueResult:
    """Go on with an ended Claude Code session: see :mod:`golem.claude_code.resume`."""
    mirror, sessions = ctx.state.claude_mirror, ctx.state.sessions
    if mirror is None or sessions is None:
        raise RpcCallError(
            NOT_READY, "Claude Code sessions are not available here.", {"reason": "not_ready"}
        )
    resumer = resumer_for(mirror, sessions, ctx.state.user_home)
    try:
        started = await continue_session(ctx, resumer, params)
    except ContinueError as error:
        code = SESSION_BUSY if error.reason in ("open_in_terminal", "working") else INVALID_PARAMS
        raise RpcCallError(code, str(error), {"reason": error.reason}) from error
    except FileError as exc:
        raise file_failed(exc) from exc
    except ModelConfigError as exc:
        raise RpcCallError(MODEL_NOT_CONFIGURED, str(exc)) from exc
    except (SessionBusyError, BudgetSpentError) as exc:
        raise RpcCallError(SESSION_BUSY, str(exc)) from exc
    return ClaudeContinueResult(session_id=started.session_id)


async def continue_session(
    ctx: RequestContext, resumer: Resumer, params: ClaudeContinueParams
) -> Started:
    paths = ctx.state.paths
    loaded = await asyncio.to_thread(load_settings, home=paths.home, project_dir=paths.home)
    return await resumer.run(
        loaded.claude_code,
        params.session_id,
        params.text,
        params.via,
        params.model_profile,
        params.files,
    )


__all__ = [
    "claude_continue",
    "claude_hook",
    "claude_hooks_install",
    "claude_hooks_remove",
    "claude_hooks_status",
    "claude_settings_get",
    "claude_settings_set",
]
