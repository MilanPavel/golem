import json
import os
from pathlib import Path
from typing import Any

import pytest
from fakes import ScriptedChatModel
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import HumanMessage
from langchain_ollama import ChatOllama
from langchain_openai import ChatOpenAI
from pydantic import SecretStr

from golem.config import GolemSettings, ModelSettings, ProviderSettings, load_settings
from golem.models.keys import KeyStoreError, MemoryKeyStore
from golem.models.router import ModelConfigError, ModelIdentity, ModelRouter


class _BrokenStore:
    def get(self, provider: str) -> str | None:
        raise KeyStoreError("keychain is unavailable: locked")

    def set(self, provider: str, key: str) -> None:
        raise KeyStoreError("keychain is unavailable: locked")

    def delete(self, provider: str) -> bool:
        raise KeyStoreError("keychain is unavailable: locked")


def test_injected_model_is_returned_for_the_profile() -> None:
    model = ScriptedChatModel(replies=["ok"])
    router = ModelRouter(model=model)
    assert router.profile_name == "remote"
    assert router.chat_model("remote") is model
    assert router.identity() == ModelIdentity(profile="remote", provider=None, name=None)


def test_injected_model_rejects_other_names() -> None:
    router = ModelRouter(model=ScriptedChatModel(replies=["ok"]))
    with pytest.raises(ModelConfigError, match="unknown model"):
        router.chat_model("other")


def test_a_profile_resolves_to_its_ref() -> None:
    settings = GolemSettings(
        default_model="qwen",
        models={"qwen": ModelSettings(model="ollama/qwen3:8b", ctx=32768)},
    )
    router = ModelRouter(settings)
    resolved = router.resolve("qwen")
    assert resolved.ref == "ollama/qwen3:8b"
    assert resolved.ctx == 32768
    assert router.profile_name == "qwen"
    assert router.identity() == ModelIdentity(profile="qwen", provider="ollama", name="qwen3:8b")


def test_a_ref_resolves_without_a_profile() -> None:
    router = ModelRouter(GolemSettings())
    assert router.identity("anthropic/claude-test") == ModelIdentity(
        profile="anthropic/claude-test", provider="anthropic", name="claude-test"
    )


def test_a_ref_splits_on_the_first_slash() -> None:
    resolved = ModelRouter(GolemSettings()).resolve("ollama/library/qwen3")
    assert resolved.provider_name == "ollama"
    assert resolved.model_id == "library/qwen3"


def test_every_resolvable_name_has_an_identity() -> None:
    settings = GolemSettings(
        default_model="qwen",
        models={
            "qwen": ModelSettings(model="ollama/qwen3:8b"),
            "sonnet": ModelSettings(model="anthropic/claude-test"),
        },
    )
    router = ModelRouter(settings)
    assert router.identity("sonnet") == ModelIdentity(
        profile="sonnet", provider="anthropic", name="claude-test"
    )
    assert router.identity("missing") == ModelIdentity(profile="missing", provider=None, name=None)


def test_unknown_name_is_rejected() -> None:
    with pytest.raises(ModelConfigError, match="unknown model: other"):
        ModelRouter(GolemSettings()).chat_model("other")


def test_unknown_provider_is_rejected() -> None:
    with pytest.raises(ModelConfigError, match="unknown model provider: nowhere"):
        ModelRouter(GolemSettings()).chat_model("nowhere/model")


def test_unconfigured_default_is_rejected() -> None:
    router = ModelRouter(GolemSettings())
    assert router.default is None
    with pytest.raises(ModelConfigError, match=r"^no model chosen yet$"):
        router.chat_model(router.profile_name)


def test_a_session_made_before_a_default_uses_it_once_chosen() -> None:
    settings = GolemSettings(default_model="ollama/qwen3:8b")
    assert ModelRouter(settings).resolve("remote").ref == "ollama/qwen3:8b"


def test_an_old_config_with_model_profile_remote_still_loads() -> None:
    settings = GolemSettings(model_profile="remote", model_provider="anthropic", model_name="old")
    router = ModelRouter(settings)
    assert router.default == "remote"
    assert router.resolve("remote").ref == "anthropic/old"


