"""Downloading and removing local models through Ollama.

A pull runs as a daemon task, so it keeps going after the TUI that asked for
it closes. Its progress goes to every connection as ``model.pull.progress``
(a few per second at most) and its end as ``model.pull.done``. Neither is
stored: a download is not a fact about any session. ``model.list`` shows a
running pull as ``pulling`` with its progress, so a client that attaches
later still sees it.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import shutil
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

from golem.models import hardware, ollama, registry
from golem.models.errors import ModelUnreachable
from golem.models.omlx_models import OmlxModelError, OmlxModels
from golem.models.router import OLLAMA_BASE_URL, OMLX_BASE_URL, ModelRouter, Provider
from golem.net_tls import tls_context
from golem_protocol.commands import ModelPullDone, ModelPullProgress
from golem_protocol.rpc import ModelPullDoneNotification, ModelPullProgressNotification

log = logging.getLogger(__name__)

Broadcast = Callable[[BaseModel], None]

_SEND_EVERY_SECONDS = 0.25
_SPACE_MARGIN = 1.1
_OMLX_POLL_SECONDS = 1.0
_OMLX_MISSES = 3
_OMLX_REPO_OWNER = "mlx-community"
_OLLAMA_TIMEOUT = 5.0
_LEFTOVER_MIN_GB = 0.1
_DIGEST = re.compile(r"^sha256:([0-9a-f]{64})$")
_NAMED_DIGEST = re.compile(r"sha256:([0-9a-f]{64})")

# Plain words for an Ollama error: (model name starts with, Ollama's text, what to say).
# The first row that matches wins. Any other error is shown as Ollama wrote it.
_PLAIN_ERRORS: tuple[tuple[str, str, str], ...] = (
    (
        "hf.co/",
        "file does not exist",
        "Hugging Face is missing a file for this model. Try another repo or the Ollama library.",
    ),
)


def plain_error(model_id: str, raw: str) -> tuple[str, str | None]:
    """``(error, detail)``: plain words for the error, and Ollama's own text when it differs."""
    if ollama.files_gone(raw):
        return ollama.FILES_GONE_TEXT, raw
    wanted = raw.strip().lower().rstrip(".")
    for prefix, text, plain in _PLAIN_ERRORS:
        if model_id.lower().startswith(prefix) and wanted == text:
            return plain, raw
    return raw, None


class PullError(Exception):
    """The download or removal cannot start. The message says what to do."""


@dataclass(frozen=True, slots=True)
class Probe:
    ref: str
    installed: bool
    exists: bool | None
    size_gb: float | None
    fit: hardware.Fit | None
    disk_free_gb: float | None


@dataclass(slots=True)
class _Pull:
    ref: str
    task: asyncio.Task[None] | None = None
    status: str = "starting"
    layers: dict[str, tuple[int, int]] = field(default_factory=lambda: {})
    sent_at: float = 0.0
    error: str | None = None
    # Hex digests of every layer seen in the stream, for the parts a failure leaves behind.
    digests: set[str] = field(default_factory=lambda: set[str]())
    # oMLX: the id of its download task, and whether the person stopped it.
    omlx_task: str | None = None
    stopped: bool = False

    @property
    def completed(self) -> int | None:
        return sum(done for done, _ in self.layers.values()) if self.layers else None

    @property
    def total(self) -> int | None:
        return sum(size for _, size in self.layers.values()) if self.layers else None

    @property
    def progress(self) -> float | None:
        total = self.total
        completed = self.completed
        if not total or completed is None:
            return None
        return min(1.0, completed / total)


@dataclass(frozen=True, slots=True)
class _Target:
    provider_name: str
    base_url: str
    model_id: str
    kind: str = "ollama"

    @property
    def repo_id(self) -> str:
        """The Hugging Face repo oMLX downloads: ``mlx-community/<name>`` for a bare name."""
        return self.model_id if "/" in self.model_id else f"{_OMLX_REPO_OWNER}/{self.model_id}"

    @property
    def ref(self) -> str:
        return f"{self.provider_name}/{self.model_id}"


