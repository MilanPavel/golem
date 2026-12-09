"""The models in memory now, asked of engines that already answer (``model.loaded``).

This is read-only. It never starts an engine, never touches an idle timer, never loads a model
and never reads a key: for each local Ollama and oMLX provider it makes one ``GET`` (Ollama
``/api/ps``, oMLX ``/v1/models/status``) with a one second limit. An engine that is down, slow
or refuses the call gives no rows and no error.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Literal, cast

import httpx

from golem.models.engine import OLLAMA, OMLX, EngineProfile
from golem.models.locality import is_local
from golem.models.router import OLLAMA_BASE_URL, OMLX_BASE_URL, ModelRouter

log = logging.getLogger(__name__)

TIMEOUT = 1.0


@dataclass(frozen=True, slots=True)
class LoadedRow:
    ref: str
    engine: Literal["ollama", "omlx"]
    bytes: int
    used_at: str | None = None
    expires_at: str | None = None


async def _ask(
    name: str,
    profile: EngineProfile,
    base_url: str,
    transport: httpx.AsyncBaseTransport | None,
) -> list[LoadedRow]:
    try:
        state = await asyncio.wait_for(
            profile.read_state(base_url, transport=transport, timeout=TIMEOUT), TIMEOUT
        )
    except Exception as exc:
        log.debug("%s did not answer in time: %s", name, exc)
        return []
    if state is None:
        return []
    engine = cast("Literal['ollama', 'omlx']", profile.id)
    return [
        LoadedRow(f"{name}/{model.name}", engine, model.size or 0, None, model.expires_at)
        for model in state.loaded
    ]


async def loaded_models(
    router: ModelRouter, *, transport: httpx.AsyncBaseTransport | None = None
) -> list[LoadedRow]:
    """The models Ollama and oMLX hold in memory on this machine, as ``model.list`` names them."""
    jobs: list[asyncio.Future[list[LoadedRow]]] = []
    for name, provider in sorted(router.providers().items()):
        if not is_local(provider):
            continue
        if provider.kind == "ollama":
            base = (provider.base_url or OLLAMA_BASE_URL).strip()
            jobs.append(asyncio.ensure_future(_ask(name, OLLAMA, base, transport)))
        elif provider.kind == "omlx":
            base = (provider.base_url or OMLX_BASE_URL).strip()
            jobs.append(asyncio.ensure_future(_ask(name, OMLX, base, transport)))
    return [row for rows in await asyncio.gather(*jobs) for row in rows]
