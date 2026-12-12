"""Which models you can use, what they cost, and which ones fit on this machine.

Sources, merged by ref:

- Installed local models, from Ollama's ``/api/tags`` (``/api/show`` fills in
  context size and capabilities when an older Ollama leaves them out).
- Local models to download, from the bundled ``catalog.toml``.
- Hosted models, from each provider's model list once it has a key:
  Anthropic and OpenAI ``/v1/models``, and ``<base_url>/models`` for an
  OpenAI-compatible provider such as DeepSeek or xAI.
- Profiles and ``default_model``, so a configured model always shows up.

Prices and context sizes come from the profile, then from the provider's own
list (Ollama), then from LiteLLM. Hosted lists are cached for a
day under ``~/.golem/cache/``. A listing waits at most ``budget`` seconds for
the network. A slower fetch keeps running, and its result is used next time.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import shutil
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, cast

import httpx

from golem.config import ModelPrice, ModelSettings
from golem.models import hardware, ollama, omlx, omlx_models, options, prices
from golem.models.catalog import (
    CATEGORIES,
    CatalogEntry,
    HostedEntry,
    categories_of,
    in_order,
    load_hosted_catalog,
    load_local_catalog,
    think_values,
)
from golem.models.errors import ModelUnreachable
from golem.models.keys import KeyStoreError
from golem.models.locality import is_engine, is_local
from golem.models.ollama import LocalServers
from golem.models.omlx_server import OmlxServer
from golem.models.omlx_server import app_on_disk_image as omlx_app_on_disk_image
from golem.models.omlx_server import app_running as omlx_app_running
from golem.models.router import (
    GOOGLE_BASE_URL,
    OLLAMA_BASE_URL,
    OMLX_BASE_URL,
    XAI_BASE_URL,
    ModelConfigError,
    ModelRouter,
    Provider,
)
from golem.models.scores import Score, Scores
from golem.models.speed import Speed, SpeedBook
from golem.models.tiers import Tier, blended, tier_of
from golem.net_tls import tls_context

log = logging.getLogger(__name__)

Source = Literal["installed", "catalog", "remote", "profile"]
Status = Literal["ready", "needs_key", "not_installed", "server_down", "pulling"]
ProviderStatus = Literal["ready", "needs_key", "server_down", "not_installed", "unlisted"]

REMOTE_MAX_AGE_SECONDS = 24 * 3600
# How long a listing waits for the key store (the Keychain may be asking the user a question).
KEYS_WAIT_SECONDS = 1.0

# A stored key that was not read: the provider has one, its live list waits for a request
# or a refresh. Never sent anywhere; it only says "there is a key".
_STORED = ""
_OLLAMA_TIMEOUT = 1.5
_REMOTE_TIMEOUT = 10.0
_ANTHROPIC_URL = "https://api.anthropic.com/v1"
_OPENAI_URL = "https://api.openai.com/v1"
_FREE = ModelPrice(input=0.0, output=0.0)
_SNAPSHOT = re.compile(r"-(\d{8}|\d{4}-\d{2}-\d{2})$")
_OPENAI_CHAT = re.compile(r"^(gpt-|o\d|chatgpt-)")
_NOT_CHAT = (
    "audio",
    "realtime",
    "transcribe",
    "tts",
    "image",
    "search",
    "embedding",
    "moderation",
    "instruct",
    "whisper",
    "dall-e",
    "rerank",
)
_SOURCE_ORDER: dict[Source, int] = {"installed": 0, "catalog": 1, "remote": 2, "profile": 3}


class KeyRejected(Exception):
    """The provider said no to the key. The message names the provider and its reason."""


class KeyUnchecked(Exception):
    """The key could not be tried: the provider did not answer, or answered with something else."""


@dataclass(frozen=True, slots=True)
class ListedModel:
    ref: str
    label: str
    provider: str
    source: Source
    status: Status
    progress: float | None = None
    profiles: tuple[str, ...] = ()
    ctx: int | None = None
    tools: bool | None = None
    price: ModelPrice | None = None
    size_gb: float | None = None
    fit: hardware.Fit | None = None
    stale: bool = False
    tags: tuple[str, ...] = ()
    categories: tuple[str, ...] = ()
    recommended: bool = False
    recommended_for: tuple[str, ...] = ()
    think_values: tuple[str, ...] = ()
    # Set where the listing is built, once the price is settled.
    tier: Tier = "frontier"
    # The typical speed of an installed local model, filled from the speed book.
    speed: Speed | None = None
    # How the model did on this Mac, filled from the scoreboard.
    score: Score | None = None
    # The picture check: "checked" when the model read the word, "failed" when it did not.
    reads_pictures: Literal["checked", "failed"] | None = None
    # In the model menu: in ``[model_menu] starred``, or by default while that key is unset.
    starred: bool = False
    # oMLX only: loaded now, and pinned in memory. None when the server does not say.
    in_memory: bool | None = None
    pinned: bool | None = None


@dataclass(frozen=True, slots=True)
class ListedProvider:
    provider: str
    status: ProviderStatus
    stale: bool = False


DefaultStatus = Literal["ready", "needs_key", "not_installed", "server_down", "pulling", "unknown"]


@dataclass(frozen=True, slots=True)
class EngineStatus:
    """One local engine: can it run here, is it installed, does it answer, who runs it."""

    id: str
    available: bool
    installed: bool
    running: bool
    version: str | None = None
    managed_by: Literal["app", "golem", "none"] = "none"
    app_on_disk_image: bool = False


@dataclass(frozen=True, slots=True)
class ModelSetup:
    """Where the user is in setting up a model, for a first-run screen.

    ``keys`` are the providers with a key. ``default_status`` is the default
    model's status, ``unknown`` when it names nothing golem lists, and None
    when no default is chosen.
    """

    ollama_installed: bool
    ollama_running: bool
    keys: tuple[str, ...]
    default_status: DefaultStatus | None
    ollama_stray: bool = False
    engines: tuple[EngineStatus, ...] = ()


@dataclass(frozen=True, slots=True)
class ModelListing:
    default: str | None
    ram_gb: float | None
    models: list[ListedModel]
    providers: list[ListedProvider]
    setup: ModelSetup
    disk_free_gb: float | None = None


def _modelfile_num_ctx(parameters: object) -> int | None:
    """The positive ``num_ctx`` in the ``parameters`` text of ``/api/show``, if there is one."""
    if not isinstance(parameters, str):
        return None
    value = options.parse_parameters(parameters).get("num_ctx")
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


@dataclass(frozen=True, slots=True)
class Loaded:
    """What ``/api/ps`` says about a loaded model: its context and its bytes in memory.

    ``size_vram`` is the part on the GPU. Each is None when Ollama did not say.
    """

    context_length: int | None = None
    size: int | None = None
    size_vram: int | None = None


def _size_vram(entry: dict[str, Any]) -> int | None:
    value = entry.get("size_vram")
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


@dataclass(frozen=True, slots=True)
class _Found:
    """One model as a provider reported it."""

    model_id: str
    label: str | None = None
    ctx: int | None = None
    tools: bool | None = None
    price: ModelPrice | None = None
    size_gb: float | None = None
    # What Ollama's /api/show says the model can do: completion, tools, vision, thinking.
    capabilities: tuple[str, ...] | None = None
    # The num_ctx line of the model's Modelfile, from /api/show parameters.
    modelfile_num_ctx: int | None = None
    # oMLX only: whether the model is loaded, and whether it is pinned in memory.
    in_memory: bool | None = None
    pinned: bool | None = None
    # oMLX only: whether the model's engine takes pictures. None when oMLX and the folder
    # do not say; that counts as "cannot see".
    vision: bool | None = None


@dataclass(frozen=True, slots=True)
class _Shown:
    """What ``/api/show`` added for one installed model."""

    ctx: int | None
    capabilities: tuple[str, ...] | None
    num_ctx: int | None = None


@dataclass(slots=True)
class _Remote:
    fetched_at: float
    models: list[_Found]


@dataclass(slots=True)
class _ProviderResult:
    found: list[_Found] = field(default_factory=lambda: [])
    up: bool = True
    stale: bool = False
    # A local server whose program is not on this machine.
    missing: bool = False
    # ...and that still answers, from an install that was removed.
    stray: bool = False


def _for_this_mac(entries: list[CatalogEntry]) -> list[CatalogEntry]:
    """The bundled picks that apply here: MLX picks only where oMLX runs, and first there."""
    if omlx.available():
        return sorted(entries, key=lambda entry: not entry.ref.startswith("omlx/"))
    return [entry for entry in entries if not entry.ref.startswith("omlx/")]


class ModelDiscovery:
    """Builds :class:`ModelListing` for ``model.list``.

    ``transport`` replaces the network in tests. ``ram_gb`` defaults to this
    machine's memory.
    """

    def __init__(
        self,
        router: ModelRouter,
        cache_dir: Path | None,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        ram_gb: float | None = None,
        detect_ram: bool = True,
        budget: float = 2.0,
        clock: Callable[[], float] = time.time,
        catalog: list[CatalogEntry] | None = None,
        hosted: list[HostedEntry] | None = None,
        price_book: prices.PriceBook | None = None,
        fetch_prices: bool = True,
        pulling: Callable[[], dict[str, float | None]] | None = None,
        ollama_installed: Callable[[], bool] | None = None,
        omlx_installed: Callable[[], bool] | None = None,
        speeds: SpeedBook | None = None,
        keys_wait: float = KEYS_WAIT_SECONDS,
    ) -> None:
        self._keys_wait = keys_wait
        # The key read in flight, if one is still waiting on the Keychain.
        self._keys_read: asyncio.Task[dict[str, str | None]] | None = None
        # The providers whose stored key that read was asked to read.
        self._keys_live: frozenset[str] = frozenset()
        # Set by the server too, so a discovery made elsewhere shares its book.
        self.speeds = speeds
        # Set by the server once the database is open.
        self.scores: Scores | None = None
        self._fetch_prices_enabled = fetch_prices
        self._ollama_installed = ollama_installed or ollama.installed
        self._omlx_installed = omlx_installed or omlx.installed
        # Where oMLX keeps its models, for the size of a model its list gives none for.
        self.omlx_home: Path | None = None
        self.pulling: Callable[[], dict[str, float | None]] = pulling or dict
        # Starts a local Ollama that does not answer before listing its models.
        self.local: LocalServers | None = None
        self._router = router
        self._cache_dir = cache_dir
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        self._ram_gb = ram_gb if ram_gb is not None or not detect_ram else hardware.total_ram_gb()
        self._budget = budget
        self._clock = clock
        self._catalog = _for_this_mac(load_local_catalog()) if catalog is None else catalog
        self._hosted = load_hosted_catalog() if hosted is None else hosted
        self._prices = prices.PriceBook.load(cache_dir) if price_book is None else price_book
        self._remote: dict[str, _Remote] = {}
        # The refs the menu shows while ``[model_menu] starred`` is unset, as of the last listing.
        self._default_starred: tuple[str, ...] = ()
        self._fetching: dict[str, asyncio.Task[_Remote]] = {}
        self._price_task: asyncio.Task[None] | None = None
        self._shown: dict[str, _Shown] = {}
        self._ctx: dict[str, int] = {}
        self._modelfile_ctx: dict[str, int] = {}
        self._default_ctx: dict[str, int] = {}
        self._last: tuple[ListedModel, ...] = ()
        # An installed Ollama model's (maximum context, size in GB), by model id.
        self._facts: dict[str, tuple[int | None, float | None]] = {}

    def tier_of_ref(self, ref: str) -> Tier | None:
        """The tier of ``ref`` from what is cached. No I/O. None when the ref has no provider."""
        provider, _, model_id = ref.partition("/")
        if model_id == "":
            return None
        configured = self._router.provider(provider)
        if provider == "ollama" or (configured is not None and is_local(configured)):
            return "local"
        overrides: dict[str, Tier | None] = {entry.ref: entry.tier for entry in self._hosted}
        override = overrides.get(ref)
        return tier_of(
            provider,
            self.price_of(ref),
            override=override,
            budget_max_price=self._router.budget_max_price(),
        )

    def budget_refs(self) -> list[str]:
        """Ready budget models that do not refuse tools, cheapest first, as last listed. No I/O.

        Empty before the first listing.
        """
        found: list[tuple[float, str]] = []
        for model in self._last:
            if model.tier != "budget" or model.status != "ready" or model.tools is False:
                continue
            cost = None if model.price is None else blended(model.price)
            if cost is not None:
                found.append((cost, model.ref))
        return [ref for _, ref in sorted(found)]

    def default_ctx(self, ref: str) -> int | None:
        """The window Ollama gave ``ref`` the last time golem sent no ``num_ctx``. No I/O.

        Kept in memory only, so it is unknown after a restart until the next call.
        """
        return self._default_ctx.get(ref)

    def ollama_facts(self, model_id: str) -> tuple[int | None, float | None]:
        """An installed Ollama model's ``(maximum context, size in GB)`` as last listed. No I/O."""
        return self._facts.get(model_id, (None, None))

    async def learn(self, ref: str) -> None:
        """List the Ollama behind ``ref`` once if its model's facts are unknown. Never raises."""
        try:
            server = self._router.ollama_server(ref)
            provider = self._router.provider(ref.partition("/")[0])
            if server is None or provider is None:
                return
            if ref.partition("/")[2] in self._facts:
                return
            result = await self._ollama(server[0], provider)
            self._note_facts(result.found)
        except Exception:
            log.debug("learning %s failed", ref, exc_info=True)

    def _note_facts(self, found: list[_Found]) -> None:
        for model in found:
            self._facts[model.model_id] = (model.ctx, model.size_gb)

    async def note_loaded(self, ref: str, sent_num_ctx: int | None) -> Loaded:
        """Read ``ref``'s loaded model from ``/api/ps`` and return it. Never raises.

        ``sent_num_ctx`` is the ``num_ctx`` golem sent with the call. Only a call that sent
        none says what Ollama's own default is, so only then is the value kept. Returns
        an empty :class:`Loaded` when Ollama does not answer or has nothing loaded, and
        changes nothing. It does not start the server.
        """
        try:
            server = self._router.ollama_server(ref)
            if server is None:
                return Loaded()
            base = server[1].rstrip("/").removesuffix("/v1")
            name = ref.removeprefix("ollama/")
            response = await self._http().get(f"{base}/api/ps", timeout=_OLLAMA_TIMEOUT)
            response.raise_for_status()
            for item in _list(_dict(response.json()).get("models")):
                entry = _dict(item)
                if name in (entry.get("name"), entry.get("model")):
                    ctx = _positive_int(entry.get("context_length"))
                    if ctx is not None and sent_num_ctx is None:
                        self._default_ctx[ref] = ctx
                    return Loaded(ctx, _positive_int(entry.get("size")), _size_vram(entry))
        except (httpx.HTTPError, ValueError) as exc:
            log.debug("ollama /api/ps for %s failed: %s", ref, exc)
        return Loaded()

    def price_of(self, ref: str) -> ModelPrice | None:
        """The price of ``ref``, in the order of the listing. No network call.

        A profile's own price first, then a local model (free), then what the
        provider's list gave the last time it was fetched, then the price book.
        """
        for _, profile in sorted(self._router.profiles().items()):
            if profile.model == ref and profile.price is not None:
                return profile.price
        provider, _, model_id = ref.partition("/")
        configured = self._router.provider(provider)
        if provider == "ollama" or (configured is not None and is_local(configured)):
            return _FREE
        if model_id == "":
            return None
        remote = self._remote.get(provider)
        if remote is not None:
            for found in remote.models:
                if found.model_id == model_id and found.price is not None:
                    return found.price
        info = self._prices.lookup(provider, model_id)
        return None if info is None else info.price

    def default_starred(self) -> tuple[str, ...]:
        """The refs the model menu shows while ``[model_menu] starred`` is unset, as last listed."""
        return self._default_starred

    def cached(self) -> Sequence[ListedModel]:
        """The models of the last listing. No network call. Empty before the first listing."""
        return self._last

    def known_ctx(self, ref: str) -> int | None:
        """The tokens ``ref`` can take in, as last listed or from the price book. No I/O."""
        listed = self._ctx.get(ref)
        if listed is not None:
            return listed
        provider, _, model_id = ref.partition("/")
        configured = self._router.provider(provider)
        if model_id == "" or (configured is not None and configured.kind == "ollama"):
            return None
        info = self._prices.lookup(provider, model_id)
        return None if info is None else info.ctx

    def modelfile_num_ctx(self, ref: str) -> int | None:
        """The ``num_ctx`` an installed model's Modelfile sets, as last listed. No I/O."""
        return self._modelfile_ctx.get(ref)

    @property
    def ram_gb(self) -> float | None:
        return self._ram_gb

    async def aclose(self) -> None:
        tasks: list[asyncio.Task[Any]] = [*self._fetching.values()]
        if self._price_task is not None:
            tasks.append(self._price_task)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def list(self, *, refresh: bool = False, show_all: bool = False) -> ModelListing:
        """Every model golem offers right now. Never waits on the network past ``budget``.

        A hosted model is offered when the provider's live list and the catalog both have it.
        ``show_all`` adds the live chat models LiteLLM says call tools. A model past its
        retirement date is never offered.
        """
        router = self._router
        providers = router.providers()
        profiles = router.profiles()
        default = router.default
        # A stored key is read only for a provider that is asked for: a refresh, the live
        # "show all" list, or a provider that a request already read the key of.
        live = frozenset(providers) if refresh or show_all else frozenset(router.requested)
        keys, unknown = await self._read_keys(router, providers, live)
        self._refresh_prices(refresh)
        referenced = _referenced_providers(router, profiles, default)
        probes: dict[str, asyncio.Task[_ProviderResult]] = {}
        states: dict[str, ListedProvider] = {}
        for name, provider in sorted(providers.items()):
            if name in unknown:
                # The key store has not answered: not "no key", just not known yet.
                states[name] = ListedProvider(name, "unlisted")
            elif provider.kind == "ollama":
                if name == "ollama" or name in referenced:
                    probes[name] = asyncio.create_task(self._ollama(name, provider))
                else:
                    states[name] = ListedProvider(name, "unlisted")
            elif provider.kind == "omlx":
                if name in referenced or await asyncio.to_thread(self._omlx_installed):
                    probes[name] = asyncio.create_task(self._omlx(name, provider, keys.get(name)))
                else:
                    states[name] = ListedProvider(name, "unlisted")
            elif keys.get(name) == _STORED:
                probes[name] = asyncio.create_task(self._stored_models(name))
            elif keys.get(name) is not None or (
                provider.api_key_env is None and name in referenced
            ):
                probes[name] = asyncio.create_task(
                    self._remote_models(name, provider, keys.get(name), refresh)
                )
            elif provider.api_key_env is not None:
                states[name] = ListedProvider(name, "needs_key")
            else:
                states[name] = ListedProvider(name, "unlisted")
        results: dict[str, _ProviderResult] = {}
        for name, task in probes.items():
            result = await task
            results[name] = result
            status: ProviderStatus = (
                "ready" if result.up else "not_installed" if result.missing else "server_down"
            )
            states[name] = ListedProvider(name, status, stale=result.stale)
        models = _with_pulls(
            self._merge(providers, profiles, default, keys, results, states, show_all, unknown),
            self.pulling(),
        )
        models = await self._with_scores(self._with_speeds(models))
        self._last = tuple(models)
        self._ctx = {m.ref: m.ctx for m in models if m.ctx is not None}
        for result in results.values():
            self._note_facts(result.found)
        self._modelfile_ctx = {
            f"{name}/{found.model_id}": found.modelfile_num_ctx
            for name, result in results.items()
            for found in result.found
            if found.modelfile_num_ctx is not None
        }
        ollama_state = states.get("ollama")
        running = ollama_state is not None and ollama_state.status == "ready"
        ollama_installed = running or await asyncio.to_thread(self._ollama_installed)
        setup = ModelSetup(
            ollama_installed=ollama_installed,
            ollama_running=running,
            engines=(
                EngineStatus("ollama", True, ollama_installed, running),
                await self._omlx_status(providers),
            ),
            keys=tuple(sorted(name for name, key in keys.items() if key is not None)),
            default_status=_default_status(models, default),
            ollama_stray=any(result.stray for result in results.values()),
        )
        return ModelListing(
            default=default,
            ram_gb=None if self._ram_gb is None else round(self._ram_gb, 1),
            models=models,
            providers=[states[name] for name in sorted(states)],
            setup=setup,
            disk_free_gb=await asyncio.to_thread(_free_disk_gb),
        )

    async def _read_keys(
        self, router: ModelRouter, providers: dict[str, Provider], live: frozenset[str]
    ) -> tuple[dict[str, str | None], frozenset[str]]:
        """Every provider's key, and the providers whose key is not known yet.

        The read goes to the key store, which may wait on a Keychain question. It runs in
        the background and is waited for ``keys_wait`` seconds; past that the hosted providers
        are unknown (and the read goes on, so the next listing finds it cached).
        """
        read = self._keys_read
        if read is None or read.done() or self._keys_live != live:
            read = asyncio.ensure_future(asyncio.to_thread(_keys, router, providers, live))
            read.add_done_callback(_quiet)
            self._keys_read = read
            self._keys_live = live
        await asyncio.wait({read}, timeout=self._keys_wait)
        if read.done():
            self._keys_read = None
            try:
                return read.result(), frozenset()
            except KeyStoreError as exc:
                log.warning("model list without stored keys: %s", exc)
                return dict.fromkeys(providers), frozenset()
        log.warning("model list without stored keys: the key store is slow to answer")
        keys: dict[str, str | None] = {}
        unknown: set[str] = set()
        for name, provider in providers.items():
            env = "" if provider.api_key_env is None else os.environ.get(provider.api_key_env, "")
            keys[name] = env.strip() or None
            if not is_engine(provider) and provider.api_key_env is not None and keys[name] is None:
                unknown.add(name)
        return keys, frozenset(unknown)

    def _merge(
        self,
        providers: dict[str, Provider],
        profiles: dict[str, ModelSettings],
        default: str | None,
        keys: dict[str, str | None],
        results: dict[str, _ProviderResult],
        states: dict[str, ListedProvider],
        show_all: bool = False,
        unknown: frozenset[str] = frozenset(),
    ) -> list[ListedModel]:
        by_ref: dict[str, ListedModel] = {}
        omlx_vision: dict[str, bool] = {}
        curated_refs = {entry.ref for entry in self._hosted}
        labels = {entry.ref: entry.label for entry in [*self._catalog, *self._hosted]}
        for name, result in results.items():
            kind = providers[name].kind
            offered = (
                result.found
                if kind in ("ollama", "omlx")
                else self._offered(name, result.found, show_all=show_all)
            )
            for found in offered:
                ref = f"{name}/{found.model_id}"
                by_ref[ref] = self._listed(
                    ref,
                    name,
                    found,
                    source="installed" if kind in ("ollama", "omlx") else "remote",
                    label=labels.get(ref) or found.label or found.model_id,
                    stale=result.stale,
                    status="ready" if result.up else "server_down",
                )
                if kind == "omlx":
                    # An oMLX text-only engine drops a picture silently, so only a model
                    # oMLX or its folder says can see counts as seeing.
                    omlx_vision[ref] = found.vision is True
        recommended = self._recommended()
        picks = self._picks()
        for entry in self._catalog:
            if entry.ref in by_ref:
                by_ref[entry.ref] = replace(
                    by_ref[entry.ref],
                    tags=entry.tags,
                    categories=_with_vision(
                        in_order(entry.categories) or by_ref[entry.ref].categories,
                        omlx_vision.get(entry.ref),
                    ),
                    recommended=entry.ref == recommended,
                    recommended_for=picks.get(entry.ref, ()),
                )
                continue
            name, _, model_id = entry.ref.partition("/")
            if name not in providers:
                continue
            # With no Ollama on this machine, a catalog model is one install away, not down.
            result = results.get(name)
            ready = result is not None and (result.up or result.missing)
            by_ref[entry.ref] = self._listed(
                entry.ref,
                name,
                _Found(model_id=model_id, size_gb=entry.size_gb, tools=True),
                source="catalog",
                label=entry.label,
                status="not_installed" if ready else "server_down",
            )
            by_ref[entry.ref] = replace(
                by_ref[entry.ref],
                tags=entry.tags,
                categories=in_order(entry.categories) or by_ref[entry.ref].categories,
                recommended=entry.ref == recommended,
                recommended_for=picks.get(entry.ref, ()),
            )
        # The catalog's own categories win over what the facts suggest.
        for hosted in self._hosted:
            if hosted.ref in by_ref:
                by_ref[hosted.ref] = replace(
                    by_ref[hosted.ref], categories=in_order(hosted.categories)
                )
        aliases: dict[str, list[str]] = {}
        ctx_overrides: dict[str, int] = {}
        price_overrides: dict[str, ModelPrice] = {}
        for alias, profile in sorted(profiles.items()):
            aliases.setdefault(profile.model, []).append(alias)
            if profile.ctx is not None:
                ctx_overrides.setdefault(profile.model, profile.ctx)
            if profile.price is not None:
                price_overrides.setdefault(profile.model, profile.price)
        named = set(aliases)
        if default is not None and default not in profiles and "/" in default:
            named.add(default)
        for ref in sorted(named):
            name, _, model_id = ref.partition("/")
            if name in unknown:
                # Its key is not read yet: no row says "needs a key" about it.
                continue
            if ref not in by_ref and name in providers:
                status = _unlisted_status(providers[name], keys.get(name), states.get(name))
                by_ref[ref] = self._listed(
                    ref, name, _Found(model_id=model_id), source="profile", status=status
                )
            if ref in by_ref:
                listed = replace(by_ref[ref], profiles=tuple(aliases.get(ref, ())))
                ctx = ctx_overrides.get(ref)
                if ctx is not None:
                    listed = replace(listed, ctx=ctx, fit=self._fit(listed.size_gb, ctx))
                price = price_overrides.get(ref)
                if price is not None:
                    listed = replace(listed, price=price)
                by_ref[ref] = listed
        self._default_starred = tuple(
            ref
            for ref, listed in by_ref.items()
            if listed.source == "installed" or (listed.source == "remote" and ref in curated_refs)
        )
        configured_stars = self._router.menu_settings().starred
        starred = set(self._default_starred if configured_stars is None else configured_stars)
        for ref in sorted(starred - by_ref.keys()):
            name, _, model_id = ref.partition("/")
            if model_id == "" or name in unknown:
                continue
            # No provider lists it, so it is never ready: the star stays and the row says so.
            provider = providers.get(name)
            star_status: Status = "server_down"
            if provider is not None:
                found_status = _unlisted_status(provider, keys.get(name), states.get(name))
                star_status = star_status if found_status == "ready" else found_status
            by_ref[ref] = self._listed(
                ref, name, _Found(model_id=model_id), source="profile", status=star_status
            )
        # A custom OpenAI-compatible provider on 127.0.0.1 or localhost is not ollama. It
        # gets no special case: its price decides, and an unknown price is frontier.
        overrides: dict[str, Tier | None] = {entry.ref: entry.tier for entry in self._hosted}
        budget_max_price = self._router.budget_max_price()
        for ref, listed in by_ref.items():
            configured = providers.get(listed.provider)
            local_kind = configured is not None and configured.kind == "omlx"
            by_ref[ref] = replace(
                listed,
                tier=tier_of(
                    listed.provider,
                    listed.price,
                    override="local" if local_kind else overrides.get(ref),
                    budget_max_price=budget_max_price,
                ),
                starred=ref in starred,
            )
        return sorted(by_ref.values(), key=_order)

    def _with_speeds(self, models: list[ListedModel]) -> list[ListedModel]:
        """Each installed local model with its typical speed, when the book has one."""
        speeds = self.speeds
        if speeds is None:
            return models
        return [
            replace(model, speed=speeds.speed(model.ref))
            if model.tier == "local" and model.source == "installed"
            else model
            for model in models
        ]

    async def _with_scores(self, models: list[ListedModel]) -> list[ListedModel]:
        """Each model with its score, when golem has used it on this Mac."""
        if self.scores is None:
            return models
        scored = await self.scores.all()
        pictures = await self.scores.pictures()
        return [
            replace(
                model,
                score=scored.get(model.ref),
                reads_pictures=None
                if model.ref not in pictures
                else "checked"
                if pictures[model.ref]
                else "failed",
            )
            for model in models
        ]

    def _offered(self, name: str, live: list[_Found], *, show_all: bool) -> list[_Found]:
        """The live models of a hosted provider that golem puts in the picker."""
        today = datetime.fromtimestamp(self._clock(), UTC).date()
        curated = {entry.ref for entry in self._hosted}
        offered: dict[str, _Found] = {}
        for found in live:
            info = self._prices.lookup(name, found.model_id)
            if info is not None and info.retired(today):
                continue
            # A dated snapshot of a catalog model stands for the catalog's ref.
            base = _SNAPSHOT.sub("", found.model_id)
            catalogued = f"{name}/{found.model_id}" in curated
            if not catalogued and f"{name}/{base}" in curated:
                base_info = self._prices.lookup(name, base)
                if base_info is not None and base_info.retired(today):
                    continue
                if base not in offered:
                    offered[base] = replace(found, model_id=base, label=None)
                continue
            if catalogued or (
                show_all and info is not None and info.mode == "chat" and info.tools is True
            ):
                offered[found.model_id] = found
        return list(offered.values())

    def _listed(
        self,
        ref: str,
        provider: str,
        found: _Found,
        *,
        source: Source,
        label: str | None = None,
        status: Status = "ready",
        stale: bool = False,
    ) -> ListedModel:
        local = source in ("installed", "catalog") or ref.startswith("ollama/")
        info = None if local else self._prices.lookup(provider, found.model_id)
        price = _FREE if local else found.price or (info.price if info else None)
        ctx = found.ctx or (info.ctx if info else None)
        tools = found.tools if found.tools is not None else (info.tools if info else None)
        if found.capabilities is not None:
            vision = "vision" in found.capabilities
            reasoning = "thinking" in found.capabilities
        else:
            vision = found.vision if found.vision is not None else (info.vision if info else None)
            reasoning = info.reasoning if info else None
        return ListedModel(
            ref=ref,
            label=label or found.label or found.model_id,
            provider=provider,
            source=source,
            status=status,
            ctx=ctx,
            tools=tools,
            price=price,
            size_gb=found.size_gb,
            in_memory=found.in_memory,
            pinned=found.pinned,
            # A model's maximum context is not what Ollama allocates. A profile's ctx is.
            fit=self._fit(found.size_gb, None),
            stale=stale,
            categories=categories_of(vision=vision, reasoning=reasoning, ctx=ctx),
            think_values=tuple(think_values(found.model_id, found.capabilities)) if local else (),
        )

    def _recommended(self) -> str | None:
        """The largest starter this Mac has the memory for; the smallest when memory is unknown."""
        starters = [entry for entry in self._catalog if "starter" in entry.tags]
        if self._ram_gb is None:
            return starters[0].ref if starters else None
        ram = self._ram_gb
        fitting = [
            entry for entry in starters if entry.min_ram_gb is not None and entry.min_ram_gb <= ram
        ]
        return max(fitting, key=lambda entry: entry.min_ram_gb or 0).ref if fitting else None

    def _picks(self) -> dict[str, tuple[str, ...]]:
        """The categories each catalog model is this Mac's pick for.

        A category's pick is its biggest model, by memory need, that this Mac can run well.
        A category with no such model has no pick. With memory unknown, the smallest model of
        the category is the pick, as for ``_recommended``.
        """
        picks: dict[str, list[str]] = {}
        for category in CATEGORIES:
            of_category = [entry for entry in self._catalog if category in entry.categories]
            if self._ram_gb is None:
                fitting = of_category[:1]
            else:
                ram = self._ram_gb
                fitting = [
                    entry
                    for entry in of_category
                    if entry.min_ram_gb is not None and entry.min_ram_gb <= ram
                ]
                # On a tie the MLX pick wins: it runs faster than the same model in Ollama.
                fitting = sorted(
                    fitting,
                    key=lambda entry: (
                        entry.min_ram_gb or 0,
                        entry.size_gb,
                        entry.ref.startswith("omlx/"),
                    ),
                )
                fitting = fitting[-1:]
            for entry in fitting:
                picks.setdefault(entry.ref, []).append(category)
        return {ref: tuple(names) for ref, names in picks.items()}

    def _fit(self, size_gb: float | None, ctx: int | None) -> hardware.Fit | None:
        if size_gb is None or self._ram_gb is None:
            return None
        return hardware.fit(size_gb, self._ram_gb, ctx)

    async def ollama_parameters(self, ref: str) -> dict[str, float | str]:
        """The options the model sets itself, from ``/api/show``. Empty when it cannot say."""
        server = self._router.ollama_server(ref)
        if server is None:
            return {}
        base = server[1].rstrip("/").removesuffix("/v1")
        name = ref.removeprefix("ollama/")
        return await options.model_parameters(self._http(), base, name)

    async def ollama_think_values(self, ref: str) -> list[str]:
        """What ``think`` takes for the installed model ``ref``, a profile or a ref.

        Empty when it cannot think or does not run on Ollama.
        """
        server = self._router.ollama_server(ref)
        if server is None:
            return []
        base = server[1].rstrip("/").removesuffix("/v1")
        name = self._router.resolve(ref).model_id
        try:
            response = await self._http().post(
                f"{base}/api/show", json={"model": name}, timeout=_OLLAMA_TIMEOUT
            )
            response.raise_for_status()
            capabilities = _names(_dict(response.json()).get("capabilities"))
        except (httpx.HTTPError, ValueError):
            return []
        if capabilities is None:
            return []
        values = think_values(name, capabilities)
        self._router.note_think_values(name, values)
        return values

    async def ollama_size_gb(self, ref: str) -> float | None:
        """The installed model's size in GB from ``/api/tags``, or None when it cannot say."""
        server = self._router.ollama_server(ref)
        if server is None:
            return None
        base = server[1].rstrip("/").removesuffix("/v1")
        name = ref.removeprefix("ollama/")
        try:
            response = await self._http().get(f"{base}/api/tags", timeout=_OLLAMA_TIMEOUT)
            response.raise_for_status()
            items = _list(_dict(response.json()).get("models"))
        except (httpx.HTTPError, ValueError):
            return None
        for item in items:
            listed = item.get("name") or item.get("model")
            if listed == name or listed == f"{name}:latest":
                size = item.get("size")
                return round(size / 1e9, 1) if isinstance(size, int) else None
        return None

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                transport=self._transport, follow_redirects=True, verify=tls_context()
            )
        return self._client

    async def _omlx_status(self, providers: dict[str, Provider]) -> EngineStatus:
        """The oMLX line of the setup: it answers on its port, or is installed, or neither."""
        provider = providers.get("omlx")
        if provider is None or provider.kind != "omlx":
            return EngineStatus("omlx", omlx.available(), False, False)
        base = provider.base_url or OMLX_BASE_URL
        running = await omlx_models.health(self._http(), base) is not None
        installed = running or await asyncio.to_thread(omlx.installed)
        server = self._omlx_server(base)
        owner = None if server is None else server.owner
        if running and server is not None:
            await server.probe()
            owner = server.owner
        managed: Literal["app", "golem", "none"] = "none"
        if running and owner == "golem":
            managed = "golem"
        elif running and owner != "golem" and await asyncio.to_thread(omlx_app_running):
            managed = "app"
        version = None if server is None else await server.version()
        on_image = managed == "app" and await asyncio.to_thread(omlx_app_on_disk_image)
        return EngineStatus(
            "omlx", omlx.available(), installed, running, version, managed, on_image
        )

    def _omlx_server(self, base: str) -> OmlxServer | None:
        """The server golem manages at ``base``, or None when nothing manages it here."""
        if self.local is None or self.local.omlx is None:
            return None
        return self.local.omlx.get("omlx", base)

    async def _omlx(self, name: str, provider: Provider, key: str | None) -> _ProviderResult:
        """The models oMLX lists, filled in from its models folder.

        With oMLX not answering, the folders last seen are listed, as ``server_down``. This
        never starts the server: that is a chat's request, not a listing's.
        """
        base = provider.base_url or OMLX_BASE_URL
        up = await omlx_models.health(self._http(), base) is not None
        live = await omlx_models.fetch_live(self._http(), base, key) if up else None
        if live is None:
            # Stopped, or running but refusing our key: the folders say what it has.
            dirs = omlx.model_dirs(self.omlx_home)
            live = await asyncio.to_thread(omlx_models.scan_folders, dirs)
        found = [_omlx_found(m) for m in live]
        if up:
            return _ProviderResult(found=found)
        installed = await asyncio.to_thread(self._omlx_installed)
        return _ProviderResult(found=found, up=False, missing=not installed)

    async def _ollama(self, name: str, provider: Provider) -> _ProviderResult:
        base = (provider.base_url or OLLAMA_BASE_URL).rstrip("/").removesuffix("/v1")
        server = None if self.local is None else self.local.get(name, base)
        if server is not None:
            try:
                await server.ensure_running()
            except ModelUnreachable as exc:
                log.info("ollama at %s did not start: %s", base, exc)
                return _ProviderResult(up=False)
        client = self._http()
        try:
            response = await client.get(f"{base}/api/tags", timeout=_OLLAMA_TIMEOUT)
            response.raise_for_status()
            items = _list(_dict(response.json()).get("models"))
        except (httpx.HTTPError, ValueError) as exc:
            log.debug("ollama at %s is not answering: %s", base, exc)
            missing = ollama.is_local(base) and not self._ollama_installed()
            return _ProviderResult(up=False, missing=missing)
        installed = server.installed if server is not None else self._ollama_installed
        if ollama.is_local(base) and not await asyncio.to_thread(installed):
            # It lists models it cannot load: there is nothing to run them with.
            log.info("ollama at %s answers, but no ollama binary is installed", base)
            return _ProviderResult(up=False, missing=True, stray=True)
        found = await asyncio.gather(*(self._ollama_model(client, base, item) for item in items))
        return _ProviderResult(found=[model for model in found if model is not None])

    async def _ollama_model(
        self, client: httpx.AsyncClient, base: str, item: dict[str, Any]
    ) -> _Found | None:
        name = item.get("name") or item.get("model")
        if not isinstance(name, str) or name == "":
            return None
        details = _dict(item.get("details"))
        ctx = _positive_int(details.get("context_length"))
        capabilities = _names(item.get("capabilities"))
        tools = "tools" in capabilities if capabilities is not None else None
        shown = await self._ollama_show(client, base, name, item.get("digest"), ctx, capabilities)
        ctx, capabilities = shown.ctx, shown.capabilities
        if tools is None and capabilities is not None:
            tools = "tools" in capabilities
        size = item.get("size")
        if capabilities is not None:
            self._router.note_think_values(name, think_values(name, capabilities))
        return _Found(
            model_id=name,
            ctx=ctx,
            tools=tools,
            size_gb=round(size / 1e9, 1) if isinstance(size, int) else None,
            capabilities=capabilities,
            modelfile_num_ctx=shown.num_ctx,
        )

    async def _ollama_show(
        self,
        client: httpx.AsyncClient,
        base: str,
        name: str,
        digest: object,
        ctx: int | None,
        capabilities: tuple[str, ...] | None,
    ) -> _Shown:
        key = digest if isinstance(digest, str) else name
        if key in self._shown:
            return self._shown[key]
        try:
            response = await client.post(
                f"{base}/api/show", json={"model": name}, timeout=_OLLAMA_TIMEOUT
            )
            response.raise_for_status()
            shown = _dict(response.json())
        except (httpx.HTTPError, ValueError):
            return _Shown(ctx, capabilities, None)
        info = _dict(shown.get("model_info"))
        for field_name, value in info.items():
            if ctx is None and field_name.endswith(".context_length"):
                ctx = _positive_int(value)
        if capabilities is None:
            capabilities = _names(shown.get("capabilities"))
        self._shown[key] = _Shown(ctx, capabilities, _modelfile_num_ctx(shown.get("parameters")))
        return self._shown[key]

    async def _remote_models(
        self, name: str, provider: Provider, key: str | None, refresh: bool
    ) -> _ProviderResult:
        cached = self._remote.get(name) or self._read_cache(name)
        now = self._clock()
        if cached is not None and not refresh and now - cached.fetched_at < REMOTE_MAX_AGE_SECONDS:
            return _ProviderResult(found=cached.models)
        task = self._fetching.get(name)
        if task is None:
            task = asyncio.create_task(self._fetch_remote(name, provider, key))
            self._fetching[name] = task
            task.add_done_callback(lambda done: self._fetched(name, done))
        try:
            fresh = await asyncio.wait_for(asyncio.shield(task), timeout=self._budget)
        except TimeoutError:
            if cached is None:
                return _ProviderResult(up=True, stale=True)
            return _ProviderResult(found=cached.models, stale=True)
        except (httpx.HTTPError, ValueError) as exc:
            log.info("model list from %s failed: %s", name, exc)
            if cached is None:
                return _ProviderResult(up=False)
            return _ProviderResult(found=cached.models, stale=True)
        return _ProviderResult(found=fresh.models)

    async def _stored_models(self, name: str) -> _ProviderResult:
        """A provider with a stored key, listed without reading it.

        What was fetched before (in memory or on disk), else the catalog's own models. The
        live list, and so the key read, waits for a request, a refresh or "show all".
        """
        cached = self._remote.get(name) or self._read_cache(name)
        if cached is not None:
            return _ProviderResult(found=cached.models)
        return _ProviderResult(
            found=[
                _Found(model_id=entry.ref.partition("/")[2], tools=True)
                for entry in self._hosted
                if entry.provider == name
            ]
        )

    async def check_key(self, name: str, key: str) -> int:
        """How many models ``key`` opens at provider ``name``, by listing them with it.

        Raises :class:`KeyRejected` when the provider refuses the key, and
        :class:`KeyUnchecked` when it can't be asked. A good key's list is
        kept, so the next ``model.list`` shows its models at once.
        """
        provider = self._router.provider(name)
        if provider is None or is_engine(provider):
            raise KeyUnchecked(f"{name} takes no key")
        try:
            remote = await self._fetch_remote(name, provider, key)
        except httpx.HTTPStatusError as exc:
            reason = _http_reason(exc.response)
            if exc.response.status_code in (401, 403) or _bad_key_as_400(provider, exc.response):
                raise KeyRejected(f"{name} rejected the key ({reason})") from exc
            raise KeyUnchecked(f"{name} answered {reason}") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise KeyUnchecked(f"could not reach {name}: {exc or type(exc).__name__}") from exc
        self._remote[name] = remote
        return len(remote.models)

    def _fetched(self, name: str, task: asyncio.Task[_Remote]) -> None:
        if self._fetching.get(name) is task:
            del self._fetching[name]
        if task.cancelled() or task.exception() is not None:
            return
        self._remote[name] = task.result()

    async def _fetch_remote(self, name: str, provider: Provider, key: str | None) -> _Remote:
        client = self._http()
        if provider.kind == "anthropic":
            found = await _anthropic_models(client, provider, key)
        elif provider.kind == "openai":
            found = await _openai_models(client, provider, key, self._prices)
        elif provider.kind == "google":
            found = await _google_models(client, provider, key)
        elif provider.kind == "xai":
            found = await _xai_models(client, provider, key)
        else:
            found = await _compatible_models(client, provider, key)
        remote = _Remote(fetched_at=self._clock(), models=found)
        self._write_cache(name, remote)
        log.info("listed models provider=%s count=%d", name, len(found))
        return remote

    def _refresh_prices(self, refresh: bool) -> None:
        if self._cache_dir is None or not self._fetch_prices_enabled:
            return
        if not refresh and self._prices.is_fresh(self._clock()):
            return
        if self._price_task is not None and not self._price_task.done():
            return
        self._price_task = asyncio.create_task(self._fetch_prices())

    async def _fetch_prices(self) -> None:
        assert self._cache_dir is not None
        try:
            self._prices = await prices.fetch(self._http(), self._cache_dir, self._clock())
        except (httpx.HTTPError, ValueError, OSError) as exc:
            log.info("LiteLLM prices not refreshed: %s", exc)

    def _cache_file(self, name: str) -> Path | None:
        if self._cache_dir is None:
            return None
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", name)
        return self._cache_dir / f"models-{safe}.json"

    def _read_cache(self, name: str) -> _Remote | None:
        path = self._cache_file(name)
        if path is None:
            return None
        try:
            raw = json.loads(path.read_text("utf-8"))
            models = [_found_from_json(item) for item in raw["models"]]
            remote = _Remote(fetched_at=float(raw["fetched_at"]), models=models)
        except (OSError, ValueError, KeyError, TypeError):
            return None
        self._remote[name] = remote
        return remote

    def _write_cache(self, name: str, remote: _Remote) -> None:
        path = self._cache_file(name)
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "fetched_at": remote.fetched_at,
                "models": [_found_to_json(found) for found in remote.models],
            }
            temp = path.with_suffix(".tmp")
            temp.write_text(json.dumps(payload), "utf-8")
            temp.replace(path)
        except OSError as exc:
            log.warning("could not cache the %s model list: %s", name, exc)


