"""What kind of golem this is, and what that kind may do (Phase 21, serve mode).

One setting, ``mode`` in ``config.toml`` or ``GOLEM_MODE``, picks a row of
:data:`MODES`. The rest of the daemon asks the :class:`Capabilities` (``caps.shell``,
``caps.edit_settings``, ...) and never compares the mode string itself.
"""

from __future__ import annotations

from dataclasses import dataclass

from golem.config import GolemSettings, Mode
from golem.secrets import EnvSecrets, KeychainSecrets, SecretStore, reads_environment


@dataclass(frozen=True, slots=True)
class Capabilities:
    """The table row of one mode."""

    name: Mode
    shell: bool
    """``shell``, ``write_file``, ``edit_file``, change sets and worktrees."""
    edit_settings: bool
    """Settings, agents, skills, workflows, routines and MCP servers over RPC."""
    keychain: bool
    """The OS credential store."""
    local_models: bool
    """Install or start a local model server (Ollama)."""
    devices: bool
    """Relay, pairing, devices and notifications."""
    triggers: bool
    """The routines' scheduler and file watcher."""
    wait_for_ask: bool
    """An ``ask`` waits for a person. When false it is denied at once."""
    unlimited: bool
    """No ``[serve.limits]``: nobody is counted or held to a daily amount. True only for you."""
    silent: bool
    """No ``[serve.webhooks]``: golem tells no app when a run ends. True only for you."""
    files: bool = True
    """Clients may upload files (``file.begin``...). A serve golem takes none yet (27.27)."""


PERSONAL = Capabilities(
    name="personal",
    shell=True,
    edit_settings=True,
    keychain=True,
    local_models=True,
    devices=True,
    triggers=True,
    wait_for_ask=True,
    unlimited=True,
    silent=True,
)

SERVE = Capabilities(
    name="serve",
    shell=False,
    edit_settings=False,
    keychain=False,
    local_models=False,
    devices=False,
    triggers=False,
    wait_for_ask=False,
    unlimited=False,
    silent=False,
    files=False,
)

MODES: dict[Mode, Capabilities] = {"personal": PERSONAL, "serve": SERVE}

REFUSED_IN_SERVE = -32028
"""The one error code for a call a serve golem refuses."""

EDIT_METHODS = frozenset(
    {
        "config.raw.set",
        "config.raw.set_protected",
        "policy.update",
        "policy.remove",
        "auth.set",
        "auth.remove",
        "mcp.add",
        "mcp.remove",
        "mcp.update",
        "mcp.enable",
        "mcp.disable",
        "mcp.set_enabled",
        "mcp.login",
        "mcp.logout",
        "mcp.import.apply",
        "agents.save",
        "agents.copy",
        "agents.delete",
        "agents.set_wish",
        "agents.keep",
        "agents.set_limits",
        "agents.set_default_limits",
        "skill.write",
        "skill.write_protected",
        "skill.create",
        "skill.create_protected",
        "skill.set_disabled",
        "workflow.save",
        "workflow.create",
        "workflow.edit_step",
        "workflow.add_starter",
        "workflow.open_folder",
        "workflow.close_folder",
        "routine.update",
        "routine.remove",
        "routing.set",
        "chat.set",
        "notifications.set",
        "ollama.settings.set",
        "omlx.settings.set",
        "data.add",
        "data.update",
        "data.remove",
        "data.queries.save",
        "data.queries.remove",
        "data.notes.set",
        "data.extension.install",
        "model.options.set",
        "model.set_default",
        "model.star",
        "permissions.set_mode",
        "evals.apply",
        "memory.settings",
        "routine.run",
    }
)
"""The RPC methods that change settings, agents, skills, workflows, routines or MCP servers."""

CHANGE_METHODS = frozenset({"changes.commit", "changes.revert", "helper.apply"})
"""The RPC methods that write files for a change set."""

CLAUDE_CODE_METHODS = frozenset(
    {
        "claude.hook",
        "claude.settings.get",
        "claude.settings.set",
        "claude.hooks.status",
        "claude.hooks.install",
        "claude.hooks.remove",
        "claude.continue",
    }
)
"""The RPC methods for Claude Code sessions on this machine (ADR-065). A serve golem has no
shell, so it refuses them: Claude Code is a local program that runs its own tools."""

