"""``golem serve check``: is the app folder sound to deploy (ADR-064)?

It reads ``GOLEM_APP`` and starts nothing: no daemon, no model call, no server. Each problem is
one line, ``<where>: <what>``. An empty list means the app is sound. Workflow files are imported
in the same short-lived subprocess the daemon uses to load them.
"""

from __future__ import annotations

import os
from pathlib import Path

from pydantic import ValidationError

from golem.agents.model import AGENT_SUFFIX
from golem.agents.parse import builtin_tool_names, parse_agent
from golem.config import WEBHOOK_EVENTS, GolemSettings, load_settings
from golem.models.router import ModelConfigError, ModelRouter
from golem.modes import SERVE, secret_store
from golem.paths import GolemPaths
from golem.secrets import EnvSecrets, is_stored, ref_name, resolve
from golem.serve_measure import check_sets
from golem.serve_webhooks import (
    known_events,
    secret_problem,
    url_problem,
    uses_plain_http,
)
from golem.tools import default_registry
from golem.workflows.registry import WorkflowRegistry


def check_app(paths: GolemPaths) -> list[str]:
    """Every problem in the app folder of ``paths``, one line each. Empty when it is sound."""
    problems: list[str] = []
    if not paths.app_root.is_dir():
        return [f"{paths.app_root}: the app folder does not exist (GOLEM_APP)"]
    settings = _settings(paths, problems)
    serve_tools = _serve_tools(settings)
    problems.extend(_agents(paths, serve_tools))
    problems.extend(_workflows(paths))
    problems.extend(check_sets(paths))
    if settings is not None:
        problems.extend(_ask(settings))
        problems.extend(_limits(settings))
        problems.extend(_keep(settings))
        problems.extend(_webhooks(settings))
        problems.extend(_models(settings))
        problems.extend(_secrets(settings))
    return problems


def _settings(paths: GolemPaths, problems: list[str]) -> GolemSettings | None:
    try:
        return load_settings(home=paths.home, project_dir=paths.home)
    except ValidationError as exc:
        for error in exc.errors():
            where = ".".join(str(part) for part in error["loc"]) or "config"
            problems.append(f"config.toml: {where}: {error['msg']}")
    except (OSError, ValueError) as exc:  # a TOML syntax error is a ValueError
        problems.append(f"config.toml: {_first_line(str(exc))}")
    return None


def _serve_tools(settings: GolemSettings | None) -> frozenset[str]:
    web = None if settings is None else settings.web
    return frozenset(default_registry(None, web, shell=SERVE.shell).names)


def _agents(paths: GolemPaths, serve_tools: frozenset[str]) -> list[str]:
    problems: list[str] = []
    known = builtin_tool_names()
    for path in _files(paths.agents_dir, AGENT_SUFFIX):
        agent = parse_agent(path)
        where = f"agents/{path.name}"
        problems.extend(f"{where}: {error}" for error in agent.errors)
        missing = [tool for tool in agent.tools if tool in known and tool not in serve_tools]
        if missing:
            problems.append(f"{where}: serve mode has no tool {', '.join(missing)}")
    return problems


def _workflows(paths: GolemPaths) -> list[str]:
    registry = WorkflowRegistry(
        user_dir=paths.workflows_dir, projects=lambda: [], trusted=lambda _project: False
    )
    registry.refresh()
    return [
        f"workflows/{entry.path.name}: {_last_line(entry.error or 'does not load')}"
        for entry in registry.entries()
        if entry.state != "ok"
    ]


def _ask(settings: GolemSettings) -> list[str]:
    if settings.serve.ask != "owner":
        return []
    return ['config.toml: [serve] ask = "owner" is not in version 1; use "deny" or "app"']


def _limits(settings: GolemSettings) -> list[str]:
    """Limits that make no sense together. A count or an amount of 0 or less is refused when the
    settings load, so it shows up above as a line of its own."""
    limits = settings.serve.limits
    problems: list[str] = []
    if limits.runs_at_once > limits.runs_at_once_total:
        problems.append(
            f"config.toml: [serve.limits] runs_at_once ({limits.runs_at_once}) is above "
            f"runs_at_once_total ({limits.runs_at_once_total}); one user could never reach it"
        )
    user, key = limits.user_usd_per_day, limits.key_usd_per_day
    if user is not None and key is not None and user > key:
        problems.append(
            f"config.toml: [serve.limits] user_usd_per_day ({user}) is above "
            f"key_usd_per_day ({key}); the key's limit is reached first"
        )
    return problems


def _keep(settings: GolemSettings) -> list[str]:
    """``keep_events_days`` may not be longer than ``keep_days``: the events would outlive their
    run. 0 keeps events for ever, so with ``keep_days`` set it is longer than any number."""
    serve = settings.serve
    if serve.keep_days == 0:
        return []
    events = serve.keep_events_days
    if events == 0:
        return [
            f"config.toml: [serve] keep_events_days = 0 keeps events for ever, longer than "
            f"keep_days ({serve.keep_days}); set it to {serve.keep_days} or less"
        ]
    if events > serve.keep_days:
        return [
            f"config.toml: [serve] keep_events_days ({events}) is longer than keep_days "
            f"({serve.keep_days}); the events would outlive their run, so set it to "
            f"{serve.keep_days} or less"
        ]
    return []


