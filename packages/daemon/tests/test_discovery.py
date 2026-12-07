"""Model discovery against a fake network."""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import cast

import httpx
import pytest
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import (
    GolemSettings,
    ModelPrice,
    ModelSettings,
    ProviderSettings,
    load_settings,
)
from golem.models.catalog import CatalogEntry, HostedEntry
from golem.models.discovery import (
    ListedModel,
    Loaded,
    ModelDiscovery,
    _modelfile_num_ctx,  # pyright: ignore[reportPrivateUsage]
    openai_chat_model,
)
from golem.models.keys import MemoryKeyStore
from golem.models.prices import PriceBook
from golem.models.router import ModelRouter
from golem.models.speed import SpeedBook
from golem_protocol.events import TokenUsage

Handler = Callable[[httpx.Request], httpx.Response]

CATALOG = [
    CatalogEntry(ref="ollama/small:1b", label="Small 1B", size_gb=1.0, tags=("small",)),
    CatalogEntry(ref="ollama/qwen3:8b", label="Qwen3 8B", size_gb=5.2, tags=()),
    CatalogEntry(ref="ollama/huge:70b", label="Huge 70B", size_gb=40.0, tags=()),
]

HOSTED = [
    HostedEntry(ref=ref, label=label, blurb="a blurb", categories=("general",))
    for ref, label in [
        ("anthropic/claude-test", "Claude Test"),
        ("anthropic/claude-next", "Claude Next"),
        ("deepseek/deepseek-chat", "DeepSeek Chat"),
        ("deepseek/a/b", "A B"),
        ("openai/gpt-test", "GPT Test"),
    ]
]

PRICES = PriceBook(
    {
        "claude-test": {
            "litellm_provider": "anthropic",
            "mode": "chat",
            "input_cost_per_token": 3e-06,
            "output_cost_per_token": 1.5e-05,
            "cache_read_input_token_cost": 3e-07,
            "max_input_tokens": 200000,
            "supports_function_calling": True,
        },
        "gpt-test": {
            "litellm_provider": "openai",
            "mode": "chat",
            "input_cost_per_token": 1e-06,
            "output_cost_per_token": 2e-06,
        },
        "gpt-image-test": {"litellm_provider": "openai", "mode": "image_generation"},
        "gpt-extra": {
            "litellm_provider": "openai",
            "mode": "chat",
            "supports_function_calling": True,
        },
        "gpt-notools": {
            "litellm_provider": "openai",
            "mode": "chat",
            "supports_function_calling": False,
        },
        "gpt-retired": {
            "litellm_provider": "openai",
            "mode": "chat",
            "supports_function_calling": True,
            "deprecation_date": "2026-01-01",
        },
        "gpt-retiring": {
            "litellm_provider": "openai",
            "mode": "chat",
            "supports_function_calling": True,
            "deprecation_date": "2027-01-01",
        },
    }
)

TAGS: dict[str, list[dict[str, object]]] = {
    "models": [
        {
            "name": "qwen3:8b",
            "size": 5_200_000_000,
            "digest": "d1",
            "details": {"context_length": 40960},
            "capabilities": ["completion", "tools"],
        },
        {"name": "old:7b", "size": 4_000_000_000, "digest": "d2", "details": {}},
    ]
}


class Network:
    """Answers by URL. Counts requests per path."""

    def __init__(self, routes: dict[str, Handler]) -> None:
        self.routes = routes
        self.calls: dict[str, int] = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        key = f"{request.url.host}{request.url.path}"
        self.calls[key] = self.calls.get(key, 0) + 1
        handler = self.routes.get(key)
        if handler is None:
            raise httpx.ConnectError("refused", request=request)
        return handler(request)


def _json(body: object) -> Handler:
    return lambda _request: httpx.Response(200, json=body)


def _ollama_routes() -> dict[str, Handler]:
    return {
        "127.0.0.1/api/tags": _json(TAGS),
        "127.0.0.1/api/show": _json(
            {"model_info": {"llama.context_length": 8192}, "capabilities": ["completion"]}
        ),
    }


DEEPSEEK = GolemSettings(
    providers={
        "deepseek": ProviderSettings(
            kind="openai_compat",
            base_url="https://api.deepseek.com/v1",
            api_key_env="DEEPSEEK_API_KEY",
        )
    }
)


def _discovery(
    router: ModelRouter,
    network: Network,
    tmp_path: Path,
    *,
    clock: Callable[[], float] = lambda: 1000.0,
    budget: float = 2.0,
    ollama_installed: bool = True,
    requested: bool = True,
) -> ModelDiscovery:
    if requested:
        # A request already read each key, so the live lists are fetched (see the start tests).
        router.requested.update(router.providers())
    return ModelDiscovery(
        router,
        tmp_path / "cache",
        transport=httpx.MockTransport(network),
        ram_gb=36.0,
        budget=budget,
        clock=clock,
        catalog=CATALOG,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
        ollama_installed=lambda: ollama_installed,
    )


async def test_an_installed_local_model_carries_its_speed(tmp_path: Path) -> None:
    network = Network(_ollama_routes())
    discovery = _discovery(ModelRouter(GolemSettings(), keys=MemoryKeyStore()), network, tmp_path)
    book = SpeedBook(None)
    discovery.speeds = book
    before = _by_ref((await discovery.list()).models)
    assert before["ollama/qwen3:8b"].speed is None
    book.note("ollama/qwen3:8b", reply_tokens=100, reply_ms=2000, prompt_tokens=1000, prompt_ms=500)
    book.note("ollama/small:1b", reply_tokens=100, reply_ms=2000)
    models = _by_ref((await discovery.list()).models)
    speed = models["ollama/qwen3:8b"].speed
    assert speed is not None
    assert (speed.prompt_tps, speed.reply_tps, speed.samples) == (2000.0, 50.0, 1)
    assert models["ollama/small:1b"].speed is None  # not installed
    await discovery.aclose()


def _by_ref(models: list[ListedModel]) -> dict[str, ListedModel]:
    return {model.ref: model for model in models}


async def test_installed_and_catalog_models_are_merged(tmp_path: Path) -> None:
    network = Network(_ollama_routes())
    discovery = _discovery(ModelRouter(GolemSettings(), keys=MemoryKeyStore()), network, tmp_path)
    listing = await discovery.list()
    models = _by_ref(listing.models)
    qwen = models["ollama/qwen3:8b"]
    assert (qwen.source, qwen.status, qwen.label) == ("installed", "ready", "Qwen3 8B")
    assert (qwen.ctx, qwen.tools, qwen.size_gb, qwen.fit) == (40960, True, 5.2, "fits")
    assert qwen.price == ModelPrice(input=0.0, output=0.0)
    old = models["ollama/old:7b"]
    assert (old.ctx, old.tools) == (8192, False)
    assert models["ollama/small:1b"].status == "not_installed"
    assert models["ollama/huge:70b"].fit == "too_big"
    assert listing.ram_gb == 36.0
    assert [model.ref for model in listing.models][:2] == ["ollama/old:7b", "ollama/qwen3:8b"]
    await discovery.aclose()