async def _anthropic_models(
    client: httpx.AsyncClient, provider: Provider, key: str | None
) -> list[_Found]:
    base = (provider.base_url or _ANTHROPIC_URL).rstrip("/")
    response = await client.get(
        f"{base}/models",
        params={"limit": 1000},
        headers={"x-api-key": key or "", "anthropic-version": "2023-06-01"},
        timeout=_REMOTE_TIMEOUT,
    )
    response.raise_for_status()
    found: list[_Found] = []
    for item in _list(_dict(response.json()).get("data")):
        model_id = item.get("id")
        if isinstance(model_id, str) and model_id:
            label = item.get("display_name")
            found.append(_Found(model_id=model_id, label=label if isinstance(label, str) else None))
    return found


async def _openai_models(
    client: httpx.AsyncClient, provider: Provider, key: str | None, book: prices.PriceBook
) -> list[_Found]:
    base = (provider.base_url or _OPENAI_URL).rstrip("/")
    response = await client.get(
        f"{base}/models", headers={"authorization": f"Bearer {key}"}, timeout=_REMOTE_TIMEOUT
    )
    response.raise_for_status()
    found: list[_Found] = []
    for item in _list(_dict(response.json()).get("data")):
        model_id = item.get("id")
        if isinstance(model_id, str) and openai_chat_model(model_id, book):
            found.append(_Found(model_id=model_id))
    return found


