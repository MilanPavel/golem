"""Linux, and any other POSIX system, as a stub: the paths and the socket work, the rest is none.

The systemd user unit (8.2) and a bubblewrap sandbox plug in here.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

from golem.platform.base import Endpoint, SandboxKind, ServiceError, ServiceManager
from golem.platform.home import default_home

_NO_SERVICE = "the daemon service is macOS-only until the Linux service manager lands (step 8.2)"


class NoService:
    """A platform with no service manager yet: every command says so."""

    name = "none"

    def install(self) -> None:
        raise ServiceError(_NO_SERVICE)

    def uninstall(self) -> None:
        raise ServiceError(_NO_SERVICE)

    def start(self) -> None:
        raise ServiceError(_NO_SERVICE)

    def stop(self) -> None:
        raise ServiceError(_NO_SERVICE)

    def restart(self) -> None:
        raise ServiceError(_NO_SERVICE)

    def loaded(self) -> bool:
        return False

    def installed_program(self) -> list[str] | None:
        return None

    def this_program(self) -> list[str]:
        if getattr(sys, "frozen", False):
            return [sys.executable, "run"]
        return [sys.executable, "-m", "golem", "run"]

    def same_program(self, left: list[str], right: list[str]) -> bool:
        return left == right

    def log_file(self, home: Path) -> Path:
        return home / "logs" / "golem.jsonl"


class LinuxPlatform:
    name = "linux"
    sandbox_kind: SandboxKind = "none"
    notifier: str
    notifications: bool
    native_secrets = False
    folder_dialog = False

    def __init__(self) -> None:
        self._service = NoService()
        # `notify-send` (libnotify) is the one poster here; without it the answer is none.
        self.notifier = "notify-send" if shutil.which("notify-send") is not None else "none"
        self.notifications = self.notifier != "none"

    @property
    def service(self) -> ServiceManager:
        return self._service

    def default_home(self) -> Path:
        return default_home(sys.platform, os.environ, Path.home())

    def endpoint(self, socket_path: Path) -> Endpoint:
        return Endpoint("unix", str(socket_path))

    def ollama_binaries(self) -> tuple[str, ...]:
        return ("/usr/local/bin/ollama", "/usr/bin/ollama")

    def ollama_install_hint(self) -> str:
        return "curl -fsSL https://ollama.com/install.sh | sh"

    def ollama_start_hint(self) -> str:
        return "ollama serve, or systemctl --user start ollama"
