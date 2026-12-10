"""oMLX on this machine: whether it can run here, whether it is installed, and what to say.

oMLX is an OpenAI-compatible server for MLX models on Apple Silicon. "Running" means its
``GET /health`` answers (no key needed; ``loading`` while pinned models preload).
Nothing here starts a process. Starting the server is step 18.14.3.
"""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
from pathlib import Path
from typing import Any, cast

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
    if found is not None and not _shim_target_missing(Path(found)):
        return found
    candidates = (Path.home() / ".omlx" / "bin" / "omlx", Path("/opt/homebrew/bin/omlx"))
    return next(
        (str(path) for path in candidates if path.exists() and not _shim_target_missing(path)),
        None,
    )


def _shim_target_missing(path: Path) -> bool:
    """True when ``path`` is the app's shell shim and the app it ``exec``s is gone.

    The shim's last line is ``exec '<app>/Contents/MacOS/omlx-cli' "$@"``. After an ejected
    disk image that path is missing, so the command is not usable.
    """
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        return False
    last = next((line.strip() for line in reversed(lines) if line.strip()), "")
    match = re.match(r"""exec\s+(['"])(.+?)\1""", last)
    return match is not None and not Path(match.group(2)).exists()


def app_installed() -> bool:
    """True when the oMLX menu bar app is in ``/Applications`` or ``~/Applications``."""
    return any((folder / "oMLX.app").exists() for folder in app_folders())


def app_folders() -> tuple[Path, ...]:
    """Where the oMLX app is looked for: the system's Applications folder, then the user's."""
    return (Path("/Applications"), Path.home() / "Applications")


def installed() -> bool:
    """True when the command or the app is present."""
    return binary() is not None or app_installed()


_APP_SUPPORT = Path("Library") / "Application Support" / "oMLX"


def base_path(home: Path | None = None) -> Path:
    """oMLX's base folder (settings, models, logs).

    With ``home`` given (tests), ``<home>/.omlx``. Otherwise ``OMLX_BASE_PATH``, else the
    folder the menu bar app wrote to its ``base-path`` file, else ``~/.omlx``.
    """
    if home is not None:
        return home / ".omlx"
    env = os.environ.get("OMLX_BASE_PATH", "").strip()
    if env:
        return Path(env).expanduser()
    try:
        moved = (Path.home() / _APP_SUPPORT / "base-path").read_text(encoding="utf-8").strip()
    except OSError:
        moved = ""
    return Path(moved).expanduser() if moved else Path.home() / ".omlx"


def app_socket() -> Path:
    """The menu bar app's control socket. It exists while the app runs."""
    return Path.home() / _APP_SUPPORT / "control.sock"


def own_settings_file(home: Path | None = None) -> Path:
    """oMLX's own settings file, ``<base>/settings.json``."""
    return base_path(home) / "settings.json"


def _table(data: object, name: str) -> dict[str, Any]:
    if not isinstance(data, dict):
        return {}
    value = cast("dict[str, Any]", data).get(name)
    return cast("dict[str, Any]", value) if isinstance(value, dict) else {}


def _read(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _model_dirs(data: object, base: Path) -> list[Path]:
    """``model.model_dirs``, else the deprecated ``model.model_dir``, else ``<base>/models``."""
    model = _table(data, "model")
    dirs = model.get("model_dirs")
    names = (
        [d for d in cast("list[object]", dirs) if isinstance(d, str) and d]
        if isinstance(dirs, list)
        else []
    )
    if not names:
        old = model.get("model_dir")
        names = [old] if isinstance(old, str) and old else []
    return [Path(n).expanduser() for n in names] or [base / "models"]


def read_own_settings(path: Path) -> tuple[int | None, str | None]:
    """``(at_once, models_dir)`` from oMLX's settings file, null for what it does not say.

    ``at_once`` is ``scheduler.max_concurrent_requests``; ``models_dir`` is the first model
    folder it names (None when it names none: oMLX then uses ``<base>/models``).
    """
    data = _read(path)
    at_once = _table(data, "scheduler").get("max_concurrent_requests")
    model = _table(data, "model")
    named = bool(model.get("model_dirs")) or isinstance(model.get("model_dir"), str)
    first = _model_dirs(data, path.parent)[0] if named else None
    return (
        at_once if isinstance(at_once, int) and not isinstance(at_once, bool) else None,
        str(first) if first is not None else None,
    )


def own_api_key(home: Path | None = None) -> str | None:
    """``auth.api_key`` from oMLX's settings file on this Mac, or None when it sets none.

    The oMLX app turns a key on at first launch and then refuses calls without it, even on
    loopback; golem sends it so a chat works with no setup.
    """
    key = _table(_read(own_settings_file(home)), "auth").get("api_key")
    return key.strip() or None if isinstance(key, str) else None


def model_dirs(home: Path | None = None) -> list[Path]:
    """The folders oMLX keeps models in, first the one it downloads to."""
    base = base_path(home)
    return _model_dirs(_read(base / "settings.json"), base)