async def _google_models(
    client: httpx.AsyncClient, provider: Provider, key: str | None
) -> list[_Found]:
    base = (provider.base_url or GOOGLE_BASE_URL).rstrip("/")
    found: list[_Found] = []
    token: str | None = None
    for _ in range(10):
        params: dict[str, str | int] = {"pageSize": 1000}
        if token is not None:
            params["pageToken"] = token
        response = await client.get(
            f"{base}/models",
            params=params,
            headers={"x-goog-api-key": key or ""},
            timeout=_REMOTE_TIMEOUT,
        )
        response.raise_for_status()
        body = _dict(response.json())
        for item in _list(body.get("models")):
            name = item.get("name")
            methods = item.get("supportedGenerationMethods")
            if not isinstance(name, str) or not isinstance(methods, list):
                continue
            if "generateContent" not in methods:
                continue
            label = item.get("displayName")
            found.append(
                _Found(
                    model_id=name.removeprefix("models/"),
                    label=label if isinstance(label, str) else None,
                    ctx=_positive_int(item.get("inputTokenLimit")),
                )
            )
        next_token = body.get("nextPageToken")
        if not isinstance(next_token, str) or next_token == "":
            break
        token = next_token
    return found


async def _xai_models(
    client: httpx.AsyncClient, provider: Provider, key: str | None
) -> list[_Found]:
    """xAI's ``/language-models`` lists chat models only. ``/models`` adds image and video."""
    base = (provider.base_url or XAI_BASE_URL).rstrip("/")
    response = await client.get(
        f"{base}/language-models",
        headers={"authorization": f"Bearer {key}"},
        timeout=_REMOTE_TIMEOUT,
    )
    response.raise_for_status()
    found: list[_Found] = []
    for item in _list(_dict(response.json()).get("models")):
        model_id = item.get("id")
        if isinstance(model_id, str) and model_id:
            found.append(_Found(model_id=model_id))
    return found


