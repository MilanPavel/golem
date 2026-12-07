import json
import socket
import sys
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from golem.cli import main
from golem.config import unknown_provider_message
from golem.doctor import (
    MIN_FREE_BYTES,
    Check,
    config_check,
    disk_check,
    mcp_checks,
    model_checks,
    probe_checks,
    run_checks,
    service_check,
    socket_check,
)
from golem.models.keys import KeyStoreError, MemoryKeyStore
from golem.paths import GolemPaths, resolve_paths
from golem.secrets import MemorySecrets, SecretStoreError
from golem_protocol.commands import McpServer

pytestmark = pytest.mark.usefixtures("darwin_platform")

THIS = ["/opt/homebrew/opt/golem/libexec/golem-daemon/golem-daemon", "run"]


@dataclass
class FakePlatform:
    installed: list[str] | None = field(default_factory=lambda: list(THIS))
    loaded: bool = True
    free: int = 50_000_000_000
    ollama: list[str] | None = field(default_factory=lambda: ["qwen3:8b"])
    commands: set[str] = field(default_factory=lambda: {"ollama"})
    asked: list[str] = field(default_factory=list[str])

    def installed_program(self) -> list[str] | None:
        return self.installed

    def service_loaded(self) -> bool:
        return self.loaded

    def this_program(self) -> list[str]:
        return list(THIS)

    def free_bytes(self, path: Path) -> int:
        return self.free

    def ollama_models(self, base_url: str) -> list[str] | None:
        self.asked.append(base_url)
        return self.ollama

    def ollama_installed(self) -> bool:
        return "ollama" in self.commands

    def mcp_command(self, command: str) -> str | None:
        return f"/opt/homebrew/bin/{command}" if command in self.commands else None


class BrokenKeys(MemoryKeyStore):
    def get(self, provider: str) -> str | None:
        raise KeyStoreError("keychain is unavailable: locked")

    def has(self, provider: str) -> bool:
        raise KeyStoreError("keychain is unavailable: locked")


def _home(tmp_path: Path, config: str | None = None) -> GolemPaths:
    paths = resolve_paths(tmp_path / "home")
    paths.ensure_layout()
    if config is not None:
        paths.config_file.write_text(config, encoding="utf-8")
    return paths


def _models(
    tmp_path: Path, config: str, platform: FakePlatform, keys: MemoryKeyStore | None = None
) -> list[Check]:
    settings, check = config_check(_home(tmp_path, config))
    assert settings is not None, check
    return model_checks(settings, platform, keys or MemoryKeyStore())


def test_the_service_runs_this_daemon() -> None:
    assert service_check(FakePlatform()) == Check("service", "ok", f"launchd runs {THIS[0]}")


@pytest.mark.parametrize(
    ("platform", "expected"),
    [
        (
            FakePlatform(installed=None),
            Check("service", "fail", "launchd has no golem job", "golem daemon install"),
        ),
        (
            FakePlatform(installed=["/Users/me/golem/.venv/bin/python", "-m", "golem", "run"]),
            Check(
                "service",
                "fail",
                "launchd runs /Users/me/golem/.venv/bin/python, not this golem",
                "golem daemon install",
            ),
        ),
        (
            FakePlatform(installed=[]),
            Check(
                "service", "fail", "launchd runs nothing, not this golem", "golem daemon install"
            ),
        ),
        (
            FakePlatform(loaded=False),
            Check("service", "fail", "installed, but stopped", "golem daemon start"),
        ),
    ],
)
def test_a_service_that_is_missing_elsewhere_or_stopped_says_how_to_fix_it(
    platform: FakePlatform, expected: Check
) -> None:
    assert service_check(platform) == expected


@pytest.mark.posix_only(reason="needs Unix sockets and their modes")
def test_a_socket_only_you_can_open_is_ok(short_home: Path) -> None:
    paths = _home(short_home)
    assert socket_check(paths) is None
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(str(paths.socket_path))
        paths.socket_path.chmod(0o600)
        assert socket_check(paths) == Check("socket", "ok", "only you can open it (0600)")
        paths.socket_path.chmod(0o666)
        assert socket_check(paths) == Check(
            "socket", "fail", "others can open it (0666)", "golem daemon restart"
        )