def test_ollama_is_native_and_passes_ctx() -> None:
    settings = GolemSettings(models={"qwen": ModelSettings(model="ollama/qwen3:8b", ctx=16384)})
    model = ModelRouter(settings).chat_model("qwen")
    assert isinstance(model, ChatOllama)
    assert model.model == "qwen3:8b"
    assert model.num_ctx == 16384
    assert model.base_url == "http://127.0.0.1:11434"


def test_ollama_without_ctx_keeps_the_server_default() -> None:
    model = ModelRouter(GolemSettings()).chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert model.num_ctx is None


def test_ollama_base_url_drops_the_openai_suffix() -> None:
    settings = GolemSettings(
        providers={"ollama": ProviderSettings(base_url="http://10.0.0.2:11434/v1")}
    )
    model = ModelRouter(settings).chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert model.base_url == "http://10.0.0.2:11434"


def test_anthropic_reads_its_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    model = ModelRouter(GolemSettings()).chat_model("anthropic/claude-test")
    assert isinstance(model, ChatAnthropic)
    assert model.model == "claude-test"


def test_missing_anthropic_key_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with pytest.raises(ModelConfigError, match="ANTHROPIC_API_KEY"):
        ModelRouter(GolemSettings()).chat_model("anthropic/claude-test")


def test_a_stored_key_is_used_when_the_env_has_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore({"anthropic": "sk-stored"}))
    model = router.chat_model("anthropic/claude-test")
    assert isinstance(model, ChatAnthropic)
    assert model.anthropic_api_key.get_secret_value() == "sk-stored"


def test_the_env_wins_over_a_stored_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-env")
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore({"anthropic": "sk-stored"}))
    model = router.chat_model("anthropic/claude-test")
    assert isinstance(model, ChatAnthropic)
    assert model.anthropic_api_key.get_secret_value() == "sk-env"