def _webhooks(settings: GolemSettings) -> list[str]:
    """``[serve.webhooks]``: an address that is https (or private http), a secret that is set and
    sound, and events golem has. A missing ``url`` or ``secret`` key is refused when the settings
    load, so it shows up above as a line of its own."""
    hooks = settings.serve.webhooks
    if hooks is None:
        return []
    problems: list[str] = []
    bad = url_problem(hooks.url)
    if bad is not None:
        problems.append(f"config.toml: [serve.webhooks] url: {bad}")
    unknown = known_events(hooks.events)
    if unknown:
        problems.append(
            f"config.toml: [serve.webhooks] events: unknown {', '.join(unknown)}; "
            f"use {', '.join(WEBHOOK_EVENTS)}"
        )
    if not hooks.events:
        problems.append("config.toml: [serve.webhooks] events: none is chosen, so nothing is sent")
    name = ref_name(hooks.secret)
    store = _store()
    missing = _missing(store, [name], "serve.webhooks")
    problems.extend(missing)
    if not missing:
        wrong = secret_problem(resolve(hooks.secret, store))
        if wrong is not None:
            problems.append(f"config.toml: [serve.webhooks] secret {name}: {wrong}")
    return problems


def warnings_of(paths: GolemPaths) -> list[str]:
    """Things ``golem serve check`` says but that do not make the app unsound."""
    if not paths.app_root.is_dir():
        return []
    try:
        settings = load_settings(home=paths.home, project_dir=paths.home)
    except (ValidationError, OSError, ValueError):
        return []
    hooks = settings.serve.webhooks
    if hooks is not None and url_problem(hooks.url) is None and uses_plain_http(hooks.url):
        return [
            "[serve.webhooks] url is plain http: the body and its signature cross the network "
            "unencrypted, so use it on a private network only"
        ]
    return []


def _models(settings: GolemSettings) -> list[str]:
    router = ModelRouter(settings)
    names: list[str] = [*([router.default] if router.default else []), *router.profiles()]
    names = list(dict.fromkeys(names))
    if not names:
        return ["config.toml: no model is configured; set default_model and a provider"]
    problems: list[str] = []
    for name in names:
        try:
            resolved = router.resolve(name)
        except ModelConfigError as exc:
            problems.append(f"model {name}: {exc}")
            continue
        provider = settings.providers.get(resolved.provider_name)
        if resolved.provider.kind == "ollama" and (provider is None or provider.base_url is None):
            problems.append(
                f"model {name}: provider {resolved.provider_name} has no endpoint; serve mode "
                f"starts no local server, so set [providers.{resolved.provider_name}] base_url"
            )
    return problems


def _secrets(settings: GolemSettings) -> list[str]:
    """Secrets the settings name and the environment does not hold."""
    store = _store()
    problems: list[str] = []
    for server, mcp in sorted(settings.mcp.items()):
        if mcp.enabled is False:
            continue
        problems.extend(_missing(store, mcp.secrets, f"mcp.{server}"))
    for source, data in sorted(settings.data.sources.items()):
        if data.password is not None:
            name = data.password.removeprefix("keychain:")
            problems.extend(_missing(store, [name], f"data.{source}"))
    router = ModelRouter(settings)
    used = {_provider(router, name) for name in [router.default, *router.profiles()] if name}
    for name in sorted(provider for provider in used if provider is not None):
        provider = router.provider(name)
        if provider is None or provider.api_key_env is None:
            continue
        if os.environ.get(provider.api_key_env, "").strip() or is_stored(store, f"provider/{name}"):
            continue
        problems.append(
            f"provider {name}: no key; set {provider.api_key_env} "
            f"(or {_where(store, f'provider/{name}')})"
        )
    return problems


def _provider(router: ModelRouter, name: str) -> str | None:
    try:
        return router.resolve(name).provider_name
    except ModelConfigError:
        return None


def _store() -> EnvSecrets:
    """The read-only store a serve golem uses: files first, then variables."""
    store = secret_store(SERVE)
    assert isinstance(store, EnvSecrets)
    return store


def _where(store: EnvSecrets, name: str) -> str:
    return f"the file {store.directory / store.filename(name)} or {store.variable(name)}"


def _missing(store: EnvSecrets, names: list[str], where: str) -> list[str]:
    lines: list[str] = []
    for name in names:
        found = store.locate(name)
        if found.source != "missing":
            continue
        note = "" if found.problem is None else f"; {found.problem}"
        lines.append(f"{where}: secret {name} is not set (set {_where(store, name)}{note})")
    return lines


def _files(folder: Path, suffix: str) -> list[Path]:
    try:
        children = sorted(folder.iterdir())
    except OSError:
        return []
    return [
        child
        for child in children
        if child.suffix == suffix and not child.name.startswith((".", "_")) and child.is_file()
    ]


def _first_line(text: str) -> str:
    return next((line.strip() for line in text.splitlines() if line.strip()), "invalid")


def _last_line(text: str) -> str:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return lines[-1] if lines else "invalid"
