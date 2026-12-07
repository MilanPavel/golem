from pathlib import Path

import pytest
from pydantic import ValidationError

from golem.config import GolemSettings, OmlxSettings, ProviderSettings, load_settings


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_defaults_when_files_are_missing(tmp_path: Path) -> None:
    settings = load_settings(home=tmp_path / "home", project_dir=tmp_path / "project")
    assert settings.log_level == "INFO"


def test_user_config_sets_log_level(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'log_level = "ERROR"\n')
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert settings.log_level == "ERROR"


def test_project_config_overrides_user_config(tmp_path: Path) -> None:
    home = tmp_path / "home"
    project = tmp_path / "project"
    _write(home / "config.toml", 'log_level = "ERROR"\n')
    _write(project / ".golem" / "config.toml", 'log_level = "debug"\n')
    settings = load_settings(home=home, project_dir=project)
    assert settings.log_level == "DEBUG"


def test_cwd_is_the_default_project_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    _write(tmp_path / ".golem" / "config.toml", 'log_level = "DEBUG"\n')
    settings = load_settings(home=tmp_path / "home")
    assert settings.log_level == "DEBUG"


def test_env_overrides_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "home"
    project = tmp_path / "project"
    _write(home / "config.toml", 'log_level = "ERROR"\n')
    _write(project / ".golem" / "config.toml", 'log_level = "DEBUG"\n')
    monkeypatch.setenv("GOLEM_LOG_LEVEL", "warning")
    settings = load_settings(home=home, project_dir=project)
    assert settings.log_level == "WARNING"


def test_empty_env_does_not_override_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'log_level = "ERROR"\n')
    monkeypatch.setenv("GOLEM_LOG_LEVEL", "")
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert settings.log_level == "ERROR"


def test_session_override_wins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GOLEM_LOG_LEVEL", "DEBUG")
    settings = load_settings(
        home=tmp_path / "home",
        project_dir=tmp_path / "project",
        log_level="ERROR",
    )
    assert settings.log_level == "ERROR"