FILE_METHODS = frozenset(
    {
        "file.begin",
        "file.chunk",
        "file.commit",
        "file.abort",
        "file.add_path",
        "file.fetch",
        "file.outlook",
        "file.look",
        "file.usage",
    }
)
"""The RPC methods that give golem a file and read it back. A serve golem refuses them for now."""

LOCAL_MODEL_METHODS = frozenset(
    {
        "ollama.install",
        "ollama.install_cancel",
        "ollama.start",
        "engine.install",
        "engine.install_cancel",
        "engine.start",
        "runtime.install",
        "runtime.install_cancel",
        "model.pull",
        "model.pull_cancel",
        "model.pull_cleanup",
        "model.delete",
        "model.load",
        "model.loaded",
        "model.unload",
        "model.pin",
    }
)
"""The RPC methods that install or start a local model server, or pull a model into it."""

DEVICE_METHODS = frozenset(
    {
        "relay.sign",
        "relay.dh",
        "device.sync",
        "device.pair.request",
        "device.list",
        "device.pair.begin",
        "device.pair.confirm",
        "device.rename",
        "device.revoke",
        "connection.identify",
        "notify.test",
        "fs.choose_folder",
        "fs.reveal",
    }
)
"""The RPC methods of the relay, pairing, devices and notifications."""

SERVE_METHODS = frozenset(
    {
        "agents.get",
        "agents.list",
        "approval.respond",
        "artifact.read",
        "auth.list",
        "changes.commit_info",
        "changes.diff",
        "changes.list",
        "changes.suggest_message",
        "chat.draft",
        "chat.get",
        "chat.prompt",
        "chat.suggestion_dismiss",
        "chat.suggestions",
        "config.get",
        "config.raw.get",
        "connection.identify_app",
        "cost.get",
        "daemon.shutdown",
        "daemon.status",
        "data.browse",
        "data.browse.keep",
        "data.cancel",
        "data.describe",
        "data.download.cancel",
        "data.export",
        "data.inspect",
        "data.list",
        "data.notes.draft",
        "data.notes.get",
        "data.profile",
        "data.query",
        "data.refresh",
        "data.result.page",
        "data.snapshot.delete",
        "data.snapshot.plan",
        "data.snapshot.take",
        "data.url.check",
        "eval.routing",
        "evals.data.get",
        "evals.data.list",
        "evals.data.pin",
        "evals.data.plan",
        "evals.data.start",
        "evals.delete",
        "evals.get",
        "evals.list",
        "evals.plan",
        "evals.resume",
        "evals.start",
        "evals.stop",
        "file.list",
        "file.read",
        "fs.list_dirs",
        "git.branches",
        "git.info",
        "hello",
        "helper.discard",
        "helper.retry",
        "helper.stop",
        "helpers.respond",
        "hf.files",
        "hf.search",
        "inbox.done",
        "inbox.list",
        "mcp.call",
        "mcp.catalog",
        "mcp.get",
        "mcp.import.scan",
        "mcp.list",
        "mcp.logs",
        "mcp.restart",
        "mcp.test",
        "mcp.tools",
        "memory.delete",
        "memory.export",
        "memory.get",
        "memory.list",
        "memory.update",
        "memory.write",
        "message.send",
        "model.bench",
        "model.check",
        "model.list",
        "model.options.get",
        "model.probe",
        "model.score_reset",
        "notifications.get",
        "ollama.library",
        "ollama.settings.get",
        "omlx.settings.get",
        "ping",
        "route.consent.answer",
        "routine.get",
        "routine.list",
        "routine.preview",
        "routing.get",
        "run.cancel",
        "run.list",
        "session.attach",
        "session.close",
        "session.compact",
        "session.create",
        "session.detach",
        "session.fork",
        "session.inspect",
        "session.list",
        "session.rename",
        "session.move",
        "group.list",
        "group.create",
        "group.rename",
        "group.delete",
        "session.revoke",
        "session.set_checks",
        "session.set_mode",
        "session.set_model",
        "session.set_options",
        "session.set_plan",
        "session.set_route",
        "session.set_skills",
        "serve.chat.run",
        "serve.key.check",
        "serve.key.create",
        "serve.key.list",
        "serve.key.revoke",
        "serve.usage",
        "serve.user.delete",
        "serve.user.export",
        "serve.webhook.deliveries",
        "setup.status",
        "skill.list",
        "skill.read",
        "trace.get",
        "trace.span",
        "workflow.cancel",
        "workflow.check",
        "workflow.draft",
        "workflow.get",
        "workflow.list",
        "workflow.propose",
        "workflow.propose.cancel",
        "workflow.events",
        "workflow.read_output",
        "workflow.resume",
        "workflow.review.answer",
        "workflow.review.answer_all",
        "workflow.runs",
        "workflow.start",
        "workflow.starters",
        "workflow.stats",
        "workflow.status",
    }
)
"""The RPC methods a serve golem answers: reads, chat and session state, and runs.

Every method the daemon registers is in this set or in one of the refused sets above, and a
test fails for one that is in neither. A method that writes a definition (settings, agents,
skills, workflows, routines, data sources, MCP servers) is refused. One that writes state is
allowed."""

