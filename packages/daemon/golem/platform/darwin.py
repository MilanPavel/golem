"""macOS: launchd, sandbox-exec, the Keychain, osascript, Homebrew."""

from __future__ import annotations

import os
from pathlib import Path

from golem import launchd
from golem.platform.base import Endpoint, SandboxKind, ServiceManager
from golem.platform.home import default_home


class LaunchdService:
    """The launchd user agent ``dev.golem.daemon``. The work is in :mod:`golem.launchd`."""

    name = "launchd"

    def install(self) -> None:
        launchd.install()

    def uninstall(self) -> None:
        launchd.uninstall()

    def start(self) -> None:
        launchd.start()

    def stop(self) -> None:
        launchd.stop()

    def restart(self) -> None:
        launchd.restart()

    def loaded(self) -> bool:
        return launchd.job_loaded()

    def installed_program(self) -> list[str] | None:
        destination = launchd.plist_path()
        if not destination.is_file():
            return None
        return launchd.installed_program(destination) or []

    def this_program(self) -> list[str]:
        return launchd.run_command()

    def same_program(self, left: list[str], right: list[str]) -> bool:
        return launchd.same_program(left, right)

    def log_file(self, home: Path) -> Path:
        return home / "logs" / "golem.jsonl"


class DarwinPlatform:
    name = "darwin"
    sandbox_kind: SandboxKind = "sandbox-exec"
    notifications = True
    notifier = "osascript"
    native_secrets = True
    folder_dialog = True

    def __init__(self) -> None:
        self._service = LaunchdService()

    @property
    def service(self) -> ServiceManager:
        return self._service

    def default_home(self) -> Path:
        return default_home("darwin", os.environ, Path.home())

    def endpoint(self, socket_path: Path) -> Endpoint:
        return Endpoint("unix", str(socket_path))

    def ollama_binaries(self) -> tuple[str, ...]:
        return (
            "/opt/homebrew/bin/ollama",
            "/usr/local/bin/ollama",
            "/Applications/Ollama.app/Contents/Resources/ollama",
        )

    def ollama_install_hint(self) -> str:
        return "brew install ollama"

    def ollama_start_hint(self) -> str:
        return "brew services start ollama, or open the Ollama app"
