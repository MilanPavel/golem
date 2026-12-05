"""The default golem home for each operating system."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path, PureWindowsPath


def default_home(system: str, env: Mapping[str, str], user_home: Path) -> Path:
    """``~/.golem`` on macOS and Linux, ``%LOCALAPPDATA%\\golem`` on Windows."""
    if system == "win32":
        local = env.get("LOCALAPPDATA", "").strip()
        base = PureWindowsPath(local) if local else PureWindowsPath(user_home) / "AppData" / "Local"
        return Path(base / "golem")
    return user_home / ".golem"