def _bad_key_as_400(provider: Provider, response: httpx.Response) -> bool:
    """Google and xAI answer 400, not 401, when the key does not exist."""
    return (
        provider.kind in ("google", "xai")
        and response.status_code == 400
        and "api key" in _http_reason(response).lower()
    )


def openai_chat_model(model_id: str, book: prices.PriceBook) -> bool:
    """A chat model by LiteLLM's word, or by its name when LiteLLM does not know it."""
    info = book.lookup("openai", model_id)
    if info is not None and info.mode is not None:
        return info.mode == "chat"
    return _OPENAI_CHAT.match(model_id) is not None and not any(
        word in model_id for word in _NOT_CHAT
    )


async def _compatible_models(
    client: httpx.AsyncClient, provider: Provider, key: str | None
) -> list[_Found]:
    if provider.base_url is None:
        raise ValueError("an OpenAI-compatible provider needs base_url")
    headers = {"authorization": f"Bearer {key}"} if key else {}
    response = await client.get(
        f"{provider.base_url.rstrip('/')}/models", headers=headers, timeout=_REMOTE_TIMEOUT
    )
    response.raise_for_status()
    body: object = response.json()
    items = _list(body) or _list(_dict(body).get("data"))
    found: list[_Found] = []
    for item in items:
        model_id = item.get("id")
        kind = item.get("type")
        if not isinstance(model_id, str) or model_id == "":
            continue
        if isinstance(kind, str) and kind not in ("chat", "language", "model"):
            continue
        label = item.get("name") or item.get("display_name")
        params = item.get("supported_parameters")
        found.append(
            _Found(
                model_id=model_id,
                label=label if isinstance(label, str) else None,
                ctx=_positive_int(item.get("context_length"))
                or _positive_int(item.get("context_window")),
                tools="tools" in params if isinstance(params, list) else None,
                price=_per_token_price(item.get("pricing")),
            )
        )
    return found


