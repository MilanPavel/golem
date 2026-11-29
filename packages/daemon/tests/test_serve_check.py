"""``golem serve check``: one failing fixture for each item of its list."""

from __future__ import annotations

from pathlib import Path

import pytest

from golem.cli import main
from golem.paths import GolemPaths, resolve_paths
from golem.serve_check import check_app, warnings_of

GOOD_CONFIG = """
default_model = "openai/gpt-x"

[serve]
ask = "deny"
"""

GOOD_AGENT = """---
description: Reads things.
tools: read_file
---
Read what you are given.
"""

GOOD_WORKFLOW = """from golem.workflow import workflow


@workflow()
async def hello(run):
    return "hi"
"""


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    for name in ("GOLEM_MODE", "GOLEM_RUN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("GOLEM_APP", str(tmp_path / "app"))


def app(tmp_path: Path, config: str = GOOD_CONFIG) -> GolemPaths:
    root = tmp_path / "app"
    (root / "agents").mkdir(parents=True)
    (root / "workflows").mkdir()
    (root / "config.toml").write_text(config, encoding="utf-8")
    (root / "agents" / "reader.md").write_text(GOOD_AGENT, encoding="utf-8")
    (root / "workflows" / "hello.py").write_text(GOOD_WORKFLOW, encoding="utf-8")
    return resolve_paths()


def test_a_sound_app_has_no_problems(tmp_path: Path) -> None:
    assert check_app(app(tmp_path)) == []


def test_a_missing_app_folder(tmp_path: Path) -> None:
    [line] = check_app(GolemPaths(tmp_path / "data", tmp_path / "nowhere"))
    assert "does not exist" in line


def test_settings_that_do_not_parse(tmp_path: Path) -> None:
    paths = app(tmp_path, GOOD_CONFIG + "\nthis is not toml\n")
    [line] = check_app(paths)
    assert line.startswith("config.toml:")


def test_a_setting_that_does_not_validate(tmp_path: Path) -> None:
    paths = app(tmp_path, GOOD_CONFIG.replace('"deny"', '"deny"\ndrain_seconds = "soon"'))
    lines = check_app(paths)
    assert lines and all(line.startswith("config.toml: ") for line in lines)


def test_an_agent_that_does_not_load(tmp_path: Path) -> None:
    paths = app(tmp_path)
    (paths.agents_dir / "broken.md").write_text("no frontmatter at all\n", encoding="utf-8")
    lines = check_app(paths)
    assert lines and all(line.startswith("agents/broken.md: ") for line in lines)


def test_a_workflow_that_does_not_load(tmp_path: Path) -> None:
    paths = app(tmp_path)
    (paths.workflows_dir / "bad.py").write_text("def (:\n", encoding="utf-8")
    [line] = check_app(paths)
    assert line.startswith("workflows/bad.py: ")


def test_a_tool_an_agent_names_that_serve_mode_does_not_have(tmp_path: Path) -> None:
    paths = app(tmp_path)
    text = GOOD_AGENT.replace("tools: read_file", "tools: read_file, shell, write_file")
    (paths.agents_dir / "writer.md").write_text(text, encoding="utf-8")
    assert check_app(paths) == ["agents/writer.md: serve mode has no tool shell, write_file"]


def test_a_secret_named_but_not_found(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    config = GOOD_CONFIG + (
        '\n[mcp.github]\nurl = "https://example.test/mcp"\n'
        '[mcp.github.headers]\nAuthorization = "Bearer keychain:mcp/github"\n'
    )
    paths = app(tmp_path, config)
    secrets = tmp_path / "secrets"
    secrets.mkdir()
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(secrets))
    [line] = check_app(paths)
    assert line.startswith("mcp.github: secret mcp/github is not set (set the file ")
    assert "mcp_github or GOLEM_SECRET_MCP_GITHUB" in line
    monkeypatch.setenv("GOLEM_SECRET_MCP_GITHUB", "token")
    assert check_app(paths) == []
    monkeypatch.delenv("GOLEM_SECRET_MCP_GITHUB")
    (secrets / "mcp_github").write_text("token\n", encoding="utf-8")
    assert check_app(paths) == []


def test_a_provider_key_that_is_not_set(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY")
    [line] = check_app(app(tmp_path))
    assert line.startswith("provider openai: no key; set OPENAI_API_KEY")


def test_a_model_with_no_endpoint(tmp_path: Path) -> None:
    paths = app(tmp_path, 'default_model = "local"\n[models.local]\nmodel = "ollama/llama"\n')
    [line] = check_app(paths)
    assert line.startswith("model local: provider ollama has no endpoint")
    (paths.config_file).write_text(
        'default_model = "local"\n[models.local]\nmodel = "ollama/llama"\n'
        '[providers.ollama]\nbase_url = "http://models.internal:11434"\n',
        encoding="utf-8",
    )
    assert check_app(paths) == []


def test_no_model_at_all(tmp_path: Path) -> None:
    [line] = check_app(app(tmp_path, ""))
    assert "no model is configured" in line


def test_a_model_of_an_unknown_provider(tmp_path: Path) -> None:
    paths = app(tmp_path, 'default_model = "nowhere/x"\n')
    [line] = check_app(paths)
    assert line.startswith("model nowhere/x: unknown model provider")


def test_ask_owner_is_not_in_version_1(tmp_path: Path) -> None:
    paths = app(tmp_path, GOOD_CONFIG.replace('"deny"', '"owner"'))
    [line] = check_app(paths)
    assert 'ask = "owner"' in line


LIMITS = "\n[serve.limits]\n"


def test_limits_that_are_sound_pass(tmp_path: Path) -> None:
    config = (
        GOOD_CONFIG + LIMITS + "runs_at_once = 2\nuser_usd_per_day = 1.0\nkey_usd_per_day = 5.0\n"
    )
    assert check_app(app(tmp_path, config)) == []


def test_a_count_or_an_amount_of_zero_or_less_is_a_line_each(tmp_path: Path) -> None:
    config = GOOD_CONFIG + LIMITS + "runs_at_once = 0\nstreams_at_once = -1\nkey_usd_per_day = 0\n"
    lines = check_app(app(tmp_path, config))
    assert len(lines) == 3
    assert all(line.startswith("config.toml: serve.limits.") for line in lines)


def test_runs_at_once_above_the_total_is_a_line(tmp_path: Path) -> None:
    config = GOOD_CONFIG + LIMITS + "runs_at_once = 10\nruns_at_once_total = 5\n"
    [line] = check_app(app(tmp_path, config))
    assert "runs_at_once (10)" in line and "runs_at_once_total (5)" in line


def test_a_user_limit_above_the_key_limit_is_a_line(tmp_path: Path) -> None:
    config = GOOD_CONFIG + LIMITS + "user_usd_per_day = 9.0\nkey_usd_per_day = 5.0\n"
    [line] = check_app(app(tmp_path, config))
    assert "user_usd_per_day (9.0)" in line and "key_usd_per_day (5.0)" in line


WEBHOOKS = (
    '\n[serve.webhooks]\nurl = "https://app.example/hooks/golem"\nsecret = "secret:webhook/app"\n'
)
WHSEC = "whsec_" + "dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXk="


def _with_secret(monkeypatch: pytest.MonkeyPatch, value: str = WHSEC) -> None:
    monkeypatch.setenv("GOLEM_SECRET_WEBHOOK_APP", value)


def test_sound_webhooks_pass(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _with_secret(monkeypatch)
    config = GOOD_CONFIG + WEBHOOKS + 'events = ["run.failed", "run.input_required"]\n'
    assert check_app(app(tmp_path, config)) == []


def test_a_webhook_url_that_is_not_https_is_a_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_secret(monkeypatch)
    config = GOOD_CONFIG + WEBHOOKS.replace("https://app.example", "http://app.example")
    [line] = check_app(app(tmp_path, config))
    assert "[serve.webhooks] url" in line and "not https" in line


def test_plain_http_to_a_private_name_passes_with_a_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_secret(monkeypatch)
    paths = app(tmp_path)
    for url in ("http://localhost:3000/hooks", "http://app:3000/hooks", "http://10.0.0.5/hooks"):
        config = GOOD_CONFIG + WEBHOOKS.replace("https://app.example/hooks/golem", url)
        (paths.app_root / "config.toml").write_text(config, encoding="utf-8")
        assert check_app(paths) == []
        [warning] = warnings_of(paths)
        assert "plain http" in warning
    (paths.app_root / "config.toml").write_text(GOOD_CONFIG + WEBHOOKS, encoding="utf-8")
    assert warnings_of(paths) == []


def test_a_webhook_secret_that_is_not_set_is_a_line(tmp_path: Path) -> None:
    [line] = check_app(app(tmp_path, GOOD_CONFIG + WEBHOOKS))
    assert "serve.webhooks" in line and "webhook/app is not set" in line


def test_a_webhook_secret_that_is_not_whsec_and_base64_is_a_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    paths = app(tmp_path, GOOD_CONFIG + WEBHOOKS)
    for value in ("not-a-secret", "whsec_***not base64***"):
        _with_secret(monkeypatch, value)
        [line] = check_app(paths)
        assert "[serve.webhooks] secret webhook/app" in line and "whsec_" in line


def test_a_webhook_section_without_a_secret_or_a_url_is_a_line_each(tmp_path: Path) -> None:
    config = GOOD_CONFIG + '\n[serve.webhooks]\nurl = "https://app.example/hooks"\n'
    paths = app(tmp_path, config)
    [line] = check_app(paths)
    assert line.startswith("config.toml: serve.webhooks.secret:")
    (paths.app_root / "config.toml").write_text(
        GOOD_CONFIG + "\n[serve.webhooks]\nevents = []\n", encoding="utf-8"
    )
    lines = check_app(paths)
    assert [line.split(":")[1].strip() for line in lines] == [
        "serve.webhooks.url",
        "serve.webhooks.secret",
    ]


def test_an_unknown_webhook_event_is_a_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_secret(monkeypatch)
    config = GOOD_CONFIG + WEBHOOKS + 'events = ["run.completed", "run.exploded"]\n'
    [line] = check_app(app(tmp_path, config))
    assert "events" in line and "run.exploded" in line and "run.completed" not in line.split(";")[0]


def test_the_secret_value_is_never_printed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _with_secret(monkeypatch, "whsec_***not base64***")
    app(tmp_path, GOOD_CONFIG + WEBHOOKS)
    assert main(["serve-check"]) == 1
    seen = capsys.readouterr()
    assert "not base64" not in seen.out + seen.err


def test_the_command_prints_one_line_for_each_problem_and_exits_1(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    paths = app(tmp_path, GOOD_CONFIG.replace('"deny"', '"owner"'))
    assert main(["serve-check"]) == 1
    assert len(capsys.readouterr().out.splitlines()) == 1
    (paths.app_root / "config.toml").write_text(GOOD_CONFIG, encoding="utf-8")
    assert main(["serve-check"]) == 0
    assert capsys.readouterr().out == "ok\n"


def test_serve_is_still_a_name_of_run() -> None:
    from golem.cli import _parser  # pyright: ignore[reportPrivateUsage]

    parser = _parser()
    assert parser.parse_args(["serve"]).func is parser.parse_args(["run"]).func


@pytest.mark.parametrize(
    ("extra", "problem"),
    [
        ("keep_days = 30\nkeep_events_days = 30", None),
        ("keep_events_days = 0", None),  # keep_days off: any keep_events_days is fine
        (
            "keep_days = 7",
            "keep_events_days (30) is longer than keep_days (7)",
        ),  # 30 is the default
        ("keep_days = 7\nkeep_events_days = 0", "keep_events_days = 0 keeps events for ever"),
    ],
)
def test_keep_events_days_may_not_be_longer_than_keep_days(
    tmp_path: Path, extra: str, problem: str | None
) -> None:
    lines = check_app(app(tmp_path, GOOD_CONFIG.replace('ask = "deny"', 'ask = "deny"\n' + extra)))
    if problem is None:
        assert lines == []
    else:
        [line] = lines
        assert problem in line
