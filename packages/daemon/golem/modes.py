"""What kind of golem this is, and what that kind may do (Phase 21, serve mode).

One setting, ``mode`` in ``config.toml`` or ``GOLEM_MODE``, picks a row of
:data:`MODES`. The rest of the daemon asks the :class:`Capabilities` (``caps.shell``,
``caps.edit_settings``, ...) and never compares the mode string itself.
"""

from __future__ import annotations

from dataclasses import dataclass

from golem.config import GolemSettings, Mode
from golem.secrets import EnvSecrets, KeychainSecrets, SecretStore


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


PERSONAL = Capabilities(
    name="personal",
    shell=True,
    edit_settings=True,
    keychain=True,
    local_models=True,
    devices=True,
    triggers=True,
    wait_for_ask=True,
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
        "routine.update",
        "routine.remove",
        "routing.set",
        "chat.set",
        "notifications.set",
        "ollama.settings.set",
    }
)
"""The RPC methods that change settings, agents, skills, workflows, routines or MCP servers."""

CHANGE_METHODS = frozenset({"changes.commit", "changes.revert"})
"""The RPC methods that write files for a change set."""

LOCAL_MODEL_METHODS = frozenset(
    {
        "ollama.install",
        "ollama.install_cancel",
        "ollama.start",
        "runtime.install",
        "runtime.install_cancel",
        "model.pull",
        "model.pull_cancel",
        "model.pull_cleanup",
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
    }
)
"""The RPC methods of the relay, pairing, devices and notifications."""


def refused(caps: Capabilities, method: str) -> str | None:
    """Why ``caps`` refuses RPC ``method``, or None when it may run."""
    if not caps.edit_settings and method in EDIT_METHODS:
        return "this golem is in serve mode: its settings are read-only"
    if not caps.shell and method in CHANGE_METHODS:
        return "this golem is in serve mode: it does not write files"
    if not caps.local_models and method in LOCAL_MODEL_METHODS:
        return "this golem is in serve mode: it runs no local model server"
    if not caps.devices and method in DEVICE_METHODS:
        return "this golem is in serve mode: it has no relay, devices or notifications"
    return None


def capabilities(settings: GolemSettings) -> Capabilities:
    """The row for the mode ``settings`` name."""
    return MODES[settings.mode]


def secret_store(caps: Capabilities) -> SecretStore:
    """The Keychain, or for a golem without one, the environment (read-only)."""
    return KeychainSecrets() if caps.keychain else EnvSecrets()


__all__ = [
    "CHANGE_METHODS",
    "DEVICE_METHODS",
    "EDIT_METHODS",
    "LOCAL_MODEL_METHODS",
    "MODES",
    "PERSONAL",
    "REFUSED_IN_SERVE",
    "SERVE",
    "Capabilities",
    "capabilities",
    "refused",
    "secret_store",
]