def _http_reason(response: httpx.Response) -> str:
    """``401 · invalid x-api-key``: the status and the provider's own message, when it sent one."""
    message: object = None
    try:
        body: object = response.json()
    except ValueError:
        body = None
    error = _dict(body).get("error")
    if isinstance(error, dict):
        message = cast(dict[str, object], error).get("message")
    elif isinstance(error, str):
        message = error
    if not isinstance(message, str) or not message.strip():
        message = _dict(body).get("message")
    if isinstance(message, str) and message.strip():
        first = message.strip().splitlines()[0]
        return f"{response.status_code} · {first[:120]}"
    return f"{response.status_code} · {response.reason_phrase or 'no reason given'}"


def _per_token_price(raw: object) -> ModelPrice | None:
    """A model list's ``pricing``: USD per token, as strings."""
    pricing = _dict(raw)
    given = _number(pricing.get("prompt"))
    taken = _number(pricing.get("completion"))
    if given is None or taken is None or given < 0 or taken < 0:
        return None
    cached = _number(pricing.get("input_cache_read"))
    return ModelPrice(
        input=given * 1_000_000,
        output=taken * 1_000_000,
        cached_input=cached * 1_000_000 if cached is not None and cached >= 0 else None,
    )


def _quiet(task: asyncio.Future[Any]) -> None:
    """Marks a finished read as looked at, so an error nobody waited for is not reported twice."""
    if not task.cancelled():
        task.exception()


