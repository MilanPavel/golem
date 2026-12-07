"""Where a model runs: on this Mac, on a server of the user's, or at a provider. Pure; no I/O."""

from __future__ import annotations

from typing import Literal, Protocol
from urllib.parse import urlparse

RunsOn = Literal["mac", "server", "provider"]

# Provider kinds that are a model engine the user runs, not a hosted service.
ENGINE_KINDS = frozenset({"ollama", "omlx"})

_LOOPBACK = frozenset({"127.0.0.1", "::1", "localhost"})


class _Endpoint(Protocol):
    @property
    def kind(self) -> str: ...

    @property
    def base_url(self) -> str | None: ...


def _loopback(base_url: str | None) -> bool:
    if base_url is None or base_url.strip() == "":
        return True
    text = base_url.strip()
    host = urlparse(text if "://" in text else f"//{text}").hostname
    return host in _LOOPBACK


def runs_on(provider: _Endpoint) -> RunsOn:
    """Where ``provider``'s models run.

    An engine (Ollama, oMLX) on a loopback address, or with no address, runs on this Mac; on
    another host it runs on a server. An OpenAI-compatible endpoint on loopback runs on this
    Mac too. Anything else is a provider.
    """
    kind = str(provider.kind)
    if kind in ENGINE_KINDS:
        return "mac" if _loopback(provider.base_url) else "server"
    if kind == "openai_compat" and provider.base_url is not None and _loopback(provider.base_url):
        return "mac"
    return "provider"


def is_local(provider: _Endpoint) -> bool:
    """Whether the models run on this Mac: free, no key, allowed in a local-only folder."""
    return runs_on(provider) == "mac"


def is_engine(provider: _Endpoint) -> bool:
    """Whether ``provider`` is an engine the user runs (Ollama, oMLX), wherever it runs."""
    return str(provider.kind) in ENGINE_KINDS
