"""Windows: an ``HKCU\\...\\Run`` entry for the service, loopback TCP for the transport.

Nothing here needs admin rights (ADR-066, ADR-067). The Run key starts the daemon at logon. A
scheduled task with a logon trigger was the first choice, but ``schtasks /create /sc onlogon``
is documented to need elevation for some triggers and is reported to fail with "Access is
denied" for a standard user, so it is not used. Nobody restarts a daemon that dies between
logons: ``golem`` and the desktop app call ``start`` when nothing answers.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Protocol, cast

from golem.paths import resolve_paths
from golem.platform.base import Endpoint, SandboxKind, ServiceError, ServiceManager
from golem.platform.home import default_home
from golem.platform.tcp import ConnectionFileError, open_endpoint

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
VALUE_NAME = "GolemDaemon"

# subprocess.DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW, as numbers because
# the names exist only on Windows.
_DETACHED_FLAGS = 0x00000008 | 0x00000200 | 0x08000000
_STOP_WAIT_SECONDS = 15.0


class RunKey(Protocol):
    """The one registry value the service owns."""

    def get(self) -> str | None: ...

    def set(self, command: str) -> None: ...

    def delete(self) -> None: ...


class RegistryRunKey:
    """``HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run``, through :mod:`winreg`."""

    def get(self) -> str | None:
        if sys.platform != "win32":
            raise ServiceError("the Run key exists only on Windows")
        import winreg

        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
                value, _kind = winreg.QueryValueEx(key, VALUE_NAME)
        except FileNotFoundError:
            return None
        return value if isinstance(value, str) else None

    def set(self, command: str) -> None:
        if sys.platform != "win32":
            raise ServiceError("the Run key exists only on Windows")
        import winreg

        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
            winreg.SetValueEx(key, VALUE_NAME, 0, winreg.REG_SZ, command)

    def delete(self) -> None:
        if sys.platform != "win32":
            raise ServiceError("the Run key exists only on Windows")
        import winreg

        with (
            contextlib.suppress(FileNotFoundError),
            winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key,
        ):
            winreg.DeleteValue(key, VALUE_NAME)


def split_command(command: str) -> list[str]:
    """A Run value back into its words, with the rules ``CommandLineToArgvW`` uses for quotes."""
    words: list[str] = []
    current: list[str] = []
    quoted = False
    started = False
    for char in command:
        if char == '"':
            quoted = not quoted
            started = True
        elif char in " \t" and not quoted:
            if started:
                words.append("".join(current))
                current, started = [], False
        else:
            current.append(char)
            started = True
    if started:
        words.append("".join(current))
    return words


def _spawn_detached(program: list[str]) -> None:
    subprocess.Popen(
        program,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
        creationflags=_DETACHED_FLAGS,
    )


class RunKeyService:
    """The Run entry ``GolemDaemon``. It starts at logon; ``start`` starts it now."""

    name = "run-key"

    def __init__(
        self,
        registry: RunKey | None = None,
        spawn: Callable[[list[str]], None] = _spawn_detached,
    ) -> None:
        self._registry: RunKey = registry or RegistryRunKey()
        self._spawn = spawn

    def install(self) -> None:
        """Write the entry, and start the daemon when none runs."""
        resolve_paths().ensure_layout()
        self._registry.set(subprocess.list2cmdline(self.this_program()))
        self.start()

    def uninstall(self) -> None:
        self.stop()
        if self._registry.get() is None:
            print("daemon is not installed", file=sys.stderr)
            return
        self._registry.delete()

    def start(self) -> None:
        """Start the daemon the entry names (or this one) unless one answers already."""
        if self._answers():
            return
        self._spawn(self.installed_program() or self.this_program())

    def stop(self) -> None:
        """Ask the daemon to drain and exit, through ``daemon.shutdown``, then wait for it."""
        if not self._answers():
            print("daemon is not running", file=sys.stderr)
            return
        try:
            asyncio.run(_ask_shutdown(_endpoint()))
        except (OSError, ConnectionFileError, ValueError) as exc:
            raise ServiceError(f"daemon.shutdown failed: {exc}") from exc
        deadline = time.monotonic() + _STOP_WAIT_SECONDS
        while self._answers():
            if time.monotonic() > deadline:
                raise ServiceError("the daemon did not stop in time")
            time.sleep(0.2)

    def restart(self) -> None:
        self.stop()
        self.start()

    def loaded(self) -> bool:
        return self._registry.get() is not None

    def installed_program(self) -> list[str] | None:
        value = self._registry.get()
        if value is None:
            return None
        return split_command(value) or []

    def this_program(self) -> list[str]:
        if getattr(sys, "frozen", False):
            return [sys.executable, "run"]
        return [sys.executable, "-m", "golem", "run"]

    def same_program(self, left: list[str], right: list[str]) -> bool:
        if len(left) != len(right):
            return False
        if left[1:] != right[1:]:
            return False
        return os.path.normcase(os.path.realpath(left[0])) == os.path.normcase(
            os.path.realpath(right[0])
        )

    def log_file(self, home: Path) -> Path:
        return home / "logs" / "golem.jsonl"

    def _answers(self) -> bool:
        """True when a daemon accepts a connection: the connection file names a live port."""
        try:
            asyncio.run(_probe(_endpoint()))
        except (OSError, ConnectionFileError, TimeoutError):
            return False
        return True


def _endpoint() -> Endpoint:
    return resolve_paths().endpoint


async def _probe(endpoint: Endpoint) -> None:
    async with asyncio.timeout(3):
        _reader, writer = await open_endpoint(endpoint)
    writer.close()
    with contextlib.suppress(OSError):
        await writer.wait_closed()


async def _ask_shutdown(endpoint: Endpoint) -> None:
    from golem_protocol.version import PROTOCOL_MAJOR

    async with asyncio.timeout(10):
        reader, writer = await open_endpoint(endpoint)
        try:
            hello = {"protocol_major": PROTOCOL_MAJOR, "protocol_minor": 0, "client": "service"}
            for number, (method, params) in enumerate(
                [("hello", hello), ("daemon.shutdown", {})], start=1
            ):
                request = {"jsonrpc": "2.0", "id": number, "method": method, "params": params}
                writer.write(json.dumps(request).encode() + b"\n")
                await writer.drain()
                while True:
                    line = await reader.readline()
                    if not line:
                        raise ConnectionError("the daemon closed the connection")
                    reply: object = json.loads(line)
                    if (
                        isinstance(reply, dict)
                        and cast(dict[str, object], reply).get("id") == number
                    ):
                        break
        finally:
            writer.close()
            with contextlib.suppress(OSError):
                await writer.wait_closed()


class WindowsPlatform:
    name = "windows"
    sandbox_kind: SandboxKind = "none"
    # A toast needs an app identity (an AppUserModelID shortcut) that the per-user install has
    # not set up yet, so no poster is offered and `golem doctor` reports `none`.
    notifications = False
    notifier = "none"
    native_secrets = False
    folder_dialog = False

    def __init__(self) -> None:
        self._service = RunKeyService()

    @property
    def service(self) -> ServiceManager:
        return self._service

    def default_home(self) -> Path:
        return default_home("win32", os.environ, Path.home())

    def endpoint(self, socket_path: Path) -> Endpoint:
        return Endpoint("tcp", str(socket_path))

    def ollama_binaries(self) -> tuple[str, ...]:
        local = os.environ.get("LOCALAPPDATA", "").strip()
        if not local:
            return ()
        return (str(Path(local) / "Programs" / "Ollama" / "ollama.exe"),)

    def ollama_install_hint(self) -> str:
        return "winget install Ollama.Ollama"

    def ollama_start_hint(self) -> str:
        return "start Ollama from the Start menu"