async def test_the_largest_starter_that_fits_is_recommended_and_tags_are_listed(
    tmp_path: Path,
) -> None:
    catalog = [
        CatalogEntry(
            ref="ollama/small:1b", label="S", size_gb=1.0, tags=("starter",), min_ram_gb=8
        ),
        CatalogEntry(
            ref="ollama/qwen3:8b", label="Q", size_gb=5.2, tags=("starter", "coding"), min_ram_gb=16
        ),
        CatalogEntry(
            ref="ollama/huge:70b", label="H", size_gb=40.0, tags=("starter",), min_ram_gb=64
        ),
    ]
    network = Network(_ollama_routes())
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    for ram, expected in ((36.0, "ollama/qwen3:8b"), (8.0, "ollama/small:1b"), (4.0, None)):
        discovery = ModelDiscovery(
            router,
            tmp_path / f"cache-{ram}",
            transport=httpx.MockTransport(network),
            ram_gb=ram,
            catalog=catalog,
            price_book=PRICES,
            fetch_prices=False,
            ollama_installed=lambda: True,
        )
        listing = await discovery.list()
        recommended = [model.ref for model in listing.models if model.recommended]
        assert recommended == ([] if expected is None else [expected])
        # An installed catalog model keeps the catalog's tags.
        assert _by_ref(listing.models)["ollama/qwen3:8b"].tags == ("starter", "coding")
        assert listing.disk_free_gb is not None and listing.disk_free_gb > 0
        await discovery.aclose()


async def test_a_new_pull_shows_up_on_the_next_list(tmp_path: Path) -> None:
    tags = {"models": [dict(TAGS["models"][0])]}
    network = Network({"127.0.0.1/api/tags": lambda _r: httpx.Response(200, json=tags)})
    discovery = _discovery(ModelRouter(GolemSettings()), network, tmp_path)
    assert "ollama/fresh:3b" not in _by_ref((await discovery.list()).models)
    tags["models"].append(
        {
            "name": "fresh:3b",
            "size": 3_000_000_000,
            "details": {"context_length": 4096},
            "capabilities": [],
        }
    )
    assert _by_ref((await discovery.list()).models)["ollama/fresh:3b"].status == "ready"
    await discovery.aclose()


async def test_a_stopped_ollama_marks_its_models(tmp_path: Path) -> None:
    discovery = _discovery(ModelRouter(GolemSettings()), Network({}), tmp_path)
    listing = await discovery.list()
    assert _by_ref(listing.models)["ollama/qwen3:8b"].status == "server_down"
    assert {p.provider: p.status for p in listing.providers}["ollama"] == "server_down"
    await discovery.aclose()


async def test_an_ollama_that_is_not_installed_says_so(tmp_path: Path) -> None:
    discovery = _discovery(
        ModelRouter(GolemSettings()), Network({}), tmp_path, ollama_installed=False
    )
    listing = await discovery.list()
    assert {p.provider: p.status for p in listing.providers}["ollama"] == "not_installed"
    # One install away, not down: the picker offers to install Ollama.
    assert _by_ref(listing.models)["ollama/qwen3:8b"].status == "not_installed"
    assert (listing.setup.ollama_installed, listing.setup.ollama_running) == (False, False)
    await discovery.aclose()


async def test_an_ollama_answering_from_a_removed_install_is_not_ready(tmp_path: Path) -> None:
    discovery = _discovery(
        ModelRouter(GolemSettings()),
        Network(_ollama_routes()),
        tmp_path,
        ollama_installed=False,
    )
    listing = await discovery.list()
    assert {p.provider: p.status for p in listing.providers}["ollama"] == "not_installed"
    assert not any(model.status == "ready" for model in listing.models)
    setup = listing.setup
    flags = (setup.ollama_installed, setup.ollama_running, setup.ollama_stray)
    assert flags == (False, False, True)
    await discovery.aclose()


async def test_the_setup_lists_both_engines_and_omlx_answers_on_v1_models(tmp_path: Path) -> None:
    routes = {"127.0.0.1/v1/models": _json({"data": [{"id": "Qwen3-8B-4bit", "loaded": True}]})}
    discovery = _discovery(ModelRouter(GolemSettings()), Network(routes), tmp_path)
    listing = await discovery.list()
    engines = {e.id: e for e in listing.setup.engines}
    assert list(engines) == ["ollama", "omlx"]
    assert engines["omlx"].running and engines["omlx"].installed
    assert not engines["ollama"].running
    await discovery.aclose()


async def test_omlx_that_does_not_answer_is_not_running(tmp_path: Path) -> None:
    discovery = _discovery(ModelRouter(GolemSettings()), Network({}), tmp_path)
    listing = await discovery.list()
    omlx = {e.id: e for e in listing.setup.engines}["omlx"]
    assert (omlx.running, omlx.managed_by) == (False, "none")
    await discovery.aclose()


async def test_a_running_ollama_with_its_binary_is_not_stray(tmp_path: Path) -> None:
    discovery = _discovery(ModelRouter(GolemSettings()), Network(_ollama_routes()), tmp_path)
    listing = await discovery.list()
    assert (listing.setup.ollama_running, listing.setup.ollama_stray) == (True, False)
    await discovery.aclose()


async def test_a_fresh_home_has_no_default_and_says_what_setup_needs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore({"anthropic": "sk-test"}))
    discovery = _discovery(router, Network({}), tmp_path)
    listing = await discovery.list()
    assert listing.default is None
    assert listing.setup.ollama_installed and not listing.setup.ollama_running
    assert listing.setup.keys == ("anthropic",)
    assert listing.setup.default_status is None
    assert _by_ref(listing.models)["ollama/qwen3:8b"].status == "server_down"
    await discovery.aclose()


async def test_setup_gives_the_default_models_status(tmp_path: Path) -> None:
    network = Network(_ollama_routes())
    for default, status in (("ollama/qwen3:8b", "ready"), ("ollama/small:1b", "not_installed")):
        router = ModelRouter(GolemSettings(default_model=default), keys=MemoryKeyStore())
        discovery = _discovery(router, network, tmp_path)
        listing = await discovery.list()
        assert listing.setup.ollama_running
        assert (listing.default, listing.setup.default_status) == (default, status)
        await discovery.aclose()
    router = ModelRouter(GolemSettings(default_model="gone"), keys=MemoryKeyStore())
    discovery = _discovery(router, network, tmp_path)
    assert (await discovery.list()).setup.default_status == "unknown"
    await discovery.aclose()


