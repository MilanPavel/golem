"""The models of an oMLX server: list them, load, unload, pin and delete.

The list comes from ``GET {base}/v1/models`` and the models folder on disk. What oMLX's list says
beyond the OpenAI shape (size, context length, loaded, pinned) is not verified, so the parser
accepts several spellings and gives ``None`` for what it cannot read. Nothing here loads a model
by itself: ``load`` is a person's request.

Guesses that need a real oMLX to check (see the ticket for step 18.14.5):

* ``POST {base}/v1/models/{id}/load`` and ``/unload`` load and unload one model.
* ``POST {base}/v1/models/{id}/pin`` and ``/unpin`` pin it. When the server has no such route
  (404 or 405), the id goes into (or out of) the ``pinned_models`` list of oMLX's own
  ``settings.json``, which a running server may only read at its next start.
* oMLX has no delete route, so a delete removes the model's folder under the models folder.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, cast
from urllib.parse import quote

import httpx

from golem.models import omlx
from golem.models.router import OMLX_BASE_URL, ModelRouter
from golem.net_tls import tls_context

log = logging.getLogger(__name__)

_TIMEOUT = 5.0
_LOAD_TIMEOUT = 300.0
_PINNED_KEYS = ("pinned_models", "pinned")
_SIZE_KEYS = ("size", "size_bytes", "model_size", "disk_size")
_CTX_KEYS = ("context_length", "max_context_length", "max_model_len", "context_window")
_LOADED_KEYS = ("loaded", "is_loaded", "in_memory")
_PINNED_FLAGS = ("pinned", "is_pinned")
_NOT_LOADED = frozenset({"unloaded", "available", "idle", "not_loaded"})
_LOADED = frozenset({"loaded", "ready", "active"})


class OmlxModelError(Exception):
    """A request about an oMLX model failed. The message says why, in plain words."""


@dataclass(frozen=True, slots=True)
class OmlxModel:
    """One oMLX model. A field is None when oMLX and the folder do not say."""

    model_id: str
    size_bytes: int | None = None
    ctx: int | None = None
    in_memory: bool | None = None
    pinned: bool | None = None
    family: str | None = None
    quant: str | None = None


def _dict(value: object) -> dict[str, Any]:
    return cast("dict[str, Any]", value) if isinstance(value, dict) else {}


def _int(value: object) -> int | None:
    ok = isinstance(value, int | float) and not isinstance(value, bool) and value > 0
    return int(cast(float, value)) if ok else None


def _first(entry: dict[str, Any], names: tuple[str, ...]) -> object:
    return next((entry[name] for name in names if entry.get(name) is not None), None)


def _flag(entry: dict[str, Any], names: tuple[str, ...]) -> bool | None:
    value = _first(entry, names)
    return value if isinstance(value, bool) else None


def _in_memory(entry: dict[str, Any]) -> bool | None:
    flag = _flag(entry, _LOADED_KEYS)
    if flag is not None:
        return flag
    status = entry.get("status") or entry.get("state")
    if isinstance(status, str):
        if status.lower() in _NOT_LOADED:
            return False
        if status.lower() in _LOADED:
            return True
    return None


def parse_models(body: object) -> list[OmlxModel] | None:
    """The models in an oMLX ``/v1/models`` body, or None when the body is not a list of them.

    Reads the OpenAI shape (``{"data": [{"id": ...}]}``) and, per entry, the optional extras.
    """
    root = _dict(body)
    items: object = root.get("data") if "data" in root else root.get("models", body)
    if not isinstance(items, list):
        return None
    found: dict[str, OmlxModel] = {}
    for item in cast("list[object]", items):
        entry = _dict(item)
        name = entry.get("id") or entry.get("model") or entry.get("name")
        if not isinstance(name, str) or name == "":
            continue
        found[name] = OmlxModel(
            name,
            size_bytes=_int(_first(entry, _SIZE_KEYS)),
            ctx=_int(_first(entry, _CTX_KEYS)),
            in_memory=_in_memory(entry),
            pinned=_flag(entry, _PINNED_FLAGS),
        )
    return list(found.values())


def _folder_size(path: Path) -> int:
    """The bytes of the files under ``path``. Symlinks are counted as links, not followed."""
    total = 0
    for root, _dirs, files in os.walk(path, followlinks=False):
        for name in files:
            try:
                total += os.lstat(Path(root) / name).st_size
            except OSError:
                continue
    return total


def _read_config(path: Path) -> dict[str, Any]:
    try:
        return _dict(json.loads((path / "config.json").read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return {}


def scan_folder(models_dir: Path, *, sizes: bool = True) -> list[OmlxModel]:
    """The model folders in ``models_dir``: size, context, family and quantization from the files.

    A folder counts when it has a ``config.json``. A symlinked folder is skipped.
    """
    try:
        names = sorted(entry.name for entry in os.scandir(models_dir) if entry.is_dir())
    except OSError:
        return []
    found: list[OmlxModel] = []
    for name in names:
        path = models_dir / name
        if path.is_symlink() or not (path / "config.json").is_file():
            continue
        config = _read_config(path)
        quant = _dict(config.get("quantization") or config.get("quantization_config"))
        bits = _int(quant.get("bits"))
        text = config.get("text_config")
        ctx = _int(config.get("max_position_embeddings")) or _int(
            _dict(text).get("max_position_embeddings")
        )
        family = config.get("model_type")
        found.append(
            OmlxModel(
                name,
                size_bytes=_folder_size(path) if sizes else None,
                ctx=ctx,
                family=family if isinstance(family, str) and family else None,
                quant=f"{bits}-bit" if bits is not None else None,
            )
        )
    return found


def merge(live: list[OmlxModel], disk: list[OmlxModel]) -> list[OmlxModel]:
    """What the server lists, filled in from the folder where it left a field out."""
    by_name = {model.model_id: model for model in disk}
    merged: list[OmlxModel] = []
    for model in live:
        local = by_name.get(model.model_id)
        if local is not None:
            model = replace(
                model,
                size_bytes=model.size_bytes or local.size_bytes,
                ctx=model.ctx or local.ctx,
                family=local.family,
                quant=local.quant,
            )
        merged.append(model)
    return merged


async def fetch_live(
    client: httpx.AsyncClient, base_url: str, key: str | None = None
) -> list[OmlxModel] | None:
    """The models ``{base}/v1/models`` lists, or None when oMLX does not answer or is unreadable."""
    base = base_url.rstrip("/").removesuffix("/v1")
    try:
        response = await client.get(f"{base}/v1/models", headers=_auth(key), timeout=_TIMEOUT)
        response.raise_for_status()
        return parse_models(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        log.debug("omlx /v1/models at %s failed: %s", base, exc)
        return None


def _auth(key: str | None) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"} if key else {}


@dataclass(frozen=True, slots=True)
class OmlxTarget:
    provider: str
    base_url: str
    model_id: str

    @property
    def ref(self) -> str:
        return f"{self.provider}/{self.model_id}"


class OmlxModels:
    """Loads, unloads, pins and deletes oMLX models. ``transport`` replaces the network in tests.

    ``home`` is the folder that holds ``.omlx`` (the user's home folder).
    """

    def __init__(
        self,
        router: ModelRouter,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        home: Path | None = None,
    ) -> None:
        self._router = router
        self._transport = transport
        self._home = home
        self._client: httpx.AsyncClient | None = None

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def target(self, name: str) -> OmlxTarget | None:
        """The oMLX model ``name`` names (``omlx/<id>``), or None for any other name."""
        text = name.strip()
        prefix, _, rest = text.partition("/")
        providers = self._router.providers()
        provider = providers.get(prefix)
        if rest and provider is not None and provider.kind == "omlx":
            return OmlxTarget(prefix, provider.base_url or OMLX_BASE_URL, rest)
        return None

    def models_dir(self) -> Path:
        return omlx.models_dir(self._home)

    async def load(self, name: str) -> OmlxTarget:
        target = self._need(name)
        await self._post(target, "load", timeout=_LOAD_TIMEOUT)
        log.info("omlx load ref=%s", target.ref)
        return target

    async def unload(self, name: str) -> OmlxTarget:
        target = self._need(name)
        await self._post(target, "unload")
        log.info("omlx unload ref=%s", target.ref)
        return target

    async def pin(self, name: str, pinned: bool) -> OmlxTarget:
        """Pin or unpin. Uses oMLX's route when it has one, else its settings file."""
        target = self._need(name)
        try:
            await self._post(target, "pin" if pinned else "unpin")
        except _NoRoute:
            await asyncio.to_thread(self._pin_in_settings, target.model_id, pinned)
        log.info("omlx pin ref=%s pinned=%s", target.ref, pinned)
        return target

    async def delete(self, name: str) -> tuple[OmlxTarget, bool]:
        """Unload the model if it is loaded, then remove its folder. False when it has none."""
        target = self._need(name)
        folder = self._folder(target.model_id)
        if folder is None:
            return target, False
        try:
            await self._post(target, "unload")
        except (_NoRoute, OmlxModelError) as exc:
            # A server that is down or has not loaded it has nothing to unload.
            log.debug("omlx unload before delete of %s: %s", target.ref, exc)
        await asyncio.to_thread(shutil.rmtree, folder)
        log.info("omlx delete ref=%s folder=%s", target.ref, folder)
        return target, True

    # -- internals ---------------------------------------------------------------------------

    def _need(self, name: str) -> OmlxTarget:
        target = self.target(name)
        if target is None:
            raise OmlxModelError(f"{name} is not an oMLX model")
        return target

    def _folder(self, model_id: str) -> Path | None:
        """The model's folder, only when it is a real folder inside the models folder."""
        root = self.models_dir()
        parts = Path(model_id).parts
        if not parts or Path(model_id).is_absolute() or ".." in parts or "." in parts:
            raise OmlxModelError(f"{model_id} is not a model folder name")
        path = root / model_id
        if not path.exists() and not path.is_symlink():
            return None
        if path.is_symlink():
            raise OmlxModelError(f"{model_id} is a link; golem does not delete through links")
        if not path.is_dir():
            return None
        resolved = path.resolve()
        base = root.resolve()
        if resolved == base or base not in resolved.parents:
            raise OmlxModelError(f"{model_id} is outside the models folder")
        return path

    async def _key(self, target: OmlxTarget) -> str | None:
        return await asyncio.to_thread(self._router.api_key, target.provider)

    async def _post(self, target: OmlxTarget, action: str, *, timeout: float = _TIMEOUT) -> None:
        base = target.base_url.rstrip("/").removesuffix("/v1")
        url = f"{base}/v1/models/{quote(target.model_id, safe='')}/{action}"
        try:
            response = await self._http().post(
                url, headers=_auth(await self._key(target)), timeout=timeout
            )
        except httpx.HTTPError as exc:
            raise OmlxModelError("oMLX does not answer. Start it, then try again.") from exc
        if response.status_code in (404, 405) and action in ("pin", "unpin"):
            raise _NoRoute(action)
        if response.status_code == 404:
            raise OmlxModelError(f"oMLX does not know {target.model_id}")
        if response.status_code >= 400:
            raise OmlxModelError(
                f"oMLX refused to {action} {target.model_id} (HTTP {response.status_code})"
            )

    def _pin_in_settings(self, model_id: str, pinned: bool) -> None:
        path = omlx.own_settings_file(self._home)
        try:
            data = _dict(json.loads(path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            data = {}
        except (OSError, ValueError) as exc:
            raise OmlxModelError(f"could not read {path}: {exc}") from exc
        key = next((name for name in _PINNED_KEYS if isinstance(data.get(name), list)), None)
        key = key or _PINNED_KEYS[0]
        names = [n for n in cast("list[object]", data.get(key) or []) if isinstance(n, str)]
        names = [n for n in names if n != model_id]
        if pinned:
            names.append(model_id)
        data[key] = names
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
            tmp.replace(path)
        except OSError as exc:
            raise OmlxModelError(f"could not write {path}: {exc}") from exc

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(transport=self._transport, verify=tls_context())
        return self._client


class _NoRoute(Exception):
    """oMLX has no such route."""
