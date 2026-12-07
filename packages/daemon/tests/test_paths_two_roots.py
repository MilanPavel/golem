"""The definition root (GOLEM_APP), the state root (GOLEM_HOME) and the run folder (GOLEM_RUN)."""

import re
from pathlib import Path

import pytest

from golem.paths import DefinitionRootError, guard_definition_write, resolve_paths


def test_app_and_run_unset_change_nothing(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    home = tmp_path.resolve()
    assert (paths.app, paths.run, paths.split) == (None, None, False)
    assert paths.app_root == home
    assert paths.run_dir == home / "run"
    paths.guard_definition_write(home / "config.toml")  # no error


def test_app_equal_to_home_is_not_split(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GOLEM_APP", str(tmp_path))
    assert not resolve_paths(tmp_path).split


def test_two_roots_and_run(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    app, state, run = tmp_path / "app", tmp_path / "data", tmp_path / "run"
    monkeypatch.setenv("GOLEM_APP", str(app))
    monkeypatch.setenv("GOLEM_HOME", str(state))
    monkeypatch.setenv("GOLEM_RUN", str(run))
    paths = resolve_paths()
    assert paths.config_file == app.resolve() / "config.toml"
    assert paths.skills_dir == app.resolve() / "skills"
    assert paths.agents_dir == app.resolve() / "agents"
    assert paths.workflows_dir == app.resolve() / "workflows"
    assert paths.flows_dir == app.resolve() / "flows"
    assert paths.evals_dir == state.resolve() / "evals"
    assert paths.evals_state_dir == paths.evals_dir
    for state_path in (paths.database_file, paths.checkpoints_file, paths.memory_file):
        assert state_path.parent == state.resolve()
    assert paths.data_dir == state.resolve() / "data"
    assert paths.log_file == state.resolve() / "logs" / "golem.jsonl"
    assert paths.socket_path == run.resolve() / "golem.sock"
    assert paths.pid_file == run.resolve() / "golem.pid"


def test_a_write_under_the_definition_root_names_the_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("GOLEM_APP", str(tmp_path / "app"))
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "data"))
    target = tmp_path / "app" / "agents" / "x.md"
    with pytest.raises(DefinitionRootError, match=re.escape(str(Path("app/agents/x.md")))):
        guard_definition_write(target)
    guard_definition_write(tmp_path / "data" / "golem.db")


def test_ensure_layout_leaves_the_definition_root_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("GOLEM_APP", str(tmp_path / "app"))
    paths = resolve_paths(tmp_path / "data")
    paths.ensure_layout()
    assert not (tmp_path / "app").exists()
    assert paths.logs_dir.is_dir()
    assert paths.run_dir.is_dir()


def test_a_config_edit_under_the_definition_root_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from golem.config_edit import set_default_model

    monkeypatch.setenv("GOLEM_APP", str(tmp_path / "app"))
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "data"))
    config = resolve_paths().config_file
    with pytest.raises(DefinitionRootError, match=re.escape(str(Path("app/config.toml")))):
        set_default_model(config, "m")
    assert not config.exists()


def test_a_bound_paths_beats_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from golem.paths import GolemPaths, bind_paths

    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "env"))
    monkeypatch.delenv("GOLEM_APP", raising=False)
    guard_definition_write(tmp_path / "app" / "config.toml")  # the environment has no split
    bind_paths(GolemPaths(tmp_path / "data", tmp_path / "app"))
    try:
        with pytest.raises(DefinitionRootError):
            guard_definition_write(tmp_path / "app" / "config.toml")
    finally:
        bind_paths(None)
    guard_definition_write(tmp_path / "app" / "config.toml")