async def test_a_remote_ollama_is_down_not_missing(tmp_path: Path) -> None:
    settings = GolemSettings(
        default_model="ollama/llama3",
        providers={"ollama": ProviderSettings(base_url="http://gpu-box:11434")},
    )
    discovery = _discovery(ModelRouter(settings), Network({}), tmp_path, ollama_installed=False)
    listing = await discovery.list()
    states = {p.provider: p.status for p in listing.providers}
    assert states["ollama"] == "server_down"
    await discovery.aclose()


async def test_a_provider_without_a_key_is_not_listed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    settings = GolemSettings(models={"sonnet": ModelSettings(model="anthropic/claude-test")})
    network = Network(_ollama_routes())
    discovery = _discovery(ModelRouter(settings, keys=MemoryKeyStore()), network, tmp_path)
    listing = await discovery.list()
    sonnet = _by_ref(listing.models)["anthropic/claude-test"]
    assert (sonnet.source, sonnet.status, sonnet.profiles) == ("profile", "needs_key", ("sonnet",))
    assert sonnet.price is not None and sonnet.price.input == pytest.approx(3.0)
    providers = {p.provider: p.status for p in listing.providers}
    assert providers["anthropic"] == "needs_key"
    assert not any("anthropic" in call for call in network.calls)
    await discovery.aclose()


class _BlockedKeys(MemoryKeyStore):
    """A key store that waits on a Keychain question until the test lets it go."""

    def __init__(self, keys: dict[str, str] | None = None) -> None:
        super().__init__(keys)
        self.release = threading.Event()

    def get(self, provider: str) -> str | None:
        self.release.wait(10)
        return super().get(provider)


async def test_a_blocked_key_read_does_not_hold_the_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    settings = GolemSettings(
        default_model="anthropic/claude-test",
        models={"sonnet": ModelSettings(model="anthropic/claude-test")},
    )
    keys = _BlockedKeys({"anthropic": "sk-test"})
    router = ModelRouter(settings, keys=keys)
    router.requested.add("anthropic")
    discovery = ModelDiscovery(
        router,
        tmp_path / "cache",
        transport=httpx.MockTransport(Network(_ollama_routes())),
        ram_gb=36.0,
        catalog=CATALOG,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
        ollama_installed=lambda: True,
        keys_wait=0.1,
    )
    started = time.monotonic()
    listing = await discovery.list()
    assert time.monotonic() - started < 3
    providers = {p.provider: p.status for p in listing.providers}
    # Not "needs_key": nobody knows yet.
    assert providers["anthropic"] == "unlisted"
    assert "anthropic/claude-test" not in _by_ref(listing.models)
    assert listing.setup.default_status == "unknown"
    assert listing.setup.keys == ()
    # The read went on in the background: once it answers, the next list knows the key.
    keys.release.set()
    await asyncio.sleep(0.2)
    again = await discovery.list()
    assert "anthropic" in again.setup.keys
    assert _by_ref(again.models)["anthropic/claude-test"].status != "needs_key"
    await discovery.aclose()


async def test_anthropic_models_are_listed_with_litellm_prices(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    seen: list[str] = []

    def models(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["x-api-key"])
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "claude-test", "display_name": "Claude Test"},
                    {"id": "claude-next", "display_name": "Claude Next"},
                ]
            },
        )

    network = Network({**_ollama_routes(), "api.anthropic.com/v1/models": models})
    store = MemoryKeyStore({"anthropic": "sk-ant"})
    discovery = _discovery(ModelRouter(GolemSettings(), keys=store), network, tmp_path)
    found = _by_ref((await discovery.list()).models)
    test_model = found["anthropic/claude-test"]
    assert (test_model.source, test_model.status, test_model.label) == (
        "remote",
        "ready",
        "Claude Test",
    )
    assert test_model.price == ModelPrice(input=3.0, output=15.0, cached_input=0.3)
    assert test_model.ctx == 200000
    assert found["anthropic/claude-next"].price is None
    assert seen == ["sk-ant"]
    await discovery.aclose()


async def test_a_provider_list_brings_its_own_prices(tmp_path: Path) -> None:
    body = {
        "data": [
            {
                "id": "deepseek-chat",
                "name": "Qwen3 235B",
                "context_length": 131072,
                "pricing": {"prompt": "0.0000002", "completion": "0.0000006"},
                "supported_parameters": ["tools", "temperature"],
            }
        ]
    }
    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": _json(body)})
    store = MemoryKeyStore({"deepseek": "sk-ds"})
    discovery = _discovery(ModelRouter(DEEPSEEK, keys=store), network, tmp_path)
    model = _by_ref((await discovery.list()).models)["deepseek/deepseek-chat"]
    assert model.price is not None
    assert (model.price.input, model.price.output) == (pytest.approx(0.2), pytest.approx(0.6))
    assert (model.ctx, model.tools, model.label) == (131072, True, "DeepSeek Chat")
    await discovery.aclose()


async def test_price_of_prefers_the_profile_then_the_provider_then_the_price_book(
    tmp_path: Path,
) -> None:
    body = {
        "data": [
            {
                "id": "deepseek-chat",
                "pricing": {"prompt": "0.0000002", "completion": "0.0000006"},
            }
        ]
    }
    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": _json(body)})
    settings = GolemSettings(
        models={
            "pricey": ModelSettings(
                model="anthropic/claude-test", price=ModelPrice(input=9.0, output=10.0)
            )
        },
        providers=DEEPSEEK.providers,
    )
    store = MemoryKeyStore({"deepseek": "sk-ds"})
    discovery = _discovery(ModelRouter(settings, keys=store), network, tmp_path)
    await discovery.list()
    assert discovery.price_of("anthropic/claude-test") == ModelPrice(input=9.0, output=10.0)
    listed = discovery.price_of("deepseek/deepseek-chat")
    assert listed is not None and listed.input == pytest.approx(0.2)
    book = discovery.price_of("openai/gpt-test")
    assert book is not None and book.input == pytest.approx(1.0)
    await discovery.aclose()


async def test_price_of_is_free_for_ollama_and_unknown_for_an_unpriced_hosted_model(
    tmp_path: Path,
) -> None:
    discovery = _discovery(ModelRouter(DEEPSEEK), Network(_ollama_routes()), tmp_path)
    assert discovery.price_of("ollama/anything:7b") == ModelPrice(input=0.0, output=0.0)
    assert discovery.price_of("deepseek/never-heard-of") is None
    assert discovery.price_of("nonsense") is None
    await discovery.aclose()


def test_openai_chat_filter_uses_litellm_then_the_name() -> None:
    assert openai_chat_model("gpt-test", PRICES)
    assert not openai_chat_model("gpt-image-test", PRICES)
    assert openai_chat_model("gpt-9-mini", PRICES)
    assert not openai_chat_model("gpt-9-realtime", PRICES)
    assert not openai_chat_model("text-embedding-3-small", PRICES)
    assert not openai_chat_model("whisper-1", PRICES)


