"""``runs_on``: where a model runs decides local, free, no key, and local-only folders."""

from pathlib import Path

import httpx
import pytest

from golem.config import GolemSettings, ProviderSettings
from golem.models.discovery import ModelDiscovery
from golem.models.keys import MemoryKeyStore
from golem.models.locality import ENGINE_KINDS, RunsOn, is_engine, is_local, runs_on
from golem.models.router import ModelConfigError, ModelRouter, Provider


def _settings(**providers: tuple[str, str | None]) -> GolemSettings:
    # model_construct: the kind literal may not know "omlx" yet, nor the names a test picks.
    return GolemSettings.model_construct(
        providers={
            name: ProviderSettings.model_construct(
                kind=kind, base_url=url, api_key_env=None, at_once=4
            )
            for name, (kind, url) in providers.items()
        }
    )


def _router(**providers: tuple[str, str | None]) -> ModelRouter:
    return ModelRouter(_settings(**providers), keys=MemoryKeyStore({}))


@pytest.mark.parametrize(
    ("kind", "url", "expected"),
    [
        ("ollama", None, "mac"),
        ("ollama", "", "mac"),
        ("ollama", "http://127.0.0.1:11434", "mac"),
        ("ollama", "http://localhost:11434", "mac"),
        ("ollama", "http://[::1]:11434", "mac"),
        ("ollama", "http://gpu-box.lan:11434", "server"),
        ("omlx", None, "mac"),
        ("omlx", "http://127.0.0.1:8000/v1", "mac"),
        ("omlx", "http://10.0.0.5:8000/v1", "server"),
        ("openai_compat", "http://127.0.0.1:1234/v1", "mac"),
        ("openai_compat", "http://localhost:1234/v1", "mac"),
        ("openai_compat", "https://api.deepseek.com", "provider"),
        ("openai_compat", None, "provider"),
        ("anthropic", None, "provider"),
        ("openai", "http://127.0.0.1:9", "provider"),
    ],
)
def test_runs_on(kind: str, url: str | None, expected: RunsOn) -> None:
    # Provider is a frozen dataclass without checks at run time, so any kind string fits.
    made = Provider(kind=kind, base_url=url)  # pyright: ignore[reportArgumentType]
    assert runs_on(made) == expected
    assert is_local(made) == (expected == "mac")
    assert is_engine(made) == (kind in ENGINE_KINDS)


def test_the_engine_kinds() -> None:
    assert {"ollama", "omlx"} == ENGINE_KINDS


def test_a_local_omlx_passes_a_local_only_folder() -> None:
    router = _router(omlx=("omlx", "http://127.0.0.1:8000/v1"))
    router.ensure_local("omlx/qwen3-4bit")


def test_a_local_openai_compat_passes_a_local_only_folder() -> None:
    router = _router(lm=("openai_compat", "http://127.0.0.1:1234/v1"))
    router.ensure_local("lm/model")


@pytest.mark.parametrize(
    "providers",
    [
        {"far": ("ollama", "http://gpu-box.lan:11434")},
        {"far": ("omlx", "http://10.0.0.5:8000/v1")},
        {"far": ("openai_compat", "https://api.example.com/v1")},
    ],
)
def test_a_server_or_a_provider_is_refused_in_a_local_only_folder(
    providers: dict[str, tuple[str, str | None]],
) -> None:
    router = _router(**providers)
    with pytest.raises(ModelConfigError) as caught:
        router.ensure_local("far/model")
    assert caught.value.code == "local_only"


def test_an_omlx_asks_for_no_key_and_has_no_provider_line() -> None:
    router = _router(omlx=("omlx", "http://127.0.0.1:8000/v1"))
    assert router.api_key("omlx") is None
    assert not router.has_key("omlx")
    statuses = {s.provider: s for s in router.key_statuses()}
    assert not statuses["omlx"].takes_key
    assert router.provider_line("omlx/qwen3-4bit") is None


def test_a_remote_ollama_takes_no_key_but_is_not_local() -> None:
    router = _router(far=("ollama", "http://gpu-box.lan:11434"))
    assert router.api_key("far") is None
    far = router.provider("far")
    assert far is not None
    assert not is_local(far)


def _discovery(router: ModelRouter, tmp_path: Path) -> ModelDiscovery:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    return ModelDiscovery(
        router,
        tmp_path / "cache",
        transport=httpx.MockTransport(refuse),
        ram_gb=36.0,
        catalog=[],
        hosted=[],
        fetch_prices=False,
        ollama_installed=lambda: True,
    )


def test_the_tier_and_price_follow_where_the_model_runs(tmp_path: Path) -> None:
    router = _router(
        omlx=("omlx", "http://127.0.0.1:8000/v1"),
        lm=("openai_compat", "http://127.0.0.1:1234/v1"),
        far=("ollama", "http://gpu-box.lan:11434"),
    )
    discovery = _discovery(router, tmp_path)
    assert discovery.tier_of_ref("omlx/qwen3-4bit") == "local"
    assert discovery.tier_of_ref("lm/model") == "local"
    assert discovery.tier_of_ref("far/model") != "local"
    price = discovery.price_of("omlx/qwen3-4bit")
    assert price is not None
    assert (price.input, price.output) == (0.0, 0.0)
    far = discovery.price_of("far/model")
    assert far is None or (far.input, far.output) != (0.0, 0.0)