def _keys(
    router: ModelRouter, providers: dict[str, Provider], live: frozenset[str]
) -> dict[str, str | None]:
    """Each provider's key. A stored key is read only for the names in ``live``; for the rest
    it is :data:`_STORED` when there is one (asked without reading it), else None."""
    keys: dict[str, str | None] = {}
    for name, provider in providers.items():
        env = "" if provider.api_key_env is None else os.environ.get(provider.api_key_env, "")
        if is_engine(provider) or name in live or env.strip():
            keys[name] = router.api_key(name)
        else:
            keys[name] = _STORED if router.has_key(name) else None
    return keys


def _referenced_providers(
    router: ModelRouter, profiles: dict[str, ModelSettings], default: str | None
) -> set[str]:
    refs: list[str] = [profile.model for profile in profiles.values()]
    if default is not None and "/" in default:
        refs.append(default)
    names = {ref.partition("/")[0] for ref in refs}
    if default is not None:
        with contextlib.suppress(ModelConfigError):
            names.add(router.resolve(default).provider_name)
    return names


def _default_status(models: list[ListedModel], default: str | None) -> DefaultStatus | None:
    if default is None:
        return None
    for model in models:
        if model.ref == default or default in model.profiles:
            return model.status
    return "unknown"


def _with_pulls(models: list[ListedModel], pulling: dict[str, float | None]) -> list[ListedModel]:
    """Mark downloads in progress. A pull of a model nobody listed gets its own entry."""
    if not pulling:
        return models
    shown = {model.ref for model in models}
    marked = [
        replace(model, status="pulling", progress=pulling[model.ref])
        if model.ref in pulling
        else model
        for model in models
    ]
    for ref, progress in sorted(pulling.items()):
        if ref not in shown:
            provider, _, model_id = ref.partition("/")
            marked.append(
                ListedModel(
                    ref=ref,
                    label=model_id,
                    provider=provider,
                    source="catalog",
                    status="pulling",
                    progress=progress,
                    price=_FREE,
                    tier="local",
                )
            )
    return sorted(marked, key=_order)


