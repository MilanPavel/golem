"""Runs the MCP servers from ``[mcp.<name>]`` and decides which session sees which.

Where servers come from:

- The user's ``config.toml``. ``enabled = true`` servers start with the
  daemon and every session gets their tools. ``"on_demand"`` servers start
  the first time a session turns one on with ``/mcp enable``, and only
  those sessions get them. ``false`` ones never start.
- A project's ``.golem/config.toml``, for sessions in that folder, when the
  folder is in ``trusted_projects``: a project names programs to run, so an
  untrusted one cannot. A project server takes the place of the user's
  server of the same name in that folder.

Each server runs in a loop. It starts, answers a ``ping`` every
``health_seconds``, and when it exits or stops answering it is ``failed``
and starts again after a wait that doubles from ``backoff_first`` up to
``backoff_max``, and goes back to the first after a minute of running.
A changed ``[mcp.*]`` table restarts that server, without a daemon restart.

A hosted server that signs in with OAuth (``oauth`` in its table, or a stored
``mcp/<name>-oauth`` item) is ``needs_auth`` when it has no usable token. It does
not start again by itself: :meth:`login` signs in, and then it starts.

Servers start in the background, so the daemon answers at once. A model
call waits up to ``prepare_seconds`` for a server its session needs that is
still starting, so the first message after ``/mcp enable`` can use it.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import json
import logging
import os
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel

from golem.config import McpServers, McpServerSettings, load_mcp
from golem.mcp import oauth
from golem.mcp.catalog import load_catalog
from golem.mcp.client import CallResult, McpClient, McpError
from golem.mcp.launch import Secrets, find_command, transport_for
from golem.mcp.probe import DEFAULT_TIMEOUTS, ProbeResult, Step, Timeouts, probe
from golem.mcp.tools import mcp_tools, tool_name
from golem.mcp.transport import HttpTransport
from golem.secrets import SecretStore, SecretStoreError, is_stored
from golem.tokens import CHARS_PER_TOKEN
from golem.tools.mcp_enable import MCP_ENABLE
from golem.tools.registry import Tool, ToolScope
from golem_protocol.commands import (
    McpLoginDone,
    McpLogLine,
    McpServer,
    McpServerLog,
    McpServerState,
)
from golem_protocol.rpc import (
    McpLoginDoneNotification,
    McpServerLogNotification,
    McpServerStatusNotification,
)

log = logging.getLogger(__name__)

START_SECONDS = 60.0
"""How long a server may take to answer ``initialize``. ``npx`` may download it first."""
LIST_SECONDS = 30.0
STABLE_SECONDS = 60.0
LOG_LINES = 500
OFFER_CHARS = 110
"""The most of a description the model's list of servers it can turn on shows."""
REDACTED = "•••"

Broadcast = Callable[[BaseModel], None]


class McpServerError(Exception):
    """A request named a server the session does not have, or asked what it cannot do."""


@dataclass(frozen=True, slots=True)
class Timing:
    """How often and how long the supervisor waits. Tests make it fast."""

    backoff_first: float = 1.0
    backoff_max: float = 60.0
    health_seconds: float = 30.0
    reload_seconds: float = 2.0
    prepare_seconds: float = 10.0
    ping_seconds: float = 10.0
    http_ping_misses: int = 3
    """Pings an HTTP server may miss in a row before it counts as down. A request over the
    network is lost or slow now and then; a program on a pipe is not."""
    reconnect_seconds: float = 15.0
    """How long a call to a tool of an HTTP server that is reconnecting waits for it."""
    log_batch_seconds: float = 0.25
    login_seconds: float = oauth.LOGIN_SECONDS


DEFAULT_TIMING = Timing()


@dataclass(frozen=True, slots=True)
class ListedTool:
    """One tool of a running server. A ``hidden`` one is kept from the model by ``tools``."""

    name: str
    description: str
    hidden: bool
    schema_tokens: int
    input_schema: dict[str, Any] | None = None
    read_only: bool = False


