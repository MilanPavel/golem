"""systemd user unit for the daemon (Linux).

``install`` writes ``~/.config/systemd/user/golem-daemon.service`` and runs
``systemctl --user enable --now``. Everything stays in the user's own folders and talks to the
user's systemd, so nothing needs root. ``stop`` stops the unit until the next start or login.
``uninstall`` disables the unit and deletes the file; data stays.

Without ``loginctl enable-linger`` the user's systemd runs only while the user is logged in, so
the daemon does too. golem never turns linger on by itself.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

from golem.launchd import same_program
from golem.paths import GolemPaths, resolve_paths
from golem.platform.base import ServiceError

UNIT = "golem-daemon.service"
"""The unit's file name: the Linux twin of the launchd label ``dev.golem.daemon``."""

Runner = Callable[[list[str]], "subprocess.CompletedProcess[str]"]
"""Runs ``systemctl`` with these arguments. Tests pass a fake: no real unit is ever touched."""


class SystemdError(ServiceError):
    """systemd is unavailable, or a systemctl command failed."""


def real_runner(args: list[str]) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["systemctl", "--user", *args], capture_output=True, text=True, check=False
        )
    except FileNotFoundError as exc:
        raise SystemdError("systemctl not found; this system does not run systemd") from exc


def user_unit_dir(environ: dict[str, str] | None = None) -> Path:
    env = os.environ if environ is None else environ
    base = env.get("XDG_CONFIG_HOME", "")
    root = Path(base) if base and Path(base).is_absolute() else Path.home() / ".config"
    return root / "systemd" / "user"


def unit_path() -> Path:
    return user_unit_dir() / UNIT


def run_command() -> list[str]:
    """How systemd should start this daemon."""
    if getattr(sys, "frozen", False):
        return [sys.executable, "run"]
    return [sys.executable, "-m", "golem", "run"]


def _quote(word: str) -> str:
    escaped = word.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%").replace("$", "$$")
    return f'"{escaped}"'


def _unquote(word: str) -> str:
    return re.sub(r"\\(.)", r"\1", word).replace("%%", "%").replace("$$", "$")


def render_unit(paths: GolemPaths, program: list[str]) -> str:
    """The unit file. ``program`` is an absolute command."""
    home = str(paths.home).replace("%", "%%")
    return "\n".join(
        [
            "[Unit]",
            "Description=golem daemon",
            "",
            "[Service]",
            "Type=simple",
            f"ExecStart={' '.join(_quote(part) for part in program)}",
            "WorkingDirectory=%h",
            f"Environment={_quote(f'GOLEM_HOME={home}')}",
            "Restart=always",
            "RestartSec=2",
            "",
            "[Install]",
            "WantedBy=default.target",
            "",
        ]
    )


def unit_program(text: str) -> list[str] | None:
    """The ``ExecStart`` command of a unit this module wrote, or None when it has none."""
    match = re.search(r"^ExecStart=(.*)$", text, re.MULTILINE)
    if match is None:
        return None
    words = [_unquote(m) for m in re.findall(r'"((?:[^"\\]|\\.)*)"', match.group(1))]
    return words or None


class SystemdService:
    """The systemd user unit ``golem-daemon.service``."""

    name = "systemd"

    def __init__(self, runner: Runner | None = None) -> None:
        self._runner = runner or real_runner

    def _run(self, args: list[str]) -> None:
        result = self._runner(args)
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip()
            message = f"systemctl --user {args[0]} failed"
            if detail:
                message = f"{message}: {detail}"
            if "bus" in detail.lower():
                message += (
                    "\nthe user's systemd is not running here; log in through a session that"
                    " starts it, or see the install guide"
                )
            raise SystemdError(message)

    def _active(self) -> bool:
        return self._runner(["is-active", "--quiet", UNIT]).returncode == 0

    def install(self) -> None:
        """Write the unit, then enable and start it. Restarts it when it already runs."""
        paths = resolve_paths()
        paths.ensure_layout()
        destination = unit_path()
        was_active = destination.is_file() and self._active()
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(render_unit(paths, run_command()), encoding="utf-8")
        self._run(["daemon-reload"])
        self._run(["enable", "--now", UNIT])
        if was_active:
            self._run(["restart", UNIT])

    def uninstall(self) -> None:
        """Disable the unit and delete its file. ``GOLEM_HOME`` and its data stay."""
        destination = unit_path()
        if not destination.is_file():
            print("daemon is not installed", file=sys.stderr)
            return
        self._run(["disable", "--now", UNIT])
        destination.unlink()
        self._run(["daemon-reload"])

    def _require_unit(self) -> None:
        if not unit_path().is_file():
            raise SystemdError("unit missing; run golem daemon install")

    def start(self) -> None:
        self._require_unit()
        self._run(["start", UNIT])

    def stop(self) -> None:
        if not self._active():
            print("daemon is not running", file=sys.stderr)
            return
        self._run(["stop", UNIT])

    def restart(self) -> None:
        self._require_unit()
        named = self.installed_program()
        if named is not None and not self.same_program(named, self.this_program()):
            print(
                f"systemd runs {named[0]}, not this golem; run golem daemon install to switch",
                file=sys.stderr,
            )
        self._run(["restart", UNIT])

    def loaded(self) -> bool:
        return self._active()

    def installed_program(self) -> list[str] | None:
        destination = unit_path()
        if not destination.is_file():
            return None
        try:
            return unit_program(destination.read_text(encoding="utf-8")) or []
        except OSError:
            return []

    def this_program(self) -> list[str]:
        return run_command()

    def same_program(self, left: list[str], right: list[str]) -> bool:
        return same_program(left, right)

    def log_file(self, home: Path) -> Path:
        return home / "logs" / "golem.jsonl"