def _unlisted_status(provider: Provider, key: str | None, state: ListedProvider | None) -> Status:
    if provider.kind in ("ollama", "omlx"):
        found = state is not None and state.status in ("ready", "not_installed")
        return "not_installed" if found else "server_down"
    if provider.api_key_env is not None and key is None:
        return "needs_key"
    if state is not None and state.status == "server_down":
        return "server_down"
    return "ready"


def _order(model: ListedModel) -> tuple[int, str, int, float, str]:
    return (
        0 if model.provider == "ollama" else 1,
        model.provider,
        _SOURCE_ORDER[model.source],
        model.size_gb if model.size_gb is not None else 0.0,
        model.ref,
    )


def _omlx_found(model: omlx_models.OmlxModel) -> _Found:
    size = model.size_bytes
    return _Found(
        model_id=model.model_id,
        ctx=model.ctx,
        size_gb=round(size / 1e9, 1) if size is not None else None,
        in_memory=model.in_memory,
        pinned=model.pinned,
        vision=model.vision,
    )


def _with_vision(categories: tuple[str, ...], vision: bool | None) -> tuple[str, ...]:
    """The categories with ``vision`` set to what the live engine says; unchanged when unknown."""
    if vision is None:
        return categories
    rest = tuple(name for name in categories if name != "vision")
    return in_order((*rest, "vision")) if vision else rest