def test_unknown_log_level_is_rejected(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'log_level = "LOUD"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_model_settings_load_from_toml_and_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'model_provider = "openai"\nmodel_name = "gpt-test"\n')
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert settings.model_provider == "openai"
    assert settings.model_name == "gpt-test"
    assert settings.model_profile is None
    monkeypatch.setenv("GOLEM_MODEL_NAME", "from-env")
    overridden = load_settings(home=home, project_dir=tmp_path / "project")
    assert overridden.model_name == "from-env"


def test_openai_compat_loads_from_toml_and_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    home = tmp_path / "home"
    _write(
        home / "config.toml",
        'model_provider = "openai_compat"\n'
        'model_name = "qwen3.5:4b"\n'
        'model_base_url = "http://127.0.0.1:9/v1"\n',
    )
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert settings.model_provider == "openai_compat"
    assert settings.model_name == "qwen3.5:4b"
    assert settings.model_base_url == "http://127.0.0.1:9/v1"
    monkeypatch.setenv("GOLEM_MODEL_BASE_URL", "http://127.0.0.1:11434/v1")
    overridden = load_settings(home=home, project_dir=tmp_path / "project")
    assert overridden.model_base_url == "http://127.0.0.1:11434/v1"


def test_unknown_model_provider_is_rejected(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'model_provider = "local"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_profiles_and_providers_load_from_toml(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(
        home / "config.toml",
        'default_model = "qwen"\n'
        "[providers.deepseek]\n"
        'api_key_env = "MY_DEEPSEEK_KEY"\n'
        "[models.qwen]\n"
        'model = "ollama/qwen3:8b"\n'
        "ctx = 32768\n"
        "[models.sonnet]\n"
        'model = "anthropic/claude-test"\n',
    )
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert settings.default_model == "qwen"
    assert settings.providers["deepseek"].api_key_env == "MY_DEEPSEEK_KEY"
    assert settings.models["qwen"].model == "ollama/qwen3:8b"
    assert settings.models["qwen"].ctx == 32768
    assert settings.models["sonnet"].ctx is None


@pytest.mark.parametrize("ref", ["qwen3:8b", "ollama/", "/qwen3:8b", "ollama/qwen 3"])
def test_a_model_without_a_provider_ref_is_rejected(tmp_path: Path, ref: str) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", f'[models.qwen]\nmodel = "{ref}"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_unknown_profile_key_is_rejected(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", '[models.qwen]\nmodel = "ollama/qwen3:8b"\nflavor = "x"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_unknown_key_is_rejected(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", 'nickname = "clay"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_an_mcp_server_is_turned_off_and_on_with_comments_kept(tmp_path: Path) -> None:
    from golem.config_edit import McpTableError, set_mcp_enabled

    path = tmp_path / "config.toml"
    path.write_text('# mine\n[mcp.git]\ncommand = "uvx"  # keep\n', encoding="utf-8")
    set_mcp_enabled(path, "git", False)
    assert (
        path.read_text(encoding="utf-8")
        == '# mine\n[mcp.git]\ncommand = "uvx"  # keep\nenabled = false\n'
    )
    set_mcp_enabled(path, "git", "on_demand")
    assert 'enabled = "on_demand"' in path.read_text(encoding="utf-8")
    set_mcp_enabled(path, "git", True)
    assert path.read_text(encoding="utf-8") == '# mine\n[mcp.git]\ncommand = "uvx"  # keep\n'
    with pytest.raises(McpTableError, match=r"no \[mcp\.web\]"):
        set_mcp_enabled(path, "web", False)


def test_an_mcp_server_is_added_with_comments_kept_and_removed(tmp_path: Path) -> None:
    from golem.config import load_mcp
    from golem.config_edit import McpExistsError, McpTableError, add_mcp_server, remove_mcp_server

    path = tmp_path / "config.toml"
    path.write_text('# mine\ndefault_model = "local"  # keep\n', encoding="utf-8")
    table = {"command": "uvx", "args": ["mcp-server-git"], "env": {"API_TOKEN": "keychain:mcp/git"}}
    add_mcp_server(path, "git", table)
    text = path.read_text(encoding="utf-8")
    assert text.startswith('# mine\ndefault_model = "local"  # keep\n')
    assert "[mcp.git]" in text
    assert 'env = {API_TOKEN = "keychain:mcp/git"}' in text
    assert load_mcp(path)["git"].args == ["mcp-server-git"]
    with pytest.raises(McpExistsError, match=r"already has \[mcp\.git\]"):
        add_mcp_server(path, "git", {"command": "other"})
    add_mcp_server(path, "web", {"url": "https://example.com/mcp"})
    remove_mcp_server(path, "git")
    assert list(load_mcp(path)) == ["web"]
    remove_mcp_server(path, "web")
    assert path.read_text(encoding="utf-8") == '# mine\ndefault_model = "local"  # keep\n'
    with pytest.raises(McpTableError, match=r"no \[mcp\.web\]"):
        remove_mcp_server(path, "web")


def test_an_mcp_server_is_added_to_a_missing_file(tmp_path: Path) -> None:
    from golem.config import load_mcp
    from golem.config_edit import add_mcp_server

    path = tmp_path / "home" / "config.toml"
    add_mcp_server(path, "git", {"command": "uvx"})
    assert load_mcp(path)["git"].command == "uvx"


def test_routing_roles_default_to_the_session_and_load_from_toml(tmp_path: Path) -> None:
    home = tmp_path / "home"
    project = tmp_path / "project"
    assert load_settings(home=home, project_dir=project).routing.roles.titles == "session"
    _write(home / "config.toml", '[routing.roles]\ntitles = "deepseek/deepseek-chat"\n')
    roles = load_settings(home=home, project_dir=project).routing.roles
    assert (roles.titles, roles.summarise, roles.explore) == (
        "deepseek/deepseek-chat",
        "session",
        "session",
    )


def test_a_blank_or_unknown_role_is_refused(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", '[routing.roles]\ntitles = ""\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")
    _write(home / "config.toml", '[routing.roles]\nsearch = "x"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "project")


def test_relay_url_is_off_by_default_and_read_from_the_user_file(tmp_path: Path) -> None:
    home = tmp_path / "home"
    assert load_settings(home=home, project_dir=tmp_path / "p").relay.url is None
    _write(home / "config.toml", '[relay]\nurl = "wss://relay.example.com/base"\n')
    assert load_settings(home=home, project_dir=tmp_path / "p").relay.url == (
        "wss://relay.example.com/base"
    )


@pytest.mark.parametrize("url", ["ws://127.0.0.1:8787", "ws://localhost:9", "ws://[::1]:9"])
def test_relay_url_allows_a_loopback_ws_for_tests(tmp_path: Path, url: str) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", f'[relay]\nurl = "{url}"\n')
    assert load_settings(home=home, project_dir=tmp_path / "p").relay.url == url


@pytest.mark.parametrize(
    "url",
    [
        "ws://relay.example.com",
        "http://relay.example.com",
        "https://relay.example.com",
        "relay.example.com",
        "wss://",
        "wss://user:pw@relay.example.com",
        "wss://relay.example.com/?x=1",
    ],
)
def test_relay_url_refuses_anything_but_wss(tmp_path: Path, url: str) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", f'[relay]\nurl = "{url}"\n')
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "p")


def test_a_project_cannot_set_the_relay(tmp_path: Path) -> None:
    home = tmp_path / "home"
    project = tmp_path / "project"
    _write(project / ".golem" / "config.toml", '[relay]\nurl = "wss://evil.example.com"\n')
    assert load_settings(home=home, project_dir=project).relay.url is None


def test_data_settings_have_defaults_and_can_be_set(tmp_path: Path) -> None:
    home = tmp_path / "home"
    data = load_settings(home=home, project_dir=tmp_path / "p").data
    assert (data.query_timeout_seconds, data.max_rows, data.worker_memory, data.threads) == (
        15,
        10000,
        "2GB",
        4,
    )
    _write(home / "config.toml", '[data]\nmax_rows = 50\nworker_memory = "512MB"\nthreads = 2\n')
    data = load_settings(home=home, project_dir=tmp_path / "p").data
    assert (data.max_rows, data.worker_memory, data.threads) == (50, "512MB", 2)


@pytest.mark.parametrize("line", ['worker_memory = "lots"', "threads = 0", "max_rows = 0", "x = 1"])
def test_data_settings_refuse_nonsense(tmp_path: Path, line: str) -> None:
    home = tmp_path / "home"
    _write(home / "config.toml", f"[data]\n{line}\n")
    with pytest.raises(ValidationError):
        load_settings(home=home, project_dir=tmp_path / "p")


def test_the_omlx_section_has_loopback_defaults_and_no_key() -> None:
    settings = GolemSettings()
    assert settings.omlx.base_url == "http://127.0.0.1:8000/v1"
    assert (settings.omlx.port, settings.omlx.start, settings.omlx.api_key_env) == (
        8000,
        "auto",
        None,
    )
    assert settings.omlx.idle_stop_minutes == 30


def test_the_omlx_section_reads_a_manual_start_and_a_key_variable(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(
        home / "config.toml",
        '[omlx]\nport = 8123\nstart = "manual"\napi_key_env = "OMLX_KEY"\nidle_stop_minutes = 0\n',
    )
    settings = load_settings(home=home, project_dir=tmp_path / "project")
    assert (settings.omlx.port, settings.omlx.start) == (8123, "manual")
    assert settings.omlx.api_key_env == "OMLX_KEY"


def test_the_omlx_section_refuses_an_unknown_start_mode() -> None:
    with pytest.raises(ValueError):
        OmlxSettings(start="sometimes")  # pyright: ignore[reportArgumentType]


def test_omlx_is_a_provider_kind_a_user_can_set() -> None:
    settings = GolemSettings(providers={"omlx": ProviderSettings(kind="omlx")})
    assert settings.providers["omlx"].kind == "omlx"
