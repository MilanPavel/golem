"""Resolve a model name to a chat model.

A name is a profile from ``[models.<name>]`` or a ``provider/model`` ref, such
as ``ollama/qwen3:8b`` or ``openai/gpt-5``. A ref splits on
its first ``/``. The flat settings from before profiles load as one profile
named ``model_profile``, so sessions that stored that name keep resolving.

A provider's key comes from the environment variable named by ``api_key_env``,
then from the key store (the Keychain), at call time. A provider with
``api_key_env`` must have a key. Other providers, except ``ollama``, use a
stored key when there is one. Neither the key nor the base URL is stored in
graph state.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, cast

import httpx
from langchain_core.language_models import BaseChatModel

from golem.config import (
    AgentSettings,
    BudgetSettings,
    ChatSettings,
    ContextSettings,
    GolemSettings,
    ModelMenuSettings,
    ModelOptions,
    ModelSettings,
    ProviderKind,
    ProviderSettings,
    RoleSettings,
    RoutingSettings,
    load_settings,
    unknown_provider_message,
)
from golem.models import ollama, omlx
from golem.models import options as model_options
from golem.models.dispatcher import LineKey
from golem.models.engine import OLLAMA
from golem.models.errors import ModelUnreachable
from golem.models.health import Health
from golem.models.keys import KeyStore, KeyStoreError
from golem.models.locality import is_engine, is_local
from golem.models.ollama_chat import OllamaChat
from golem.models.tiers import BUDGET_MAX_PRICE
from golem.models.window_plans import WindowPlans
from golem.net_tls import tls_context
from golem.paths import resolve_paths
from golem.secrets import is_stored

log = logging.getLogger(__name__)

KeySource = Literal["env", "keychain"]


NO_MODEL = "no model chosen yet"


class ModelConfigError(Exception):
    """The model name, provider, or API key is missing or unknown.

    ``code`` is ``local_only`` when a chat that stays on this Mac was about to use a hosted
    model. It is None for every other failure.
    """

    def __init__(self, message: str = "", *, code: Literal["local_only"] | None = None) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class Provider:
    """Where a provider's models live and which environment variable holds its key."""

    kind: ProviderKind
    base_url: str | None = None
    api_key_env: str | None = None


OLLAMA_BASE_URL = "http://127.0.0.1:11434"
OMLX_BASE_URL = "http://127.0.0.1:8000/v1"
GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEEPSEEK_BASE_URL = "https://api.deepseek.com"
XAI_BASE_URL = "https://api.x.ai/v1"
MOONSHOT_BASE_URL = "https://api.moonshot.ai/v1"

PRESETS: dict[str, Provider] = {
    "anthropic": Provider(kind="anthropic", api_key_env="ANTHROPIC_API_KEY"),
    "openai": Provider(kind="openai", api_key_env="OPENAI_API_KEY"),
    "google": Provider(kind="google", base_url=GOOGLE_BASE_URL, api_key_env="GOOGLE_API_KEY"),
    "deepseek": Provider(
        kind="openai_compat", base_url=DEEPSEEK_BASE_URL, api_key_env="DEEPSEEK_API_KEY"
    ),
    "xai": Provider(kind="xai", base_url=XAI_BASE_URL, api_key_env="XAI_API_KEY"),
    "moonshot": Provider(
        kind="openai_compat", base_url=MOONSHOT_BASE_URL, api_key_env="MOONSHOT_API_KEY"
    ),
    "ollama": Provider(kind="ollama", base_url=OLLAMA_BASE_URL),
    "omlx": Provider(kind="omlx", base_url=OMLX_BASE_URL),
}

# The name of the flat settings' profile when model_profile is unset. A session
# made while no default is chosen stores it too, and resolves once one is.
LEGACY_PROFILE = "remote"

