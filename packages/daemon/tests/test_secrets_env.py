"""The read-only secret store: files then variables, the one choice, and ``secret:``."""

from __future__ import annotations

import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from golem.config import GolemSettings, McpServerSettings
from golem.doctor import secret_checks
from golem.mcp import McpSupervisor, Timing
from golem.modes import PERSONAL, SERVE, secret_store
from golem.secrets import (
    EnvSecrets,
    KeychainSecrets,
    MemorySecrets,
    SecretMissingError,
    SecretStoreError,
    resolve,
)
from golem.tools.registry import ToolContext, ToolScope

SERVER = str(Path(__file__).with_name("fake_mcp_server.py"))
TOKEN = "t0ken-value-1234"


def test_a_file_wins_over_the_variable_and_drops_one_trailing_newline(tmp_path: Path) -> None:
    (tmp_path / "mcp_github").write_text("from-file\n", encoding="utf-8")
    store = EnvSecrets({"GOLEM_SECRET_MCP_GITHUB": "from-env"}, tmp_path)
    assert store.get("mcp/github") == "from-file"
    (tmp_path / "mcp_github").unlink()
    assert store.get("mcp/github") == "from-env"
    assert EnvSecrets({}, tmp_path).get("mcp/github") is None


def test_names_map_to_a_lower_case_file_and_an_upper_case_variable() -> None:
    assert EnvSecrets.filename("mcp/my-server.v2") == "mcp_my_server_v2"
    assert EnvSecrets.variable("mcp/my-server.v2") == "GOLEM_SECRET_MCP_MY_SERVER_V2"
    assert EnvSecrets.filename("provider/anthropic") == "provider_anthropic"


def test_the_folder_comes_from_golem_secrets_dir(tmp_path: Path) -> None:
    (tmp_path / "data_shop").write_text("pw", encoding="utf-8")
    assert EnvSecrets({"GOLEM_SECRETS_DIR": str(tmp_path)}).get("data/shop") == "pw"


