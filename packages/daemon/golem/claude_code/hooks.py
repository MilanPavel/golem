"""Golem's hooks in Claude Code's ``settings.json`` (ADR-065, step 24.6).

Install adds one entry per event, ``<golem> hook <Event>``, and keeps every other key and hook.
Golem's own entries are the ones whose command is a binary named ``golem`` followed by ``hook``
and an event name. Remove takes out only those. The first change to a file saves
``settings.json.golem-backup``.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import tempfile
from pathlib import Path
from typing import Any, cast

from golem import install_info

EVENTS = ("SessionStart", "UserPromptSubmit", "PermissionRequest", "Stop", "SessionEnd")
"""The hook events golem listens to. Not ``PreToolUse``: it fires for every tool."""

BACKUP_NAME = "settings.json.golem-backup"
_HOOK_SECONDS = {"PermissionRequest": 130}
_DEFAULT_HOOK_SECONDS = 10


class HooksError(Exception):
    """The settings file cannot be changed safely; ``str(error)`` says why."""


def claude_config_dir(configured: str | None = None) -> Path:
    """Claude Code's config folder: ``[claude_code].config_dir`` when set, else
    ``CLAUDE_CONFIG_DIR``, else ``~/.claude``."""
    chosen = (configured or "").strip() or os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    return Path(chosen).expanduser() if chosen else Path.home() / ".claude"


_SHELL_CHARS = frozenset(";&|`$<>\n()")


def allow_rule(tool: str, tool_input: dict[str, Any]) -> str:
    """The ``permissions.allow`` rule that "Always allow" adds for one call.

    A shell command gives its first two words, ``Bash(git push:*)``; a command with shell
    operators is kept whole so the rule stays as narrow as the call. Any other tool gives its
    name.
    """
    command = tool_input.get("command")
    if tool == "Bash" and isinstance(command, str) and command.strip():
        text = command.strip()
        words = text.split()
        if any(c in _SHELL_CHARS for c in text):
            return f"Bash({text})"
        return f"Bash({' '.join(words[:2])}:*)"
    return tool


def add_allow_rule(rule: str, config_dir: Path | None = None) -> bool:
    """Add ``rule`` to ``permissions.allow`` of Claude Code's settings file, through the same
    backup and atomic write as the hooks. False when it was already there (nothing is written)."""
    path = (config_dir or claude_config_dir()) / "settings.json"
    settings = load(path)
    permissions = _obj(settings.get("permissions"))
    if permissions is None:
        permissions = {}
        settings["permissions"] = permissions
    allow = _arr(permissions.get("allow"))
    if allow is None:
        allow = []
        permissions["allow"] = allow
    if rule in allow:
        return False
    allow.append(rule)
    write(path, settings)
    return True


def golem_binary() -> str:
    """The absolute path of ``golem`` that the hooks call; the bare name when none is found."""
    try:
        found = install_info.install_facts().binary
    except OSError:
        found = None
    found = found or shutil.which("golem")
    return str(Path(found).absolute()) if found else "golem"


def _command(binary: str, event: str) -> str:
    return f"{shlex.quote(binary)} hook {event}"


def _golem_event(command: object) -> str | None:
    """The event when ``command`` is a golem hook command, else ``None``."""
    if not isinstance(command, str):
        return None
    try:
        words = shlex.split(command)
    except ValueError:
        return None
    if (
        len(words) == 3
        and Path(words[0]).name == "golem"
        and words[1] == "hook"
        and words[2] in EVENTS
    ):
        return words[2]
    return None


def _obj(value: object) -> dict[str, Any] | None:
    return cast("dict[str, Any]", value) if isinstance(value, dict) else None


def _arr(value: object) -> list[Any] | None:
    return cast("list[Any]", value) if isinstance(value, list) else None


def _golem_hooks(group: object) -> list[dict[str, Any]]:
    entries = _arr((_obj(group) or {}).get("hooks")) or []
    found: list[dict[str, Any]] = []
    for entry in entries:
        item = _obj(entry)
        if item is not None and _golem_event(item.get("command")) is not None:
            found.append(item)
    return found


def load(path: Path) -> dict[str, Any]:
    """The settings file as a dict; ``{}`` when it does not exist."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as error:
        raise HooksError(f"Cannot read {path}: {error.strerror or error}") from error
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
    except ValueError as error:
        raise HooksError(f"{path} is not valid JSON, so golem left it alone.") from error
    settings = _obj(data)
    if settings is None:
        raise HooksError(f"{path} is not a JSON object, so golem left it alone.")
    return settings