def _found_to_json(found: _Found) -> dict[str, object]:
    return {
        "model_id": found.model_id,
        "label": found.label,
        "ctx": found.ctx,
        "tools": found.tools,
        "price": None if found.price is None else found.price.model_dump(),
    }


def _found_from_json(raw: object) -> _Found:
    item = _dict(raw)
    price = item.get("price")
    return _Found(
        model_id=str(item["model_id"]),
        label=item.get("label") if isinstance(item.get("label"), str) else None,
        ctx=_positive_int(item.get("ctx")),
        tools=item.get("tools") if isinstance(item.get("tools"), bool) else None,
        price=ModelPrice.model_validate(price) if isinstance(price, dict) else None,
    )


def _names(values: object) -> tuple[str, ...] | None:
    """The strings of a JSON list, or None when it is not a list."""
    if not isinstance(values, list):
        return None
    return tuple(item for item in cast(list[object], values) if isinstance(item, str))


def _dict(value: object) -> dict[str, Any]:
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def _list(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    items: Iterable[object] = cast(list[object], value)
    return [cast(dict[str, Any], item) for item in items if isinstance(item, dict)]


def _positive_int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _number(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None


def _free_disk_gb() -> float | None:
    """Free space where Ollama keeps its models, under the home folder."""
    try:
        return round(shutil.disk_usage(Path.home()).free / 1e9, 1)
    except OSError:
        return None