async def test_a_hosted_list_is_cached_for_a_day(tmp_path: Path) -> None:
    now = [1000.0]
    network = Network(
        {**_ollama_routes(), "api.deepseek.com/v1/models": _json({"data": [{"id": "a/b"}]})}
    )
    store = MemoryKeyStore({"deepseek": "sk-ds"})
    discovery = _discovery(
        ModelRouter(DEEPSEEK, keys=store), network, tmp_path, clock=lambda: now[0]
    )
    await discovery.list()
    await discovery.list()
    assert network.calls["api.deepseek.com/v1/models"] == 1
    await discovery.aclose()
    reopened = _discovery(
        ModelRouter(DEEPSEEK, keys=store), network, tmp_path, clock=lambda: now[0]
    )
    assert "deepseek/a/b" in _by_ref((await reopened.list()).models)
    assert network.calls["api.deepseek.com/v1/models"] == 1
    await reopened.list(refresh=True)
    assert network.calls["api.deepseek.com/v1/models"] == 2
    cached = json.loads((tmp_path / "cache" / "models-deepseek.json").read_text())
    assert cached["models"][0]["model_id"] == "a/b"
    await reopened.aclose()


async def test_a_failed_refresh_keeps_the_cache_and_says_stale(tmp_path: Path) -> None:
    now = [1000.0]
    answer = {"ok": True}

    def models(request: httpx.Request) -> httpx.Response:
        if not answer["ok"]:
            raise httpx.ConnectError("down", request=request)
        return httpx.Response(200, json={"data": [{"id": "a/b"}]})

    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": models})
    store = MemoryKeyStore({"deepseek": "sk-ds"})
    discovery = _discovery(
        ModelRouter(DEEPSEEK, keys=store), network, tmp_path, clock=lambda: now[0]
    )
    await discovery.list()
    answer["ok"] = False
    now[0] += 2 * 24 * 3600
    listing = await discovery.list()
    model = _by_ref(listing.models)["deepseek/a/b"]
    assert model.stale
    assert {p.provider: p.stale for p in listing.providers}["deepseek"]
    await discovery.aclose()


async def test_a_slow_provider_does_not_hold_the_list(tmp_path: Path) -> None:
    release = asyncio.Event()

    async def slow(request: httpx.Request) -> httpx.Response:
        await release.wait()
        return httpx.Response(200, json={"data": [{"id": "a/b"}]})

    class SlowTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            if request.url.host == "api.deepseek.com":
                return await slow(request)
            return Network(_ollama_routes())(request)

    store = MemoryKeyStore({"deepseek": "sk-ds"})
    router = ModelRouter(DEEPSEEK, keys=store)
    router.requested.add("deepseek")
    discovery = ModelDiscovery(
        router,
        tmp_path / "cache",
        transport=SlowTransport(),
        ram_gb=36.0,
        budget=0.05,
        catalog=CATALOG,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
    )
    first = await discovery.list()
    assert "deepseek/a/b" not in _by_ref(first.models)
    assert {p.provider: p.stale for p in first.providers}["deepseek"]
    release.set()
    await asyncio.sleep(0.05)
    second = await discovery.list()
    assert "deepseek/a/b" in _by_ref(second.models)
    await discovery.aclose()


async def test_profiles_alias_and_override_a_listed_model(tmp_path: Path) -> None:
    settings = GolemSettings(
        default_model="qwen",
        models={
            "qwen": ModelSettings(model="ollama/qwen3:8b", ctx=16384),
            "fast": ModelSettings(model="ollama/qwen3:8b"),
            "paid": ModelSettings(
                model="deepseek/model-x", price=ModelPrice(input=1.0, output=2.0)
            ),
        },
        providers=DEEPSEEK.providers,
    )
    network = Network(_ollama_routes())
    discovery = _discovery(ModelRouter(settings), network, tmp_path)
    listing = await discovery.list()
    models = _by_ref(listing.models)
    assert listing.default == "qwen"
    assert models["ollama/qwen3:8b"].profiles == ("fast", "qwen")
    assert models["ollama/qwen3:8b"].ctx == 16384
    paid = models["deepseek/model-x"]
    assert (paid.source, paid.status) == ("profile", "needs_key")
    assert paid.price == ModelPrice(input=1.0, output=2.0)
    await discovery.aclose()


async def test_model_list_over_the_socket(short_home: Path) -> None:
    network = Network(_ollama_routes())
    router = ModelRouter(
        GolemSettings(models={"qwen": ModelSettings(model="ollama/qwen3:8b")}, default_model="qwen")
    )
    app, task = await start_daemon(
        short_home,
        router=router,
        discovery=lambda routed: _discovery(routed, network, short_home),
    )
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        listed = rpc_result(await client.call("model.list", {}))
        assert listed["default"] == "qwen"
        assert listed["ram_gb"] == 36.0
        models = {
            cast(str, item["ref"]): item for item in cast(list[dict[str, object]], listed["models"])
        }
        qwen = models["ollama/qwen3:8b"]
        assert qwen["profiles"] == ["qwen"]
        assert qwen["price"] == {"input": 0.0, "output": 0.0, "cached_input": None}
        assert models["ollama/small:1b"]["status"] == "not_installed"
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_cost_get_sums_the_calls_of_a_session(short_home: Path) -> None:
    network = Network(_ollama_routes())
    router = ModelRouter(
        GolemSettings(models={"qwen": ModelSettings(model="ollama/qwen3:8b")}, default_model="qwen")
    )
    app, task = await start_daemon(
        short_home,
        router=router,
        discovery=lambda routed: _discovery(routed, network, short_home),
    )
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        usage = app.state.usage
        assert usage is not None
        for session, tier, cost in (
            ("s_1", "budget", 0.5),
            ("s_1", "local", 0.0),
            ("s_2", "budget", 1.0),
        ):
            await usage.record_role_call(
                session_id=session,
                role="titles",
                provider="ollama" if tier == "local" else "deepseek",
                model="m",
                tier=tier,
                usage=TokenUsage(input=100, output=10),
                cost_usd=cost,
            )
        result = rpc_result(await client.call("cost.get", {"session_id": "s_1"}))
        session = cast(dict[str, object], result["session"])
        assert (session["calls"], session["input"], session["output"]) == (2, 200, 20)
        assert session["cost_usd"] == 0.5
        today = cast(dict[str, object], result["today"])
        assert (today["calls"], today["cost_usd"]) == (3, 1.5)
        assert cast(dict[str, object], result["week"])["calls"] == 3
        assert result["saved_reference"] is None
        by_day = cast(list[dict[str, object]], result["by_day"])
        assert len(by_day) == 7
        assert (by_day[-1]["local_tokens"], by_day[-1]["paid_tokens"]) == (110, 220)
        by_model = cast(list[dict[str, object]], result["by_model"])
        assert [(m["provider"], m["calls"]) for m in by_model] == [("deepseek", 2), ("ollama", 1)]
        nobody = rpc_result(await client.call("cost.get", {}))
        assert nobody["session"] is None
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_cost_get_splits_the_helpers_by_agent_type(short_home: Path) -> None:
    network = Network(_ollama_routes())
    router = ModelRouter(
        GolemSettings(models={"qwen": ModelSettings(model="ollama/qwen3:8b")}, default_model="qwen")
    )
    app, task = await start_daemon(
        short_home,
        router=router,
        discovery=lambda routed: _discovery(routed, network, short_home),
    )
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        usage = app.state.usage
        assert usage is not None
        database = usage._database  # pyright: ignore[reportPrivateUsage]
        async with database.transaction() as tx:
            for sid, parent, agent, index in (
                ("s_lead", None, None, None),
                ("s_a", "s_lead", "explorer", 0),
                ("s_b", "s_lead", "reviewer", 1),
            ):
                await tx.execute(
                    "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
                    " parent_session_id, root_session_id, parent_call_id, helper_index, agent)"
                    " VALUES (?, 'x', 't', 't', ?, ?, ?, ?, ?)",
                    (sid, parent, parent, None if parent is None else "c_1", index, agent),
                )
        for session, provider, tier, cost in (
            ("s_lead", "deepseek", "budget", 5.0),
            ("s_a", "deepseek", "budget", 0.5),
            ("s_b", "ollama", "local", None),
        ):
            await usage.record_role_call(
                session_id=session,
                role="helper",
                provider=provider,
                model="m",
                tier=tier,
                usage=TokenUsage(input=100, output=10),
                cost_usd=cost,
            )
        result = rpc_result(await client.call("cost.get", {}))
        by_agent = cast(list[dict[str, object]], result["by_agent"])
        assert [(a["agent"], a["calls"], a["cost_usd"]) for a in by_agent] == [
            ("explorer", 1, 0.5),
            ("reviewer", 1, 0.0),
        ]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_ref_as_default_is_listed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    settings = GolemSettings(default_model="anthropic/claude-test")
    discovery = _discovery(
        ModelRouter(settings, keys=MemoryKeyStore()), Network(_ollama_routes()), tmp_path
    )
    listing = await discovery.list()
    assert listing.default == "anthropic/claude-test"
    assert _by_ref(listing.models)["anthropic/claude-test"].status == "needs_key"
    await discovery.aclose()