def test_a_missing_key_names_login_and_the_env_var(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    with pytest.raises(ModelConfigError, match=r"needs key: /login anthropic .*ANTHROPIC_API_KEY"):
        router.chat_model("anthropic/claude-test")


def test_an_unreadable_store_is_a_config_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    router = ModelRouter(GolemSettings(), keys=_BrokenStore())
    with pytest.raises(ModelConfigError, match="keychain is unavailable"):
        router.chat_model("anthropic/claude-test")


def test_a_custom_provider_uses_a_stored_key() -> None:
    settings = GolemSettings(providers={"xai": ProviderSettings(base_url="http://127.0.0.1:9/v1")})
    router = ModelRouter(settings, keys=MemoryKeyStore({"xai": "sk-xai"}))
    model = router.chat_model("xai/model-x")
    assert isinstance(model, ChatOpenAI)
    assert isinstance(model.openai_api_key, SecretStr)
    assert model.openai_api_key.get_secret_value() == "sk-xai"


def test_key_statuses_report_where_each_key_is(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-env")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore({"anthropic": "sk-stored"}))
    statuses = {status.provider: status for status in router.key_statuses()}
    assert statuses["anthropic"].source == "keychain"
    assert statuses["openai"].source == "env"
    assert not statuses["ollama"].takes_key
    assert list(statuses) == sorted(statuses)


def test_key_statuses_list_the_six_providers_and_ollama() -> None:
    statuses = {s.provider: s for s in ModelRouter(GolemSettings()).key_statuses()}
    assert sorted(statuses) == [
        "anthropic",
        "deepseek",
        "google",
        "moonshot",
        "ollama",
        "omlx",
        "openai",
        "xai",
    ]
    assert {name: s.env_var for name, s in statuses.items() if s.takes_key} == {
        "anthropic": "ANTHROPIC_API_KEY",
        "deepseek": "DEEPSEEK_API_KEY",
        "google": "GOOGLE_API_KEY",
        "moonshot": "MOONSHOT_API_KEY",
        "openai": "OPENAI_API_KEY",
        "xai": "XAI_API_KEY",
    }


def test_missing_openai_key_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with pytest.raises(ModelConfigError, match="OPENAI_API_KEY"):
        ModelRouter(GolemSettings()).chat_model("openai/gpt-test")


def test_the_removed_providers_are_gone() -> None:
    for name in ("openrouter", "groq", "together", "lmstudio"):
        assert name not in ModelRouter(GolemSettings()).providers()
        with pytest.raises(ModelConfigError, match="unknown model provider"):
            ModelRouter(GolemSettings()).resolve(f"{name}/some-model")


def test_an_unknown_provider_lists_the_six() -> None:
    with pytest.raises(ModelConfigError) as caught:
        ModelRouter(GolemSettings()).resolve("groq/llama")
    assert "openai, anthropic, google, deepseek, xai, moonshot" in str(caught.value)


def test_a_provider_section_for_another_name_is_rejected() -> None:
    with pytest.raises(
        ValueError, match=r"unknown model provider: groq\. Choose one of .*moonshot"
    ):
        GolemSettings(providers={"groq": ProviderSettings(base_url="http://127.0.0.1:9/v1")})


def test_omlx_is_a_preset_and_builds_through_the_openai_compatible_path() -> None:
    router = ModelRouter(GolemSettings())
    provider = router.provider("omlx")
    assert provider is not None
    assert (provider.kind, provider.base_url) == ("omlx", "http://127.0.0.1:8000/v1")
    assert router.api_key("omlx") is None  # no key, and oMLX's settings set none
    model = router.chat_model("omlx/Qwen3-8B-4bit")
    assert isinstance(model, ChatOpenAI)
    assert model.openai_api_base == "http://127.0.0.1:8000/v1"


def test_a_new_provider_is_openai_compatible(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MY_KEY", "secret")
    settings = GolemSettings(
        providers={"xai": ProviderSettings(base_url="http://127.0.0.1:9/v1", api_key_env="MY_KEY")}
    )
    model = ModelRouter(settings).chat_model("xai/model-x")
    assert isinstance(model, ChatOpenAI)
    assert model.openai_api_base == "http://127.0.0.1:9/v1"


def test_legacy_ollama_settings_become_a_native_profile() -> None:
    settings = GolemSettings(model_provider="openai_compat", model_name="qwen3.5:4b")
    router = ModelRouter(settings)
    assert router.identity() == ModelIdentity(
        profile="remote", provider="ollama", name="qwen3.5:4b"
    )
    assert isinstance(router.chat_model("remote"), ChatOllama)


def test_legacy_settings_keep_a_custom_server() -> None:
    settings = GolemSettings(
        model_provider="openai_compat",
        model_name="gemma4:e4b",
        model_base_url="http://127.0.0.1:9/v1",
    )
    model = ModelRouter(settings).chat_model("remote")
    assert isinstance(model, ChatOpenAI)
    assert model.model_name == "gemma4:e4b"
    assert model.openai_api_base == "http://127.0.0.1:9/v1"


def test_legacy_profile_uses_the_old_profile_name(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    settings = GolemSettings(
        model_profile="work", model_provider="anthropic", model_name="claude-test"
    )
    router = ModelRouter(settings)
    assert router.profile_name == "work"
    assert isinstance(router.chat_model("work"), ChatAnthropic)


def test_a_named_profile_wins_over_the_legacy_one() -> None:
    settings = GolemSettings(
        model_provider="openai_compat",
        model_name="old",
        models={"remote": ModelSettings(model="ollama/new")},
    )
    assert ModelRouter(settings).resolve("remote").model_id == "new"


def test_default_model_wins_over_the_legacy_profile() -> None:
    settings = GolemSettings(
        default_model="ollama/qwen3:8b", model_provider="openai_compat", model_name="old"
    )
    router = ModelRouter(settings)
    assert router.profile_name == "ollama/qwen3:8b"
    assert router.resolve("remote").model_id == "old"


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _touch_later(path: Path, text: str) -> None:
    before = path.stat().st_mtime_ns
    _write(path, text)
    os.utime(path, ns=(before + 1_000_000_000, before + 1_000_000_000))


def test_config_edits_reload_without_a_restart(tmp_path: Path) -> None:
    config = tmp_path / "config.toml"
    _write(config, '[models.qwen]\nmodel = "ollama/qwen3:8b"\n')
    router = ModelRouter(load_settings(home=tmp_path, project_dir=tmp_path), home=tmp_path)
    assert router.resolve("qwen").model_id == "qwen3:8b"
    with pytest.raises(ModelConfigError):
        router.resolve("sonnet")
    _touch_later(
        config,
        '[models.qwen]\nmodel = "ollama/qwen3:8b"\n'
        '[models.sonnet]\nmodel = "anthropic/claude-test"\n',
    )
    assert router.resolve("sonnet").ref == "anthropic/claude-test"


def test_an_invalid_edit_keeps_the_last_good_models(tmp_path: Path) -> None:
    config = tmp_path / "config.toml"
    _write(config, '[models.qwen]\nmodel = "ollama/qwen3:8b"\n')
    router = ModelRouter(load_settings(home=tmp_path, project_dir=tmp_path), home=tmp_path)
    _touch_later(config, '[models.qwen]\nmodel = "no-slash"\n')
    assert router.resolve("qwen").model_id == "qwen3:8b"


def _sent(model: object) -> dict[str, object]:
    assert isinstance(model, ChatOllama)
    options = model._chat_params([HumanMessage(content="hi")])["options"]  # pyright: ignore[reportPrivateUsage]
    return dict(options)


def test_a_saved_option_reaches_ollama() -> None:
    settings = GolemSettings.model_validate(
        {"ollama": {"models": {"qwen3:8b": {"temperature": 0.2, "min_p": 0.05, "seed": 7}}}}
    )
    model = ModelRouter(settings).chat_model("ollama/qwen3:8b")
    sent = _sent(model)
    assert sent["temperature"] == 0.2
    assert sent["min_p"] == 0.05
    assert sent["seed"] == 7


def test_a_session_override_wins_over_the_saved_option() -> None:
    settings = GolemSettings.model_validate(
        {"ollama": {"models": {"qwen3:8b": {"temperature": 0.2, "top_k": 10}}}}
    )
    model = ModelRouter(settings).chat_model("ollama/qwen3:8b", {"temperature": 1.1})
    sent = _sent(model)
    assert sent["temperature"] == 1.1
    assert sent["top_k"] == 10


def test_options_of_another_model_do_not_apply() -> None:
    settings = GolemSettings.model_validate(
        {"ollama": {"models": {"llama3:8b": {"temperature": 0.2}}}}
    )
    assert "temperature" not in _sent(ModelRouter(settings).chat_model("ollama/qwen3:8b"))


def _reasoning(model: object) -> object:
    assert isinstance(model, ChatOllama)
    return model.reasoning


def test_think_maps_to_reasoning() -> None:
    cases = {"off": False, "on": True, "low": "low", "medium": "medium", "high": "high"}
    for think, expected in cases.items():
        settings = GolemSettings.model_validate(
            {"ollama": {"models": {"gpt-oss:20b": {"think": think}}}}
        )
        model = ModelRouter(settings).chat_model("ollama/gpt-oss:20b")
        assert _reasoning(model) == expected


def test_an_unset_think_sends_no_reasoning() -> None:
    settings = GolemSettings.model_validate({"ollama": {"models": {"qwen3:8b": {"top_k": 10}}}})
    model = ModelRouter(settings).chat_model("ollama/qwen3:8b")
    assert _reasoning(model) is None
    assert "reasoning" not in ModelRouter(settings).ollama_options("qwen3:8b", None)


def test_a_session_think_wins_over_the_saved_one() -> None:
    settings = GolemSettings.model_validate({"ollama": {"models": {"qwen3:8b": {"think": "on"}}}})
    model = ModelRouter(settings).chat_model("ollama/qwen3:8b", {"think": "off"})
    assert _reasoning(model) is False


def test_a_saved_think_is_dropped_for_a_model_that_cannot_think() -> None:
    settings = GolemSettings.model_validate(
        {"ollama": {"models": {"llama3.2:3b": {"think": "off"}, "qwen3:8b": {"think": "high"}}}}
    )
    router = ModelRouter(settings)
    router.note_think_values("llama3.2:3b", [])
    router.note_think_values("qwen3:8b", ["off", "on"])
    assert "reasoning" not in router.ollama_options("llama3.2:3b", None)
    assert "reasoning" not in router.ollama_options("qwen3:8b", None)
    assert router.ollama_options("qwen3:8b", {"think": "on"})["reasoning"] is True


class _Plans:
    def __init__(self, plan: int | None) -> None:
        self.plan = plan

    def planned(self, model_id: str) -> int | None:
        return self.plan


def _planned_router(plan: int | None = 16384, **settings: Any) -> ModelRouter:
    router = ModelRouter(GolemSettings.model_validate(settings))
    router.plans = _Plans(plan)  # type: ignore[assignment]
    return router


def test_a_planned_window_is_sent_when_nothing_sets_num_ctx() -> None:
    model = _planned_router().chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert model.num_ctx == 16384
    assert model.keep_alive == "30m"
    assert _sent(model)["num_ctx"] == 16384


def test_nothing_is_added_without_a_plan() -> None:
    model = _planned_router(None).chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert model.num_ctx is None
    assert model.keep_alive is None


def test_a_number_someone_set_wins_over_the_plan() -> None:
    saved = {"ollama": {"models": {"qwen3:8b": {"num_ctx": 4096}}}}
    model = _planned_router(16384, **saved).chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert model.num_ctx == 4096
    # The plan was not applied, so keep_alive is not added either.
    assert model.keep_alive is None
    over = _planned_router().chat_model("ollama/qwen3:8b", {"num_ctx": 2048})
    assert isinstance(over, ChatOllama)
    assert over.num_ctx == 2048
    profile = _planned_router(
        default_model="qwen", models={"qwen": {"model": "ollama/qwen3:8b", "ctx": 8192}}
    ).chat_model("qwen")
    assert isinstance(profile, ChatOllama)
    assert profile.num_ctx == 8192


def test_keep_alive_is_set_only_when_nobody_set_one() -> None:
    saved = {"ollama": {"models": {"qwen3:8b": {"keep_alive": "5m"}}}}
    model = _planned_router(16384, **saved).chat_model("ollama/qwen3:8b")
    assert isinstance(model, ChatOllama)
    assert (model.num_ctx, model.keep_alive) == (16384, "5m")
    off = _planned_router(context={"keep_alive": None}).chat_model("ollama/qwen3:8b")
    assert isinstance(off, ChatOllama)
    assert (off.num_ctx, off.keep_alive) == (16384, None)


def test_a_hosted_model_is_untouched_by_the_plan() -> None:
    router = _planned_router()
    router.keys = MemoryKeyStore({"anthropic": "sk-test"})
    assert isinstance(router.chat_model("anthropic/claude-test"), ChatAnthropic)


def _omlx_settings(auth: dict[str, Any]) -> None:
    # The conftest points OMLX_BASE_PATH at a temporary folder, never this Mac's ~/.omlx.
    base = Path(os.environ["OMLX_BASE_PATH"])
    (base / "settings.json").write_text(json.dumps({"auth": auth}), encoding="utf-8")


def test_omlx_on_this_mac_sends_the_key_from_omlxs_own_settings() -> None:
    _omlx_settings({"api_key": "1234", "skip_api_key_verification": False})
    router = ModelRouter(GolemSettings())
    assert router.api_key("omlx") == "1234"
    model = router.chat_model("omlx/Qwen3-8B-4bit")
    assert isinstance(model, ChatOpenAI)
    assert isinstance(model.openai_api_key, SecretStr)
    assert model.openai_api_key.get_secret_value() == "1234"


def test_a_configured_omlx_key_wins_over_omlxs_own(monkeypatch: pytest.MonkeyPatch) -> None:
    _omlx_settings({"api_key": "1234"})
    monkeypatch.setenv("OMLX_MAIN_KEY", "main")
    settings = GolemSettings.model_validate({"omlx": {"api_key_env": "OMLX_MAIN_KEY"}})
    assert ModelRouter(settings).api_key("omlx") == "main"


def test_omlx_on_another_host_never_gets_this_macs_key() -> None:
    _omlx_settings({"api_key": "1234"})
    settings = GolemSettings.model_validate({"omlx": {"base_url": "http://10.0.0.5:8000/v1"}})
    assert ModelRouter(settings).api_key("omlx") is None
