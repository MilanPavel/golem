"""The oMLX server golem starts and stops, and the Homebrew install of oMLX.

oMLX is an OpenAI-compatible server for MLX models. golem starts ``omlx serve --headless
--port N`` only when nothing answers ``/health`` on the port and the oMLX menu bar app is
not running, remembers the pid in a file so a restarted daemon takes the server back, and stops
only a server it started: when it has been idle for ``idle_stop_minutes`` and when the daemon
shuts down. It never loads a model: the server does that on the first call.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import signal
import socket
import subprocess
import time
from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping
from pathlib import Path
from typing import Literal, Protocol
from urllib.parse import urlparse

import httpx

from golem.config import OmlxSettings
from golem.models import omlx, omlx_models
from golem.models.errors import ModelUnreachable
from golem.models.install import (
    BrewInstaller,
    Broadcast,
    InstallError,
    Spawn,
    find_brew,
    spawn_brew,
)
from golem.models.ollama import is_local
from golem.net_tls import tls_context
from golem.platform.process import FORCE_SIGNAL, send_signal
from golem_protocol.commands import OllamaInstallDone, OllamaInstallOutput
from golem_protocol.rpc import OllamaInstallDoneNotification, OllamaInstallOutputNotification

log = logging.getLogger(__name__)

FORMULA = "jundot/omlx/omlx"
# The formula lives in oMLX's own repository, not a homebrew-omlx one, so the tap names it.
TAP = ("jundot/omlx", "https://github.com/jundot/omlx")
UNSUPPORTED = "oMLX needs a Mac with Apple Silicon and macOS 15"
NO_BREW = "Homebrew isn't installed. Download the oMLX app from https://omlx.ai"
_DEFAULT_PORT = 8000
_PROBE_TIMEOUT = 1.0
_START_TIMEOUT = 60.0
_POLL_SECONDS = 0.25
_STOP_GRACE = 10.0
_VERSION_TIMEOUT = 3.0

Owner = Literal["golem", "external"]
ServerState = Literal["starting", "ready", "failed", "stopped"]


class Process(Protocol):
    """What :class:`OmlxServer` needs of the process it started."""

    @property
    def pid(self) -> int: ...

    @property
    def returncode(self) -> int | None: ...

    async def wait(self) -> int: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...


Spawner = Callable[[list[str], Path], Awaitable[Process]]


async def _spawn(command: list[str], log_file: Path) -> Process:
    with log_file.open("ab") as out:
        started = time.strftime("%Y-%m-%d %H:%M:%S")
        out.write(f"--- golem started {' '.join(command)} at {started}\n".encode())
        out.flush()
        # Its own session, so Ctrl-C on a daemon in a terminal does not reach it.
        return await asyncio.create_subprocess_exec(
            *command,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )


def _socket_answers(path: Path) -> bool:
    """True when something listens on the unix socket. A file left by a quit app does not."""
    if not path.exists():
        return False
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.5)
            sock.connect(str(path))
    except OSError:
        return False
    return True


def app_running() -> bool:
    """True when the oMLX menu bar app is running. It runs its own server, so golem starts none.

    Its control socket accepts a connection, or a process runs from ``oMLX.app``.
    """
    if _socket_answers(omlx.app_socket()):
        return True
    try:
        result = subprocess.run(
            ["pgrep", "-f", "oMLX.app/Contents/MacOS"],
            capture_output=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.returncode == 0


def app_on_disk_image() -> bool:
    """True when the oMLX app runs from a mounted disk image, as ``/Volumes/oMLX/oMLX.app``.

    It stops working when the image is ejected, so the panel says to move it to Applications.
    """
    try:
        result = subprocess.run(
            ["pgrep", "-f", "^/Volumes/.*/oMLX.app/Contents/MacOS"],
            capture_output=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.returncode == 0


def command_version(path: str) -> str | None:
    """What ``omlx --version`` prints, or None when it does not say within a moment."""
    try:
        result = subprocess.run(
            [path, "--version"],
            capture_output=True,
            text=True,
            timeout=_VERSION_TIMEOUT,
            check=False,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    lines = result.stdout.strip().splitlines()
    if result.returncode != 0 or not lines:
        return None
    return lines[-1].strip() or None


def _is_omlx(pid: int) -> bool:
    try:
        result = subprocess.run(
            ["ps", "-o", "command=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return "omlx" in result.stdout and "serve" in result.stdout


def _read_pid(path: Path) -> int | None:
    try:
        text = path.read_text(encoding="utf-8").split()
    except OSError:
        return None
    return int(text[0]) if text and text[0].isdigit() else None


def _tilde(path: Path) -> str:
    home = Path.home()
    return f"~/{path.relative_to(home)}" if path.is_relative_to(home) else str(path)


class OmlxServer:
    """The oMLX server at one local URL: probe it, start it, and stop what golem started.

    :meth:`hold` wraps each use, so :meth:`stop_if_idle` never stops a server in use.
    ``listener`` hears ``starting``, ``ready``, ``failed`` (with why), and ``stopped``.
    The keyword arguments after ``pid_file`` are for tests.
    """

    def __init__(
        self,
        base_url: str,
        *,
        provider: str = "omlx",
        settings: OmlxSettings | None = None,
        log_file: Path,
        pid_file: Path,
        transport: httpx.AsyncBaseTransport | None = None,
        spawn: Spawner = _spawn,
        find_binary: Callable[[], str | None] = omlx.binary,
        can_run: Callable[[], bool] = omlx.available,
        app_is_running: Callable[[], bool] = app_running,
        version_of: Callable[[str], str | None] = command_version,
        is_omlx: Callable[[int], bool] = _is_omlx,
        kill: Callable[[int, int], None] = send_signal,
        clock: Callable[[], float] = time.monotonic,
        start_timeout: float = _START_TIMEOUT,
        poll_seconds: float = _POLL_SECONDS,
        stop_grace: float = _STOP_GRACE,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.provider = provider
        self.settings = settings or OmlxSettings()
        self.listener: Callable[[ServerState, str | None], None] = lambda _state, _message: None
        self._log_file = log_file
        self._pid_file = pid_file
        self._transport = transport
        self._spawn = spawn
        self._find_binary = find_binary
        self._can_run = can_run
        self._app_running = app_is_running
        self._version_of = version_of
        self._is_omlx = is_omlx
        self._kill = kill
        self._clock = clock
        self._start_timeout = start_timeout
        self._poll = poll_seconds
        self._grace = stop_grace
        self._lock = asyncio.Lock()
        self._client: httpx.AsyncClient | None = None
        self._process: Process | None = None
        self._owner: Owner | None = None
        self._pid: int | None = None
        self._users = 0
        self._used = clock()

    @property
    def owner(self) -> Owner | None:
        """``golem`` for a server golem started, ``external`` for another, None before a probe."""
        return self._owner

    @property
    def pid(self) -> int | None:
        return self._pid if self._owner == "golem" else None

    async def probe(self) -> bool:
        """True when something answers on the port. Notes who runs it. Starts nothing."""
        answers = await self._answers()
        async with self._lock:
            if answers and self._owner is None:
                self._take_back()
            elif not answers and self._owner is not None:
                self._forget()
        return answers

    async def version(self) -> str | None:
        """What ``omlx --version`` prints, or None when there is no command or it is silent."""
        path = self._find_binary()
        if path is None:
            return None
        return await asyncio.to_thread(self._version_of, path)

    async def ensure_running(self, *, explicit: bool = False) -> bool:
        """True when the server answers, after starting it if golem may.

        False when nothing answers and golem may not start one: ``start`` is ``manual``, this
        Mac cannot run oMLX, or there is no ``omlx`` command. Raises :class:`ModelUnreachable`
        when the menu bar app runs without its server, or when a start fails.
        ``explicit`` is a user's own start: it ignores ``start = "manual"``, which only turns
        off the automatic start before a chat.
        """
        self._used = self._clock()
        if self._process is not None and self._process.returncode is None:
            return True
        # Shielded: a caller that goes away mid-start must not leave a server nobody owns.
        return await asyncio.shield(self._ensure(explicit))

    async def start(self) -> bool:
        """Start the server as ``engine.start`` asks. Same as :meth:`ensure_running`, but a Mac
        that cannot run oMLX is an error, not a quiet False."""
        if not self._can_run():
            raise ModelUnreachable(
                UNSUPPORTED, provider=self.provider, hint="use a hosted model or Ollama here"
            )
        return await self.ensure_running(explicit=True)

    async def _ensure(self, explicit: bool = False) -> bool:
        async with self._lock:
            if await self._answers():
                if self._owner is None:
                    self._take_back()
                return True
            self._forget()
            if (self.settings.start != "auto" and not explicit) or not self._can_run():
                return False
            path = self._find_binary()
            if path is None:
                return False
            if await asyncio.to_thread(self._app_running):
                raise ModelUnreachable(
                    "The oMLX app is running without its server",
                    provider=self.provider,
                    hint="start the server from the oMLX menu bar icon",
                )
            await self._start(path)
            return True

    @contextlib.asynccontextmanager
    async def hold(self) -> AsyncGenerator[None]:
        """Make sure the server runs, and keep the idle stop away while inside."""
        await self.ensure_running()
        self._users += 1
        try:
            yield
        finally:
            self._users -= 1
            self._used = self._clock()

    async def stop_if_idle(self) -> bool:
        """Stop a server golem started once nothing has held it for ``idle_stop_minutes``."""
        minutes = self.settings.idle_stop_minutes
        if self._owner != "golem" or self._users > 0 or minutes == 0:
            return False
        if self._clock() - self._used < minutes * 60:
            return False
        log.info("stopping omlx at %s: unused for %d minutes", self.base_url, minutes)
        await self.stop()
        return True

    async def stop(self) -> None:
        """Stop the server if golem started it. A server golem did not start keeps running."""
        async with self._lock:
            if self._owner != "golem":
                return
            if self._process is not None:
                await self._stop_child(self._process)
            elif self._pid is not None:
                await self._stop_pid(self._pid)
            self._forget()
            self.listener("stopped", None)

    async def aclose(self) -> None:
        await self.stop()
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _start(self, path: str) -> None:
        self.listener("starting", None)
        command = [path, "serve", "--headless", "--port", str(self._port())]
        log.info("starting %s", " ".join(command))
        try:
            self._log_file.parent.mkdir(parents=True, exist_ok=True)
            process = await self._spawn(command, self._log_file)
        except OSError as exc:
            self._fail(str(exc))
            return
        deadline = self._clock() + self._start_timeout
        while not await self._healthy():
            if process.returncode is not None and not await self._answers():
                self._fail(f"omlx serve exited with code {process.returncode}")
            if self._clock() >= deadline:
                await self._stop_child(process)
                self._fail(f"omlx serve did not answer within {self._start_timeout:g} s")
            await asyncio.sleep(self._poll)
        if process.returncode is not None:
            # Another server took the port first, so this one gave up.
            self._owner = "external"
            self.listener("ready", None)
            return
        self._process = process
        self._owner = "golem"
        self._pid = process.pid
        with contextlib.suppress(OSError):
            self._pid_file.parent.mkdir(parents=True, exist_ok=True)
            self._pid_file.write_text(f"{process.pid}\n", encoding="utf-8")
        log.info("omlx serve is answering at %s, pid %d", self.base_url, process.pid)
        self.listener("ready", None)

    def _fail(self, reason: str) -> None:
        log.warning("omlx serve did not start: %s", reason)
        self.listener("failed", reason)
        raise ModelUnreachable(
            f"oMLX did not start: {reason}",
            provider=self.provider,
            hint=f"see {_tilde(self._log_file)}",
        )

    def _take_back(self) -> None:
        """A server answers that this daemon did not start. Did golem start it before?"""
        pid = _read_pid(self._pid_file)
        if pid is not None and self._is_omlx(pid):
            self._owner, self._pid = "golem", pid
            log.info("took back omlx serve at %s, pid %d", self.base_url, pid)
            return
        self._pid_file.unlink(missing_ok=True)
        self._owner = "external"

    def _forget(self) -> None:
        if self._owner == "golem":
            self._pid_file.unlink(missing_ok=True)
        self._process = None
        self._owner = None
        self._pid = None

    async def _stop_child(self, process: Process) -> None:
        if process.returncode is not None:
            return
        process.terminate()
        try:
            await asyncio.wait_for(process.wait(), self._grace)
        except TimeoutError:
            process.kill()
            await process.wait()

    async def _stop_pid(self, pid: int) -> None:
        try:
            self._kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            return
        deadline = self._clock() + self._grace
        while self._clock() < deadline:
            try:
                self._kill(pid, 0)
            except ProcessLookupError:
                return
            await asyncio.sleep(self._poll)
        with contextlib.suppress(ProcessLookupError):
            self._kill(pid, FORCE_SIGNAL)

    async def _answers(self) -> bool:
        """True when ``GET /health`` answers, also while it says ``loading`` (a server is there)."""
        return await omlx_models.health(self._http(), self.base_url) is not None

    async def _healthy(self) -> bool:
        return await omlx_models.health(self._http(), self.base_url) == "healthy"

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(transport=self._transport, verify=tls_context())
        return self._client

    def _port(self) -> int:
        return urlparse(self.base_url).port or self.settings.port or _DEFAULT_PORT


class OmlxServers:
    """The :class:`OmlxServer` for each local oMLX URL, made on first use."""

    def __init__(
        self,
        settings: OmlxSettings,
        *,
        log_file: Path,
        run_dir: Path,
        make: Callable[..., OmlxServer] = OmlxServer,
    ) -> None:
        self.settings = settings
        self._log_file = log_file
        self._run_dir = run_dir
        self._make = make
        self._servers: dict[str, OmlxServer] = {}

    def get(self, provider: str, base_url: str) -> OmlxServer | None:
        """The server for ``base_url``, or None when it is not on this machine."""
        url = base_url.rstrip("/")
        if not is_local(url):
            return None
        server = self._servers.get(url)
        if server is None:
            port = urlparse(url).port or _DEFAULT_PORT
            server = self._make(
                url,
                provider=provider,
                settings=self.settings,
                log_file=self._log_file,
                pid_file=self._run_dir / f"omlx-{port}.pid",
            )
            self._servers[url] = server
        server.settings = self.settings
        return server

    async def stop_idle(self) -> None:
        for server in list(self._servers.values()):
            server.settings = self.settings
            await server.stop_if_idle()

    async def aclose(self) -> None:
        for server in list(self._servers.values()):
            await server.aclose()


class OmlxInstaller(BrewInstaller):
    """``brew tap jundot/omlx <repo>``, then ``brew install jundot/omlx/omlx``, reported as
    ``ollama.install.output`` and ``.done`` with ``engine`` set to ``omlx``."""

    def __init__(
        self,
        *,
        broadcast: Broadcast | None = None,
        find: Callable[[], str | None] = find_brew,
        installed: Callable[[], bool] = lambda: omlx.binary() is not None,
        can_run: Callable[[], bool] = omlx.available,
        spawn: Spawn = spawn_brew,
        env: Mapping[str, str] | None = None,
        stop_grace: float = 5.0,
    ) -> None:
        super().__init__(
            FORMULA,
            output=lambda text: OllamaInstallOutputNotification(
                params=OllamaInstallOutput(text=text, engine="omlx")
            ),
            done=lambda outcome, reason: OllamaInstallDoneNotification(
                params=OllamaInstallDone(outcome=outcome, reason=reason, engine="omlx")
            ),
            installed=installed,
            no_brew=NO_BREW,
            broadcast=broadcast,
            find=find,
            spawn=spawn,
            env=env,
            stop_grace=stop_grace,
            tap=TAP,
        )
        self._can_run = can_run

    async def start(self) -> bool:
        if not self._can_run():
            raise InstallError(UNSUPPORTED)
        return await super().start()