# The flat settings with any other base_url talk to it through this provider.
_LEGACY_PROVIDER = "legacy"
_OLLAMA_OPENAI_URLS = frozenset(
    {
        "http://127.0.0.1:11434",
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434",
        "http://localhost:11434/v1",
    }
)


CALL_OPTION = "serve_call"
"""The key in a session's options that only ``serve.chat.run`` sets. Without it a session sends no
call option to a model: an Ollama model gets its options as before, any other model none."""

STOP_OPTION = "stop"
"""The key in a session's options for the stop strings of a call, as a JSON list in a string."""

_OPENAI_REASONING = re.compile(r"^(o\d|gpt-5)")


@dataclass(frozen=True, slots=True)
class ResolvedModel:
    """A name after profile lookup: the provider, the model id, and overrides."""

    name: str
    provider_name: str
    provider: Provider
    model_id: str
    ctx: int | None = None

    @property
    def ref(self) -> str:
        return f"{self.provider_name}/{self.model_id}"


@dataclass(frozen=True, slots=True)
class KeyStatus:
    """Whether a provider takes a key, needs one, and where its key was found."""

    provider: str
    takes_key: bool
    needs_key: bool
    env_var: str | None
    source: KeySource | None


@dataclass(frozen=True, slots=True)
class ModelIdentity:
    """A name the router answers, plus provider and model id when it resolves.

    ``provider`` and ``name`` are None when the name does not resolve, or when
    this router wraps a test double.
    """

    profile: str
    provider: str | None
    name: str | None


@dataclass(frozen=True, slots=True)
class _Catalog:
    default: str | None
    providers: dict[str, Provider]
    models: dict[str, ModelSettings]
    saved: dict[str, ModelOptions]
    budget_max_price: float = BUDGET_MAX_PRICE
    roles: RoleSettings = field(default_factory=RoleSettings)
    routing: RoutingSettings = field(default_factory=RoutingSettings)
    context: ContextSettings = field(default_factory=ContextSettings)
    budget: BudgetSettings = field(default_factory=BudgetSettings)
    agents: AgentSettings = field(default_factory=AgentSettings)
    chat: ChatSettings = field(default_factory=ChatSettings)
    model_menu: ModelMenuSettings = field(default_factory=ModelMenuSettings)
    at_once: dict[str, int] = field(default_factory=lambda: dict[str, int]())


