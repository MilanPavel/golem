"""Phase 21.1: the table of capabilities, one test for each row."""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import fields
from pathlib import Path

import pytest
from pydantic import ValidationError
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import load_settings
from golem.modes import (
    APP_METHODS,
    CHANGE_METHODS,
    CLAUDE_CODE_METHODS,
    DEVICE_METHODS,
    EDIT_METHODS,
    FILE_METHODS,
    LOCAL_MODEL_METHODS,
    MODES,
    PERSONAL,
    REFUSED_IN_SERVE,
    SERVE,
    SERVE_METHODS,
    capabilities,
    refused,
    secret_store,
)
from golem.paths import resolve_paths
from golem.permissions.policy import Policy
from golem.routine_scheduler import RoutineScheduler
from golem.routine_watcher import FileWatcher
from golem.secrets import EnvSecrets, KeychainSecrets, SecretStoreError
from golem.server.handlers import standard_methods
from golem.tools import default_registry

SHELL_AND_WRITE = {
    "shell",
    "shell_unsandboxed",
    "git_status",
    "git_diff",
    "git_log",
    "write_file",
    "edit_file",
}


def serve_home(home: Path) -> Path:
    resolve_paths(home).ensure_layout()
    (home / "config.toml").write_text('mode = "serve"\n', encoding="utf-8")
    return home


@pytest.fixture
def clean_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    yield


def test_the_table_has_a_row_for_each_mode(clean_env: None) -> None:
    assert set(MODES) == {"personal", "serve"}
    assert all(getattr(PERSONAL, f.name) is True for f in fields(PERSONAL) if f.name != "name")
    assert all(getattr(SERVE, f.name) is False for f in fields(SERVE) if f.name != "name")


def test_the_mode_comes_from_the_file_and_the_environment_wins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, clean_env: None
) -> None:
    assert capabilities(load_settings(home=tmp_path, project_dir=tmp_path)) is PERSONAL
    (tmp_path / "config.toml").write_text('mode = "serve"\n', encoding="utf-8")
    assert capabilities(load_settings(home=tmp_path, project_dir=tmp_path)) is SERVE
    monkeypatch.setenv("GOLEM_MODE", "personal")
    assert capabilities(load_settings(home=tmp_path, project_dir=tmp_path)) is PERSONAL


def test_an_unknown_mode_stops_the_start(tmp_path: Path, clean_env: None) -> None:
    (tmp_path / "config.toml").write_text('mode = "child"\n', encoding="utf-8")
    with pytest.raises(ValidationError, match="personal"):
        load_settings(home=tmp_path, project_dir=tmp_path)


def test_serve_does_not_register_shell_and_write_tools() -> None:
    assert set(default_registry().names) >= SHELL_AND_WRITE
    assert not SHELL_AND_WRITE & set(default_registry(shell=SERVE.shell).names)
    assert set(default_registry(shell=PERSONAL.shell).names) == set(default_registry().names)


async def test_serve_refuses_every_edit_with_one_code(short_home: Path, clean_env: None) -> None:
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        for method in sorted(EDIT_METHODS | CHANGE_METHODS):
            reply = await client.call(method)
            assert reply["error"]["code"] == REFUSED_IN_SERVE, method  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_serve_reads_secrets_from_the_environment_not_the_keychain() -> None:
    assert isinstance(secret_store(PERSONAL), KeychainSecrets)
    store = secret_store(SERVE)
    assert isinstance(store, EnvSecrets)
    env = EnvSecrets({"GOLEM_SECRET_MCP_GITHUB": "t0ken"})
    assert env.get("mcp/github") == "t0ken"
    assert env.get("mcp/other") is None
    with pytest.raises(SecretStoreError):
        env.set("mcp/github", "x")
    with pytest.raises(SecretStoreError):
        env.delete("mcp/github")


