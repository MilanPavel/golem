"""oMLX on this machine: whether it can run here, whether it is installed, and what to say.

oMLX is an OpenAI-compatible server for MLX models on Apple Silicon. It has no health
endpoint, so "running" means ``/v1/models`` answers (see :data:`golem.models.engine.OMLX`).
Nothing here starts a process. Starting the server is step 18.14.3, downloads 18.14.6.
"""

from __future__ import annotations

import platform
import shutil
from pathlib import Path

NOT_YET = "oMLX is not set up from golem yet"
_APP = Path("/Applications/oMLX.app")
_MIN_MACOS = 15


def available() -> bool:
    """True on a Mac with Apple Silicon and macOS 15 or later, the only place oMLX runs."""
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        return False
    major = platform.mac_ver()[0].partition(".")[0]
    return major.isdigit() and int(major) >= _MIN_MACOS


def binary() -> str | None:
    """The ``omlx`` command on ``PATH``, in ``~/.omlx/bin``, or in Homebrew's folder, or None."""
    found = shutil.which("omlx")
    if found is not None:
        return found
    candidates = (Path.home() / ".omlx" / "bin" / "omlx", Path("/opt/homebrew/bin/omlx"))
    return next((str(path) for path in candidates if path.exists()), None)


def app_installed() -> bool:
    """True when the oMLX menu bar app is in ``/Applications``."""
    return _APP.exists()


def installed() -> bool:
    """True when the command or the app is present."""
    return binary() is not None or app_installed()
