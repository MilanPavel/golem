"""What every platform answers. The protocols and the plain values they use."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

SandboxKind = Literal["sandbox-exec", "none"]
"""How a shell command is confined: macOS ``sandbox-exec``, or not at all."""


class ServiceError(Exception):
    """The service manager is unavailable on this platform, or one of its commands failed."""


@dataclass(frozen=True, slots=True)
class Endpoint:
    """Where the daemon listens.

    ``unix`` is a socket path, ``pipe`` a Windows pipe name, and ``tcp`` a connection file that
    names a loopback port and a token (ADR-067). ``address`` is a path for ``unix`` and ``tcp``.
    """

    kind: Literal["unix", "pipe", "tcp"]
    address: str

    @property
    def uri(self) -> str:
        return f"{self.kind}:{self.address}"


class ServiceManager(Protocol):
    """The per-user service that keeps the daemon running (launchd, systemd --user, ...)."""

    name: str
    """What the service is called in messages, such as ``launchd``."""

    def install(self) -> None: ...

    def uninstall(self) -> None: ...

    def start(self) -> None: ...

    def stop(self) -> None: ...

    def restart(self) -> None: ...

    def loaded(self) -> bool: ...

    def installed_program(self) -> list[str] | None:
        """The command the service runs, or None when it is not installed."""
        ...

    def this_program(self) -> list[str]:
        """The command the service should run: this daemon."""
        ...

    def same_program(self, left: list[str], right: list[str]) -> bool: ...

    def log_file(self, home: Path) -> Path:
        """The file ``golem daemon logs`` prints, for the golem home ``home``."""
        ...


class Platform(Protocol):
    """Everything in the daemon that depends on the operating system."""

    name: str
    sandbox_kind: SandboxKind
    notifications: bool
    """True when the daemon can post a desktop notification."""
    notifier: str
    """The program that posts it, such as ``osascript`` or ``notify-send``, or ``none``."""
    native_secrets: bool
    """True when API keys live in the system keychain."""
    folder_dialog: bool
    """True when the daemon can show a folder picker."""

    @property
    def service(self) -> ServiceManager: ...

    def default_home(self) -> Path:
        """The golem home when neither an argument nor ``GOLEM_HOME`` names one."""
        ...

    def endpoint(self, socket_path: Path) -> Endpoint:
        """The endpoint a daemon with this socket path listens on."""
        ...

    def ollama_binaries(self) -> tuple[str, ...]:
        """Where an Ollama install puts its binary, besides ``PATH``."""
        ...

    def ollama_install_hint(self) -> str:
        """The shell command that installs Ollama."""
        ...

    def ollama_start_hint(self) -> str:
        """What the user does to start an installed Ollama by hand."""
        ...