OPENAI_LIVE = {
    "data": [
        {"id": "gpt-test"},
        {"id": "gpt-test-2026-02-03"},
        {"id": "gpt-extra"},
        {"id": "gpt-notools"},
        {"id": "gpt-retired"},
        {"id": "gpt-retiring"},
        {"id": "gpt-unknown"},
        {"id": "gpt-image-test"},
    ]
}
SEPTEMBER_2026 = 1_790_000_000.0


async def _openai_refs(*, show_all: bool, hosted: list[HostedEntry] | None = None) -> list[str]:
    network = Network({**_ollama_routes(), "api.openai.com/v1/models": _json(OPENAI_LIVE)})
    discovery = ModelDiscovery(
        ModelRouter(GolemSettings(), keys=MemoryKeyStore({"openai": "sk-test"})),
        None,
        transport=httpx.MockTransport(network),
        detect_ram=False,
        clock=lambda: SEPTEMBER_2026,
        catalog=CATALOG,
        hosted=HOSTED if hosted is None else hosted,
        price_book=PRICES,
        fetch_prices=False,
    )
    try:
        listing = await discovery.list(show_all=show_all)
    finally:
        await discovery.aclose()
    return sorted(model.ref for model in listing.models if model.provider == "openai")


async def test_a_key_lists_only_the_catalog_models_it_can_call() -> None:
    assert await _openai_refs(show_all=False) == ["openai/gpt-test"]


async def test_a_dated_snapshot_stands_for_its_catalog_model() -> None:
    live = {"data": [{"id": "claude-test-20260101", "display_name": "Snapshot"}]}
    network = Network({**_ollama_routes(), "api.anthropic.com/v1/models": _json(live)})
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore({"anthropic": "sk-ant"}))
    router.requested.add("anthropic")
    discovery = ModelDiscovery(
        router,
        None,
        transport=httpx.MockTransport(network),
        detect_ram=False,
        catalog=CATALOG,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
    )
    try:
        found = _by_ref((await discovery.list()).models)
    finally:
        await discovery.aclose()
    assert [ref for ref in found if ref.startswith("anthropic/")] == ["anthropic/claude-test"]
    assert found["anthropic/claude-test"].label == "Claude Test"
    assert found["anthropic/claude-test"].ctx == 200000


async def test_show_all_adds_live_chat_models_that_call_tools() -> None:
    assert await _openai_refs(show_all=True) == [
        "openai/gpt-extra",
        "openai/gpt-retiring",
        "openai/gpt-test",
    ]


async def test_a_retired_model_is_not_offered_even_when_the_catalog_names_it() -> None:
    hosted = [
        *HOSTED,
        HostedEntry("openai/gpt-retired", "Retired", "gone", ("general",)),
        HostedEntry("openai/gpt-retiring", "Retiring", "soon", ("general",)),
    ]
    assert await _openai_refs(show_all=False, hosted=hosted) == [
        "openai/gpt-retiring",
        "openai/gpt-test",
    ]
    assert "openai/gpt-retired" not in await _openai_refs(show_all=True, hosted=hosted)


async def test_a_model_you_name_is_listed_though_the_catalog_does_not() -> None:
    network = Network({**_ollama_routes(), "api.openai.com/v1/models": _json(OPENAI_LIVE)})
    settings = GolemSettings(default_model="openai/gpt-unknown")
    discovery = ModelDiscovery(
        ModelRouter(settings, keys=MemoryKeyStore({"openai": "sk-test"})),
        None,
        transport=httpx.MockTransport(network),
        detect_ram=False,
        catalog=CATALOG,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
    )
    try:
        found = _by_ref((await discovery.list()).models)
    finally:
        await discovery.aclose()
    assert found["openai/gpt-unknown"].source == "profile"


def _categories(listing_models: list[ListedModel], ref: str) -> list[str]:
    return list(_by_ref(listing_models)[ref].categories)


async def test_an_installed_model_with_no_catalog_entry_gets_categories_from_ollama() -> None:
    tags: dict[str, list[dict[str, object]]] = {
        "models": [
            {"name": "seer:7b", "size": 4_000_000_000, "digest": "s1", "details": {}},
            {"name": "plain:7b", "size": 4_000_000_000, "digest": "p1", "details": {}},
        ]
    }

    def show(request: httpx.Request) -> httpx.Response:
        name = json.loads(request.content)["model"]
        caps = (
            ["completion", "tools", "vision", "thinking"] if name == "seer:7b" else ["completion"]
        )
        return httpx.Response(
            200, json={"model_info": {"llama.context_length": 262144}, "capabilities": caps}
        )

    network = Network({"127.0.0.1/api/tags": _json(tags), "127.0.0.1/api/show": show})
    discovery = _discovery(ModelRouter(GolemSettings()), network, Path("/nonexistent"))
    try:
        models = (await discovery.list()).models
    finally:
        await discovery.aclose()
    assert _categories(models, "ollama/seer:7b") == [
        "general",
        "reasoning",
        "vision",
        "long-context",
    ]
    assert _categories(models, "ollama/plain:7b") == ["general", "long-context"]