def installed_events(settings: dict[str, Any]) -> set[str]:
    hooks = _obj(settings.get("hooks")) or {}
    found: set[str] = set()
    for event in EVENTS:
        groups = _arr(hooks.get(event)) or []
        if any(_golem_hooks(g) for g in groups):
            found.add(event)
    return found


def _drop(groups: list[Any], hook: dict[str, Any]) -> None:
    """Take ``hook`` out of its group, and the group out of ``groups`` when it is left empty."""
    kept: list[Any] = []
    for group in groups:
        item = _obj(group)
        entries = _arr(item.get("hooks")) if item is not None else None
        if item is not None and entries is not None:
            left = [h for h in entries if h is not hook]
            item["hooks"] = left
            if len(left) != len(entries) and not left and set(item) <= {"hooks", "matcher"}:
                continue
        kept.append(group)
    groups[:] = kept


def add_hooks(settings: dict[str, Any], binary: str) -> dict[str, Any]:
    """A copy of ``settings`` with golem's five entries in: updated in place, or added last."""
    out: dict[str, Any] = json.loads(json.dumps(settings))
    hooks = _obj(out.get("hooks"))
    if hooks is None:
        hooks = {}
        out["hooks"] = hooks
    for event in EVENTS:
        entry = {
            "type": "command",
            "command": _command(binary, event),
            "timeout": _HOOK_SECONDS.get(event, _DEFAULT_HOOK_SECONDS),
        }
        groups = _arr(hooks.get(event))
        if groups is None:
            groups = []
            hooks[event] = groups
        mine = [
            h for g in groups for h in _golem_hooks(g) if _golem_event(h.get("command")) == event
        ]
        if mine:
            mine[0].update(entry)
            for extra in mine[1:]:
                _drop(groups, extra)
        else:
            groups.append({"hooks": [entry]})
    return out


def remove_hooks(settings: dict[str, Any]) -> dict[str, Any]:
    """A copy of ``settings`` without golem's entries; what this empties goes too."""
    out: dict[str, Any] = json.loads(json.dumps(settings))
    hooks = _obj(out.get("hooks"))
    if hooks is None:
        return out
    touched = False
    for event in EVENTS:
        groups = _arr(hooks.get(event))
        if groups is None:
            continue
        mine = [h for g in groups for h in _golem_hooks(g)]
        for hook in mine:
            _drop(groups, hook)
        if mine:
            touched = True
            if not groups:
                del hooks[event]
    if touched and not hooks:
        del out["hooks"]
    return out


def write(path: Path, settings: dict[str, Any]) -> None:
    """Save ``settings`` next to a one-time backup, atomically, in 2-space JSON."""
    path.parent.mkdir(parents=True, exist_ok=True)
    backup = path.with_name(BACKUP_NAME)
    try:
        if path.exists() and not backup.exists():
            shutil.copy2(path, backup)
        text = json.dumps(settings, indent=2, ensure_ascii=False) + "\n"
        handle, temp = tempfile.mkstemp(prefix=".settings-", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as stream:
                stream.write(text)
            if path.exists():
                os.chmod(temp, path.stat().st_mode & 0o777)
            os.replace(temp, path)
        except OSError:
            Path(temp).unlink(missing_ok=True)
            raise
    except OSError as error:
        raise HooksError(f"Cannot write {path}: {error.strerror or error}") from error


def session_count(config_dir: Path) -> int:
    return sum(1 for _ in (config_dir / "projects").glob("*/*.jsonl"))


def status(config_dir: Path | None = None) -> dict[str, Any]:
    """The fields of ``ClaudeHooksStatus``."""
    folder = config_dir or claude_config_dir()
    found = folder.is_dir()
    path = folder / "settings.json"
    have: set[str] = installed_events(load(path)) if found else set()
    missing = [e for e in EVENTS if e not in have]
    return {
        "found": found,
        "session_count": session_count(folder) if found else 0,
        "installed": not missing,
        "missing": missing,
        "settings_path": str(path) if found else None,
        "cli_found": shutil.which("claude") is not None,
    }


def install(config_dir: Path | None = None, binary: str | None = None) -> dict[str, Any]:
    folder = config_dir or claude_config_dir()
    if not folder.is_dir():
        raise HooksError(
            f"Claude Code's folder {folder} was not found, so there is nothing to hook into."
        )
    path = folder / "settings.json"
    current = load(path)
    updated = add_hooks(current, binary or golem_binary())
    if updated != current or not path.exists():
        write(path, updated)
    return status(folder)


def remove(config_dir: Path | None = None) -> dict[str, Any]:
    folder = config_dir or claude_config_dir()
    path = folder / "settings.json"
    if folder.is_dir() and path.exists():
        current = load(path)
        updated = remove_hooks(current)
        if updated != current:
            write(path, updated)
    return status(folder)
