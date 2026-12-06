"""A platform for tests: every capability is a field, and the service records its calls."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from golem.platform.base import Endpoint, SandboxKind, ServiceManager


@dataclass
class FakeService:
    name: str = "fake"
    program: list[str] | None = None
    is_loaded: bool = False
    calls: list[str] = field(default_factory=list[str])

    def install(self) -> None:
        self.calls.append("install")
        self.program = self.this_program()
        self.is_loaded = True

    def uninstall(self) -> None:
        self.calls.append("uninstall")
        self.program = None
        self.is_loaded = False

    def start(self) -> None:
        self.calls.append("start")
        self.is_loaded = True

    def stop(self) -> None:
        self.calls.append("stop")
        self.is_loaded = False

    def restart(self) -> None:
        self.calls.append("restart")
        self.is_loaded = True

    def loaded(self) -> bool:
        return self.is_loaded

    def installed_program(self) -> list[str] | None:
        return self.program

    def this_program(self) -> list[str]:
        return ["/fake/golem", "run"]

    def same_program(self, left: list[str], right: list[str]) -> bool:
        return left == right

    def log_file(self, home: Path) -> Path:
        return home / "logs" / "golem.jsonl"


@dataclass
class FakePlatform:
    name: str = "fake"
    sandbox_kind: SandboxKind = "none"
    notifications: bool = False
    notifier: str = "none"
    native_secrets: bool = False
    folder_dialog: bool = False
    home: Path = Path("/fake/home/.golem")
    pipe: str | None = None
    tcp: bool = False
    """True when the endpoint is a loopback connection file, as on Windows."""
    install_hint: str = "fake-install ollama"
    start_hint: str = "fake-start ollama"
    binaries: tuple[str, ...] = ()
    fake_service: FakeService = field(default_factory=FakeService)

    @property
    def service(self) -> ServiceManager:
        return self.fake_service

    def default_home(self) -> Path:
        return self.home

    def endpoint(self, socket_path: Path) -> Endpoint:
        if self.pipe is not None:
            return Endpoint("pipe", self.pipe)
        if self.tcp:
            return Endpoint("tcp", str(socket_path))
        return Endpoint("unix", str(socket_path))

    def ollama_binaries(self) -> tuple[str, ...]:
        return self.binaries

    def ollama_install_hint(self) -> str:
        return self.install_hint

    def ollama_start_hint(self) -> str:
        return self.start_hint