def test_a_file_that_leads_outside_the_folder_or_cannot_be_read_is_ignored(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "secrets"
    folder.mkdir()
    (tmp_path / "outside").write_text("leak", encoding="utf-8")
    (folder / "mcp_a").symlink_to(tmp_path / "outside")
    (folder / "mcp_b").mkdir()
    (folder / "mcp_c").write_bytes(b"\xff\xfe")
    store = EnvSecrets({"GOLEM_SECRET_MCP_B": "from-env"}, folder)
    assert store.get("mcp/a") is None
    assert store.locate("mcp/a").problem is not None
    assert store.get("mcp/b") == "from-env"
    assert store.locate("mcp/b").source == "variable"
    assert store.get("mcp/c") is None
    assert "leak" not in str(store.locate("mcp/a"))


def test_a_link_inside_the_folder_is_followed(tmp_path: Path) -> None:
    (tmp_path / "..data").mkdir()
    (tmp_path / "..data" / "v").write_text("kube\n", encoding="utf-8")
    (tmp_path / "mcp_k").symlink_to(tmp_path / "..data" / "v")
    assert EnvSecrets({}, tmp_path).get("mcp/k") == "kube"


def test_writing_or_deleting_says_the_golem_reads_the_environment(tmp_path: Path) -> None:
    store = EnvSecrets({}, tmp_path)
    with pytest.raises(SecretStoreError, match="reads secrets from the environment") as set_exc:
        store.set("mcp/github", "hunter2")
    assert "hunter2" not in str(set_exc.value)
    with pytest.raises(SecretStoreError, match="reads secrets from the environment"):
        store.delete("mcp/github")


def test_the_choice_is_one_function(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GOLEM_SECRETS", raising=False)
    assert isinstance(secret_store(PERSONAL), KeychainSecrets)
    assert isinstance(secret_store(), KeychainSecrets)
    assert isinstance(secret_store(SERVE), EnvSecrets)
    monkeypatch.setenv("GOLEM_SECRETS", "env")
    assert isinstance(secret_store(PERSONAL), EnvSecrets)
    assert isinstance(secret_store(), EnvSecrets)


def test_secret_and_keychain_prefixes_resolve_the_same() -> None:
    store = MemorySecrets({"mcp/x": "v", "data/shop": "pw"})
    assert resolve("secret:mcp/x", store) == resolve("keychain:mcp/x", store) == "v"
    with pytest.raises(SecretMissingError):
        resolve("secret:mcp/none", store)
    with pytest.raises(ValueError, match="never inline"):
        resolve("plain", store)
    for prefix in ("secret", "keychain"):
        server = McpServerSettings(command="x", env={"API_TOKEN": f"Bearer {prefix}:mcp/x"})
        assert server.secrets == ["mcp/x"]
    with pytest.raises(ValueError, match="outside mcp/"):
        McpServerSettings(command="x", env={"KEY_FILE": "secret:provider/anthropic"})
    for prefix in ("secret", "keychain"):
        settings = GolemSettings.model_validate(
            {"data": {"shop": {"url": "postgres://u@h/d", "password": f"{prefix}:data/shop"}}}
        )
        assert settings.data.sources["shop"].password == f"{prefix}:data/shop"


def test_doctor_lists_where_each_secret_came_from_and_never_the_value(tmp_path: Path) -> None:
    (tmp_path / "mcp_file").write_text(TOKEN, encoding="utf-8")
    (tmp_path / "mcp_bad").mkdir()
    settings = GolemSettings.model_validate(
        {
            "mcp": {
                "a": {"command": "x", "env": {"API_TOKEN": "secret:mcp/file"}},
                "b": {"command": "x", "env": {"API_TOKEN": "keychain:mcp/var"}},
                "c": {"command": "x", "env": {"API_TOKEN": "secret:mcp/none"}},
                "d": {"command": "x", "env": {"API_TOKEN": "secret:mcp/bad"}},
            }
        }
    )
    store = EnvSecrets({"GOLEM_SECRET_MCP_VAR": TOKEN}, tmp_path)
    lines = secret_checks(settings, store)
    checks = {c.name: c for c in lines if c.status != "warn"}
    assert checks["secret mcp/file"].status == "ok"
    assert "file" in checks["secret mcp/file"].detail
    assert "GOLEM_SECRET_MCP_VAR" in checks["secret mcp/var"].detail
    assert checks["secret mcp/none"].status == "fail"
    assert "missing" in checks["secret mcp/none"].detail
    assert any(c.name == "secret mcp/bad" and c.status == "warn" for c in lines)
    assert TOKEN not in json.dumps([c.detail for c in lines])


def test_doctor_asks_a_keychain_store_too() -> None:
    settings = GolemSettings.model_validate(
        {"mcp": {"a": {"command": "x", "env": {"API_TOKEN": "secret:mcp/x"}}}}
    )
    [line] = secret_checks(settings, MemorySecrets({"mcp/x": TOKEN}))
    assert (line.status, line.detail) == ("ok", "in the Keychain")


@pytest.fixture
async def supervisors() -> AsyncIterator[list[McpSupervisor]]:
    made: list[McpSupervisor] = []
    yield made
    for one in made:
        await one.aclose()


async def test_with_golem_secrets_env_an_mcp_server_gets_its_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, supervisors: list[McpSupervisor]
) -> None:
    monkeypatch.setenv("GOLEM_SECRETS", "env")
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path))
    (tmp_path / "mcp_fake").write_text(TOKEN + "\n", encoding="utf-8")
    store = secret_store(PERSONAL)
    assert isinstance(store, EnvSecrets)
    settings = McpServerSettings.model_validate(
        {"command": sys.executable, "args": [SERVER], "env": {"API_TOKEN": "secret:mcp/fake"}}
    )
    supervisor = McpSupervisor({"fake": settings}, secrets=store.get, timing=Timing())
    supervisors.append(supervisor)
    supervisor.start()
    scope = ToolScope()
    await supervisor.prepare(scope)
    tool = next(t for t in supervisor.tools(scope) if t.name == "mcp__fake__env")
    result = await tool.call({"name": "API_TOKEN"}, ToolContext(root=None))
    assert result.summary == TOKEN