class ModelRouter:
    """Resolve a model name to a chat model.

    ``model`` is a test double. When it is set, :meth:`chat_model` returns it
    for :attr:`profile_name` and does not read the environment.

    ``home`` makes the router re-read ``config.toml`` when the file changes,
    so a new profile needs no daemon restart. A file that no longer validates
    keeps the last good settings.

    ``keys`` is the credential store. Without one, keys come only from the
    environment.
    """

    def __init__(
        self,
        settings: GolemSettings | None = None,
        *,
        model: BaseChatModel | None = None,
        home: Path | None = None,
        keys: KeyStore | None = None,
    ) -> None:
        if settings is None and model is None:
            raise ValueError("ModelRouter needs settings or a model")
        self._model = model
        self._home = home
        self.keys = keys
        # The providers a request has read the key of: their live model list may be fetched.
        self.requested: set[str] = set()
        # The planned window of a local model. Set after construction.
        self.plans: WindowPlans | None = None
        # Providers that failed in the last minute. ``ListedFacts`` and the fallback read it.
        self.health = Health()
        # Waits before the retry of a failed call. A test swaps it for a function that returns.
        self.sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
        self._think_values: dict[str, tuple[str, ...]] = {}
        self._config_file = resolve_paths(home).config_file if home is not None else None
        self._stamp = self._file_stamp()
        self._catalog = _catalog(settings) if settings is not None else None

    @property
    def profile_name(self) -> str:
        """The name a new session gets when it asks for none.

        With no default chosen, it is :data:`LEGACY_PROFILE`, which resolves
        once a default is set.
        """
        return self.default or LEGACY_PROFILE

    @property
    def default(self) -> str | None:
        """``default_model``, or the flat settings' profile, or None when neither is set."""
        catalog = self._current()
        return None if catalog is None else catalog.default

    def resolve(self, name: str) -> ResolvedModel:
        """Look ``name`` up as a profile, then parse it as a ref.

        Raises :class:`ModelConfigError` for an unknown profile or provider.
        """
        catalog = self._current()
        if catalog is None:
            raise ModelConfigError("model settings are not configured")
        if catalog.default is not None and name == LEGACY_PROFILE and name not in catalog.models:
            name = catalog.default
        profile = catalog.models.get(name)
        ref = name if profile is None else profile.model
        provider_name, _, model_id = ref.partition("/")
        if model_id == "":
            if name in (catalog.default, LEGACY_PROFILE):
                raise ModelConfigError(NO_MODEL)
            raise ModelConfigError(f"unknown model: {name}")
        provider = catalog.providers.get(provider_name)
        if provider is None:
            raise ModelConfigError(unknown_provider_message(provider_name))
        return ResolvedModel(
            name=name,
            provider_name=provider_name,
            provider=provider,
            model_id=model_id,
            ctx=None if profile is None else profile.ctx,
        )

    def identity(self, profile: str | None = None) -> ModelIdentity:
        """Provider and model id for ``profile``, or for :attr:`profile_name`."""
        active = self.profile_name if profile is None else profile
        if self._model is not None:
            return ModelIdentity(profile=active, provider=None, name=None)
        try:
            resolved = self.resolve(active)
        except ModelConfigError:
            return ModelIdentity(profile=active, provider=None, name=None)
        return ModelIdentity(
            profile=active, provider=resolved.provider_name, name=resolved.model_id
        )

    def kind(self, profile: str) -> str | None:
        """The provider kind ``profile`` runs on, or None for a test double or an unknown name."""
        if self._model is not None:
            return None
        try:
            return self.resolve(profile).provider.kind
        except ModelConfigError:
            return None

    def ensure_local(self, profile: str) -> None:
        """Raise a ``local_only`` :class:`ModelConfigError` when ``profile`` is a hosted model.

        A test double and a name that does not resolve pass here: the double never reaches
        a provider, and the name fails on its own in :meth:`chat_model`.
        """
        if self._model is not None:
            return
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return
        if not is_local(resolved.provider):
            raise ModelConfigError(
                f"this chat stays on this Mac: {resolved.ref} is a hosted model",
                code="local_only",
            )

    def chat_model(
        self,
        profile: str,
        overrides: Mapping[str, float | str] | None = None,
        *,
        local_only: bool = False,
    ) -> BaseChatModel:
        """Return the chat model for ``profile``.

        An Ollama model gets the options saved for it in ``config.toml``, and
        then ``overrides``, which win. Other providers ignore both.

        With ``local_only`` a hosted model is refused, whatever asked for it.

        Raises :class:`ModelConfigError` when the name does not resolve, the
        provider's API key is not set, or ``local_only`` meets a hosted model.
        """
        if local_only:
            self.ensure_local(profile)
        if self._model is not None:
            if profile != self.profile_name:
                raise ModelConfigError(f"unknown model: {profile}")
            return self._model
        resolved = self.resolve(profile)
        provider = resolved.provider
        key = self._api_key(resolved.provider_name, provider)
        self.requested.add(resolved.provider_name)
        if provider.kind == "anthropic":
            from langchain_anthropic import ChatAnthropic

            return ChatAnthropic.model_validate({"model": resolved.model_id, "api_key": key})
        if provider.kind == "openai":
            from langchain_openai import ChatOpenAI

            options: dict[str, object] = {
                "model": resolved.model_id,
                "api_key": key,
                "stream_usage": True,
            }
            if provider.base_url is not None:
                options["base_url"] = provider.base_url
            return ChatOpenAI.model_validate(options)
        if provider.kind == "xai":
            from langchain_openai import ChatOpenAI

            return ChatOpenAI.model_validate(
                {
                    "model": resolved.model_id,
                    "base_url": provider.base_url or XAI_BASE_URL,
                    "api_key": key,
                    "stream_usage": True,
                }
            )
        if provider.kind == "google":
            from langchain_openai import ChatOpenAI

            # Gemini's OpenAI-compatible endpoint, next to the native one that lists the models.
            base = (provider.base_url or GOOGLE_BASE_URL).rstrip("/")
            return ChatOpenAI.model_validate(
                {
                    "model": resolved.model_id,
                    "base_url": f"{base}/openai/",
                    "api_key": key,
                    "stream_usage": True,
                }
            )
        if provider.kind == "ollama":
            options = {
                "model": resolved.model_id,
                "base_url": _ollama_url(provider.base_url),
            }
            if resolved.ctx is not None:
                options["num_ctx"] = resolved.ctx
            options.update(self.ollama_options(resolved.model_id, overrides))
            planned = None
            if "num_ctx" not in options and self.plans is not None:
                planned = self.plans.planned(resolved.model_id)
                if planned is not None:
                    options["num_ctx"] = planned
            if planned is not None and "keep_alive" not in options:
                keep_alive = self.context_settings().keep_alive
                if keep_alive:
                    options["keep_alive"] = keep_alive
            return OllamaChat.model_validate(options)
        from langchain_openai import ChatOpenAI

        if provider.base_url is None:
            raise ModelConfigError(f"provider {resolved.provider_name} needs base_url")
        # A local OpenAI-compatible server ignores the key, and the client needs one.
        return ChatOpenAI.model_validate(
            {
                "model": resolved.model_id,
                "base_url": provider.base_url,
                "api_key": key or "none",
                "stream_usage": True,
            },
        )

    def unsupported_call_option(
        self, profile: str, fields: Iterable[str]
    ) -> tuple[str, str] | None:
        """The first of ``fields`` (``temperature``, ``top_p``, ``max_tokens``, ``stop``) that
        ``profile`` cannot take on a single call, with the reason, or None.

        A test double takes all of them. The rules are the providers' own: a Claude model takes
        ``temperature`` or ``top_p``, not both, and an OpenAI reasoning model takes neither of
        them nor ``stop``.
        """
        wanted = set(fields)
        if self._model is not None:
            return None
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return None
        kind = resolved.provider.kind
        if kind == "anthropic" and {"temperature", "top_p"} <= wanted:
            return "top_p", "a Claude model takes `temperature` or `top_p`, not both"
        if kind == "openai" and _OPENAI_REASONING.match(resolved.model_id):
            for field in ("temperature", "top_p", "stop"):
                if field in wanted:
                    return field, f"{resolved.model_id} is a reasoning model and does not take it"
        return None

    def call_kwargs(self, profile: str, overrides: Mapping[str, float | str]) -> dict[str, Any]:
        """What one model call is given besides the messages: the call options in ``overrides``.

        Only a session that ``serve.chat.run`` marked with :data:`CALL_OPTION` is given any; for
        every other session this is empty. An Ollama model has ``temperature``, ``top_p`` and
        ``num_predict`` in :meth:`ollama_options` already, so it is given only ``stop``. Any other
        model is given all four, under the names its client takes on a call.
        """
        found: dict[str, Any] = {}
        if CALL_OPTION not in overrides:
            return found
        stop = overrides.get(STOP_OPTION)
        if isinstance(stop, str):
            found["stop"] = json.loads(stop)
        if self.kind(profile) == "ollama":
            return found
        for name in ("temperature", "top_p"):
            if name in overrides:
                found[name] = overrides[name]
        predict = overrides.get("num_predict")
        if isinstance(predict, (int, float)) and predict > 0:
            found["max_tokens"] = int(predict)
        return found

    def ollama_options(
        self, model_id: str, overrides: Mapping[str, float | str] | None
    ) -> dict[str, object]:
        """The saved options of ``model_id`` with ``overrides`` on top, as ChatOllama fields.

        It is what ``chat_model`` sends, so it also says which ``num_ctx`` a call runs with.
        """
        catalog = self._current()
        saved = catalog.saved.get(model_id) if catalog is not None else None
        values: dict[str, object] = saved.model_dump(exclude_none=True) if saved is not None else {}
        values.update(overrides or {})
        found = {name: value for name, value in values.items() if model_options.spec(name)}
        if "think" in found:
            reasoning = self._reasoning(model_id, found.pop("think"))
            if reasoning is not None:
                found["reasoning"] = reasoning
        return found

    def note_think_values(self, model_id: str, values: Sequence[str]) -> None:
        """Remember what ``think`` takes for an installed model, as discovery found it.

        A saved ``think`` the model does not take is not sent. A model not noted yet
        gets the setting as it was saved.
        """
        self._think_values[model_id] = tuple(values)

    def _reasoning(self, model_id: str, think: object) -> bool | str | None:
        """The ``ChatOllama.reasoning`` for a ``think`` setting, or None to send nothing."""
        if not isinstance(think, str):
            return None
        known = self._think_values.get(model_id)
        if known is not None and think not in known:
            return None
        if think == "off":
            return False
        return True if think == "on" else think

    def ollama_server(self, profile: str) -> tuple[str, str] | None:
        """``(provider, base URL)`` when ``profile`` runs on Ollama, or None."""
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return None
        if resolved.provider.kind != "ollama":
            return None
        return resolved.provider_name, _ollama_url(resolved.provider.base_url)

    def omlx_server(self, profile: str) -> tuple[str, str] | None:
        """``(provider, base URL)`` when ``profile`` runs on oMLX, or None."""
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return None
        if resolved.provider.kind != "omlx":
            return None
        return resolved.provider_name, (resolved.provider.base_url or OMLX_BASE_URL)

    def local_line(self, profile: str) -> LineKey | None:
        """The dispatcher line ``profile`` runs on when it is a local model, or None."""
        server = self.ollama_server(profile)
        if server is None:
            return None
        return LineKey.local(OLLAMA.id, server[1], self.resolve(profile).model_id)

    def provider_line(self, profile: str) -> tuple[LineKey, int] | None:
        """The provider line a hosted ``profile`` runs on, and its cap, or None if local."""
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return None
        if is_engine(resolved.provider):
            return None
        catalog = self._current()
        cap = 4 if catalog is None else catalog.at_once.get(resolved.provider_name, 4)
        return LineKey.provider(resolved.provider_name), cap

    def unreachable(self, profile: str, exc: BaseException) -> ModelUnreachable | None:
        """``exc`` from a call to ``profile`` as :class:`ModelUnreachable`, or None.

        Only a failure to connect counts. A server that answered with an error,
        or stopped answering halfway, is something else.
        """
        if not _connect_failure(exc):
            return None
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return ModelUnreachable(
                "the model's server did not answer", provider=None, hint="check that it is running"
            )
        name = resolved.provider_name
        provider = resolved.provider
        if provider.kind == "ollama":
            url = _ollama_url(provider.base_url)
            if ollama.is_local(url):
                found = ollama.installed()
                message, hint = ollama.down(found)
                code = "model_unreachable" if found else "not_installed"
                return ModelUnreachable(message, provider=name, hint=hint, code=code)
            return ModelUnreachable(
                f"Ollama at {url} is not answering", provider=name, hint="check that it is running"
            )
        if provider.base_url is not None and ollama.is_local(provider.base_url):
            return ModelUnreachable(
                f"{name} at {provider.base_url} is not answering",
                provider=name,
                hint="check that it is running",
            )
        return ModelUnreachable(
            f"{name} is not answering", provider=name, hint="check your network connection"
        )

    async def refused(self, profile: str, exc: BaseException) -> ModelUnreachable | None:
        """``exc`` as :class:`ModelUnreachable` when Ollama says "not found" for a model it lists.

        A server left from a removed install lists the models in ``~/.ollama``
        and answers 404 when asked to run one, because it cannot start a runner.
        A 404 for a model the server does not list is a model not downloaded,
        which is not mapped here.
        """
        if type(exc).__name__ != "ResponseError":
            return None
        gone = ollama.files_gone(str(exc))
        if getattr(exc, "status_code", None) != 404 and not gone:
            return None
        try:
            resolved = self.resolve(profile)
        except ModelConfigError:
            return None
        if resolved.provider.kind != "ollama":
            return None
        name = resolved.provider_name
        if gone:
            return ModelUnreachable(
                ollama.FILES_GONE_RUN_TEXT, provider=name, hint=str(exc), code="model_unreachable"
            )
        url = _ollama_url(resolved.provider.base_url)
        if not await _lists(url, resolved.model_id):
            return None
        if ollama.is_local(url) and not ollama.installed():
            return ModelUnreachable(
                ollama.STRAY_MESSAGE, provider=name, hint=ollama.STRAY_HINT, code="not_installed"
            )
        return ModelUnreachable(
            f"Ollama can't load {resolved.model_id}", provider=name, hint="restart Ollama"
        )

    def provider(self, name: str) -> Provider | None:
        """The provider called ``name`` after presets and config, or None."""
        return self.providers().get(name)

    def providers(self) -> dict[str, Provider]:
        """Every known provider after presets and config, by name."""
        catalog = self._current()
        return dict(PRESETS if catalog is None else catalog.providers)

    def context_settings(self) -> ContextSettings:
        """``[context]``, read from the current ``config.toml``."""
        catalog = self._current()
        return ContextSettings() if catalog is None else catalog.context

    def budget_settings(self) -> BudgetSettings:
        """``[budget]``, read from the current ``config.toml``."""
        catalog = self._current()
        return BudgetSettings() if catalog is None else catalog.budget

    def agent_settings(self) -> AgentSettings:
        """``[agents]``, read from the current ``config.toml``."""
        catalog = self._current()
        return AgentSettings() if catalog is None else catalog.agents

    def budget_max_price(self) -> float:
        """``[routing] budget_max_price``, read from the current ``config.toml``."""
        catalog = self._current()
        return BUDGET_MAX_PRICE if catalog is None else catalog.budget_max_price

    def routing_settings(self) -> RoutingSettings:
        """``[routing]``, read from the current ``config.toml``."""
        catalog = self._current()
        return RoutingSettings() if catalog is None else catalog.routing

    def chat_settings(self) -> ChatSettings:
        """``[chat]``, read from the current ``config.toml``."""
        catalog = self._current()
        return ChatSettings() if catalog is None else catalog.chat

    def menu_settings(self) -> ModelMenuSettings:
        """``[model_menu]``, read from the current ``config.toml``."""
        catalog = self._current()
        return ModelMenuSettings() if catalog is None else catalog.model_menu

    def roles(self) -> RoleSettings:
        """``[routing.roles]``, read from the current ``config.toml``."""
        catalog = self._current()
        return RoleSettings() if catalog is None else catalog.roles

    def think_values(self, model_id: str) -> tuple[str, ...] | None:
        """What ``think`` takes for ``model_id`` as discovery noted it, or None when unknown."""
        return self._think_values.get(model_id)

    def profiles(self) -> dict[str, ModelSettings]:
        """Every profile by name, the one from the flat settings included."""
        catalog = self._current()
        return {} if catalog is None else dict(catalog.models)

    def api_key(self, name: str) -> str | None:
        """The key a call to provider ``name`` would use, or None when there is none.

        Raises :class:`~golem.models.keys.KeyStoreError` when the store cannot be read.
        """
        provider = self.provider(name)
        if provider is None:
            return None
        key = None if _keyless(provider) else self._configured_key(name, provider)
        if key is None and provider.kind == "omlx" and is_local(provider):
            # oMLX on this Mac: the key from its own settings, which the app turns on.
            key = omlx.own_api_key()
        return key

    def _configured_key(self, name: str, provider: Provider) -> str | None:
        if provider.api_key_env is not None:
            key = os.environ.get(provider.api_key_env, "").strip()
            if key != "":
                return key
        if self.keys is None:
            return None
        return self.keys.get(name) or None

    def has_key(self, name: str) -> bool:
        """Whether a call to provider ``name`` would find a key. Never reads the stored secret.

        Raises :class:`~golem.models.keys.KeyStoreError` when the store cannot be read.
        """
        provider = self.provider(name)
        if provider is None or _keyless(provider):
            return False
        if provider.api_key_env is not None and os.environ.get(provider.api_key_env, "").strip():
            return True
        return self.keys is not None and is_stored(self.keys, name)

    def key_statuses(self) -> list[KeyStatus]:
        """One entry per known provider, sorted by name.

        Raises :class:`~golem.models.keys.KeyStoreError` when the store cannot be read.
        """
        catalog = self._current()
        providers = PRESETS if catalog is None else catalog.providers
        return [self._status(name, providers[name]) for name in sorted(providers)]

    def _status(self, name: str, provider: Provider) -> KeyStatus:
        takes_key = not _keyless(provider)
        source: KeySource | None = None
        if provider.api_key_env is not None and os.environ.get(provider.api_key_env, "").strip():
            source = "env"
        elif takes_key and self.keys is not None and is_stored(self.keys, name):
            source = "keychain"
        return KeyStatus(
            provider=name,
            takes_key=takes_key,
            needs_key=provider.api_key_env is not None,
            env_var=provider.api_key_env,
            source=source,
        )

    def _api_key(self, name: str, provider: Provider) -> str | None:
        try:
            key = self.api_key(name)
        except KeyStoreError as exc:
            raise ModelConfigError(
                f"cannot read the {name} key from the Keychain ({exc}): "
                f"open Settings › Models and paste the {name} key again"  # noqa: RUF001
            ) from exc
        if key is not None:
            return key
        if provider.api_key_env is not None:
            raise ModelConfigError(
                f"needs key: /login {name} in the TUI, or set {provider.api_key_env}"
            )
        return None

    def _current(self) -> _Catalog | None:
        if self._config_file is not None:
            stamp = self._file_stamp()
            if stamp != self._stamp:
                self._stamp = stamp
                self._reload()
        return self._catalog

    def _reload(self) -> None:
        try:
            settings = load_settings(home=self._home, project_dir=self._home)
        except (OSError, ValueError) as exc:
            log.warning("config.toml is invalid, keeping the previous models: %s", exc)
            return
        self._catalog = _catalog(settings)
        log.info("reloaded models from %s", self._config_file)

    def _file_stamp(self) -> tuple[int, int] | None:
        if self._config_file is None:
            return None
        try:
            stat = self._config_file.stat()
        except OSError:
            return None
        return stat.st_mtime_ns, stat.st_size


