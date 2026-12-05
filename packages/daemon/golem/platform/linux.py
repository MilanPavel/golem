"""Linux, and any other POSIX system: the paths and the socket, and a systemd user unit.

A bubblewrap sandbox would plug in here. Nothing here needs root.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

from golem.platform.base import Endpoint, SandboxKind, ServiceManager
from golem.platform.home import default_home
from golem.systemd import SystemdService


class LinuxPlatform:
    name = "linux"
    sandbox_kind: SandboxKind = "none"
    notifier: str
    notifications: bool
    native_secrets = False
    folder_dialog = False

    def __init__(self, service: ServiceManager | None = None) -> None:
        self._service = service or SystemdService()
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