class PullManager:
    """Starts, follows, and stops downloads. ``transport`` replaces the network in tests."""

    def __init__(
        self,
        router: ModelRouter,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        broadcast: Broadcast | None = None,
        ram_gb: float | None = None,
        models_dir: Path | None = None,
        clock: Callable[[], float] = time.monotonic,
        ollama_installed: Callable[[], bool] | None = None,
        omlx_poll: float = _OMLX_POLL_SECONDS,
        hf_token: Callable[[], str | None] | None = None,
    ) -> None:
        self._router = router
        self._transport = transport
        self.broadcast: Broadcast = broadcast or (lambda _model: None)
        self._ram_gb = ram_gb
        self._models_dir = models_dir if models_dir is not None else _ollama_models_dir()
        self._clock = clock
        self._ollama_installed = ollama_installed or ollama.installed
        self._omlx = OmlxModels(router, transport=transport)
        self._omlx_poll = omlx_poll
        self._hf_token = hf_token or _env_hf_token
        self._client: httpx.AsyncClient | None = None
        self._pulls: dict[str, _Pull] = {}
        # Per ref, the hex digests of the parts its last failed download left unused.
        self._leftovers: dict[str, list[str]] = {}
        # Starts a local Ollama that does not answer, and keeps it up while a download runs.
        self.local: ollama.LocalServers | None = None

    @property
    def transport(self) -> httpx.AsyncBaseTransport | None:
        """The test transport, so other clients of this daemon can share it."""
        return self._transport

    def pulling(self) -> dict[str, float | None]:
        """Refs being downloaded, with their progress when known."""
        return {ref: pull.progress for ref, pull in self._pulls.items()}

    async def aclose(self) -> None:
        tasks = [pull.task for pull in self._pulls.values() if pull.task is not None]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self._omlx.aclose()
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def probe(self, name: str) -> Probe:
        """Whether ``name`` is installed, exists in the registry, and how big it is."""
        target = self._target(name)
        if target.kind == "omlx":
            return Probe(target.ref, False, None, None, None, None)
        with contextlib.suppress(PullError):
            await self._start_server(target)
        installed = await self._installed(target)
        exists: bool | None = None
        size: float | None = None
        parsed = registry.parse_name(target.model_id)
        if parsed is not None:
            exists, size = await registry.manifest_size_gb(self._http(), parsed)
        fit = hardware.fit(size, self._ram_gb) if size is not None and self._ram_gb else None
        return Probe(
            ref=target.ref,
            installed=installed is True,
            exists=exists,
            size_gb=size,
            fit=fit,
            disk_free_gb=self._disk_free_gb(target),
        )

    async def start(self, name: str) -> tuple[str, bool]:
        """Start downloading. Returns ``(ref, started)``; ``started`` is false when already running.

        Raises :class:`PullError` when Ollama is not answering, the registry
        has no such model, or the disk is too full.
        """
        target = self._target(name)
        existing = self._pulls.get(target.ref)
        if existing is not None:
            return target.ref, False
        if target.kind == "omlx":
            return await self._start_omlx(target)
        await self._start_server(target)
        if await self._installed(target) is None:
            raise PullError(self._down_hint())
        parsed = registry.parse_name(target.model_id)
        if parsed is not None:
            exists, size = await registry.manifest_size_gb(self._http(), parsed)
            if exists is False:
                raise PullError(f"no model named {target.model_id} in the Ollama library")
            free = self._disk_free_gb(target)
            if size is not None and free is not None and free < size * _SPACE_MARGIN:
                raise PullError(f"not enough disk space: {free:.1f} GB free, {size:.1f} GB needed")
        if target.ref in self._pulls:
            return target.ref, False
        pull = _Pull(ref=target.ref)
        self._pulls[target.ref] = pull
        # The parts of an earlier failure are being reused now, so they are not leftovers.
        self._leftovers.pop(target.ref, None)
        pull.task = asyncio.create_task(self._run(target, pull), name=f"golem-pull-{target.ref}")
        log.info("pull started ref=%s", target.ref)
        return target.ref, True

    async def wait(self, ref: str) -> None:
        """Return once the download of ``ref`` has ended, at once when none runs.

        Raises :class:`PullError` with the download's own error when it failed
        or was stopped.
        """
        pull = self._pulls.get(ref)
        if pull is None or pull.task is None:
            return
        await asyncio.wait([pull.task])
        if pull.error is not None:
            if pull.error == "cancelled":
                raise PullError(f"the download of {ref} was stopped")
            raise PullError(f"the download of {ref} failed: {pull.error}")

    async def cancel(self, name: str) -> tuple[str, bool]:
        target = self._target(name)
        pull = self._pulls.get(target.ref)
        if pull is None or pull.task is None:
            return target.ref, False
        pull.stopped = True
        pull.task.cancel()
        await asyncio.gather(pull.task, return_exceptions=True)
        return target.ref, True

    def cleanup(self, name: str) -> tuple[str, float]:
        """Remove the parts the last failed download of ``name`` left behind; returns the GB freed.

        Only the digests remembered from that failure are touched, and each one is checked
        again: a part that a model now names, or that any download is fetching, stays.
        """
        target = self._target(name)
        if target.kind == "omlx":
            return target.ref, 0.0
        digests = self._leftovers.pop(target.ref, [])
        if target.ref in self._pulls or not digests:
            return target.ref, 0.0
        busy = {digest for pull in self._pulls.values() for digest in pull.digests}
        named = self._named_digests()
        freed = 0
        for digest in digests:
            if digest in named or digest in busy:
                continue
            for path in self._blob_files(digest):
                try:
                    size = path.stat().st_size
                    path.unlink()
                except OSError:
                    continue
                freed += size
        log.info("pull cleanup ref=%s freed=%d", target.ref, freed)
        return target.ref, round(freed / 1e9, 2)

    async def delete(self, name: str) -> tuple[str, bool]:
        """Remove an installed model. Raises :class:`PullError` while it downloads."""
        target = self._target(name)
        if target.ref in self._pulls:
            raise PullError(f"{target.model_id} is still downloading: stop it first")
        if target.kind == "omlx":
            raise PullError("remove an oMLX model through oMLX's own delete, not a pull")
        await self._start_server(target)
        try:
            response = await self._http().request(
                "DELETE",
                f"{target.base_url}/api/delete",
                json={"model": target.model_id},
                timeout=_OLLAMA_TIMEOUT,
            )
        except httpx.HTTPError as exc:
            raise PullError(self._down_hint()) from exc
        if response.status_code == 404:
            return target.ref, False
        if response.status_code >= 400:
            raise PullError(
                f"Ollama refused to remove {target.model_id}: {_ollama_error(response)}"
            )
        log.info("deleted ref=%s", target.ref)
        return target.ref, True

    def _target(self, name: str) -> _Target:
        text = name.strip()
        prefix, _, rest = text.partition("/")
        providers = self._router.providers()
        provider_name = "ollama"
        model_id = text
        if rest and prefix in providers:
            provider_name, model_id = prefix, rest
        provider: Provider | None = providers.get(provider_name)
        if provider is not None and provider.kind == "omlx":
            if model_id == "":
                raise PullError("name a model to download, for example Qwen3-8B-4bit")
            base = provider.base_url or OMLX_BASE_URL
            return _Target(provider_name, base, model_id, kind="omlx")
        if provider is None or provider.kind != "ollama":
            raise PullError(f"only Ollama models can be downloaded, not {provider_name}")
        if model_id == "":
            raise PullError("name a model to download, for example qwen3:8b")
        base = (provider.base_url or OLLAMA_BASE_URL).rstrip("/").removesuffix("/v1")
        return _Target(provider_name=provider_name, base_url=base, model_id=model_id)

    async def _start_omlx(self, target: _Target) -> tuple[str, bool]:
        """Start, join or retry oMLX's download of the repo, then follow it in the background."""
        token = self._hf_token()
        try:
            tasks = await self._omlx.download_tasks(target.ref)
            repo = target.repo_id
            mine = [task for task in tasks if task.get("repo_id") == repo]
            running = next((t for t in mine if t.get("status") in ("pending", "downloading")), None)
            if running is not None:
                task = running
            elif mine and mine[-1].get("status") in ("failed", "cancelled"):
                task = await self._omlx.retry_download(target.ref, str(mine[-1]["task_id"]), token)
            else:
                task = await self._omlx.start_download(target.ref, repo, token)
        except OmlxModelError as exc:
            raise PullError(str(exc)) from exc
        if target.ref in self._pulls:
            return target.ref, False
        pull = _Pull(ref=target.ref, omlx_task=str(task["task_id"]))
        self._pulls[target.ref] = pull
        pull.task = asyncio.create_task(
            self._run_omlx(target, pull), name=f"golem-pull-{target.ref}"
        )
        log.info("pull started ref=%s engine=omlx task=%s", target.ref, pull.omlx_task)
        return target.ref, True

    async def _run_omlx(self, target: _Target, pull: _Pull) -> None:
        """Poll oMLX's task list about once a second and turn each step into ``model.pull.*``."""
        error: str | None = None
        misses = 0
        try:
            while True:
                try:
                    tasks = await self._omlx.download_tasks(target.ref)
                except OmlxModelError as exc:
                    misses += 1
                    if misses >= _OMLX_MISSES:
                        error = str(exc)
                        break
                    await asyncio.sleep(self._omlx_poll)
                    continue
                misses = 0
                task = next((t for t in tasks if t.get("task_id") == pull.omlx_task), None)
                if task is None:
                    error = "oMLX no longer lists this download"
                    break
                status = task.get("status")
                if status == "completed":
                    self._omlx_progress(pull, task, done=True)
                    break
                if status == "cancelled":
                    error = "cancelled"
                    break
                if status == "failed":
                    raw = task.get("error")
                    error = raw if isinstance(raw, str) and raw else "oMLX failed the download"
                    break
                self._omlx_progress(pull, task)
                await asyncio.sleep(self._omlx_poll)
        except asyncio.CancelledError:
            error = "cancelled"
            if pull.stopped and pull.omlx_task is not None:
                with contextlib.suppress(OmlxModelError):
                    await self._omlx.cancel_download(target.ref, pull.omlx_task)
        finally:
            pull.error = error
            self._pulls.pop(target.ref, None)
            done = ModelPullDone(ref=target.ref, ok=error is None, error=error)
            self._send(ModelPullDoneNotification(params=done))
            log.info(
                "pull ended ref=%s engine=omlx ok=%s error=%s", target.ref, error is None, error
            )

    def _omlx_progress(self, pull: _Pull, task: dict[str, Any], *, done: bool = False) -> None:
        total = _count(task.get("total_size"))
        completed = _count(task.get("downloaded_size"))
        if done and total is not None:
            completed = total
        share = _fraction(task.get("progress"))
        if done:
            share = 1.0
        elif share is None and total and completed is not None:
            share = min(1.0, completed / total)
        pull.layers = {"omlx": (completed, total)} if completed is not None and total else {}
        status = "success" if done else _omlx_status(task)
        pull.status = status
        progress = ModelPullProgress(
            ref=pull.ref, status=status, completed=completed, total=total, progress=share
        )
        self._send(ModelPullProgressNotification(params=progress))

    def _server(self, target: _Target) -> ollama.LocalServer | None:
        return None if self.local is None else self.local.get(target.provider_name, target.base_url)

    async def _start_server(self, target: _Target) -> None:
        """Start the local Ollama when it does not answer. Raises :class:`PullError` if it fails."""
        server = self._server(target)
        if server is None:
            return
        try:
            await server.ensure_running()
        except ModelUnreachable as exc:
            raise PullError(f"{exc.message}: {exc.hint}") from exc

    def _held(self, target: _Target) -> contextlib.AbstractAsyncContextManager[None]:
        server = self._server(target)
        return contextlib.nullcontext() if server is None else server.hold()

    async def _installed(self, target: _Target) -> bool | None:
        """True or False from Ollama's list, None when Ollama does not answer."""
        try:
            response = await self._http().get(
                f"{target.base_url}/api/tags", timeout=_OLLAMA_TIMEOUT
            )
            response.raise_for_status()
            models = cast(list[dict[str, Any]], response.json().get("models", []))
        except (httpx.HTTPError, ValueError, AttributeError):
            return None
        wanted = {target.model_id, f"{target.model_id}:latest"}
        return any(item.get("name") in wanted or item.get("model") in wanted for item in models)

    async def _run(self, target: _Target, pull: _Pull) -> None:
        error: str | None = None
        try:
            async with (
                self._held(target),
                self._http().stream(
                    "POST",
                    f"{target.base_url}/api/pull",
                    json={"model": target.model_id, "stream": True},
                    timeout=httpx.Timeout(None, connect=_OLLAMA_TIMEOUT),
                ) as response,
            ):
                if response.status_code >= 400:
                    await response.aread()
                    error = _ollama_error(response)
                else:
                    async for line in response.aiter_lines():
                        error = self._step(pull, line)
                        if error is not None:
                            break
            if error is None and pull.status != "success":
                error = "Ollama ended the download early"
        except asyncio.CancelledError:
            error = "cancelled"
        except httpx.HTTPError as exc:
            error = f"{self._down_hint()} ({exc})"
        except ModelUnreachable as exc:
            error = f"{exc.message}: {exc.hint}"
        finally:
            detail: str | None = None
            leftover: float | None = None
            if error is not None and error != "cancelled":
                # Ollama resumes a stopped download, so only a failure has leftovers.
                leftover = self._remember_leftovers(target.ref, pull)
                error, detail = plain_error(target.model_id, error)
            pull.error = error
            self._pulls.pop(target.ref, None)
            done = ModelPullDone(
                ref=target.ref,
                ok=error is None,
                error=error,
                detail=detail,
                leftover_gb=leftover,
            )
            self._send(ModelPullDoneNotification(params=done))
            log.info(
                "pull ended ref=%s ok=%s error=%s detail=%s leftover_gb=%s",
                target.ref,
                error is None,
                error,
                detail,
                leftover,
            )

    def _blob_files(self, digest: str) -> list[Path]:
        blobs = self._models_dir / "blobs"
        found = [blobs / f"sha256-{digest}"] if (blobs / f"sha256-{digest}").is_file() else []
        with contextlib.suppress(OSError):
            found.extend(path for path in blobs.glob(f"sha256-{digest}-partial*") if path.is_file())
        return found

    def _named_digests(self) -> set[str]:
        """Every digest that a manifest under the models folder names."""
        named: set[str] = set()
        try:
            for path in (self._models_dir / "manifests").rglob("*"):
                if not path.is_file():
                    continue
                try:
                    named.update(_NAMED_DIGEST.findall(path.read_text(errors="ignore")))
                except OSError:
                    log.debug("manifest unreadable path=%s", path, exc_info=True)
        except OSError:
            log.debug("manifests unreadable", exc_info=True)
        return named

    def _remember_leftovers(self, ref: str, pull: _Pull) -> float | None:
        """Remember the parts of this download that no model uses; their size in GB, or None."""
        if not pull.digests:
            return None
        named = self._named_digests()
        keep: list[str] = []
        size = 0
        for digest in sorted(pull.digests - named):
            files = self._blob_files(digest)
            if not files:
                continue
            keep.append(digest)
            for path in files:
                try:
                    size += path.stat().st_size
                except OSError:
                    continue
        gb = size / 1e9
        if gb < _LEFTOVER_MIN_GB:
            return None
        self._leftovers[ref] = keep
        return round(gb, 2)

    def _step(self, pull: _Pull, line: str) -> str | None:
        if line.strip() == "":
            return None
        try:
            item = cast(dict[str, Any], json.loads(line))
        except ValueError:
            return None
        if isinstance(item.get("error"), str):
            return cast(str, item["error"])
        status = item.get("status")
        changed = isinstance(status, str) and status != pull.status
        if isinstance(status, str):
            pull.status = status
        digest = item.get("digest")
        total = item.get("total")
        found = _DIGEST.match(digest) if isinstance(digest, str) else None
        if found is not None:
            pull.digests.add(found[1])
        if isinstance(digest, str) and isinstance(total, int):
            completed = item.get("completed")
            pull.layers[digest] = (completed if isinstance(completed, int) else 0, total)
        if status == "success":
            # Ollama's last byte counts can stop just short of the total.
            pull.layers = {key: (size, size) for key, (_, size) in pull.layers.items()}
        now = self._clock()
        if changed or now - pull.sent_at >= _SEND_EVERY_SECONDS:
            pull.sent_at = now
            progress = ModelPullProgress(
                ref=pull.ref,
                status=pull.status,
                completed=pull.completed,
                total=pull.total,
                progress=pull.progress,
            )
            self._send(ModelPullProgressNotification(params=progress))
        return None

    def _send(self, notification: BaseModel) -> None:
        try:
            self.broadcast(notification)
        except Exception:
            log.debug("broadcast failed", exc_info=True)

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(transport=self._transport, verify=tls_context())
        return self._client

    def _disk_free_gb(self, target: _Target) -> float | None:
        host = urlparse(target.base_url).hostname
        if host not in ("127.0.0.1", "localhost", "::1"):
            return None
        path = self._models_dir
        while not path.exists() and path != path.parent:
            path = path.parent
        try:
            return round(shutil.disk_usage(path).free / 1e9, 1)
        except OSError:
            return None

    def _down_hint(self) -> str:
        return ollama.down_text(self._ollama_installed())


