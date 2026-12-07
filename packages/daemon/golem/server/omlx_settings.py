"""``omlx.settings.get`` and ``omlx.settings.set``: the ``[omlx]`` settings for the web.

Works like ``ollama.settings.*``: a write checks the values with the settings model first, so a
wrong value comes back as a field error and nothing is written, and the file keeps its comments.
After a write the running daemon gets the new table at once; a server golem started keeps its
port until it stops. The concurrency and models folder come from oMLX's own
``~/.omlx/settings.json``, which golem only reads.
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from golem.config import OmlxSettings, load_settings
from golem.config_edit import RawConflictError, set_keys
from golem.models.router import OMLX_BASE_URL
from golem.server.dispatcher import INTERNAL_ERROR, RequestContext, RpcCallError
from golem_protocol.commands import (
    ConfigError,
    OmlxSettingsGetParams,
    OmlxSettingsSetParams,
    OmlxSettingsSetResult,
    OmlxSettingsValues,
)

log = logging.getLogger(__name__)

_KEYS = {"base_url", "port", "api_key_env", "start", "idle_stop_minutes"}
_AT_ONCE = ("max_concurrent_requests", "max_num_seqs", "max_concurrency")
_MODEL_DIRS = ("model_dir", "models_dir", "model_directory")


def _find(data: object, names: tuple[str, ...]) -> object | None:
    """The first value under one of ``names``, at the top or one table down."""
    if not isinstance(data, dict):
        return None
    table: dict[str, Any] = data  # pyright: ignore[reportUnknownVariableType]
    for name in names:
        if name in table:
            return table[name]
    for value in table.values():
        if isinstance(value, dict):
            nested: dict[str, Any] = value  # pyright: ignore[reportUnknownVariableType]
            for name in names:
                if name in nested:
                    return nested[name]
    return None


def read_own_settings(path: Path) -> tuple[int | None, str | None]:
    """``(at_once, models_dir)`` from oMLX's settings file, null for what it does not say."""
    try:
        data: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    at_once = _find(data, _AT_ONCE)
    models = _find(data, _MODEL_DIRS)
    if isinstance(models, list) and models:
        models = models[0]  # pyright: ignore[reportUnknownVariableType]
    return (
        at_once if isinstance(at_once, int) and not isinstance(at_once, bool) else None,
        models if isinstance(models, str) and models else None,
    )


async def _values(ctx: RequestContext) -> OmlxSettingsValues:
    paths = ctx.state.paths
    settings = await asyncio.to_thread(load_settings, home=paths.home, project_dir=paths.home)
    omlx = settings.omlx
    base = omlx.base_url or OMLX_BASE_URL
    running = False
    started = False
    local = ctx.state.local_servers
    if local is not None and local.omlx is not None:
        server = local.omlx.get("omlx", base)
        if server is not None:
            running = await server.probe()
            started = running and server.owner == "golem"
    at_once, models_dir = await asyncio.to_thread(
        read_own_settings, Path.home() / ".omlx" / "settings.json"
    )
    return OmlxSettingsValues(
        base_url=omlx.base_url,
        port=omlx.port,
        api_key_env=omlx.api_key_env,
        start=omlx.start,
        idle_stop_minutes=omlx.idle_stop_minutes,
        started_by_golem=started,
        running=running,
        at_once=at_once,
        models_dir=models_dir,
    )


async def omlx_settings_get(
    ctx: RequestContext, _params: OmlxSettingsGetParams
) -> OmlxSettingsValues:
    return await _values(ctx)


async def omlx_settings_set(
    ctx: RequestContext, params: OmlxSettingsSetParams
) -> OmlxSettingsSetResult:
    patch = params.model_dump(exclude_none=True)
    current = (await _values(ctx)).model_dump(include=_KEYS, exclude_none=True)
    try:
        OmlxSettings.model_validate({**current, **patch})
    except ValidationError as exc:
        return OmlxSettingsSetResult(
            ok=False,
            errors=[
                ConfigError(
                    path=f"omlx.{'.'.join(str(part) for part in error['loc'])}",
                    message=error["msg"],
                )
                for error in exc.errors()
            ],
        )
    config_file = ctx.state.paths.config_file
    try:
        if patch:
            await asyncio.to_thread(set_keys, config_file, {"omlx": patch})
    except (RawConflictError, ValueError) as exc:
        return OmlxSettingsSetResult(ok=False, errors=[ConfigError(message=str(exc))])
    except OSError as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write {config_file}: {exc}") from exc
    ctx.state.apply_ollama()
    log.info("omlx settings saved keys=%s", sorted(patch))
    return OmlxSettingsSetResult(ok=True, values=await _values(ctx))