def _keyless(provider: Provider) -> bool:
    """An engine takes no key, except oMLX once ``[omlx] api_key_env`` names a variable."""
    named = provider.kind == "omlx" and provider.api_key_env is not None
    return is_engine(provider) and not named


def _catalog(settings: GolemSettings) -> _Catalog:
    providers = dict(PRESETS)
    # ``[omlx]`` sets the preset; a ``[providers.omlx]`` section still overrides it.
    providers["omlx"] = Provider(
        kind="omlx", base_url=settings.omlx.base_url, api_key_env=settings.omlx.api_key_env
    )
    for name, configured in settings.providers.items():
        providers[name] = _merge(PRESETS.get(name), configured)
    models = dict(settings.models)
    legacy = _legacy_model(settings, providers)
    legacy_name = settings.model_profile or LEGACY_PROFILE
    if legacy is not None and legacy_name not in models:
        models[legacy_name] = legacy
    default = settings.default_model or (legacy_name if legacy is not None else None)
    return _Catalog(
        default=default,
        providers=providers,
        models=models,
        saved=dict(settings.ollama.models),
        budget_max_price=settings.routing.budget_max_price,
        roles=settings.routing.roles,
        routing=settings.routing,
        context=settings.context,
        budget=settings.budget,
        agents=settings.agents,
        chat=settings.chat,
        model_menu=settings.model_menu,
        at_once={name: configured.at_once for name, configured in settings.providers.items()},
    )


