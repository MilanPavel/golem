"""The operating system seam. Nothing outside this package checks which system it runs on.

:func:`current` picks the implementation from ``sys.platform`` at each call, so a test
that changes ``sys.platform`` or calls :func:`use` gets the platform it asked for.
"""

from __future__ import annotations

import sys
from collections.abc import Generator
from contextlib import contextmanager

from golem.platform.base import Endpoint, Platform, SandboxKind, ServiceError, ServiceManager

_override: Platform | None = None


def current() -> Platform:
    """The platform this daemon runs on, or the one :func:`use` installed."""
    if _override is not None:
        return _override
    if sys.platform == "darwin":
        from golem.platform.darwin import DarwinPlatform

        return DarwinPlatform()
    if sys.platform == "win32":
        from golem.platform.windows import WindowsPlatform

        return WindowsPlatform()
    from golem.platform.linux import LinuxPlatform

    return LinuxPlatform()


def set_platform(platform: Platform | None) -> None:
    """Make ``platform`` the current one; ``None`` goes back to the real system."""
    global _override
    _override = platform


@contextmanager
def use(platform: Platform) -> Generator[Platform]:
    """Run a block against ``platform``."""
    previous = _override
    set_platform(platform)
    try:
        yield platform
    finally:
        set_platform(previous)


__all__ = [
    "Endpoint",
    "Platform",
    "SandboxKind",
    "ServiceError",
    "ServiceManager",
    "current",
    "set_platform",
    "use",
]