def test_on_windows_the_connection_file_needs_no_owner_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    paths = _home(tmp_path)
    assert socket_check(paths) is None
    paths.socket_path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(sys, "platform", "win32")
    check = socket_check(paths)
    assert check is not None
    assert check.status == "ok"


@pytest.mark.skipif(sys.platform == "win32", reason="on Windows the socket is a connection file")
def test_a_file_where_the_socket_belongs_fails(tmp_path: Path) -> None:
    paths = _home(tmp_path)
    paths.socket_path.write_text("", encoding="utf-8")
    check = socket_check(paths)
    assert check is not None
    assert (check.status, check.fix) == ("fail", "golem daemon restart")


def test_no_config_file_means_the_defaults(tmp_path: Path) -> None:
    settings, check = config_check(_home(tmp_path))
    assert settings is not None
    assert check == Check("config", "ok", "no config.toml, using the defaults, mode personal")


@pytest.mark.parametrize(
    ("config", "detail"),
    [
        (
            "log_level = 'LOUD'\n",
            "log_level: Input should be 'DEBUG', 'INFO', 'WARNING' or 'ERROR'",
        ),
        ("[shell]\ntimeout = 3\n", "shell.timeout: Extra inputs are not permitted"),
        ("default_model = \n", "Invalid value (at line 1, column 17)"),
    ],
)
def test_an_invalid_config_names_the_setting_and_the_file(
    tmp_path: Path, config: str, detail: str
) -> None:
    paths = _home(tmp_path, config)
    settings, check = config_check(paths)
    assert settings is None
    assert check == Check("config", "fail", detail, f"edit {paths.config_file}")


def test_an_invalid_config_skips_the_model_checks(tmp_path: Path) -> None:
    checks = run_checks(_home(tmp_path, "log_level = 'LOUD'\n"), FakePlatform(), MemoryKeyStore())
    assert [check.name for check in checks] == ["service", "config", "disk", "folders"]


def test_no_model_chosen_yet_is_a_warning(tmp_path: Path) -> None:
    checks = _models(tmp_path, "", FakePlatform())
    assert checks == [
        Check("model", "warn", "no model chosen yet", "golem tui, then pick one"),
        Check("ollama", "ok", "running, 1 model downloaded"),
    ]
    assert [(check.part, check.action) for check in checks] == [
        ("model", "pick_model"),
        ("engine", None),
    ]


def test_with_no_model_the_engines_say_what_could_think(tmp_path: Path) -> None:
    keys = MemoryKeyStore()
    keys.set("anthropic", "sk-test")
    platform = FakePlatform(ollama=None, commands=set())
    checks = _models(tmp_path, "", platform, keys)
    assert checks[1:] == [
        Check("ollama", "warn", "Ollama is not installed", "golem tui, then pick On this Mac"),
        Check("anthropic", "ok", "API key in the Keychain"),
    ]
    assert checks[1].action == "install_ollama"
    stopped = _models(tmp_path, "", FakePlatform(ollama=None))
    assert stopped[1] == Check("ollama", "ok", "installed, not running, golem starts it")
    assert stopped[1].action == "start_ollama"


def test_a_default_that_does_not_resolve_fails(tmp_path: Path) -> None:
    checks = _models(tmp_path, "default_model = 'nowhere/x'\n", FakePlatform())
    assert checks == [
        Check(
            "model",
            "fail",
            unknown_provider_message("nowhere"),
            "golem tui, then pick another with /setup",
        ),
        Check("ollama", "ok", "running, 1 model downloaded"),
    ]
    assert (checks[0].action, checks[0].target) == ("pick_model", "nowhere/x")


