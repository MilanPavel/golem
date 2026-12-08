"""Installing the oMLX app from its disk image, for a network where brew cannot build oMLX.

brew builds oMLX from source and fetches Python packages from PyPI, which a corporate proxy
may block. The app needs no build: this downloads the ``.dmg`` of the latest release of
``jundot/omlx`` for this macOS, mounts it read-only, copies ``oMLX.app`` to ``/Applications``
(else ``~/Applications``, which needs no admin), detaches, deletes the image and opens the app.

It reports as ``ollama.install.output`` and ``ollama.install.done`` with ``engine`` set to
``omlx``, like the brew install, so a client shows the same log for both.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import platform
import re
import shutil
import tempfile
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Literal, cast

import httpx
from pydantic import BaseModel

from golem.models import omlx
from golem.models.install import Broadcast, InstallError
from golem.net_tls import tls_context
from golem_protocol.commands import OllamaInstallDone, OllamaInstallOutput
from golem_protocol.rpc import OllamaInstallDoneNotification, OllamaInstallOutputNotification

log = logging.getLogger(__name__)

RELEASE_URL = "https://api.github.com/repos/jundot/omlx/releases/latest"
UNSUPPORTED = "oMLX needs a Mac with Apple Silicon and macOS 15"
_ASSET = re.compile(r"-macos(\d+)(?:-[A-Za-z0-9]+)*\.dmg$")
_CHUNK = 1 << 20
_REPORT_EVERY = 0.5
_STEP_TIMEOUT = 120.0

Run = Callable[[list[str]], Awaitable[tuple[int, str]]]


class AppInstallError(Exception):
    """A step of the app install failed; the message goes to the client."""


async def run_command(args: list[str]) -> tuple[int, str]:
    """Run ``args`` and return its exit code and its output (stdout and stderr together)."""
    try:
        process = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    except OSError as exc:
        return 127, f"could not run {args[0]}: {exc}"
    try:
        out, _ = await asyncio.wait_for(process.communicate(), timeout=_STEP_TIMEOUT)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            process.kill()
        await process.wait()
        return 124, f"{args[0]} did not finish within {int(_STEP_TIMEOUT)} seconds"
    return process.returncode or 0, out.decode("utf-8", errors="replace").strip()


def macos_major() -> int:
    major = platform.mac_ver()[0].partition(".")[0]
    return int(major) if major.isdigit() else 0


def pick_asset(assets: list[dict[str, object]], major: int) -> dict[str, object] | None:
    """The ``.dmg`` built for the newest macOS that is not newer than ``major``.

    Names end in ``-macos15-sequoia.dmg`` or ``-macos26-27.dmg``; the number after ``macos``
    is the oldest macOS the image runs on, so a later macOS takes the newest image.
    """
    best: tuple[int, dict[str, object]] | None = None
    for asset in assets:
        name = asset.get("name")
        match = _ASSET.search(name) if isinstance(name, str) else None
        if match is None or not isinstance(asset.get("browser_download_url"), str):
            continue
        built_for = int(match.group(1))
        if built_for <= major and (best is None or built_for > best[0]):
            best = (built_for, asset)
    return None if best is None else best[1]


def applications_folder() -> Path:
    """``/Applications`` when this user can write there, else ``~/Applications`` (made)."""
    system = Path("/Applications")
    if os.access(system, os.W_OK):
        return system
    own = Path.home() / "Applications"
    own.mkdir(parents=True, exist_ok=True)
    return own


def _megabytes(count: float) -> str:
    return f"{count / 1_000_000:.0f} MB"


class OmlxAppInstaller:
    """At most one app install at a time. The keyword arguments are for tests."""

    def __init__(
        self,
        *,
        broadcast: Broadcast | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        run: Run = run_command,
        can_run: Callable[[], bool] = omlx.available,
        major: Callable[[], int] = macos_major,
        destination: Callable[[], Path] = applications_folder,
        work_dir: Path | None = None,
    ) -> None:
        self.broadcast: Broadcast = broadcast or (lambda _model: None)
        self._transport = transport
        self._run = run
        self._can_run = can_run
        self._major = major
        self._destination = destination
        self._work_dir = work_dir
        self._task: asyncio.Task[None] | None = None
        self._attached: Path | None = None

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self) -> bool:
        """Start the install. False when one is already running. Raises :class:`InstallError`."""
        if self.running:
            return False
        if not self._can_run():
            raise InstallError(UNSUPPORTED)
        self._task = asyncio.create_task(self._follow())
        return True

    async def cancel(self) -> bool:
        """Stop a running install; the image is detached and deleted first."""
        task = self._task
        if task is None or task.done():
            return False
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return True

    async def aclose(self) -> None:
        await self.cancel()

    async def _follow(self) -> None:
        outcome: Literal["installed", "failed", "stopped"] = "installed"
        reason: str | None = None
        try:
            await self._install()
        except asyncio.CancelledError:
            outcome = "stopped"
        except AppInstallError as exc:
            outcome, reason = "failed", str(exc)
        except Exception as exc:
            log.exception("the oMLX app install failed")
            outcome, reason = "failed", f"{type(exc).__name__}: {exc}"
        log.info("oMLX app install ended outcome=%s", outcome)
        self._send(
            OllamaInstallDoneNotification(
                params=OllamaInstallDone(outcome=outcome, reason=reason, engine="omlx")
            )
        )

    async def _install(self) -> None:
        major = self._major()
        async with httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=True,
            verify=tls_context(),
            timeout=httpx.Timeout(30.0, read=60.0),
            headers={"User-Agent": "golem", "Accept": "application/vnd.github+json"},
        ) as client:
            self._say("Looking for the latest oMLX release on GitHub\n")
            response = await client.get(RELEASE_URL)
            if response.status_code != 200:
                raise AppInstallError(f"GitHub answered {response.status_code} for {RELEASE_URL}")
            body = cast("dict[str, Any]", response.json())
            raw = cast("list[Any]", body.get("assets") or [])
            assets = [cast("dict[str, object]", a) for a in raw if isinstance(a, dict)]
            asset = pick_asset(assets, major)
            if asset is None:
                raise AppInstallError(f"the latest oMLX release has no app for macOS {major}")
            work = Path(tempfile.mkdtemp(prefix="golem-omlx-", dir=self._work_dir))
            try:
                image = work / str(asset["name"])
                await self._download(client, asset, image)
                await self._copy_app(image, work / "mount")
            finally:
                await asyncio.shield(self._clean(work))
        await self._open()

    async def _download(
        self, client: httpx.AsyncClient, asset: dict[str, object], image: Path
    ) -> None:
        total = asset.get("size")
        self._say(f"Downloading {asset['name']}\n")
        done, last, started = 0, 0.0, time.monotonic()
        with image.open("wb") as handle:
            async with client.stream("GET", str(asset["browser_download_url"])) as stream:
                if stream.status_code != 200:
                    raise AppInstallError(f"the download answered {stream.status_code}")
                header = stream.headers.get("content-length", "")
                if header.isdigit():
                    total = int(header)
                async for chunk in stream.aiter_bytes(_CHUNK):
                    handle.write(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if now - last >= _REPORT_EVERY:
                        last = now
                        self._progress(done, total, now - started)
        self._progress(done, total, time.monotonic() - started)
        self._say("\n")

    def _progress(self, done: int, total: object, seconds: float) -> None:
        speed = done / seconds if seconds > 0 else 0.0
        of = f" of {_megabytes(total)}" if isinstance(total, int) and total > 0 else ""
        self._say(f"\r{_megabytes(done)}{of}, {_megabytes(speed)}/s")

    async def _copy_app(self, image: Path, mount: Path) -> None:
        mount.mkdir()
        self._say("Mounting the disk image\n")
        code, out = await self._run(
            ["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", str(mount), str(image)]
        )
        if code != 0:
            raise AppInstallError(f"hdiutil attach exited with code {code}: {out}")
        self._attached = mount
        source = mount / "oMLX.app"
        if not source.exists():
            raise AppInstallError("the disk image has no oMLX.app")
        target = self._destination() / "oMLX.app"
        self._say(f"Copying oMLX.app to {target.parent}\n")
        code, out = await self._run(["ditto", str(source), str(target)])
        if code != 0:
            raise AppInstallError(f"ditto exited with code {code}: {out}")

    async def _clean(self, work: Path) -> None:
        """Detach the image when it is attached, then delete the download and its folder."""
        mount, self._attached = self._attached, None
        if mount is not None:
            code, _ = await self._run(["hdiutil", "detach", str(mount)])
            if code != 0:
                await self._run(["hdiutil", "detach", "-force", str(mount)])
        shutil.rmtree(work, ignore_errors=True)

    async def _open(self) -> None:
        app = self._destination() / "oMLX.app"
        self._say(f"Opening {app}\n")
        code, out = await self._run(["open", str(app)])
        if code != 0:
            raise AppInstallError(f"open exited with code {code}: {out}")

    def _say(self, text: str) -> None:
        self._send(
            OllamaInstallOutputNotification(params=OllamaInstallOutput(text=text, engine="omlx"))
        )

    def _send(self, notification: BaseModel) -> None:
        try:
            self.broadcast(notification)
        except Exception:
            log.exception("could not send %s", type(notification).__name__)
