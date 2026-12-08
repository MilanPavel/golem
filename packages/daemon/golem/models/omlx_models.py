"""The models of an oMLX server: list them, load, unload, pin and delete.

The routes are oMLX's own (read from its source, version 0.8.6):

* ``GET /v1/models/status`` lists every model with ``loaded``, ``is_loading``, ``pinned``,
  ``actual_size`` or ``estimated_size`` (bytes), ``model_context_length`` or
  ``max_context_window``. When that fails, ``GET /v1/models`` gives the ids and ``max_model_len``.
* ``POST /v1/models/{id}/load`` and ``/unload``. Load blocks until the model is in memory;
  507 means it does not fit, 409 that the server is busy loading; unload answers 202 while
  requests are still running.
* Pin: ``PUT /admin/api/models/{id}/settings`` with ``{"is_pinned": bool}``.
* Delete: ``DELETE /admin/api/hf/models/{name}``.
* Downloads: ``POST /admin/api/hf/download`` ``{repo_id, hf_token?}`` answers ``{success, task}``;
  ``GET /admin/api/hf/tasks`` lists tasks (``task_id``, ``repo_id``, ``status``, ``progress`` 0-100,
  ``total_size``, ``downloaded_size``, ``speed_bps``, ``eta_seconds``, ``error``);
  ``POST /admin/api/hf/cancel/{id}`` and ``/retry/{id}``.

The admin routes need oMLX's main API key as a Bearer key (or "skip verification" on this Mac).
golem never writes oMLX's own files. Only when the server is stopped does a delete remove the
model's folder, inside a models folder and never through a link.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
from dataclasses import dataclass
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
PIN_NEEDS_KEY = (
    "Pin it in the oMLX app (golem needs oMLX's main API key, or skip-verification on this Mac)"
)
DOWNLOAD_NEEDS_KEY = (
    "oMLX refused golem's key. Give golem oMLX's main API key (a sub key is not enough), "
    "or turn on skip-verification in oMLX on this Mac"
)
DELETE_NEEDS_KEY = (
    "Delete it in the oMLX app (golem needs oMLX's main API key, or skip-verification on this Mac)"
)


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


def _bool(value: object) -> bool | None:
    return value if isinstance(value, bool) else None


def _entries(body: object, key: str) -> list[dict[str, Any]] | None:
    items = _dict(body).get(key)
    if not isinstance(items, list):
        return None
    return [_dict(item) for item in cast("list[object]", items)]


def parse_status(body: object) -> list[OmlxModel] | None:
    """The models of ``GET /v1/models/status``, or None when the body is not that."""
    entries = _entries(body, "models")
    if entries is None:
        return None
    found: list[OmlxModel] = []
    for entry in entries:
        name = entry.get("id")
        if not isinstance(name, str) or name == "":
            continue
        found.append(
            OmlxModel(
                name,
                size_bytes=_int(entry.get("actual_size")) or _int(entry.get("estimated_size")),
                ctx=_int(entry.get("model_context_length"))
                or _int(entry.get("max_context_window")),
                in_memory=_bool(entry.get("loaded")),
                pinned=_bool(entry.get("pinned")),
            )
        )
    return found


def parse_models(body: object) -> list[OmlxModel] | None:
    """The models of ``GET /v1/models`` (ids and ``max_model_len``), or None."""
    entries = _entries(body, "data")
    if entries is None:
        return None
    return [
        OmlxModel(entry["id"], ctx=_int(entry.get("max_model_len")))
        for entry in entries
        if isinstance(entry.get("id"), str) and entry["id"] != ""
    ]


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


def scan_folders(dirs: list[Path]) -> list[OmlxModel]:
    """The model folders in ``dirs``: size, context, family and quantization from the files.

    For a stopped server, which cannot say. A folder counts when it has a ``config.json``; a
    symlinked folder is skipped.
    """
    found: dict[str, OmlxModel] = {}
    for root in dirs:
        try:
            names = sorted(entry.name for entry in os.scandir(root) if entry.is_dir())
        except OSError:
            continue
        for name in names:
            path = root / name
            if name in found or path.is_symlink() or not (path / "config.json").is_file():
                continue
            config = _read_config(path)
            quant = _dict(config.get("quantization") or config.get("quantization_config"))
            bits = _int(quant.get("bits"))
            ctx = _int(config.get("max_position_embeddings")) or _int(
                _dict(config.get("text_config")).get("max_position_embeddings")
            )
            family = config.get("model_type")
            found[name] = OmlxModel(
                name,
                size_bytes=_folder_size(path),
                ctx=ctx,
                family=family if isinstance(family, str) and family else None,
                quant=f"{bits}-bit" if bits is not None else None,
            )
    return list(found.values())


def _root(base_url: str) -> str:
    return base_url.rstrip("/").removesuffix("/v1")


def _auth(key: str | None) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"} if key else {}


async def fetch_live(
    client: httpx.AsyncClient, base_url: str, key: str | None = None
) -> list[OmlxModel] | None:
    """The models the running server lists, or None when it does not answer or is unreadable.

    ``/v1/models/status`` first, ``/v1/models`` when that fails.
    """
    base = _root(base_url)
    for path, parse in (("/v1/models/status", parse_status), ("/v1/models", parse_models)):
        try:
            response = await client.get(base + path, headers=_auth(key), timeout=_TIMEOUT)
            response.raise_for_status()
            found = parse(response.json())
        except (httpx.HTTPError, ValueError) as exc:
            log.debug("omlx %s at %s failed: %s", path, base, exc)
            continue
        if found is not None:
            return found
    return None


async def health(client: httpx.AsyncClient, base_url: str) -> str | None:
    """``healthy`` or ``loading`` from ``GET /health`` (no key), or None when nothing answers."""
    try:
        response = await client.get(f"{_root(base_url)}/health", timeout=_TIMEOUT)
        status = _dict(response.json()).get("status")
    except (httpx.HTTPError, ValueError):
        return None
    if response.status_code == 200 and status == "healthy":
        return "healthy"
    return "loading" if response.status_code == 503 and status == "loading" else None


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
        provider = self._router.providers().get(prefix)
        if rest and provider is not None and provider.kind == "omlx":
            return OmlxTarget(prefix, provider.base_url or OMLX_BASE_URL, rest)
        return None

    def model_dirs(self) -> list[Path]:
        return omlx.model_dirs(self._home)

    async def load(self, name: str) -> OmlxTarget:
        target = self._need(name)
        response = await self._send("POST", target, f"/v1/models/{_id(target)}/load", _LOAD_TIMEOUT)
        if response.status_code == 507:
            raise OmlxModelError(f"{target.model_id} doesn't fit in memory")
        if response.status_code == 409:
            raise OmlxModelError("oMLX is busy loading another model. Try again in a moment.")
        self._check(response, target, "load")
        log.info("omlx load ref=%s", target.ref)
        return target

    async def unload(self, name: str) -> OmlxTarget:
        """Unload. A 202 means requests are still running; it unloads when they end."""
        target = self._need(name)
        response = await self._send("POST", target, f"/v1/models/{_id(target)}/unload")
        if response.status_code == 400:
            return target  # not loaded: nothing to do
        if response.status_code == 409:
            raise OmlxModelError(f"oMLX is still loading {target.model_id}. Try again in a moment.")
        self._check(response, target, "unload")
        log.info("omlx unload ref=%s status=%d", target.ref, response.status_code)
        return target

    async def pin(self, name: str, pinned: bool) -> OmlxTarget:
        """Pin or unpin through oMLX's admin settings route. Writes no file of oMLX's."""
        target = self._need(name)
        response = await self._send(
            "PUT", target, f"/admin/api/models/{_id(target)}/settings", body={"is_pinned": pinned}
        )
        if response.status_code in (401, 403) or response.is_redirect:
            raise OmlxModelError(PIN_NEEDS_KEY)
        self._check(response, target, "pin")
        log.info("omlx pin ref=%s pinned=%s", target.ref, pinned)
        return target

    async def delete(self, name: str) -> tuple[OmlxTarget, bool]:
        """Delete through oMLX when it runs, else remove the folder. False when there is none."""
        target = self._need(name)
        if await health(self._http(), target.base_url) is not None:
            response = await self._send("DELETE", target, f"/admin/api/hf/models/{_id(target)}")
            if response.status_code in (401, 403) or response.is_redirect:
                raise OmlxModelError(DELETE_NEEDS_KEY)
            if response.status_code == 404:
                return target, False
            self._check(response, target, "delete")
            log.info("omlx delete ref=%s via oMLX", target.ref)
            return target, True
        folder = self._folder(target.model_id)
        if folder is None:
            return target, False
        await asyncio.to_thread(shutil.rmtree, folder)
        log.info("omlx delete ref=%s folder=%s", target.ref, folder)
        return target, True

    # -- downloads ---------------------------------------------------------------------------

    async def download_tasks(self, name: str) -> list[dict[str, Any]]:
        """Every download task oMLX knows (``GET /admin/api/hf/tasks``)."""
        target = self._need(name)
        response = await self._admin(target, "GET", "/admin/api/hf/tasks")
        tasks = _dict(_json(response)).get("tasks")
        if not isinstance(tasks, list):
            raise OmlxModelError("oMLX answered the download list in a shape golem does not know")
        return [_dict(item) for item in cast("list[object]", tasks)]

    async def start_download(
        self, name: str, repo_id: str, hf_token: str | None = None
    ) -> dict[str, Any]:
        """Start a download of the Hugging Face repo ``repo_id``; returns oMLX's task."""
        target = self._need(name)
        body: dict[str, object] = {"repo_id": repo_id}
        if hf_token:
            body["hf_token"] = hf_token
        response = await self._admin(target, "POST", "/admin/api/hf/download", body=body)
        return self._task(response)

    async def retry_download(
        self, name: str, task_id: str, hf_token: str | None = None
    ) -> dict[str, Any]:
        """Run a failed or stopped task again; returns oMLX's task."""
        target = self._need(name)
        body: dict[str, object] = {"hf_token": hf_token} if hf_token else {}
        response = await self._admin(
            target, "POST", f"/admin/api/hf/retry/{quote(task_id, safe='')}", body=body
        )
        return self._task(response)

    async def cancel_download(self, name: str, task_id: str) -> None:
        target = self._need(name)
        await self._admin(target, "POST", f"/admin/api/hf/cancel/{quote(task_id, safe='')}")

    def _task(self, response: httpx.Response) -> dict[str, Any]:
        task = _dict(_json(response)).get("task")
        if isinstance(task, str):
            return {"task_id": task}
        found = _dict(task)
        if not isinstance(found.get("task_id"), str):
            raise OmlxModelError("oMLX answered the download in a shape golem does not know")
        return found

    async def _admin(
        self,
        target: OmlxTarget,
        method: str,
        path: str,
        *,
        body: dict[str, object] | None = None,
    ) -> httpx.Response:
        """One admin call. Auth failures and other errors become :class:`OmlxModelError`."""
        response = await self._send(method, target, path, body=body)
        if response.status_code in (401, 403) or response.is_redirect:
            raise OmlxModelError(DOWNLOAD_NEEDS_KEY)
        if response.status_code == 503:
            raise OmlxModelError("oMLX's downloader is not ready yet. Try again in a moment.")
        if response.status_code >= 400:
            raise OmlxModelError(f"oMLX refused the download: {_detail(response)}")
        return response

    # -- internals ---------------------------------------------------------------------------

    def _need(self, name: str) -> OmlxTarget:
        target = self.target(name)
        if target is None:
            raise OmlxModelError(f"{name} is not an oMLX model")
        return target

    def _folder(self, model_id: str) -> Path | None:
        """The model's folder in one of the models folders, only when it is a real folder."""
        parts = Path(model_id).parts
        if not parts or Path(model_id).is_absolute() or ".." in parts or "." in parts:
            raise OmlxModelError(f"{model_id} is not a model folder name")
        for root in self.model_dirs():
            path = root / model_id
            if path.is_symlink():
                raise OmlxModelError(f"{model_id} is a link; golem does not delete through links")
            if not path.is_dir():
                continue
            resolved = path.resolve()
            base = root.resolve()
            if resolved == base or base not in resolved.parents:
                raise OmlxModelError(f"{model_id} is outside the models folder")
            return path
        return None

    def _check(self, response: httpx.Response, target: OmlxTarget, action: str) -> None:
        if response.status_code == 404:
            raise OmlxModelError(f"oMLX does not know {target.model_id}")
        if response.status_code >= 400:
            raise OmlxModelError(
                f"oMLX refused to {action} {target.model_id} (HTTP {response.status_code})"
            )

    async def _send(
        self,
        method: str,
        target: OmlxTarget,
        path: str,
        timeout: float = _TIMEOUT,
        *,
        body: dict[str, object] | None = None,
    ) -> httpx.Response:
        key = await asyncio.to_thread(self._router.api_key, target.provider)
        try:
            return await self._http().request(
                method,
                _root(target.base_url) + path,
                headers=_auth(key),
                json=body,
                timeout=timeout,
            )
        except httpx.HTTPError as exc:
            raise OmlxModelError("oMLX does not answer. Start it, then try again.") from exc

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(transport=self._transport, verify=tls_context())
        return self._client


def _json(response: httpx.Response) -> object:
    try:
        return response.json()
    except ValueError as exc:
        raise OmlxModelError("oMLX answered in a shape golem does not know") from exc


def _detail(response: httpx.Response) -> str:
    try:
        detail = _dict(response.json()).get("detail")
    except ValueError:
        detail = None
    return detail if isinstance(detail, str) and detail else f"HTTP {response.status_code}"


def _id(target: OmlxTarget) -> str:
    return quote(target.model_id, safe="")