def _env_hf_token() -> str | None:
    for name in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return None


def _count(value: object) -> int | None:
    ok = isinstance(value, int | float) and not isinstance(value, bool) and value >= 0
    return int(cast(float, value)) if ok else None


def _fraction(value: object) -> float | None:
    """oMLX's ``progress`` is a percent (0-100); the event wants 0-1."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return min(1.0, max(0.0, float(value) / 100))


def _omlx_status(task: dict[str, Any]) -> str:
    """``downloading``, with the speed and the time left when oMLX says them."""
    word = str(task.get("status") or "downloading")
    if word == "pending":
        return "waiting"
    parts = [word]
    speed = task.get("speed_bps")
    if isinstance(speed, int | float) and not isinstance(speed, bool) and speed > 0:
        parts.append(f"{speed / 1e6:.1f} MB/s")
    eta = task.get("eta_seconds")
    if isinstance(eta, int | float) and not isinstance(eta, bool) and eta > 0:
        seconds = int(eta)
        parts.append(
            f"{seconds // 60} min {seconds % 60:02d} s left"
            if seconds >= 60
            else f"{seconds} s left"
        )
    return " · ".join(parts)


def _ollama_models_dir() -> Path:
    configured = os.environ.get("OLLAMA_MODELS", "").strip()
    return Path(configured).expanduser() if configured else Path.home() / ".ollama" / "models"


def _ollama_error(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return response.text.strip() or f"HTTP {response.status_code}"
    if isinstance(body, dict) and isinstance(cast(dict[str, Any], body).get("error"), str):
        return cast(str, cast(dict[str, Any], body)["error"])
    return f"HTTP {response.status_code}"