async def test_a_catalog_model_has_the_catalogs_categories_whatever_the_facts_say(
    tmp_path: Path,
) -> None:
    catalog = [
        CatalogEntry(
            ref="ollama/qwen3:8b", label="Q", size_gb=5.2, tags=(), categories=("coding",)
        ),
        CatalogEntry(
            ref="ollama/huge:70b", label="Huge", size_gb=40.0, tags=(), categories=("reasoning",)
        ),
    ]
    network = Network(_ollama_routes())
    discovery = ModelDiscovery(
        ModelRouter(GolemSettings()),
        tmp_path / "cache",
        transport=httpx.MockTransport(network),
        ram_gb=36.0,
        catalog=catalog,
        hosted=HOSTED,
        price_book=PRICES,
        fetch_prices=False,
    )
    try:
        models = (await discovery.list()).models
    finally:
        await discovery.aclose()
    assert _categories(models, "ollama/qwen3:8b") == ["coding"]
    assert _categories(models, "ollama/huge:70b") == ["reasoning"]


async def test_a_hosted_model_takes_categories_from_the_catalog_or_from_litellm() -> None:
    hosted = [
        HostedEntry("openai/gpt-test", "GPT Test", "b", ("fast", "general")),
    ]
    live = {"data": [{"id": "gpt-test"}, {"id": "gpt-smart"}, {"id": "gpt-plain"}]}
    prices = PriceBook(
        {
            "gpt-test": {
                "litellm_provider": "openai",
                "mode": "chat",
                "supports_function_calling": True,
                "supports_reasoning": True,
            },
            "gpt-smart": {
                "litellm_provider": "openai",
                "mode": "chat",
                "supports_function_calling": True,
                "supports_reasoning": True,
                "supports_vision": True,
                "max_input_tokens": 1_000_000,
            },
            "gpt-plain": {
                "litellm_provider": "openai",
                "mode": "chat",
                "supports_function_calling": True,
                "max_input_tokens": 128_000,
            },
        }
    )
    network = Network({**_ollama_routes(), "api.openai.com/v1/models": _json(live)})
    discovery = ModelDiscovery(
        ModelRouter(GolemSettings(), keys=MemoryKeyStore({"openai": "sk-test"})),
        None,
        transport=httpx.MockTransport(network),
        detect_ram=False,
        catalog=CATALOG,
        hosted=hosted,
        price_book=prices,
        fetch_prices=False,
    )
    try:
        models = (await discovery.list(show_all=True)).models
    finally:
        await discovery.aclose()
    assert _categories(models, "openai/gpt-test") == ["general", "fast"]
    assert _categories(models, "openai/gpt-smart") == [
        "general",
        "reasoning",
        "vision",
        "long-context",
    ]
    assert _categories(models, "openai/gpt-plain") == ["general"]


async def test_each_category_recommends_the_biggest_model_this_mac_can_run(
    tmp_path: Path,
) -> None:
    def entry(ref: str, size: float, ram: int, *categories: str) -> CatalogEntry:
        return CatalogEntry(
            ref=ref, label=ref, size_gb=size, min_ram_gb=ram, categories=categories, tags=()
        )

    catalog = [
        entry("ollama/tiny:1b", 1.0, 8, "general", "fast"),
        entry("ollama/coder:7b", 4.7, 16, "coding"),
        entry("ollama/coder:30b", 18.6, 48, "coding"),
        entry("ollama/mid:9b", 6.6, 16, "general"),
        entry("ollama/think:8b", 5.2, 16, "reasoning"),
    ]
    network = Network(_ollama_routes())
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    expected = {
        8.0: {"ollama/tiny:1b": ("general", "fast")},
        16.0: {
            "ollama/tiny:1b": ("fast",),
            "ollama/coder:7b": ("coding",),
            "ollama/mid:9b": ("general",),
            "ollama/think:8b": ("reasoning",),
        },
        64.0: {
            "ollama/tiny:1b": ("fast",),
            "ollama/coder:30b": ("coding",),
            "ollama/mid:9b": ("general",),
            "ollama/think:8b": ("reasoning",),
        },
    }
    for ram, picks in expected.items():
        discovery = ModelDiscovery(
            router,
            tmp_path / f"picks-{ram}",
            transport=httpx.MockTransport(network),
            ram_gb=ram,
            catalog=catalog,
            price_book=PRICES,
            fetch_prices=False,
            ollama_installed=lambda: True,
        )
        listing = await discovery.list()
        found = {m.ref: m.recommended_for for m in listing.models if m.recommended_for}
        assert found == picks, ram
        await discovery.aclose()


async def test_known_ctx_reads_the_listing_then_the_price_book(tmp_path: Path) -> None:
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    discovery = _discovery(router, Network(_ollama_routes()), tmp_path)
    assert discovery.known_ctx("anthropic/claude-test") == 200000
    assert discovery.known_ctx("ollama/qwen3:8b") is None
    assert discovery.known_ctx("anthropic/unknown") is None
    await discovery.list()
    assert discovery.known_ctx("ollama/qwen3:8b") == 40960
    await discovery.aclose()


@pytest.mark.parametrize(
    ("parameters", "expected"),
    [
        ("num_ctx 8192", 8192),
        ('stop "<|im_start|>"\nnum_ctx                        8192\nstop "<|im_end|>"', 8192),
        ("num_ctx abc", None),
        ("num_ctx 0", None),
        ("num_ctx -5", None),
        ("", None),
        (None, None),
        (8192, None),
    ],
)
def test_modelfile_num_ctx_reads_the_parameters_text(
    parameters: object, expected: int | None
) -> None:
    assert _modelfile_num_ctx(parameters) == expected


def _show_with(parameters: dict[str, object]) -> Handler:
    return _json(
        {"model_info": {"llama.context_length": 8192}, "capabilities": ["completion"], **parameters}
    )


async def test_modelfile_num_ctx_reads_the_show_parameters(tmp_path: Path) -> None:
    routes = _ollama_routes()
    routes["127.0.0.1/api/show"] = _show_with({"parameters": "num_ctx 6144"})
    discovery = _discovery(
        ModelRouter(GolemSettings(), keys=MemoryKeyStore()), Network(routes), tmp_path
    )
    assert discovery.modelfile_num_ctx("ollama/qwen3:8b") is None
    await discovery.list()
    assert discovery.modelfile_num_ctx("ollama/qwen3:8b") == 6144
    assert discovery.modelfile_num_ctx("ollama/unknown") is None
    await discovery.aclose()