@dataclass
class _Server:
    name: str
    project: Path | None
    settings: McpServerSettings
    status: McpServer
    client: McpClient | None = None
    tools: list[Tool[Any]] = field(default_factory=list[Tool[Any]])
    hidden: list[Tool[Any]] = field(default_factory=list[Tool[Any]])
    read_only: set[str] = field(default_factory=set[str])
    """Names of the tools, shown or hidden, that the server marks ``readOnlyHint``."""
    task: asyncio.Task[None] | None = None
    # The log outlives a restart, and a changed config table keeps it too.
    log: deque[McpLogLine] = field(default_factory=lambda: deque(maxlen=LOG_LINES))
    unsent: list[McpLogLine] = field(default_factory=list[McpLogLine])
    flushing: bool = False
    redact: list[str] = field(default_factory=list[str])
    needs_auth: bool = False
    """Set when the last run ended because the sign-in is missing or cannot be renewed."""
    authenticate: str | None = None
    """The ``WWW-Authenticate`` header of its last 401, which helps find where to sign in."""
    login_task: asyncio.Task[None] | None = None
    instructions: str | None = None
    """The server's own ``instructions`` from the last ``initialize``. Kept across restarts."""

    @property
    def on_demand(self) -> bool:
        return self.settings.enabled == "on_demand"