def test_a_running_ollama_with_the_model_is_ok(tmp_path: Path) -> None:
    platform = FakePlatform()
    checks = _models(tmp_path, "default_model = 'ollama/qwen3:8b'\n", platform)
    assert checks == [
        Check("model", "ok", "new chats start on ollama/qwen3:8b"),
        Check("ollama", "ok", "running at http://127.0.0.1:11434, 1 model downloaded"),
    ]
    assert platform.asked == ["http://127.0.0.1:11434"]


def test_a_stopped_ollama_is_ok_because_golem_starts_it(tmp_path: Path) -> None:
    config = (
        "default_model = 'local'\n"
        "[models.local]\nmodel = 'ollama/qwen3:8b'\n"
        "[models.big]\nmodel = 'ollama/qwen3:32b'\n"
    )
    checks = _models(tmp_path, config, FakePlatform(ollama=None))
    assert checks[-1] == Check(
        "ollama", "ok", "not running, golem starts it when a local model needs it"
    )
    assert [check.name for check in checks] == ["model", "ollama"]


def test_a_stopped_ollama_golem_may_not_start_fails_with_a_fix(tmp_path: Path) -> None:
    config = "default_model = 'ollama/qwen3:8b'\n[ollama]\nstart = false\n"
    checks = _models(tmp_path, config, FakePlatform(ollama=None))
    assert checks[-1] == Check(
        "ollama",
        "fail",
        "not answering at http://127.0.0.1:11434, and [ollama] start is false",
        "brew services start ollama, or open the Ollama app",
    )


@pytest.mark.parametrize(
    ("config", "fix"),
    [
        ("", "golem tui, then /setup installs it, or brew install ollama"),
        (
            "[ollama]\nstart = false\n",
            "brew install ollama && brew services start ollama, or open the Ollama app",
        ),
    ],
)
def test_without_ollama_installed_the_fix_installs_it(
    tmp_path: Path, config: str, fix: str
) -> None:
    checks = _models(
        tmp_path,
        "default_model = 'ollama/qwen3:8b'\n" + config,
        FakePlatform(ollama=None, commands=set()),
    )
    assert checks[-1] == Check("ollama", "fail", "Ollama is not installed", fix)


def test_an_ollama_answering_with_no_install_is_not_ready(tmp_path: Path) -> None:
    checks = _models(
        tmp_path,
        "default_model = 'ollama/qwen3:8b'\n",
        FakePlatform(ollama=["qwen3:8b"], commands=set()),
    )
    last = checks[-1]
    assert (last.name, last.status, last.detail) == (
        "ollama",
        "fail",
        "Ollama is still running from an install that was removed",
    )
    assert last.action == "install_ollama"
    assert "quit it, then install Ollama again" in (last.fix or "")


def test_an_ollama_on_another_machine_is_not_started(tmp_path: Path) -> None:
    config = (
        "default_model = 'ollama/qwen3:8b'\n"
        "[providers.ollama]\nkind = 'ollama'\nbase_url = 'http://gpu.lan:11434'\n"
    )
    checks = _models(tmp_path, config, FakePlatform(ollama=None))
    assert checks[-1] == Check(
        "ollama",
        "fail",
        "not answering at http://gpu.lan:11434",
        "start Ollama at http://gpu.lan:11434",
    )


def test_a_model_ollama_has_not_downloaded_fails(tmp_path: Path) -> None:
    config = "default_model = 'ollama/qwen3:8b'\n[models.small]\nmodel = 'ollama/gemma3'\n"
    checks = _models(
        tmp_path, config, FakePlatform(ollama=["qwen3:8b", "gemma3:latest", "llama3.2:3b"])
    )
    assert [check.status for check in checks] == ["ok", "ok"]
    checks = _models(tmp_path, config, FakePlatform(ollama=["qwen3:8b"]))
    assert checks[-1] == Check(
        "model gemma3", "fail", "not downloaded", "ollama pull gemma3, or pick another in /setup"
    )