async def test_modelfile_num_ctx_is_none_without_parameters_or_when_show_fails(
    tmp_path: Path,
) -> None:
    routes = _ollama_routes()
    discovery = _discovery(
        ModelRouter(GolemSettings(), keys=MemoryKeyStore()), Network(routes), tmp_path
    )
    await discovery.list()
    assert discovery.modelfile_num_ctx("ollama/qwen3:8b") is None
    await discovery.aclose()
    routes["127.0.0.1/api/show"] = lambda _request: httpx.Response(500)
    failing = _discovery(
        ModelRouter(GolemSettings(), keys=MemoryKeyStore()), Network(routes), tmp_path
    )
    listing = await failing.list()
    assert failing.modelfile_num_ctx("ollama/qwen3:8b") is None
    assert "ollama/qwen3:8b" in _by_ref(listing.models)
    await failing.aclose()


async def test_show_is_requested_once_per_digest_across_listings(tmp_path: Path) -> None:
    network = Network(_ollama_routes())
    discovery = _discovery(ModelRouter(GolemSettings(), keys=MemoryKeyStore()), network, tmp_path)
    await discovery.list()
    first = network.calls["127.0.0.1/api/show"]
    await discovery.list(refresh=True)
    assert network.calls["127.0.0.1/api/show"] == first


def _ps(handler: Handler) -> Network:
    return Network({"127.0.0.1/api/ps": handler})


async def test_note_loaded_returns_the_context_and_keeps_only_a_default(
    tmp_path: Path,
) -> None:
    ref = "ollama/qwen3:8b"
    body: dict[str, object] = {"models": [{"name": "qwen3:8b", "context_length": 8192}]}
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    discovery = _discovery(router, _ps(lambda _r: httpx.Response(200, json=body)), tmp_path)
    assert discovery.default_ctx(ref) is None
    assert (await discovery.note_loaded(ref, 8192)).context_length == 8192
    assert discovery.default_ctx(ref) is None
    assert (await discovery.note_loaded(ref, None)).context_length == 8192
    assert discovery.default_ctx(ref) == 8192
    body["models"] = [{"model": "qwen3:8b", "context_length": 32768}]
    assert (await discovery.note_loaded(ref, 4096)).context_length == 32768
    assert discovery.default_ctx(ref) == 8192
    assert (await discovery.note_loaded(ref, None)).context_length == 32768
    assert discovery.default_ctx(ref) == 32768
    await discovery.aclose()


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, json={"models": [{"name": "qwen3:8b"}]}),
        httpx.Response(200, json={"models": [{"name": "qwen3:8b", "context_length": 0}]}),
        httpx.Response(200, json={"models": [{"name": "other:1b", "context_length": 4096}]}),
        httpx.Response(200, json={"models": []}),
        httpx.Response(200, text="not json"),
        httpx.Response(404),
        None,
    ],
)
async def test_note_loaded_leaves_nothing_when_ollama_cannot_say(
    tmp_path: Path, answer: httpx.Response | None
) -> None:
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    network = Network({} if answer is None else {"127.0.0.1/api/ps": lambda _r: answer})
    discovery = _discovery(router, network, tmp_path)
    assert await discovery.note_loaded("ollama/qwen3:8b", None) == Loaded()
    assert discovery.default_ctx("ollama/qwen3:8b") is None
    await discovery.aclose()


async def test_a_listed_model_says_what_think_takes() -> None:
    names = ["qwen3.5:4b", "gpt-oss:20b", "gpt-oss:7b", "llama3.2:3b"]
    tags: dict[str, list[dict[str, object]]] = {
        "models": [
            {"name": name, "size": 4_000_000_000, "digest": name, "details": {}} for name in names
        ]
    }

    def show(request: httpx.Request) -> httpx.Response:
        name = json.loads(request.content)["model"]
        caps = ["completion", "tools"] if name == "llama3.2:3b" else ["completion", "thinking"]
        return httpx.Response(
            200, json={"model_info": {"llama.context_length": 8192}, "capabilities": caps}
        )

    network = Network({"127.0.0.1/api/tags": _json(tags), "127.0.0.1/api/show": show})
    router = ModelRouter(GolemSettings())
    discovery = _discovery(router, network, Path("/nonexistent"))
    try:
        models = _by_ref((await discovery.list()).models)
        assert await discovery.ollama_think_values("ollama/gpt-oss:7b") == [
            "low",
            "medium",
            "high",
        ]
    finally:
        await discovery.aclose()
    assert models["ollama/qwen3.5:4b"].think_values == ("off", "on")
    assert models["ollama/gpt-oss:20b"].think_values == ("low", "medium", "high")
    assert models["ollama/gpt-oss:7b"].think_values == ("low", "medium", "high")
    assert models["ollama/llama3.2:3b"].think_values == ()
    assert router.ollama_options("llama3.2:3b", {"think": "off"}) == {}


async def test_every_listed_model_has_a_tier_from_its_provider_and_price(tmp_path: Path) -> None:
    body = {
        "data": [
            {
                "id": "deepseek-chat",
                "context_length": 131072,
                "pricing": {"prompt": "0.0000002", "completion": "0.0000006"},
            }
        ]
    }
    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": _json(body)})
    store = MemoryKeyStore({"deepseek": "sk-ds"})
    discovery = _discovery(ModelRouter(DEEPSEEK, keys=store), network, tmp_path)
    models = _by_ref((await discovery.list()).models)
    assert models["ollama/qwen3:8b"].tier == "local"
    assert models["ollama/small:1b"].tier == "local"
    assert models["deepseek/deepseek-chat"].tier == "budget"
    await discovery.aclose()


async def test_a_hosted_model_with_a_dear_or_unknown_price_is_frontier(tmp_path: Path) -> None:
    network = Network(
        {
            **_ollama_routes(),
            "api.anthropic.com/v1/models": _json(
                {"data": [{"id": "claude-test"}, {"id": "claude-next"}]}
            ),
        }
    )
    store = MemoryKeyStore({"anthropic": "sk-ant"})
    discovery = _discovery(ModelRouter(GolemSettings(), keys=store), network, tmp_path)
    models = _by_ref((await discovery.list()).models)
    assert models["anthropic/claude-test"].tier == "frontier"
    assert models["anthropic/claude-next"].price is None
    assert models["anthropic/claude-next"].tier == "frontier"
    await discovery.aclose()