class McpSupervisor:
    """The MCP servers, as a :class:`~golem.tools.registry.ToolSource`.

    :meth:`start` once, :meth:`aclose` on shutdown. ``user_config`` is read
    again when it changes. ``trusted`` says whether a project folder may
    start its own servers, and ``secrets`` reads ``keychain:mcp/…`` values.
    """

    def __init__(
        self,
        servers: McpServers,
        *,
        user_config: Path | None = None,
        trusted: Callable[[Path], bool] = lambda _root: False,
        secrets: Secrets = lambda _name: None,
        broadcast: Broadcast | None = None,
        environ: Mapping[str, str] | None = None,
        timing: Timing = DEFAULT_TIMING,
        store: SecretStore | None = None,
        http: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.broadcast: Broadcast = broadcast or (lambda _notification: None)
        self._user_config = user_config
        self._trusted = trusted
        self._secrets = secrets
        self._environ = dict(os.environ if environ is None else environ)
        self._timing = timing
        self._store = store
        self._http = http
        self._oauth_client: httpx.AsyncClient | None = None
        self._servers: dict[tuple[str, Path | None], _Server] = {}
        self._projects: set[Path] = set()
        self._stamps: dict[Path, tuple[int, int] | None] = {}
        self._background: set[asyncio.Task[None]] = set()
        # Servers being stopped. Shutdown waits for these instead of cancelling them.
        self._stopping: set[asyncio.Task[None]] = set()
        self._started = False
        if user_config is not None:
            self._stamps[user_config] = _stamp(user_config)
        self._replace(None, servers)

    def start(self) -> None:
        """Start the user's always-on servers, and watch the config files."""
        self._started = True
        for server in list(self._servers.values()):
            if server.project is None and server.settings.enabled is True:
                self._start(server)
        self._spawn(self._watch(), "mcp-watch")

    def tools(self, scope: ToolScope) -> list[Tool[Any]]:
        found = [tool for server in self._visible(scope) for tool in server.tools]
        # The model can ask for a server only while there is one to ask for.
        return [*found, MCP_ENABLE] if self.offers(scope) else found

    def offers(self, scope: ToolScope) -> list[tuple[str, str]]:
        """``(name, description)`` of each on-demand server the model may turn on in ``scope``.

        The description is the catalog's, or the first line of the server's own
        ``instructions`` from the last time it ran, cut short. It may be empty.
        """
        return [
            (server.name, _describe(server))
            for server in self._shown(scope.root)
            if server.on_demand and server.settings.auto_enable and server.name not in scope.enabled
        ]

    def tool_names(self, scope: ToolScope, name: str) -> list[str]:
        """The names of the tools of server ``name`` that the model gets in ``scope``."""
        return [tool.name for tool in self._find(scope, name).tools]

    def state_of(self, scope: ToolScope, name: str) -> McpServer:
        return self._find(scope, name).status

    async def prepare(self, scope: ToolScope) -> None:
        servers = self._visible(scope)
        for server in servers:
            self._start(server)
        deadline = time.monotonic() + self._timing.prepare_seconds
        while any(server.status.state == "starting" for server in servers):
            if time.monotonic() >= deadline:
                return
            await asyncio.sleep(0.05)

    def start_for(self, scope: ToolScope) -> None:
        """Start what ``scope`` needs, without waiting for it."""
        for server in self._visible(scope):
            self._start(server)

    def statuses(self, scope: ToolScope | None = None) -> list[McpServer]:
        """The user's servers, and with ``scope`` its project's, saying which it has on."""
        if scope is None:
            return [server.status for server in self._shown(None)]
        on = {id(server) for server in self._visible(scope)}
        return [
            server.status.model_copy(update={"enabled": id(server) in on})
            for server in self._shown(scope.root)
        ]

    def check_toggle(self, scope: ToolScope, name: str) -> None:
        """Raises :class:`McpServerError` unless ``name`` is an on-demand server here."""
        server = self._find(scope, name)
        if server.settings.enabled is True:
            raise McpServerError(
                f'{name} is on for every session; set enabled = "on_demand" to choose per session'
            )
        if server.settings.enabled is False:
            raise McpServerError(f"{name} is turned off in config.toml (enabled = false)")

    def tool_list(self, scope: ToolScope, name: str) -> list[ListedTool]:
        """Each running tool of server ``name``, the hidden ones too, marked."""
        server = self._find(scope, name)
        return [
            ListedTool(
                tool.name,
                tool.description,
                hidden,
                _tool_tokens(tool),
                None if tool.parameters is None else dict(tool.parameters),
                tool.name in server.read_only,
            )
            for hidden, tools in ((False, server.tools), (True, server.hidden))
            for tool in tools
        ]

    def allowed_servers(self, root: Path | None) -> list[str]:
        """Names of the servers with ``approval = "allow"`` that ``root`` sees.

        A project's server counts only when the project is trusted, which
        :meth:`_shown` already checks.
        """
        return [server.name for server in self._shown(root) if server.settings.approval == "allow"]

    def read_only_tools(self, root: Path | None) -> dict[str, list[str]]:
        """For each server with ``approval = "read-only"`` that ``root`` sees, its running
        tools the server marks ``readOnlyHint``, by the name the model sees.

        Only a tool that is shown can be called, so a hidden one is left out.
        """
        return {
            server.name: [tool.name for tool in server.tools if tool.name in server.read_only]
            for server in self._shown(root)
            if server.settings.approval == "read-only"
        }

    def has_command(self, program: str) -> bool:
        """Whether ``program`` is where a server would find it, on the launch search path."""
        return find_command(program, self._environ) is not None

    def settings(self, scope: ToolScope, name: str) -> McpServerSettings:
        """The settings of server ``name``, as ``scope`` sees it."""
        return self._find(scope, name).settings

    async def test(
        self,
        settings: McpServerSettings,
        *,
        sent: Mapping[str, str],
        keychain: bool,
        project: Path | None = None,
        progress: Callable[[Step], None] | None = None,
        timeouts: Timeouts = DEFAULT_TIMEOUTS,
    ) -> ProbeResult:
        """Try ``settings`` as the supervisor would, saving nothing. See :mod:`golem.mcp.probe`.

        ``sent`` secrets are used for this one test. ``keychain`` lets the test read the
        Keychain for the others, which only a server that is already saved may do: a
        config that is not saved could point a stored secret at any address.
        """
        secrets: Secrets = self._secrets if keychain else (lambda _ref: None)
        return await probe(
            settings,
            self._environ,
            secrets,
            sent=sent,
            project=project,
            progress=progress,
            timeouts=timeouts,
        )

    def logs(self, scope: ToolScope, name: str, limit: int) -> list[McpLogLine]:
        """The last ``limit`` log lines of server ``name``, oldest first."""
        return list(self._find(scope, name).log)[-limit:]

    async def call(
        self, scope: ToolScope, name: str, tool: str, arguments: Mapping[str, object]
    ) -> CallResult:
        """Run ``tool`` (the server's own name for it) once, for a person who pressed Run.

        It is not a model's call: no session records it. Raises
        :class:`McpServerError` when the server is not running, and
        :class:`McpError` when it does not answer in time.
        """
        server = self._find(scope, name)
        client = server.client
        if client is None or server.status.state != "running":
            raise McpServerError(f"{name} is not running")
        return await client.call_tool(tool, arguments, float(server.settings.timeout_seconds))

    def restart(self, scope: ToolScope, name: str) -> McpServer:
        """Start server ``name`` again now, or start it when it has not started yet."""
        server = self._find(scope, name)
        if server.settings.enabled is False:
            raise McpServerError(f"{name} is turned off; enable it first")
        self._restart(server)
        return server.status

    def config_file(self, scope: ToolScope, name: str) -> Path:
        """The file that names server ``name``, for editing it."""
        server = self._find(scope, name)
        if server.project is not None:
            return _project_config(server.project)
        if self._user_config is None:
            raise McpServerError(f"{name} has no config file to edit")
        return self._user_config

    def config_files(self, name: str) -> list[Path]:
        """Every file that names a server called ``name``, the user's first."""
        found = [
            (project is not None, _project_config(project) if project else self._user_config)
            for (server, project) in self._servers
            if server == name
        ]
        return [path for _, path in sorted(found, key=lambda item: item[0]) if path is not None]

    def status(self, scope: ToolScope, name: str) -> McpServer:
        found = [status for status in self.statuses(scope) if status.name == name]
        if not found:
            raise McpServerError(f"no MCP server named {name}")
        return found[0]

    def reload(self, path: Path) -> None:
        """Apply ``path``'s ``[mcp.*]`` tables now, without waiting for the watcher."""
        self._stamps[path] = _stamp(path)
        project = None if path == self._user_config else path.parent.parent
        try:
            servers = load_mcp(path)
        except (OSError, ValueError) as exc:
            log.warning("%s has invalid MCP servers, keeping the last good ones: %s", path, exc)
            return
        log.info("reloading MCP servers from %s", path)
        self._replace(project, servers)

    def secret_names(self) -> list[str]:
        """Every ``mcp/…`` secret a known server names."""
        return sorted(
            {name for server in self._servers.values() for name in server.settings.secrets}
        )

    def secret_changed(self, name: str) -> None:
        """Start again every running server that uses secret ``name``."""
        for server in list(self._servers.values()):
            if name in server.settings.secrets and server.task is not None:
                self._restart(server)

    async def login(self, scope: ToolScope, name: str) -> str:
        """Start signing in to server ``name``. Returns the address for the browser.

        The listener waits in the background. When the browser comes back the tokens
        are stored, ``mcp.login.done`` is sent, and the server starts again. Raises
        :class:`McpServerError` when the server does not sign in with OAuth or the
        sign-in cannot start.
        """
        server = self._find(scope, name)
        url = self._oauth_url(server)
        if server.settings.enabled is False:
            raise McpServerError(f"{name} is turned off; enable it first")
        await self._cancel_login(server)
        settings = server.settings.oauth
        try:
            attempt = await oauth.begin(
                url,
                server.authenticate,
                self._oauth_http(),
                client_id=None if settings is None else settings.client_id,
                scopes=None if settings is None or not settings.scopes else list(settings.scopes),
                timeout=self._timing.login_seconds,
            )
        except oauth.OAuthError as exc:
            raise McpServerError(str(exc)) from exc
        self._log(server, "event", "signing in")
        task = asyncio.create_task(self._finish_login(server, attempt), name=f"mcp-{name}-login")
        server.login_task = task
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return attempt.url

    async def logout(self, scope: ToolScope, name: str) -> McpServer:
        """Delete server ``name``'s sign-in and stop it. It is ``needs_auth`` until the next one."""
        server = self._find(scope, name)
        self._oauth_url(server)
        store = self._store
        assert store is not None
        await self._cancel_login(server)
        try:
            await asyncio.to_thread(oauth.forget, store, name)
        except (SecretStoreError, OSError) as exc:
            raise McpServerError(f"cannot delete the sign-in from the Keychain: {exc}") from exc
        self._stop_soon(server)
        server.needs_auth = True
        self._set(server, "needs_auth", error="signed out")
        return server.status

    def _oauth_url(self, server: _Server) -> str:
        if server.settings.url is None:
            raise McpServerError(f"{server.name} is not a hosted server, so it has no sign-in")
        if self._store is None:
            raise McpServerError("this daemon has no key store, so it cannot keep a sign-in")
        return server.settings.url

    def _oauth_http(self) -> httpx.AsyncClient:
        if self._oauth_client is None:
            self._oauth_client = oauth.new_client(self._http)
        return self._oauth_client

    def _signs_in(self, server: _Server) -> bool:
        """Whether ``server`` is a hosted server that signs in with OAuth. Reads the Keychain."""
        if server.settings.url is None or self._store is None:
            return False
        if server.settings.oauth is not None:
            return True
        return is_stored(self._store, oauth.secret_name(server.name))

    async def _cancel_login(self, server: _Server) -> None:
        task, server.login_task = server.login_task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _finish_login(self, server: _Server, attempt: oauth.Login) -> None:
        store = self._store
        assert store is not None
        try:
            tokens = await attempt.finish()
            await asyncio.to_thread(oauth.save, store, server.name, tokens)
        except asyncio.CancelledError:
            await attempt.cancel()
            raise
        except (oauth.OAuthError, SecretStoreError, OSError) as exc:
            self._log(server, "event", f"sign-in failed: {exc}")
            self._login_done(server, ok=False, error=str(exc))
            return
        self._log(server, "event", "signed in")
        if self._servers.get((server.name, server.project)) is server:
            self._restart(server)
        self._login_done(server, ok=True)

    def _login_done(self, server: _Server, *, ok: bool, error: str | None = None) -> None:
        done = McpLoginDone(
            name=server.name,
            project=None if server.project is None else str(server.project),
            ok=ok,
            error=error,
        )
        try:
            self.broadcast(McpLoginDoneNotification(params=done))
        except Exception:
            log.debug("broadcast failed", exc_info=True)

    async def aclose(self) -> None:
        tasks = [*self._background, *(s.task for s in self._servers.values() if s.task)]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # A stop cancelled halfway leaves its server running, with nobody to wait for it.
        await asyncio.gather(*self._stopping, return_exceptions=True)
        clients = [server.client for server in self._servers.values() if server.client]
        await asyncio.gather(*(client.close() for client in clients), return_exceptions=True)
        if self._oauth_client is not None:
            await self._oauth_client.aclose()

    def _find(self, scope: ToolScope, name: str) -> _Server:
        server = {server.name: server for server in self._shown(scope.root)}.get(name)
        if server is None:
            raise McpServerError(f"no MCP server named {name}")
        return server

    def _visible(self, scope: ToolScope) -> list[_Server]:
        """The servers whose tools ``scope`` gets, started or not."""
        return [
            server
            for server in self._shown(scope.root)
            if server.settings.enabled is True
            or (server.on_demand and server.name in scope.enabled)
        ]

    def _shown(self, root: Path | None) -> list[_Server]:
        """The user's servers, with a trusted ``root``'s in place of the same names."""
        found = {
            name: server for (name, project), server in self._servers.items() if project is None
        }
        if root is not None and self._trusted(root):
            self._attach(root)
            for (name, project), server in self._servers.items():
                if project == root:
                    found[name] = server
        return [found[name] for name in sorted(found)]

    def _attach(self, root: Path) -> None:
        if root in self._projects:
            return
        self._projects.add(root)
        path = _project_config(root)
        self._stamps[path] = _stamp(path)
        try:
            servers = load_mcp(path)
        except (OSError, ValueError) as exc:
            log.warning("%s has invalid MCP servers: %s", path, exc)
            return
        self._replace(root, servers)

    def _replace(self, project: Path | None, servers: McpServers) -> None:
        """Make ``project``'s servers (the user's for None) match ``servers``."""
        kept: dict[tuple[str, Path | None], deque[McpLogLine]] = {}
        for (name, owner), server in list(self._servers.items()):
            if owner != project:
                continue
            settings = servers.get(name)
            if settings == server.settings:
                continue
            self._stop_soon(server)
            del self._servers[(name, owner)]
            if settings is None:
                log.info("mcp server %s was removed", name)
            else:
                kept[(name, owner)] = server.log
        for name, settings in sorted(servers.items()):
            if (name, project) in self._servers:
                continue
            server = _Server(
                name=name,
                project=project,
                settings=settings,
                status=McpServer(
                    name=name,
                    state=_idle_state(settings),
                    command=settings.target,
                    project=None if project is None else str(project),
                    on_demand=settings.enabled == "on_demand",
                    approval=settings.approval,
                    config=self._config_label(project),
                ),
            )
            if (name, project) in kept:
                server.log = kept[(name, project)]
            self._servers[(name, project)] = server
            if self._started and settings.enabled is True:
                self._start(server)
            else:
                self._set(server, server.status.state)

    def _config_label(self, project: Path | None) -> str | None:
        if project is not None:
            return str(_project_config(project))
        return None if self._user_config is None else str(self._user_config)

    def _start(self, server: _Server) -> None:
        if server.task is not None or server.settings.enabled is False:
            return
        self._log(server, "event", "starting")
        self._set(server, "starting")
        server.task = asyncio.create_task(self._run(server), name=f"mcp-{server.name}")

    def _restart(self, server: _Server) -> None:
        self._stop_soon(server)
        server.task = None
        self._start(server)

    def _stop_soon(self, server: _Server) -> None:
        task, client = server.task, server.client
        server.task, server.client, server.tools, server.hidden = None, None, [], []
        server.read_only = set()

        async def stop() -> None:
            if task is not None:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            if client is not None:
                await client.close()

        if task is not None or client is not None:
            self._spawn(stop(), f"mcp-{server.name}-stop", stopping=True)

    async def _run(self, server: _Server) -> None:
        delay = self._timing.backoff_first
        while True:
            began = time.monotonic()
            reason = await self._serve(server)
            if server.needs_auth:
                # Nothing retries until the person signs in again.
                log.info("mcp server %s needs a sign-in: %s", server.name, reason)
                self._set(server, "needs_auth", error=reason)
                return
            if time.monotonic() - began >= STABLE_SECONDS:
                delay = self._timing.backoff_first
            log.warning("mcp server %s failed: %s; trying again in %gs", server.name, reason, delay)
            self._set(server, "failed", error=reason, retry=delay)
            await asyncio.sleep(delay)
            delay = min(delay * 2, self._timing.backoff_max)
            self._log(server, "event", "starting")
            self._set(server, "starting")

    async def _serve(self, server: _Server) -> str:
        """Run the server once, until it exits or stops answering. Returns why it went down."""
        transport = None
        server.needs_auth = False
        try:
            server.redact = await asyncio.to_thread(self._secret_values, server)
            signs_in = await asyncio.to_thread(self._signs_in, server)
            assert not signs_in or self._store is not None
            tokens = (
                oauth.TokenSource(server.name, self._store, self._oauth_http())
                if signs_in and self._store is not None
                else None
            )
            transport = await asyncio.to_thread(
                transport_for,
                server.settings,
                self._environ,
                self._secrets,
                project=server.project,
                on_stderr=lambda text: self._log(server, "stderr", text),
                tokens=tokens,
                http=self._http,
            )
            client = McpClient(transport, on_tools_changed=lambda: self._relist_soon(server))
            server.client = client
            await client.start(START_SECONDS)
            server.instructions = client.instructions
            await self._list(server, client)
            return await self._watch_health(client, misses=self._ping_misses(transport))
        except McpError as exc:
            return str(exc)
        except Exception as exc:
            log.exception("mcp server %s broke", server.name)
            return f"{type(exc).__name__}: {exc}"
        finally:
            if isinstance(transport, HttpTransport):
                server.needs_auth = transport.needs_auth
                server.authenticate = transport.authenticate or server.authenticate
            if not isinstance(transport, HttpTransport) or server.needs_auth:
                # A program that ended has no tools. An HTTP server is only out of reach for
                # now: its tools stay, and a call waits for the next connection.
                server.tools, server.hidden = [], []
                server.read_only = set()
            if server.client is not None:
                await server.client.close()
                server.client = None

    def _ping_misses(self, transport: object) -> int:
        return self._timing.http_ping_misses if isinstance(transport, HttpTransport) else 1

    async def _watch_health(self, client: McpClient, misses: int = 1) -> str:
        """Ping until the server goes away. ``misses`` unanswered pings in a row end it.

        A server that answers ``ping`` with an error (it does not know the method) is alive,
        and is not asked again.
        """
        closed = asyncio.create_task(client.wait_closed())
        missed = 0
        pings = True
        try:
            while True:
                done, _ = await asyncio.wait({closed}, timeout=self._timing.health_seconds)
                if done:
                    return closed.result()
                if not pings:
                    continue
                try:
                    pings = await client.ping(self._timing.ping_seconds)
                    missed = 0
                except McpError as exc:
                    missed += 1
                    if missed >= misses or closed.done():
                        return f"the server stopped answering: {exc}"
                    log.info("mcp ping missed (%d of %d): %s", missed, misses, exc)
        finally:
            closed.cancel()

    async def _list(self, server: _Server, client: McpClient) -> None:
        timeout = float(server.settings.timeout_seconds)

        async def call(name: str, arguments: Mapping[str, object]) -> CallResult:
            now = await self._connected(server)
            return await now.call_tool(name, arguments, timeout)

        listed = await client.list_tools(LIST_SECONDS)
        wanted = server.settings.tools
        server.tools = mcp_tools(server.name, [t for t in listed if wanted.allows(t.name)], call)
        shown = {tool.name for tool in server.tools}
        server.hidden = [
            tool for tool in mcp_tools(server.name, listed, call) if tool.name not in shown
        ]
        server.read_only = {tool_name(server.name, t.name) for t in listed if t.read_only}
        log.info("mcp server %s is running with %d tools", server.name, len(server.tools))
        self._set(server, "running")

    async def _connected(self, server: _Server) -> McpClient:
        """The client of ``server``, waiting a while for a reconnect that is under way."""
        deadline = time.monotonic() + self._timing.reconnect_seconds
        while True:
            client = server.client
            if client is not None and server.status.state == "running":
                return client
            if server.status.state in ("needs_auth", "disabled") or time.monotonic() >= deadline:
                raise McpError(self._not_connected(server))
            await asyncio.sleep(0.05)

    @staticmethod
    def _not_connected(server: _Server) -> str:
        why = server.status.error or {
            "starting": "it is still starting",
            "idle": "it has not started",
        }.get(server.status.state, server.status.state)
        return f"MCP server {server.name!r} is not connected: {why}"

    def unavailable(self, scope: ToolScope, name: str) -> str | None:
        """Why tool ``name`` is missing when it belongs to a server of ``scope`` that is down."""
        for server in self._visible(scope):
            if name.startswith(f"mcp__{server.name}__") and server.status.state != "running":
                return self._not_connected(server)
        return None

    def _relist_soon(self, server: _Server) -> None:
        client = server.client

        async def relist() -> None:
            if client is not None:
                with contextlib.suppress(McpError):
                    await self._list(server, client)

        self._spawn(relist(), f"mcp-{server.name}-relist")

    async def _watch(self) -> None:
        """Read a config file again when it changes, and apply its ``[mcp.*]`` tables."""
        while True:
            await asyncio.sleep(self._timing.reload_seconds)
            for path, before in list(self._stamps.items()):
                if _stamp(path) != before:
                    self.reload(path)

    def _set(
        self,
        server: _Server,
        state: McpServerState,
        *,
        error: str | None = None,
        retry: float | None = None,
    ) -> None:
        running = state == "running"
        self._lifecycle(server, state, error, retry, len(server.tools))
        server.status = server.status.model_copy(
            update={
                "state": state,
                "tools": [tool.name for tool in server.tools] if running else [],
                "schema_tokens": _schema_tokens(server.tools) if running else None,
                "tools_hidden": len(server.hidden) if running else 0,
                "approval": server.settings.approval,
                "error": error,
                "retry_seconds": retry,
            }
        )
        try:
            self.broadcast(McpServerStatusNotification(params=server.status))
        except Exception:
            log.debug("broadcast failed", exc_info=True)

    def _secret_values(self, server: _Server) -> list[str]:
        """The values of the secrets ``server`` names, longest first, to keep out of its log."""
        values: list[str] = []
        for ref in server.settings.secrets:
            value = self._secrets(ref)
            if value:
                values.append(value)
        return sorted(values, key=len, reverse=True)

    def _log(self, server: _Server, kind: Literal["stderr", "event"], text: str) -> None:
        for value in server.redact:
            text = text.replace(value, REDACTED)
        line = McpLogLine(ts=time.time(), kind=kind, text=text)
        server.log.append(line)
        server.unsent.append(line)
        if not server.flushing:
            server.flushing = True
            try:
                asyncio.get_running_loop().call_later(
                    self._timing.log_batch_seconds, self._flush_log, server
                )
            except RuntimeError:
                server.flushing = False

    def _flush_log(self, server: _Server) -> None:
        """Send what was logged since the last batch, as one notification."""
        server.flushing = False
        lines, server.unsent = server.unsent, []
        if not lines:
            return
        project = None if server.project is None else str(server.project)
        batch = McpServerLog(name=server.name, project=project, lines=lines)
        try:
            self.broadcast(McpServerLogNotification(params=batch))
        except Exception:
            log.debug("broadcast failed", exc_info=True)

    def _lifecycle(
        self,
        server: _Server,
        state: McpServerState,
        error: str | None,
        retry: float | None,
        tools: int,
    ) -> None:
        if state == "running":
            self._log(server, "event", f"running ({tools} tool{'' if tools == 1 else 's'})")
        elif state == "needs_auth":
            self._log(server, "event", f"needs sign-in: {error}")
        elif state == "failed":
            self._log(server, "event", f"failed: {error}")
            if retry is not None:
                self._log(server, "event", f"retry in {retry:g} s")

    def _spawn(self, work: Any, name: str, *, stopping: bool = False) -> None:
        task: asyncio.Task[None] = asyncio.create_task(work, name=name)
        tasks = self._stopping if stopping else self._background
        tasks.add(task)
        task.add_done_callback(tasks.discard)


def _describe(server: _Server) -> str:
    """What the model is told a server is for, in at most :data:`OFFER_CHARS` characters."""
    text = next((e.description for e in _catalog() if e.name == server.name), "")
    if not text and server.instructions:
        text = next((line.strip() for line in server.instructions.splitlines() if line.strip()), "")
    text = " ".join(text.split())
    return text if len(text) <= OFFER_CHARS else text[: OFFER_CHARS - 1].rstrip() + "…"


@functools.cache
def _catalog() -> tuple[Any, ...]:
    try:
        return tuple(load_catalog())
    except ValueError:
        return ()


def _idle_state(settings: McpServerSettings) -> McpServerState:
    if settings.enabled is False:
        return "disabled"
    return "idle" if settings.enabled == "on_demand" else "starting"


def _schema_tokens(tools: list[Tool[Any]]) -> int:
    """Roughly what the schemas cost in a prompt: four characters a token."""
    return sum(len(json.dumps(tool.schema())) for tool in tools) // CHARS_PER_TOKEN


def _tool_tokens(tool: Tool[Any]) -> int:
    return len(json.dumps(tool.schema())) // CHARS_PER_TOKEN


def _project_config(root: Path) -> Path:
    return root / ".golem" / "config.toml"


def _stamp(path: Path) -> tuple[int, int] | None:
    try:
        info = path.stat()
    except OSError:
        return None
    return info.st_mtime_ns, info.st_size


__all__ = ["ListedTool", "McpServerError", "McpSupervisor", "Timing"]