def test_a_hosted_model_needs_its_key_in_the_keychain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    config = "default_model = 'anthropic/claude-sonnet-4-5'\n"
    assert _models(tmp_path, config, FakePlatform())[-1] == Check(
        "anthropic", "fail", "no API key", "golem auth set anthropic"
    )
    keys = MemoryKeyStore({"anthropic": "sk-ant"})
    assert _models(tmp_path, config, FakePlatform(), keys)[-1] == Check(
        "anthropic", "ok", "API key in the Keychain"
    )


@pytest.mark.parametrize(
    ("provider", "env"),
    [
        ("openai", "OPENAI_API_KEY"),
        ("google", "GOOGLE_API_KEY"),
        ("deepseek", "DEEPSEEK_API_KEY"),
        ("xai", "XAI_API_KEY"),
        ("moonshot", "MOONSHOT_API_KEY"),
    ],
)
def test_every_hosted_provider_is_checked_for_its_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, provider: str, env: str
) -> None:
    monkeypatch.delenv(env, raising=False)
    config = f"default_model = '{provider}/some-model'\n"
    assert _models(tmp_path, config, FakePlatform())[-1] == Check(
        provider, "fail", "no API key", f"golem auth set {provider}"
    )
    keys = MemoryKeyStore({provider: "sk-test"})
    assert _models(tmp_path, config, FakePlatform(), keys)[-1] == Check(
        provider, "ok", "API key in the Keychain"
    )


def test_a_key_only_in_the_shell_is_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant")
    check = _models(tmp_path, "default_model = 'anthropic/claude-sonnet-4-5'\n", FakePlatform())[-1]
    assert (check.status, check.fix) == ("warn", "golem auth set anthropic")
    assert "$ANTHROPIC_API_KEY" in check.detail


def test_a_locked_keychain_fails(tmp_path: Path) -> None:
    check = _models(tmp_path, "default_model = 'openai/gpt-5'\n", FakePlatform(), BrokenKeys())[-1]
    assert (check.name, check.status, check.detail) == (
        "openai",
        "fail",
        "keychain is unavailable: locked",
    )


@pytest.mark.parametrize(
    ("free", "status"),
    [(MIN_FREE_BYTES - 1, "fail"), (MIN_FREE_BYTES, "ok")],
)
def test_too_little_disk_space_fails(tmp_path: Path, free: int, status: str) -> None:
    assert disk_check(_home(tmp_path), FakePlatform(free=free)).status == status


def test_disk_space_is_measured_where_golem_home_will_be(tmp_path: Path) -> None:
    check = disk_check(resolve_paths(tmp_path / "not" / "yet"), FakePlatform(free=2_500_000_000))
    assert check == Check("disk", "ok", "2.5 GB free")


def test_golem_doctor_prints_the_checks_as_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "home"))
    monkeypatch.setattr("golem.doctor.MacPlatform", FakePlatform)
    monkeypatch.setattr("golem.modes.KeychainSecrets", MemorySecrets)
    monkeypatch.delenv("GOLEM_SECRETS", raising=False)
    assert main(["doctor"]) == 0
    printed = json.loads(capsys.readouterr().out)
    names = [check["name"] for check in printed]
    assert names == ["service", "config", "model", "ollama", "disk", "folders"]
    assert printed[0] == {
        "name": "service",
        "status": "ok",
        "detail": f"launchd runs {THIS[0]}",
        "fix": None,
        "part": "service",
        "action": None,
        "target": None,
    }


def test_each_mcp_server_that_may_start_is_found_with_its_secrets(tmp_path: Path) -> None:
    config = (
        '[mcp.git]\ncommand = "uvx"\n'
        '[mcp.missing]\ncommand = "nope"\n'
        '[mcp.off]\ncommand = "nope"\nenabled = false\n'
        '[mcp.github]\nurl = "https://api.example.com/mcp"\n'
        'headers = { Authorization = "Bearer keychain:mcp/github" }\n'
    )
    settings, check = config_check(_home(tmp_path, config))
    assert settings is not None, check
    platform = FakePlatform(commands={"uvx"})
    assert mcp_checks(settings, platform, lambda _name: None) == [
        Check("mcp git", "ok", "runs /opt/homebrew/bin/uvx"),
        Check(
            "mcp github",
            "fail",
            "no secret mcp/github in the Keychain",
            "golem auth set mcp/github",
        ),
        Check(
            "mcp missing",
            "fail",
            "command not found: nope",
            "install it, or set command to its full path in config.toml",
        ),
    ]
    stored = {"mcp/github": "ghp"}
    assert mcp_checks(settings, platform, stored.get)[1] == Check(
        "mcp github", "ok", "reaches https://api.example.com/mcp"
    )