def _merge(preset: Provider | None, configured: ProviderSettings) -> Provider:
    if preset is None:
        return Provider(
            kind=configured.kind or "openai_compat",
            base_url=configured.base_url,
            api_key_env=configured.api_key_env,
        )
    return Provider(
        kind=configured.kind or preset.kind,
        base_url=configured.base_url or preset.base_url,
        api_key_env=configured.api_key_env or preset.api_key_env,
    )


async def _lists(url: str, model: str) -> bool:
    """True when the Ollama at ``url`` lists ``model`` in ``/api/tags``."""
    try:
        async with httpx.AsyncClient(verify=tls_context()) as client:
            response = await client.get(f"{url}/api/tags", timeout=2.0)
            response.raise_for_status()
            body: object = response.json()
    except (httpx.HTTPError, ValueError):
        return False
    if not isinstance(body, dict):
        return False
    models = cast("dict[str, object]", body).get("models")
    if not isinstance(models, list):
        return False
    wanted = model if ":" in model else f"{model}:latest"
    for item in cast("list[object]", models):
        if isinstance(item, dict):
            name = cast("dict[str, object]", item).get("name")
            if isinstance(name, str) and name in (model, wanted):
                return True
    return False


_CONNECT_ERRORS = frozenset({"ConnectError", "ConnectTimeout"})
_HTTP_LIBRARIES = frozenset({"httpx", "httpx2", "httpcore", "httpcore2"})


