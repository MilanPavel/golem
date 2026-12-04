"""Golem's hooks in Claude Code's settings file (ADR-065, step 24.6)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from golem.claude_code import hooks

GOLEM = "/opt/golem/bin/golem"
OTHER: dict[str, Any] = {
    "theme": "dark",
    "hooks": {
        "PostToolUse": [{"matcher": "Write", "hooks": [{"type": "command", "command": "fmt"}]}],
        "Stop": [{"hooks": [{"type": "command", "command": "say done"}]}],
    },
}


def _folder(tmp_path: Path, settings: dict[str, Any] | None = None) -> Path:
    folder = tmp_path / "claude"
    folder.mkdir()
    if settings is not None:
        (folder / "settings.json").write_text(json.dumps(settings, indent=2) + "\n")
    return folder


def _read(folder: Path) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((folder / "settings.json").read_text())
    return data


def test_install_twice_is_one_set_of_entries(tmp_path: Path) -> None:
    folder = _folder(tmp_path, OTHER)
    hooks.install(folder, GOLEM)
    first = (folder / "settings.json").read_text()
    status = hooks.install(folder, GOLEM)
    assert (folder / "settings.json").read_text() == first
    assert status["installed"] is True
    stop = _read(folder)["hooks"]["Stop"]
    assert len(stop) == 2
    assert stop[0]["hooks"][0]["command"] == "say done"
    assert stop[1]["hooks"][0]["command"] == f"{GOLEM} hook Stop"
    assert first.startswith('{\n  "theme"')


def test_install_moves_a_changed_binary_in_place(tmp_path: Path) -> None:
    folder = _folder(tmp_path, OTHER)
    hooks.install(folder, GOLEM)
    hooks.install(folder, "/usr/local/bin/golem")
    stop = _read(folder)["hooks"]["Stop"]
    assert [g["hooks"][0]["command"] for g in stop] == [
        "say done",
        "/usr/local/bin/golem hook Stop",
    ]


def test_remove_restores_an_equal_file_and_keeps_other_hooks(tmp_path: Path) -> None:
    folder = _folder(tmp_path, OTHER)
    hooks.install(folder, GOLEM)
    status = hooks.remove(folder)
    assert _read(folder) == OTHER
    assert status["installed"] is False
    assert status["missing"] == list(hooks.EVENTS)


def test_remove_drops_the_hooks_object_golem_made(tmp_path: Path) -> None:
    folder = _folder(tmp_path, {"theme": "dark"})
    hooks.install(folder, GOLEM)
    hooks.remove(folder)
    assert _read(folder) == {"theme": "dark"}


def test_backup_is_written_once(tmp_path: Path) -> None:
    folder = _folder(tmp_path, OTHER)
    original = (folder / "settings.json").read_text()
    hooks.install(folder, GOLEM)
    backup = folder / hooks.BACKUP_NAME
    assert backup.read_text() == original
    hooks.remove(folder)
    hooks.install(folder, "/usr/local/bin/golem")
    assert backup.read_text() == original


def test_install_creates_a_missing_settings_file(tmp_path: Path) -> None:
    folder = _folder(tmp_path)
    assert hooks.install(folder, GOLEM)["installed"] is True
    assert not (folder / hooks.BACKUP_NAME).exists()


def test_status_fields(tmp_path: Path) -> None:
    folder = _folder(tmp_path, OTHER)
    (folder / "projects" / "-a").mkdir(parents=True)
    (folder / "projects" / "-a" / "one.jsonl").write_text("{}\n")
    (folder / "projects" / "-a" / "two.jsonl").write_text("{}\n")
    status = hooks.status(folder)
    assert status["found"] is True
    assert status["session_count"] == 2
    assert status["installed"] is False
    assert status["missing"] == list(hooks.EVENTS)
    assert status["settings_path"] == str(folder / "settings.json")
    assert isinstance(status["cli_found"], bool)


def test_status_without_a_folder(tmp_path: Path) -> None:
    status = hooks.status(tmp_path / "nope")
    assert status["found"] is False
    assert status["settings_path"] is None
    assert status["session_count"] == 0


def test_a_foreign_command_with_hook_in_it_is_not_golem(tmp_path: Path) -> None:
    other = {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "mytool hook Stop"}]}]}}
    folder = _folder(tmp_path, other)
    hooks.remove(folder)
    assert _read(folder) == other
    assert hooks.status(folder)["installed"] is False


def test_invalid_json_is_left_alone(tmp_path: Path) -> None:
    folder = _folder(tmp_path)
    (folder / "settings.json").write_text("{nope")
    with pytest.raises(hooks.HooksError):
        hooks.install(folder, GOLEM)
    assert (folder / "settings.json").read_text() == "{nope"


def test_install_without_claude_code_says_so(tmp_path: Path) -> None:
    with pytest.raises(hooks.HooksError):
        hooks.install(tmp_path / "nope", GOLEM)


def test_config_dir_follows_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    assert hooks.claude_config_dir() == tmp_path