APP_METHODS = frozenset(
    {
        "agents.list",
        "daemon.status",
        "hello",
        "ping",
        "serve.chat.run",
        "serve.usage",
        "serve.user.delete",
        "serve.user.export",
        "serve.webhook.deliveries",
        "workflow.cancel",
        "workflow.events",
        "workflow.read_output",
        "workflow.resume",
        "workflow.review.answer",
        "workflow.review.answer_all",
        "workflow.runs",
        "workflow.start",
        "workflow.status",
    }
)
"""The RPC methods a connection that speaks for an app key may call (ADR-064, step 21.7).

The daemon enforces it, so a line an app identity sends straight on the socket gets the same
answer as one through the gateway. ``serve.chat.run`` is the one chat method: it makes, seeds and
runs its own session, so an app never names a session.
``session.create`` is not here: a session with a ``branch`` would switch the folder's git branch
(#2012). The key methods (``serve.key.*``) and ``connection.identify_app`` are not here either:
only the owner's own connection makes keys, and an app identity is one way."""

REFUSED_FOR_APP = -32029
"""The error code for a call an app identity may not make."""


def refused_for_app(method: str) -> str | None:
    """Why a connection that speaks for an app key may not call ``method``, or None."""
    if method in APP_METHODS:
        return None
    return "an app key may not call this method"


def refused(caps: Capabilities, method: str) -> str | None:
    """Why ``caps`` refuses RPC ``method``, or None when it may run."""
    if not caps.edit_settings and method in EDIT_METHODS:
        return "this golem is in serve mode: its settings are read-only"
    if not caps.shell and method in CHANGE_METHODS:
        return "this golem is in serve mode: it does not write files"
    if not caps.shell and method in CLAUDE_CODE_METHODS:
        return "this golem is in serve mode: it shows no Claude Code sessions"
    if not caps.files and method in FILE_METHODS:
        return "this golem is in serve mode: it takes no files yet"
    if not caps.local_models and method in LOCAL_MODEL_METHODS:
        return "this golem is in serve mode: it runs no local model server"
    if not caps.devices and method in DEVICE_METHODS:
        return "this golem is in serve mode: it has no relay, devices or notifications"
    return None


def capabilities(settings: GolemSettings) -> Capabilities:
    """The row for the mode ``settings`` name."""
    return MODES[settings.mode]


def secret_store(caps: Capabilities | None = None) -> SecretStore:
    """The one choice of secret store: the Keychain, or files and variables (read-only).

    The read-only store is used when the mode has no Keychain, and when
    ``GOLEM_SECRETS=env`` asks for it. Without ``caps`` the personal mode's row is used.
    """
    caps = caps or PERSONAL
    if caps.keychain and not reads_environment():
        return KeychainSecrets()
    return EnvSecrets()


__all__ = [
    "APP_METHODS",
    "CHANGE_METHODS",
    "CLAUDE_CODE_METHODS",
    "DEVICE_METHODS",
    "EDIT_METHODS",
    "FILE_METHODS",
    "LOCAL_MODEL_METHODS",
    "MODES",
    "PERSONAL",
    "REFUSED_FOR_APP",
    "REFUSED_IN_SERVE",
    "SERVE",
    "SERVE_METHODS",
    "Capabilities",
    "capabilities",
    "refused",
    "refused_for_app",
    "secret_store",
]