def _connect_failure(exc: BaseException) -> bool:
    """True when ``exc``, or an exception it was raised from, is a failed connect.

    The Ollama client raises ``httpx.ConnectError`` while it streams and a bare
    ``ConnectionError`` otherwise. The OpenAI and Anthropic clients raise
    ``APIConnectionError`` from their own copy of httpx (``httpx2``), so the
    httpx errors match by name. A read timeout is not a failed connect, and
    neither is a connection reset halfway through.
    """
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, ConnectionRefusedError) or type(current) is ConnectionError:
            return True
        kind = type(current)
        if kind.__name__ in _CONNECT_ERRORS and kind.__module__.split(".")[0] in _HTTP_LIBRARIES:
            return True
        if current.__cause__ is not None:
            current = current.__cause__
        elif current.__suppress_context__:
            current = None
        else:
            current = current.__context__
    return False


def _ollama_url(base_url: str | None) -> str:
    url = (base_url or OLLAMA_BASE_URL).strip().rstrip("/")
    return url.removesuffix("/v1")


def _legacy_model(settings: GolemSettings, providers: dict[str, Provider]) -> ModelSettings | None:
    kind = settings.model_provider
    name = settings.model_name
    if kind is None or name is None:
        return None
    if kind != "openai_compat":
        return ModelSettings(model=f"{kind}/{name}")
    url = (settings.model_base_url or "").strip().rstrip("/")
    if url == "" or url in _OLLAMA_OPENAI_URLS:
        return ModelSettings(model=f"ollama/{name}")
    providers[_LEGACY_PROVIDER] = Provider(kind="openai_compat", base_url=url)
    return ModelSettings(model=f"{_LEGACY_PROVIDER}/{name}")