async def test_serve_starts_no_local_model_server(
    short_home: Path, monkeypatch: pytest.MonkeyPatch, clean_env: None
) -> None:
    serve_home(short_home)
    (short_home / "config.toml").write_text(
        'mode = "serve"\n[ollama]\nstart = true\n', encoding="utf-8"
    )
    app, task = await start_daemon(short_home, local_servers=None)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        for method in sorted(LOCAL_MODEL_METHODS):
            reply = await client.call(method)
            assert reply["error"]["code"] == REFUSED_IN_SERVE, method  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_serve_has_no_relay_pairing_or_devices(short_home: Path, clean_env: None) -> None:
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        assert app.state.pairing is None
        for method in sorted(DEVICE_METHODS):
            reply = await client.call(method)
            assert reply["error"]["code"] == REFUSED_IN_SERVE, method  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_serve_does_not_start_the_scheduler_or_the_watcher(
    short_home: Path, monkeypatch: pytest.MonkeyPatch, clean_env: None
) -> None:
    started: list[str] = []

    def scheduler_start(_self: RoutineScheduler) -> None:
        started.append("scheduler")

    def watcher_start(_self: FileWatcher) -> None:
        started.append("watcher")

    monkeypatch.setattr(RoutineScheduler, "start", scheduler_start)
    monkeypatch.setattr(FileWatcher, "start", watcher_start)
    app, task = await start_daemon(serve_home(short_home))
    await stop_daemon(app, task)
    assert started == []


def test_serve_denies_an_ask_at_once(tmp_path: Path) -> None:
    registry = default_registry()
    policy = Policy(None, home=tmp_path)
    asked = policy.check(registry, "write_file", {"path": "a.py", "content": "x"}, tmp_path)
    assert asked.action == "ask"
    policy.ask_denied = not SERVE.wait_for_ask
    denied = policy.check(registry, "write_file", {"path": "a.py", "content": "x"}, tmp_path)
    assert denied.action == "deny"


async def test_serve_reports_its_mode(short_home: Path, clean_env: None) -> None:
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", {"protocol_major": 2, "protocol_minor": 0, "client": "tui"})
        assert rpc_result(await client.call("daemon.status"))["mode"] == "serve"
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_personal_is_unchanged(short_home: Path, clean_env: None) -> None:
    for method in (
        EDIT_METHODS
        | CHANGE_METHODS
        | CLAUDE_CODE_METHODS
        | FILE_METHODS
        | LOCAL_MODEL_METHODS
        | DEVICE_METHODS
    ):
        assert refused(PERSONAL, method) is None
    assert Policy(None).ask_denied is False
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", {"protocol_major": 2, "protocol_minor": 0, "client": "tui"})
        assert rpc_result(await client.call("daemon.status"))["mode"] == "personal"
        assert app.state.pairing is not None
        assert app.state.caps is PERSONAL
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_no_module_but_modes_and_config_compares_the_mode() -> None:
    root = Path(__file__).resolve().parents[1] / "golem"
    pattern = re.compile(
        r"""\bmode\b\s*(==|!=|in|is)\s*[("']?(personal|serve)\b|\bcase\s+["'](personal|serve)["']"""
    )
    found = [
        path.name
        for path in root.rglob("*.py")
        if path.name not in {"modes.py", "config.py"}
        and pattern.search(path.read_text(encoding="utf-8"))
    ]
    assert found == []


def test_every_method_is_refused_or_allowed_in_serve() -> None:
    groups = [
        EDIT_METHODS,
        CHANGE_METHODS,
        CLAUDE_CODE_METHODS,
        FILE_METHODS,
        LOCAL_MODEL_METHODS,
        DEVICE_METHODS,
        SERVE_METHODS,
    ]
    for name in standard_methods():
        homes = sum(name in group for group in groups)
        assert homes == 1, (
            f"RPC method {name} must be in exactly one set in golem/modes.py: refuse it "
            "(it writes a definition) or add it to SERVE_METHODS (it reads or writes state)"
        )
    known = set(standard_methods())
    assert all(group <= known for group in groups)


def test_an_app_may_call_only_methods_a_serve_golem_answers() -> None:
    assert APP_METHODS <= SERVE_METHODS
    assert set(standard_methods()) >= APP_METHODS
    assert not any(name.startswith("serve.key.") for name in APP_METHODS)
    assert "session.create" not in APP_METHODS
    assert "connection.identify_app" not in APP_METHODS


def test_serve_refuses_claude_code() -> None:
    for method in sorted(CLAUDE_CODE_METHODS):
        assert refused(SERVE, method) is not None
