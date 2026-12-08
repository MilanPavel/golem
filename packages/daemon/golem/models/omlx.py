"""oMLX on this machine: whether it can run here, whether it is installed, and what to say.

oMLX is an OpenAI-compatible server for MLX models on Apple Silicon. It has no health
endpoint, so "running" means ``/v1/models`` answers (see :data:`golem.models.engine.OMLX`).
Nothing here starts a process. Starting the server is step 18.14.3, downloads 18.14.6.
"""

from __future__ import annotations

import json
import platform
import shutil
from pathlib import Path
from typing import Any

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


_AT_ONCE = ("max_concurrent_requests", "max_num_seqs", "max_concurrency")
_MODEL_DIRS = ("model_dir", "models_dir", "model_directory")


def own_settings_file(home: Path | None = None) -> Path:
    """oMLX's own settings file, ``~/.omlx/settings.json``."""
    return (home or Path.home()) / ".omlx" / "settings.json"


def _find(data: object, names: tuple[str, ...]) -> object | None:
    """The first value under one of ``names``, at the top or one table down."""
    if not isinstance(data, dict):
        return None
    table: dict[str, Any] = data  # pyright: ignore[reportUnknownVariableType]
    for name in names:
        if name in table:
            return table[name]
    for value in table.values():
        if isinstance(value, dict):
            nested: dict[str, Any] = value  # pyright: ignore[reportUnknownVariableType]
            for name in names:
                if name in nested:
                    return nested[name]
    return None


def read_own_settings(path: Path) -> tuple[int | None, str | None]:
    """``(at_once, models_dir)`` from oMLX's settings file, null for what it does not say."""
    try:
        data: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    at_once = _find(data, _AT_ONCE)
    models = _find(data, _MODEL_DIRS)
    if isinstance(models, list) and models:
        models = models[0]  # pyright: ignore[reportUnknownVariableType]
    return (
        at_once if isinstance(at_once, int) and not isinstance(at_once, bool) else None,
        models if isinstance(models, str) and models else None,
    )


def models_dir(home: Path | None = None) -> Path:
    """The folder oMLX keeps its models in: its own setting, else ``~/.omlx/models``."""
    base = home or Path.home()
    _, own = read_own_settings(own_settings_file(base))
    return Path(own).expanduser() if own is not None else base / ".omlx" / "models"