def test_a_locked_keychain_fails_the_servers_that_need_a_secret(tmp_path: Path) -> None:
    config = '[mcp.gh]\ncommand = "uvx"\nenv = { GH_TOKEN = "keychain:mcp/gh" }\n'
    settings, _ = config_check(_home(tmp_path, config))
    assert settings is not None

    def locked(name: str) -> str | None:
        raise SecretStoreError("keychain is unavailable: locked")

    [check] = mcp_checks(settings, FakePlatform(commands={"uvx"}), locked)
    assert (check.status, check.detail) == ("fail", "keychain is unavailable: locked")


def test_a_server_the_daemon_runs_shows_how_it_is_doing(tmp_path: Path) -> None:
    config = (
        '[mcp.up]\ncommand = "uvx"\n[mcp.down]\ncommand = "uvx"\n'
        '[mcp.slow]\ncommand = "uvx"\n[mcp.lazy]\ncommand = "uvx"\nenabled = "on_demand"\n'
    )
    settings, _ = config_check(_home(tmp_path, config))
    assert settings is not None
    live = [
        McpServer(name="up", state="running", command="uvx", tools=["a", "b"]),
        McpServer(name="down", state="failed", command="uvx", error="exited with code 2"),
        McpServer(name="slow", state="starting", command="uvx"),
        McpServer(name="lazy", state="idle", command="uvx", on_demand=True),
    ]
    checks = {
        c.name: c
        for c in mcp_checks(settings, FakePlatform(commands={"uvx"}), lambda _n: None, live)
    }
    assert (checks["mcp up"].status, checks["mcp up"].detail) == ("ok", "running, 2 tools")
    assert (checks["mcp down"].status, checks["mcp down"].detail) == (
        "fail",
        "exited with code 2",
    )
    assert checks["mcp slow"].status == "warn"
    # An idle on-demand server gets the static check.
    assert checks["mcp lazy"].detail == "runs /opt/homebrew/bin/uvx"
    # Without the daemon, the static checks answer.
    assert mcp_checks(settings, FakePlatform(commands={"uvx"}), lambda _n: None)[0].detail == (
        "runs /opt/homebrew/bin/uvx"
    )


def test_doctor_mcp_tries_each_enabled_server_and_prints_the_hint(tmp_path: Path) -> None:
    import json
    import sys

    server = str(Path(__file__).with_name("fake_mcp_server.py"))
    config = (
        f"[mcp.good]\ncommand = {json.dumps(sys.executable)}\nargs = [{json.dumps(server)}]\n"
        '[mcp.bad]\ncommand = "no-such-mcp-command"\n'
        '[mcp.off]\ncommand = "nope"\nenabled = false\n'
    )
    settings, _ = config_check(_home(tmp_path, config))
    assert settings is not None
    bad, good = probe_checks(settings, lambda _name: None)
    assert (good.name, good.status, good.detail) == ("mcp good", "ok", "fake answers with 9 tools")
    assert (bad.name, bad.status) == ("mcp bad", "fail")
    assert bad.detail.startswith("resolve: command not found: no-such-mcp-command")
    assert bad.fix == "Install no-such-mcp-command, or set command to its full path"
    probed = run_checks(
        _home(tmp_path, config), FakePlatform(commands=set()), MemoryKeyStore(), probe_mcp=True
    )
    assert [c.name for c in probed if c.name.startswith("mcp ")] == ["mcp bad", "mcp good"]