async def test_the_catalog_tier_overrides_the_price(tmp_path: Path) -> None:
    network = Network(
        {
            **_ollama_routes(),
            "api.anthropic.com/v1/models": _json({"data": [{"id": "claude-test"}]}),
        }
    )
    hosted = [
        HostedEntry(
            ref="anthropic/claude-test",
            label="Claude Test",
            blurb="a blurb",
            categories=("general",),
            tier="budget",
        )
    ]
    store = MemoryKeyStore({"anthropic": "sk-ant"})
    discovery = ModelDiscovery(
        ModelRouter(GolemSettings(), keys=store),
        tmp_path / "cache",
        transport=httpx.MockTransport(network),
        ram_gb=36.0,
        catalog=CATALOG,
        hosted=hosted,
        price_book=PRICES,
        fetch_prices=False,
        ollama_installed=lambda: True,
    )
    models = _by_ref((await discovery.list()).models)
    assert models["anthropic/claude-test"].tier == "budget"
    await discovery.aclose()


async def test_budget_refs_and_tiers_come_from_the_cache(tmp_path: Path) -> None:
    body = {
        "data": [
            {
                "id": "deepseek-chat",
                "pricing": {"prompt": "0.0000002", "completion": "0.0000006"},
            }
        ]
    }
    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": _json(body)})
    (tmp_path / "config.toml").write_text(
        '[providers.deepseek]\nkind = "openai_compat"\nbase_url = "https://api.deepseek.com/v1"\n'
        'api_key_env = "DEEPSEEK_API_KEY"\n',
        "utf-8",
    )
    router = ModelRouter(
        load_settings(home=tmp_path, project_dir=tmp_path),
        keys=MemoryKeyStore({"deepseek": "sk-ds"}),
        home=tmp_path,
    )
    discovery = _discovery(router, network, tmp_path)
    assert discovery.budget_refs() == []
    assert discovery.tier_of_ref("ollama/qwen3:8b") == "local"
    assert discovery.tier_of_ref("noprovider") is None
    await discovery.list()
    refs = discovery.budget_refs()
    assert "deepseek/deepseek-chat" in refs
    assert discovery.tier_of_ref("deepseek/deepseek-chat") == "budget"
    await discovery.aclose()


async def test_budget_max_price_is_read_at_listing_time(tmp_path: Path) -> None:
    body = {
        "data": [
            {
                "id": "deepseek-chat",
                "pricing": {"prompt": "0.0000002", "completion": "0.0000006"},
            }
        ]
    }
    network = Network({**_ollama_routes(), "api.deepseek.com/v1/models": _json(body)})
    config = tmp_path / "config.toml"
    config.write_text(
        '[providers.deepseek]\nkind = "openai_compat"\nbase_url = "https://api.deepseek.com/v1"\n'
        'api_key_env = "DEEPSEEK_API_KEY"\n',
        "utf-8",
    )
    router = ModelRouter(
        load_settings(home=tmp_path, project_dir=tmp_path),
        keys=MemoryKeyStore({"deepseek": "sk-ds"}),
        home=tmp_path,
    )
    discovery = _discovery(router, network, tmp_path)
    assert _by_ref((await discovery.list()).models)["deepseek/deepseek-chat"].tier == "budget"
    config.write_text(config.read_text("utf-8") + "[routing]\nbudget_max_price = 0.1\n", "utf-8")
    later = config.stat().st_mtime + 5
    os.utime(config, (later, later))
    assert (
        _by_ref((await discovery.list(refresh=True)).models)["deepseek/deepseek-chat"].tier
        == "frontier"
    )
    await discovery.aclose()


async def test_note_loaded_returns_the_size_and_the_part_on_the_gpu(tmp_path: Path) -> None:
    body: dict[str, object] = {
        "models": [{"name": "qwen3:8b", "context_length": 8192, "size": 8000, "size_vram": 4000}]
    }
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    discovery = _discovery(router, _ps(lambda _r: httpx.Response(200, json=body)), tmp_path)
    assert await discovery.note_loaded("ollama/qwen3:8b", 8192) == Loaded(8192, 8000, 4000)
    await discovery.aclose()


async def test_learn_reads_the_size_and_maximum_of_an_installed_model_once(
    tmp_path: Path,
) -> None:
    router = ModelRouter(GolemSettings(), keys=MemoryKeyStore())
    network = Network(_ollama_routes())
    discovery = _discovery(router, network, tmp_path)
    assert discovery.ollama_facts("qwen3:8b") == (None, None)
    await discovery.learn("ollama/qwen3:8b")
    assert discovery.ollama_facts("qwen3:8b") == (40960, 5.2)
    await discovery.learn("ollama/qwen3:8b")
    assert network.calls["127.0.0.1/api/tags"] == 1
    await discovery.aclose()


class _CountingKeys(MemoryKeyStore):
    """A key store that counts the reads of a secret."""

    def __init__(self, keys: dict[str, str] | None = None) -> None:
        super().__init__(keys)
        self.gets = 0

    def get(self, provider: str) -> str | None:
        self.gets += 1
        return super().get(provider)


def _stored_key_discovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[ModelDiscovery, ModelRouter, _CountingKeys, Network]:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    live = {"data": [{"id": "claude-test", "display_name": "Claude Test"}]}
    network = Network({**_ollama_routes(), "api.anthropic.com/v1/models": _json(live)})
    keys = _CountingKeys({"anthropic": "sk-ant"})
    router = ModelRouter(GolemSettings(), keys=keys)
    discovery = _discovery(router, network, tmp_path, requested=False)
    return discovery, router, keys, network


async def test_a_start_with_a_stored_key_lists_the_catalog_and_reads_no_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    discovery, _, keys, network = _stored_key_discovery(tmp_path, monkeypatch)
    listing = await discovery.list()
    found = _by_ref(listing.models)
    assert found["anthropic/claude-test"].status == "ready"
    assert "anthropic" in listing.setup.keys
    assert keys.gets == 0
    assert not any("api.anthropic.com" in call for call in network.calls)
    await discovery.aclose()


async def test_a_refresh_or_show_all_reads_the_key_and_fetches_the_live_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    discovery, _, keys, network = _stored_key_discovery(tmp_path, monkeypatch)
    await discovery.list()
    assert keys.gets == 0
    await discovery.list(refresh=True)
    assert keys.gets > 0
    assert any("api.anthropic.com" in call for call in network.calls)
    await discovery.aclose()


async def test_a_request_to_the_provider_makes_the_next_listing_live(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    discovery, router, keys, network = _stored_key_discovery(tmp_path, monkeypatch)
    await discovery.list()
    assert keys.gets == 0
    router.requested.add("anthropic")
    await discovery.list()
    assert keys.gets > 0
    assert any("api.anthropic.com" in call for call in network.calls)
    await discovery.aclose()


async def test_an_env_key_is_live_at_start_and_reads_no_stored_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    discovery, _, keys, network = _stored_key_discovery(tmp_path, monkeypatch)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-env")
    await discovery.list()
    assert keys.gets == 0
    assert any("api.anthropic.com" in call for call in network.calls)
    await discovery.aclose()
