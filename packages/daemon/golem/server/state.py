"""Mutable daemon facts handlers are allowed to read."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from golem.agents.registry import AgentRegistry
from golem.claude_code.mirror import ClaudeMirror
from golem.claude_code.questions import ClaudeQuestions
from golem.coding.changes import ChangeStore
from golem.data.sources import DataSources
from golem.evals.job import EvalJobs
from golem.mcp import McpSupervisor
from golem.mcp.importer import ScanStore
from golem.memory.service import MemoryService
from golem.models.bench_manager import BenchManager
from golem.models.check import CheckManager
from golem.models.discovery import ModelDiscovery
from golem.models.facts import FactsSource
from golem.models.huggingface import HuggingFace
from golem.models.install import BrewInstaller, OllamaInstaller
from golem.models.ollama import LocalServers
from golem.models.ollama_library import OllamaLibrary
from golem.models.omlx_app import OmlxAppInstaller
from golem.models.omlx_models import OmlxModels
from golem.models.pulls import PullManager
from golem.models.scores import Scores
from golem.modes import PERSONAL, Capabilities
from golem.notify import Notifier
from golem.pairing import PairingManager
from golem.paths import GolemPaths
from golem.permissions.policy import Policy
from golem.routine_query import QueryRoutines
from golem.routine_scheduler import RoutineScheduler
from golem.routine_watcher import FileWatcher
from golem.routines import local_zone
from golem.secrets import SecretStore
from golem.serve_limits import ServeLimits
from golem.serve_users import UserData
from golem.serve_webhooks import WebhookSender
from golem.server.uploads import UploadBook
from golem.sessions.agent_usage import AgentUsage
from golem.sessions.drafts import ModelDrafts
from golem.sessions.manager import SessionManager
from golem.sessions.suggestions import ChatSuggestions
from golem.sessions.usage import Usage
from golem.skills.registry import SkillRegistry
from golem.store.app_keys import AppKeyStore
from golem.store.artifacts import ArtifactStore
from golem.store.devices import DeviceStore
from golem.store.files import FileStore
from golem.store.groups import SessionGroups
from golem.store.inbox_posts import InboxPosts
from golem.store.routine_runs import RoutineRuns
from golem.tools.registry import ToolRegistry
from golem.workflows.service import WorkflowService


@dataclass
class DaemonState:
    """Process-wide state shared with request handlers."""

    paths: GolemPaths
    started_at: float
    state: Literal["running", "draining"] = "running"
    caps: Capabilities = PERSONAL
    """What this golem may do, from its mode. Fixed when the daemon starts."""
    sessions: SessionManager | None = None
    notifier: Notifier | None = None
    routines: RoutineScheduler | None = None
    """The routine scheduler, once the daemon serves. ``routine.run`` fires through it."""
    watcher: FileWatcher | None = None
    """The file watcher of the ``on`` routines, once the daemon serves."""
    claude_mirror: ClaudeMirror | None = None
    """Mirrors Claude Code's transcripts into Sessions, once the daemon serves."""
    claude_settings_changed: Callable[[], None] | None = None
    """Told when ``claude.settings.set`` wrote ``[claude_code]``, so pushed summaries follow it."""
    claude_questions: ClaudeQuestions | None = None
    """Claude Code's hooks and permission questions (``claude.hook``), with the mirror."""
    routine_runs: RoutineRuns | None = None
    inbox_posts: InboxPosts | None = None
    query_routines: QueryRoutines | None = None
    workflows: WorkflowService | None = None
    """Workflow files, the engine and the runs in flight (``workflow.*``)."""
    devices: DeviceStore | None = None
    """The device registry, once the database is open."""
    app_keys: AppKeyStore | None = None
    """The keys of the app (``golem serve keys``), once the database is open."""
    serve_limits: ServeLimits | None = None
    """The counts and money limits of ``[serve.limits]``, in a serve deployment once the database
    is open."""
    webhooks: WebhookSender | None = None
    """Sends the outbox of ``[serve.webhooks]``, in a serve deployment that sets the section."""
    user_data: UserData | None = None
    """Deletes, exports and sweeps the things of app users, in a serve deployment."""
    pairing: PairingManager | None = None
    """The open phone pairing, if any. Made with the registry."""
    models: ModelDiscovery | None = None
    facts: FactsSource | None = None
    pulls: PullManager | None = None
    omlx_models: OmlxModels | None = None
    hf: HuggingFace | None = None
    ollama_library: OllamaLibrary | None = None
    checks: CheckManager | None = None
    benches: BenchManager | None = None
    evals: EvalJobs | None = None
    """The helper measurement job (``evals.*``), once the daemon serves."""
    policy: Policy | None = None
    tools: ToolRegistry | None = None
    artifacts: ArtifactStore | None = None
    files: FileStore | None = None
    """The pictures and files people gave golem, once the database is open."""
    uploads: UploadBook = field(default_factory=UploadBook)
    """The uploads in progress (``file.begin`` to ``file.commit``), in memory."""
    changes: ChangeStore | None = None
    usage: Usage | None = None
    drafts: ModelDrafts | None = None
    """Drafts instruction lines for ``chat.draft``, once the database is open."""
    suggestions: ChatSuggestions | None = None
    """Suggests instruction lines for ``chat.suggestions``, once the database is open."""
    groups: SessionGroups | None = None
    """The groups of sessions and which session is in which, once the database is open."""
    scores: Scores | None = None
    mcp: McpSupervisor | None = None
    secrets: SecretStore | None = None
    skills: SkillRegistry | None = None
    agents: AgentRegistry | None = None
    agent_usage: AgentUsage | None = None
    """Counts of helpers per agent type. None until the database is open."""
    memory: MemoryService | None = None
    """The memory service. None when ``[memory] enabled = false``."""
    data: DataSources | None = None
    """The data sources and the worker that opens them. None until the daemon serves."""
    local_servers: LocalServers | None = None
    request_shutdown: Callable[[], None] = field(default=lambda: None)
    """Asks the server to drain and stop (``daemon.shutdown``)."""
    apply_ollama: Callable[[], None] = field(default=lambda: None)
    """Hands the saved ``[ollama]`` table to the server manager and the call dispatcher."""
    installer: OllamaInstaller | None = None
    omlx_installer: BrewInstaller | None = None
    omlx_app_installer: OmlxAppInstaller | None = None
    runtimes: dict[str, BrewInstaller] = field(default_factory=dict[str, BrewInstaller])
    user_home: Path | None = None
    """The home folder other apps keep their config in. None means the real one."""
    mcp_imports: ScanStore = field(default_factory=ScanStore)
    broadcast: Callable[[BaseModel], None] = field(default=lambda _notification: None)
    """Queues a notification on every connection that said hello."""
    broadcast_owner: Callable[[BaseModel], None] = field(default=lambda _notification: None)
    """Like ``broadcast``, but skips a paired phone's connection."""
    clock: Callable[[], datetime] = field(default=lambda: datetime.now(local_zone()))
    """The time, with the Mac's zone. A test sets its own."""
