"""Sessions: their rows and events live in ``golem.db``, their model context
in the checkpointer.

A session found only in the checkpointer predates the event log. Resolving it
writes the ``session.created`` it never had, with an empty history before it.

A session without a title gets one after its first completed run, from a
task that does not keep the session busy.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import (
    AsyncGenerator,
    Awaitable,
    Callable,
    Coroutine,
    Iterable,
    Mapping,
    Sequence,
)
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal, cast

from langchain_core.messages import BaseMessage
from langchain_core.runnables import RunnableConfig

from golem.agents.bundled import bundled_agents_dir
from golem.agents.model import Agent
from golem.agents.registry import AgentRegistry
from golem.claude_code.questions import ClaudeQuestions, QuestionNotFoundError, QuestionRuleError
from golem.coding import apply_worker, copies, worker_result
from golem.coding.changes import session_diff, status_of
from golem.config import AgentSettings, ChatSettings, ModelPrice, PermissionMode, RouteMode
from golem.evals.whatif import build_report, session_model
from golem.graphs.adapter import PlainMessage, plain_messages, trace_messages
from golem.graphs.chat import ChatRuntime, Growth
from golem.graphs.child import ChildLimits, child_thread
from golem.graphs.context_view import ContextView, view
from golem.graphs.instructions_prompt import INSTRUCTIONS_SECTION, instructions_text
from golem.graphs.pictures import picture_tokens
from golem.graphs.recognizer import MODEL as RECOGNIZER_MODEL
from golem.graphs.state import SCHEMA_VERSION, AgentState
from golem.graphs.step_up import Consent, StepAsk, StepRequest, StepUp
from golem.graphs.texts import GONE, NOT_TEXT, text_form
from golem.graphs.tools_node import CWD_KEY, HELPERS_ASK_SOURCE, ChildScope
from golem.memory.privacy import ChatPrivacy
from golem.memory.project import project_key
from golem.memory.project_privacy import project_memory_private
from golem.memory.service import MemoryAccess, MemoryService
from golem.models import options as model_options
from golem.models.budget import Budget, Room, spent_text
from golem.models.cost import cost_usd
from golem.models.discovery import ListedModel
from golem.models.errors import BUDGET_HINT
from golem.models.facts import FactsSource, ModelFacts
from golem.models.keys import KeyStoreError
from golem.models.locality import is_local
from golem.models.pick import Choice, Rejected, Traits, ladder, pick
from golem.models.pick_helper import HelperChoice, find_named, pick_helper
from golem.models.privacy import LOCAL_ONLY_REFUSAL, is_local_only
from golem.models.project_privacy import project_local_only
from golem.models.router import ModelConfigError, ModelIdentity, ModelRouter
from golem.models.tiers import TIERS, Tier, blended
from golem.models.window_plan import should_grow
from golem.paths import resolve_paths
from golem.permissions.engine import MCP_ENABLE, Allowance, server_grant
from golem.permissions.policy import explain
from golem.sessions.approvals import pending_approval, pending_consent
from golem.sessions.bus import EventTarget, SummaryTarget
from golem.sessions.context import context_breakdown
from golem.sessions.helper_clock import clock_paused, working_ms
from golem.sessions.helper_estimate import EstimateCard, HelperPlan, estimate_batch
from golem.sessions.helper_limits import Used, covered_line, reached, soft_time_reached, used_of
from golem.sessions.helpers import (
    DEFAULT_PROMPT,
    NO_DIFF,
    NO_NESTED,
    NO_SEND,
    ORIGIN_PREFIX,
    HelperRef,
    check_agent,
    cut_allowances,
    diff_line,
    files_named,
    helper_mode,
    origin_of,
    parked_calls,
    pick_local,
    question_brief,
    routed_of,
    scope_of_agent,
    snapshot_of,
    stop_reason,
    summarize_run,
    tokens_over,
    unavailable_reason,
    what_is_sent,
    wish_of,
    worker_line,
    writing_tools,
)
from golem.sessions.ids import new_id
from golem.sessions.log import SessionLog
from golem.sessions.recovery import end_run, open_turn
from golem.sessions.runner import (
    CANCELLED_TOOL,
    CancelReason,
    Resume,
    RunControl,
    Turn,
    ask_consent,
    fail_calls,
    resume_turn,
    run_turn,
)
from golem.sessions.summaries import CLAUDE_ORIGIN, cut_summary
from golem.sessions.titles import (
    TitleGenerator,
    choose_title,
    clean_title,
    fork_title,
    helper_title,
    provisional_title,
)
from golem.sessions.trace import (
    build_trace,
    context_events,
    filled_window,
    helper_ids,
    helper_of,
    helper_owning,
    read_span,
    with_windows,
)
from golem.sessions.trim import HelperTrimmer
from golem.skills.invoke import Invocation, SkillInvokeError, invoke
from golem.skills.pinned import PinMemory, SkillPinError, pinnable, pinned_folders
from golem.skills.registry import SkillRegistry
from golem.store.blobs import BlobStore
from golem.store.devices import DeviceStore
from golem.store.files import FileError, StoredFile, UnknownFileError, decode_text
from golem.store.records import RunRecord, RunRecords, SessionActivity, SessionRecords
from golem.tools.delegate import MAX_BACK, MAX_FILES, HelperOutcome, HelperSpec, describe
from golem.tools.registry import ToolError, ToolScope
from golem_protocol.commands import (
    EvalRoutingResult,
    PendingItem,
    SessionCompactResult,
    TraceContextEvent,
    TraceHelperModelSpan,
    TraceModelSpan,
    TraceRunSpan,
    TraceSpanResult,
)
from golem_protocol.events import (
    AgentLimits,
    AgentOrigin,
    AgentSnapshot,
    ApprovalDecision,
    ChatEvent,
    ConsentAnswer,
    ConsentCaps,
    ContextChangedData,
    EmptyEventData,
    FileChangedData,
    FileInfo,
    ForkedFrom,
    HelperAppliedData,
    HelperDiscardedData,
    HelperEndedData,
    HelperEndedEvent,
    HelperModelData,
    HelperStartedData,
    HelperStartedEvent,
    HelperStateData,
    HelperStepData,
    HelperStopped,
    HelperWaitData,
    MessageCompletedEvent,
    ModelOptionsChangedData,
    ModelRoutedEvent,
    ModelSelectedData,
    ModelWaitingEvent,
    RouteConsentAnsweredData,
    RunCancelledData,
    RunFailedData,
    RunStartedEvent,
    SessionAllowance,
    SessionChecksChangedData,
    SessionCompletedData,
    SessionCreatedData,
    SessionCreatedEvent,
    SessionModeChangedData,
    SessionParent,
    SessionPlanChangedData,
    SessionUpdatedData,
    SkillActivatedData,
    SkillActivatedEvent,
    SkillCall,
    SkillDeactivatedData,
    SkillSkippedEvent,
    TodosUpdatedData,
    ToolCompletedEvent,
    ToolFailedEvent,
    ToolRequestedEvent,
    ToolStartedData,
    ToolStartedEvent,
    WaitReason,
    WorkerFile,
)

NOT_APPROVED = "cancelled before it was approved"
TEAM_WAIT = "team"
"""``helper.state`` reason of a helper held back by ``[agents] at_once`` (ADR-060)."""
BUDGET_WAIT = "budget"
"""``helper.state`` reason of a helper held back by a spent cap in ``[budget]`` (ADR-060)."""

NO_STRONGER = "No stronger model is ready. Add a key in Settings."

GROW_EVERY = 600.0
"""Seconds between two growths of the window in one session."""

CLOCK_RECHECK = 2.0
"""Seconds between two looks at a helper's working clock while it stands still."""

log = logging.getLogger("golem.sessions")


class SessionNotFoundError(Exception):
    """No session row and no checkpoint for this id."""


class SpanNotFoundError(Exception):
    """No span of this session has the id."""


class SessionBusyError(Exception):
    """A run is already in progress for this session, or waits for an approval."""


class ApprovalNotFoundError(Exception):
    """No run of this session waits on this tool call."""


class ConsentAnswerError(Exception):
    """The answer to the paid step-up question is not one the question offered."""


class RuleWriteError(Exception):
    """An "always allow" answer could not write its rule."""


class InvalidToolArgsError(Exception):
    """Edited arguments that the tool does not accept, or that a rule denies."""


class BlankTitleError(Exception):
    """Nothing is left of the title once it is cleaned."""


class MessageNotFoundError(Exception):
    """The session has no completed message with this id to fork at."""


class RunNotFoundError(Exception):
    """No run with this id, in progress or finished."""


@dataclass(frozen=True, slots=True)
class NewChatPrompt:
    """What the model of a new chat reads: its name, the named prompt parts, the tools' size."""

    model: str | None
    parts: list[tuple[str, str]]
    tools_chars: int


@dataclass(frozen=True, slots=True)
class SessionView:
    """Checkpoint text for one session. Provider types stay in the graph."""

    session_id: str
    model_profile: str
    model_provider: str | None
    model_name: str | None
    messages: list[PlainMessage]
    """The system prompt first, when there is one, then the stored messages."""

    @property
    def stored(self) -> int:
        """How many of ``messages`` are in the checkpoint: all but the system prompt."""
        return sum(1 for message in self.messages if message.role != "system")


class NotAHelperError(Exception):
    """``helper.stop`` named a session that has no lead."""

    def __init__(self) -> None:
        super().__init__("This session is not a helper: only a helper can be stopped here.")


class HelperCopyError(Exception):
    """``helper.apply``, ``helper.discard`` or ``helper.retry`` cannot work on this helper. The
    message says why in plain words."""


class HelperConflictError(Exception):
    """A file of a worker's diff changed in the project since the worker's copy was made."""

    def __init__(self, path: str) -> None:
        super().__init__(f"{path} changed in the project since the worker started")
        self.path = path


class NotAHelperBatchError(Exception):
    """``approval.respond`` with ``scope: "batch"`` named a session that is not a helper."""

    def __init__(self) -> None:
        super().__init__(
            "scope batch answers the helpers of one delegate call: this session is not a helper."
        )


class HelperSessionError(Exception):
    """A helper session answers its lead, so nobody sends it a message."""

    def __init__(self) -> None:
        super().__init__(NO_SEND)


class HelperTrimmedError(Exception):
    """A helper whose steps were removed cannot be continued as a chat."""

    def __init__(self) -> None:
        super().__init__("This helper's steps were removed, so it cannot be continued.")


class BudgetSpentError(Exception):
    """A turn on a paid model was refused because a cap in ``[budget]`` is spent."""

    def __init__(self, message: str) -> None:
        super().__init__(message)


class GrowRefusedError(Exception):
    """The window cannot grow. The message says why, in words for the user."""


@dataclass(frozen=True, slots=True)
class _Step:
    model_id: str
    current: int
    size: int


class SchemaMismatchError(Exception):
    """The checkpoint's ``schema_version`` is not the one this process writes."""

    def __init__(self, found: object) -> None:
        super().__init__(f"unsupported schema_version {found}")
        self.found = found


def _changes_line(ended: HelperEndedData | None) -> str:
    """The line on a worker's change for the lead, from its ``helper.ended``. Empty for a helper
    without a copy."""
    if ended is None or ended.files is None:
        return ""
    return worker_line(
        files=len(ended.files),
        added=ended.added or 0,
        removed=ended.removed or 0,
        checks=ended.checks,
        failed=ended.checks_failed or (),
        note=ended.checks_note,
        artifact_id=ended.diff_artifact_id,
    )


FILE_ID = re.compile(r"\bf_[0-9a-f]{32}\b")
"""A file id as the file store makes it: the rule that finds the ids a helper's answer names."""


@dataclass
class _LiveSession:
    session_id: str
    model_profile: str
    schema_version: int
    cwd: str | None = None
    origin: str = "user"
    """Who started the session. It never changes."""
    principal: str = ""
    """Whose session it is, as an app named them (ADR-064). Empty is "you". It never changes."""
    traceparent: str | None = None
    """The W3C ``traceparent`` an app sent with the chat that made the session."""
    parent: SessionParent | None = None
    """The lead and the ``delegate`` call of a helper session, from its ``session.created``."""
    agent: AgentSnapshot | None = None
    """The agent type a helper session started with, from its ``session.created``."""
    prompt: str = ""
    """The body of the agent file when the helper started. Empty after a restart: the file is
    read again by name."""
    allowed_tools: set[Allowance] = field(default_factory=set[Allowance])
    mcp_servers: set[str] = field(default_factory=set[str])
    skills: list[str] = field(default_factory=list[str])
    """The pinned skills, in the order they were pinned."""
    options: dict[str, float | str] = field(default_factory=dict[str, float | str])
    """The Ollama option overrides of this session."""
    permission_mode: PermissionMode | None = None
    """The session's permission mode override, None to follow ``config.toml``."""
    checks: bool | None = None
    """Whether the session lets golem run checks. None until it answers the offer."""
    route: RouteMode = "pinned"
    """How the session picks the model of each turn."""
    paid_ok: bool = False
    """The user agreed to paid models for this session. A fork does not copy it."""
    plan_first: bool = False
    """Whether the session is in plan first: its runs only read and end in a plan."""
    pins: PinMemory = field(default_factory=PinMemory)
    """What the log last said about each pin, so a run logs only a change."""
    title: str | None = None
    provisional: bool = False
    """The title is the first words of the first message, and a generated title replaces it."""
    titling: bool = False
    closed: bool = False
    task: asyncio.Task[None] | None = None
    compacting: bool = False
    """A compaction is writing the session's context view. No run may start."""
    clears: int = 0
    """How many times this session's context was cleared, counted from ``context.changed``."""
    summaries: int = 0
    """How many times it was summarised."""
    counted_seq: int = 0
    """The newest event ``clears`` and ``summaries`` have read."""
    grew_at: float | None = None
    """When the session last grew the window, on the manager's clock."""
    growth: Growth | None = None
    """A growth the user asked for, which the next turn's first call reports."""
    step_ups: dict[str, int] = field(default_factory=dict[str, int])
    """How many runs of this session stepped up on each signal. In memory only."""
    step_floor: Tier | None = None
    """The tier the picks of this session start at, after one signal stepped up in two runs."""
    helper_pick: Choice | None = None
    """The pick of a helper, which its first run writes as ``model.routed``. In memory only."""
    helper_ask: Consent | None = None
    """The paid question of a helper's first run, asked before it. In memory only: after a
    restart the question is in the helper's log."""
    lead_model: str | None = None
    """The model the lead's run used when it started this helper. In memory only."""
    diff_artifact_id: str | None = None
    """The artifact that holds the lead's diff, for a helper of an agent with ``gets: diff`` and
    a lead that changed something. Owned by the helper, so its ``read_artifact`` reads it. The
    paid question carries it (step 15.9.4). In memory only: the brief in the log names it."""
    diff_lines: int | None = None
    """The lines of that diff. In memory only."""
    diff_chars: int = 0
    """The size of that diff in characters, for the paid question's estimate. In memory only."""
    brief_files: tuple[str, ...] = ()
    """The files that go with the brief, held by the helper already. In memory only: the stored
    first message carries them."""
    asked_model: str | None = None
    """The model the lead named for this helper in its ``delegate`` call. It is the helper's wish
    again when the paid question is answered. In memory only."""
    copy_path: Path | None = None
    """The git copy of the lead's folder a helper with writing tools works in (15.10.1). Stored
    in ``sessions.copy_path``; read again after a restart."""
    copy_baseline: str | None = None
    """The commit that holds the lead's state when the copy was made. Stored with the copy."""


def _schemas(text: str | None) -> list[dict[str, object]] | None:
    """The tool schemas stored as JSON, or None when absent or not a list of objects."""
    if text is None:
        return None
    try:
        found = json.loads(text)
    except ValueError:
        return None
    if not isinstance(found, list):
        return None
    items = cast(list[object], found)
    if not all(isinstance(item, dict) for item in items):
        return None
    return cast(list[dict[str, object]], items)


@dataclass(frozen=True, slots=True)
class OutlookItem:
    """What one file becomes in the next turn: ``picture``, ``description`` (by ``by``), ``text``
    (the words of a picture, or a small text file) or ``note``."""

    file_id: str
    name: str
    form: Literal["picture", "description", "text", "note"]
    by: str | None = None


@dataclass(frozen=True, slots=True)
class Outlook:
    """The answer of :meth:`SessionManager.outlook`."""

    model: str
    sees: bool
    reader: str | None
    vision: str | None
    local_only: bool
    folder: str | None
    files: tuple[OutlookItem, ...]


@dataclass(frozen=True, slots=True)
class _Routed:
    """The pick of a turn: the profile that runs, why, and the question to ask first, if any."""

    profile: str
    choice: Choice | None
    ask: Consent | None = None
    replaces: str | None = None


@dataclass(frozen=True, slots=True)
class _HelperModel:
    """The model a helper starts on: the profile, the wish, the reason in words."""

    profile: str
    wish: str
    reason: str
    same_as_lead: bool
    choice: Choice | None = None
    """The pick as ``model.routed`` writes it. None without model facts."""
    ask: Consent | None = None
    """The paid question to ask before the helper runs on this model. Without the helper's own
    fields: :meth:`start_helper` fills them in."""


@dataclass(frozen=True, slots=True)
class _HelperSetup:
    """The inputs of :func:`pick_helper` for one lead."""

    own: ModelFacts
    candidates: list[ModelFacts]
    traits: Traits
    room: Room | None
    held: tuple[tuple[ModelFacts, str], ...] = ()
    """Models taken out of ``candidates`` by the settings, with why: ``pick_helper`` reads them
    only to explain a wish that names one."""


@dataclass(frozen=True, slots=True)
class WishPick:
    """What a wish becomes, as :meth:`SessionManager.resolve_wish` answers."""

    profile: str
    tier: Tier | None
    detail: str
    fresh_window: bool
    overridden_by: str | None = None
    """The wish that ``[routing.roles] explore`` put in place of the agent file's."""


def _asks_first(choice: HelperChoice, local: HelperChoice) -> str:
    """The reason of a paid pick that waits for the user's yes."""
    return (
        f"{choice.detail}; it waits for your yes, and on a no it runs on "
        f"{local.model.profile} with a fresh window"
    )


class _NoLocalFit(Exception):
    """The user chose to stay local and no local model passes. ``choice`` says why."""

    def __init__(self, choice: Choice) -> None:
        super().__init__(choice.detail)
        self.choice = choice


@dataclass(frozen=True, slots=True)
class _LiveRun:
    task: asyncio.Task[None]
    control: RunControl
    memory: MemoryAccess | None = None
    """What the run may use of long-term memory. None when memory is off."""


class SessionManager:
    """Create, attach, list, inspect, send, cancel, and close, for one daemon process."""

    def __init__(
        self,
        runtime: ChatRuntime,
        events: SessionLog,
        records: SessionRecords,
        runs: RunRecords,
        *,
        titles: TitleGenerator | None = None,
        skills: SkillRegistry | None = None,
        blobs: BlobStore | None = None,
        agents: AgentRegistry | None = None,
    ) -> None:
        self._runtime = runtime
        self._blobs = blobs
        self._skills = skills
        self._agents = agents if agents is not None else _bundled_agents()
        runtime.tools.delegate_text = self._delegate_text
        runtime.tools.delegate_hidden = lambda: (
            self._runtime.router.agent_settings().use_helpers == "never"
        )
        self._events = events
        self._records = records
        self._run_records = runs
        self._titles = titles
        events.local_only = self.local_only
        runtime.advisor_ready = self._advisor_ready
        runtime.reader_ready = self._reader_ready
        runtime.next_model = self._next_model
        runtime.helpers = self
        events.after_emit = self._relay_step
        self._steps: dict[str, dict[str, tuple[str, dict[str, object]]]] = {}
        """The name and the shown arguments of each tool call a helper asked for, by its session."""
        self._step_counts: dict[str, int] = {}
        self._dispatcher_waits: set[str] = set()
        """Helpers whose lead was told ``helper.state waiting`` for a slot or a provider."""
        self.wall_clock: Callable[[], float] = _now
        """Seconds since the epoch. A helper's time limit counts from its ``session.created``."""
        self.pause: Callable[[float], Awaitable[None]] = _pause
        """Waits that many seconds, for the time limit of a helper."""
        self._timers: dict[str, asyncio.Task[None]] = {}
        self._limit_stops: set[asyncio.Task[None]] = set()
        self._timed_out: set[str] = set()
        """Helper sessions stopped at their time limit."""
        self.memory: MemoryService | None = None
        """Long-term memory. None: a run carries no memory access."""
        self.golem_home: Path | None = None
        """golem's own folder, which is never a project marker for memory."""
        self.facts: FactsSource | None = None
        """Where a routed turn reads the facts of the models. None: it has none."""
        self.budget: Budget | None = None
        """The caps of ``[budget]``. None: a turn is never held back for its cost."""
        self.devices: DeviceStore | None = None
        """The device registry. A rule a phone writes records its device here."""
        self.claude_questions: ClaudeQuestions | None = None
        """Holds the open permission questions of mirrored Claude Code sessions (ADR-065)."""
        self.listed_refs: Callable[[], Sequence[str]] = lambda: ()
        """The refs of the models the daemon knows of, for the candidates of a pick."""
        self.listed_models: Callable[[], Sequence[ListedModel]] = lambda: ()
        """The models of the last listing, as cached. No call: the ``delegate`` text reads it."""
        self._sessions: dict[str, _LiveSession] = {}
        self._runs: dict[str, _LiveRun] = {}
        self._naming: set[asyncio.Task[None]] = set()
        self._wakes: set[asyncio.Task[None]] = set()
        self._stopping: set[str] = set()
        """Leads being cancelled or closed: a helper that ends must not wake them."""
        self._queued: dict[str, list[tuple[str, str]]] = {}
        """For each lead, the helpers that wait for a turn, oldest first: ``(helper id, brief)``.
        In memory only: a restart ends a helper that never started, like any helper with no run."""
        self._budget_held: set[str] = set()
        """Queued helpers that a spent cap holds back (a subset of ``_queued``)."""
        self._recheck: asyncio.Task[None] | None = None
        """The one task that looks again at held helpers while any is held."""
        self.recheck_seconds: float = 60.0
        """Seconds between those looks, replaceable in tests."""
        self._ended_helpers: set[str] = set()
        self.check_runner: worker_result.CheckRunner | None = None
        """Runs a worker's checks in its copy. None: the shell sandbox (tests put a fake here)."""
        """Helpers whose ``helper.ended`` is stored, which no longer hold a turn."""
        self._lock = asyncio.Lock()
        self.clock: Callable[[], float] = time.monotonic
        """Seconds for the limit on growing, replaceable in tests."""

    async def create(
        self,
        model_profile: str | None,
        *,
        cwd: str | None = None,
        origin: str | None = None,
        plan_first: bool | None = None,
        principal: str = "",
    ) -> str:
        """Store a new session and its ``session.created``. Nobody is attached yet.

        ``principal`` is whose session it is (an app's id for a person); empty is "you".

        ``cwd`` is the folder its file tools work in. None gives it no file tools.
        ``origin`` is ``cli``, ``routine:<name>`` and so on, None for ``user``. Only
        daemon code calls this with ``routine:*``: the ``session.create`` command
        accepts ``user`` and ``cli`` only.
        ``model_profile`` is a profile name or a ``provider/model`` ref, or None
        for the default. ``plan_first`` None starts from ``[chat] plan_first``.

        Raises :class:`~golem.models.router.ModelConfigError` when
        ``model_profile`` does not resolve or its provider has no key, as
        :meth:`set_model` does.
        """
        if plan_first is None:
            plan_first = self._runtime.router.chat_settings().plan_first
        if model_profile is None:
            profile = self._runtime.router.profile_name
        else:
            self._runtime.router.chat_model(model_profile)
            profile = model_profile
        route = self._runtime.router.routing_settings().mode
        if model_profile is not None and route == "auto":
            route = "pinned"  # a model chosen for the new chat pins it, as set_model does
        async with self._lock:
            session = _LiveSession(
                session_id=new_id("s"),
                model_profile=profile,
                schema_version=SCHEMA_VERSION,
                cwd=cwd,
                origin="user" if origin is None else origin,
                principal=principal,
                route=route,
            )
            await self._announce(session)
            if plan_first:
                await self._events.emit(
                    session.session_id,
                    None,
                    "session.plan.changed",
                    SessionPlanChangedData(on=True),
                )
                session.plan_first = True
            self._sessions[session.session_id] = session
            return session.session_id

    async def start_agent_chat(
        self,
        agent: Agent,
        source: AgentOrigin,
        history: Sequence[tuple[Literal["user", "assistant"], str]],
        *,
        extra: str,
        principal: str,
        origin: str,
        traceparent: str | None = None,
        options: Mapping[str, float | str] | None = None,
    ) -> str:
        """A short session of an app's agent, seeded with ``history``: ``serve.chat.run``.

        ``options`` are the caller's per-call model options (``temperature``, ``top_p``,
        ``num_predict`` and ``stop``), held as the session's options.

        The session is a plain session (no lead) that runs as the agent: the body of its file
        is the system prompt, with ``extra`` (the caller's own ``system`` messages) added after
        it, and its tools are the ones its file lists that this daemon offers, minus
        ``delegate``. It uses the daemon's default model, pinned, and a permission mode that
        never asks. ``history`` goes into the checkpoint with no model call, so the next
        ``send`` runs the last user message on top of it. Nobody is attached yet.

        Raises :class:`~golem.models.router.ModelConfigError` when there is no model, and
        :class:`~golem.tools.registry.ToolError` when the agent cannot run here.
        """
        reason = unavailable_reason(agent, self._is_read_only, None)
        if reason is not None:
            raise ToolError(reason)
        profile = self._runtime.router.profile_name
        self._runtime.router.chat_model(profile)
        offered = set(self._runtime.tools.scoped(ToolScope(root=None)).names)
        tools = [name for name in agent.tools if name in offered and name != "delegate"]
        snapshot = snapshot_of(agent, source, tools, self._runtime.router.agent_settings())
        prompt = (
            agent.body if extra == "" else f"{agent.body}\n\nFrom the app that calls you:\n{extra}"
        )
        async with self._lock:
            session = _LiveSession(
                session_id=new_id("s"),
                model_profile=profile,
                schema_version=SCHEMA_VERSION,
                origin=origin,
                principal=principal,
                traceparent=traceparent,
                agent=snapshot,
                prompt=prompt,
                permission_mode="careful",
                route="pinned",
                options=dict(options or {}),
            )
            await self._announce(session)
            if history:
                await self._runtime.seed(
                    session.session_id,
                    history,
                    model_profile=profile,
                    schema_version=SCHEMA_VERSION,
                )
            self._sessions[session.session_id] = session
            return session.session_id

    async def seed(
        self, session_id: str, history: Sequence[tuple[Literal["user", "assistant"], str]]
    ) -> None:
        """Start a new session from ``history`` with no model call (a copy of a Claude Code
        session): the next ``send`` runs on top of it."""
        if not history:
            return
        async with self._lock:
            session = await self._resolve(session_id)
            await self._runtime.seed(
                session_id,
                history,
                model_profile=session.model_profile,
                schema_version=SCHEMA_VERSION,
            )

    async def fork(self, session_id: str, at_message_id: str | None = None) -> str:
        """A new session with ``session_id``'s history up to ``at_message_id``.

        Without ``at_message_id`` the history runs to the last completed message.
        The new thread starts from the checkpoint that ends at that message.
        Its log gets the parent's ``message.completed`` events up to it, with
        their original ``run_id`` and new ``seq``. It also starts with the
        source's pinned skills and on-demand MCP servers as they are now. The
        tools allowed for the session are not copied, so the fork asks again,
        and the paid answer is not copied either.
        Nobody is attached yet.

        A helper may be the source. The fork is then an ordinary chat: origin ``user``,
        no lead, no agent, the normal prompt, tools and permission mode of a chat in the
        folder, and the route ``local`` when the helper's lead was on it.

        Raises :class:`MessageNotFoundError`, :class:`SessionNotFoundError`,
        :class:`HelperTrimmedError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            source = await self._resolve(session_id)
            record = await self._records.get(session_id)
            if record is not None and record.trimmed_at is not None:
                raise HelperTrimmedError
            stored = await self._events.stored(session_id)
            if at_message_id is None:
                done = [e for e in stored if isinstance(e, MessageCompletedEvent)]
                if not done:
                    raise MessageNotFoundError("")
                at_message_id = done[-1].data.message_id
            history = _completed_through(stored, at_message_id)
            if history is None:
                raise MessageNotFoundError(at_message_id)
            route = source.route
            if source.parent is not None:
                lead = await self._records.get(source.parent.session_id)
                if lead is not None and lead.route == "local":
                    route = "local"
            fork = _LiveSession(
                session_id=new_id("s"),
                model_profile=source.model_profile,
                schema_version=SCHEMA_VERSION,
                cwd=source.cwd,
                mcp_servers=set(source.mcp_servers),
                skills=list(source.skills),
                route=route,
                principal=source.principal,
            )
            if not await self._runtime.fork(
                session_id, fork.session_id, at_message_id=at_message_id
            ):
                raise MessageNotFoundError(at_message_id)
            await self._announce(fork, ForkedFrom(session_id=session_id, message_id=at_message_id))
            for event in history:
                await self._events.emit(
                    fork.session_id, event.run_id, "message.completed", event.data
                )
            todos = (await self._runtime.values(fork.session_id)).get("todos")
            if isinstance(todos, list) and todos:
                await self._events.emit(
                    fork.session_id,
                    None,
                    "todos.updated",
                    TodosUpdatedData.model_validate({"todos": todos}),
                )
            if fork.mcp_servers:
                await self._events.emit(
                    fork.session_id,
                    None,
                    "session.updated",
                    SessionUpdatedData(mcp_servers=sorted(fork.mcp_servers)),
                )
            pins = _pin_events(stored, fork.skills)
            for event in pins:
                await self._events.emit(fork.session_id, None, event.type, event.data)
            fork.pins = PinMemory.from_events(pins)
            if source.title is not None:
                await self._set_title(fork, fork_title(source.title))
            if self._runtime.files is not None:
                # The fork holds the same file ids as its source, so its messages name them as is.
                await self._runtime.files.fork_session(session_id, fork.session_id)
            self._sessions[fork.session_id] = fork
            return fork.session_id

    async def ensure_owned(self, session_id: str, principal: str | None) -> None:
        """The one check of whose a session is. Raises :class:`SessionNotFoundError`, as for an
        unknown id, when ``principal`` is given and the session is another person's. None is the
        owner's view and checks nothing."""
        if principal is None:
            return
        live = self._sessions.get(session_id)
        if live is not None:
            if live.principal != principal:
                raise SessionNotFoundError(session_id)
            return
        if await self._records.get(session_id, principal) is None:
            raise SessionNotFoundError(session_id)

    async def attach(
        self,
        session_id: str,
        after_seq: int,
        target: EventTarget,
        principal: str | None = None,
    ) -> int:
        """Replay events after ``after_seq`` to ``target``, then stream live ones.

        Returns the newest ``seq``. Raises :class:`SessionNotFoundError` (also for another
        ``principal``'s session) or :class:`SchemaMismatchError`.
        """
        await self.ensure_owned(session_id, principal)
        async with self._lock:
            await self._resolve(session_id)
        return await self._events.attach(session_id, after_seq, target)

    def detach(self, session_id: str, target: EventTarget) -> None:
        """Stop live events for ``session_id`` on ``target``."""
        self._events.detach(session_id, target)

    def detach_all(self, target: object) -> None:
        """Forget ``target`` everywhere, as a watcher too. Called when its connection closes."""
        self._events.detach_all(target)

    @property
    def session_log(self) -> SessionLog:
        """The event log: the Claude Code mirror emits its events through it."""
        return self._events

    async def recent(
        self,
        limit: int,
        cwd: str | None = None,
        principal: str | None = None,
        *,
        hide_claude: bool = False,
        claude_root: str | None = None,
    ) -> list[SessionActivity]:
        """Sessions with the newest activity first; with ``cwd``, only those in that folder, and
        with ``principal``, only that person's. ``hide_claude`` leaves out the mirrored Claude
        Code sessions; ``claude_root`` keeps only those whose transcript is under that folder."""
        return await self._records.recent(
            limit, cwd, principal, hide_claude=hide_claude, claude_root=claude_root
        )

    async def watch(
        self,
        limit: int,
        target: SummaryTarget,
        *,
        hide_claude: bool = False,
        claude_root: str | None = None,
    ) -> list[SessionActivity]:
        """Like :meth:`recent`, and ``target`` gets each later change as a summary."""
        return await self._events.watch(
            limit, target, hide_claude=hide_claude, claude_root=claude_root
        )

    async def is_claude(self, session_id: str) -> bool:
        """True for a mirrored Claude Code session: golem may only read it (ADR-065)."""
        live = self._sessions.get(session_id)
        if live is not None:
            return live.origin == CLAUDE_ORIGIN
        record = await self._records.get(session_id)
        return record is not None and record.origin == CLAUDE_ORIGIN

    async def eval_routing(
        self, days: int, session_id: str | None, now: datetime
    ) -> EvalRoutingResult:
        """What the recorded sessions would have cost on each route. Calls no model.

        Reads the stored events of the sessions with activity in the last ``days`` days, or of
        ``session_id`` alone. Raises :class:`SessionNotFoundError` for an unknown id.
        """
        if session_id is not None:
            if await self._records.get(session_id) is None:
                raise SessionNotFoundError(session_id)
            ids = [session_id]
        else:
            ids = await self._records.updated_since(now - timedelta(days=days))
        sessions = {found: await self._events.stored(found) for found in ids}
        router = self._runtime.router
        routing = router.routing_settings()
        names = [n for n in routing.ladder.model_dump().values() if isinstance(n, str)]
        names += [p for p in (session_model(e) for e in sessions.values()) if p is not None]
        refs: list[str] = []
        for name in names:
            try:
                refs.append(router.resolve(name).ref)
            except ModelConfigError:
                continue
        refs.extend(self.listed_refs())
        facts: list[ModelFacts] = []
        if self.facts is not None:
            facts = await self.facts.facts(list(dict.fromkeys(refs)))
        return build_report(
            sessions, routing=routing, context=router.context_settings(), facts=facts, days=days
        )

    async def pending(self, activity: SessionActivity) -> PendingItem | None:
        """What a waiting session waits for, read from its stored events."""
        return await self._events.pending(activity)

    async def wait(self, activity: SessionActivity) -> tuple[WaitReason, str] | None:
        """The open slot, provider or load wait of a running session, read from its events."""
        return await self._events.wait(activity)

    async def helpers(self, activity: SessionActivity) -> tuple[int, int] | None:
        """``(running, waiting)`` of a lead's helpers, None when none has a run open."""
        return await self._events.helpers(activity)

    async def pending_items(
        self,
        activity: SessionActivity,
        own: PendingItem | None,
        helpers: tuple[int, int] | None,
    ) -> list[PendingItem]:
        """Everything the session waits for, oldest first: its own and its helpers' (ADR-059)."""
        return await self._events.pending_items(activity, own, helpers)

    @property
    def review_items(self) -> Callable[[str], Awaitable[list[PendingItem]]] | None:
        """Where a workflow run's open reviews come from, for its session's pending list."""
        return self._events.reviews

    @review_items.setter
    def review_items(self, source: Callable[[str], Awaitable[list[PendingItem]]] | None) -> None:
        self._events.reviews = source

    async def touch(self, session_id: str) -> None:
        """Send the session's summary to the watchers again."""
        await self._events.touch(session_id)

    def step(self, session_id: str) -> str | None:
        """A helper's newest step, as one line."""
        return self._events.step(session_id)

    async def branch(self, cwd: str | None) -> str | None:
        """The branch checked out in ``cwd``, cached for two seconds. None when there is none."""
        return await self._events.branches.get(cwd)

    async def pending_of(self, session_id: str) -> PendingItem | None:
        """What the session waits for, None when it waits for nothing or does not exist."""
        activity = await self._records.activity(session_id)
        return None if activity is None else await self._events.pending(activity)

    def _offered(self, session: _LiveSession) -> list[str]:
        """The names of the tools the session's next model call would offer."""
        found = self._runtime.tools.scoped(_scope(session)).schemas()
        return [str(cast(Mapping[str, object], item["function"])["name"]) for item in found]

    async def inspect(self, session_id: str) -> SessionView:
        """The messages the next model call would see, system prompt first. Does not start a run."""
        async with self._lock:
            session = await self._resolve(session_id)
            values = await self._runtime.values(session_id)
            identity = self._runtime.router.identity(session.model_profile)
            system = await self._runtime.system_prompt(
                session_id,
                session.cwd,
                session.skills,
                sorted(session.mcp_servers),
                profile=session.model_profile,
                options=dict(session.options),
                tools=self._offered(session),
                memory=self._memory_access(session, session.model_profile, ""),
            )
            messages = plain_messages(_as_sent(values))
            return SessionView(
                session_id=session.session_id,
                model_profile=session.model_profile,
                model_provider=identity.provider,
                model_name=identity.name,
                messages=[PlainMessage("system", system), *messages] if system else messages,
            )

    async def new_chat_prompt(self, instructions: Sequence[str] | None = None) -> NewChatPrompt:
        """What the model of a new chat would read now, as ``chat.prompt`` shows it.

        It is the default model, no folder, no pinned skills, no on-demand MCP servers, and plan
        first as ``[chat] plan_first`` says. ``instructions`` stand in for the saved lines of
        this answer only. No session is stored and no model is called. With no default model,
        ``model`` is None and the memory block is left out.
        """
        router = self._runtime.router
        profile = router.default
        session = _LiveSession(
            session_id="",
            model_profile=profile or router.profile_name,
            schema_version=SCHEMA_VERSION,
            plan_first=router.chat_settings().plan_first,
        )
        schemas: list[dict[str, object]] = []
        if profile is not None and await self._takes_tools(profile):
            schemas = self._runtime.tools.scoped(_scope(session)).schemas()
        names = [str(cast(Mapping[str, object], item["function"])["name"]) for item in schemas]
        parts = await self._runtime.prompt_parts(
            {},
            None,
            profile=profile,
            tools=names,
            memory=None if profile is None else self._memory_access(session, profile, ""),
            plan_first=session.plan_first,
        )
        if instructions is not None:
            lines = instructions_text(ChatSettings(instructions=list(instructions)))
            parts = [part for part in parts if part[0] != INSTRUCTIONS_SECTION]
            if lines is not None:
                parts.insert(0, (INSTRUCTIONS_SECTION, lines))
        tools_chars = len(json.dumps(schemas, sort_keys=True, separators=(",", ":")))
        return NewChatPrompt(model=profile, parts=parts, tools_chars=tools_chars if schemas else 0)

    async def _takes_tools(self, profile: str) -> bool:
        """False when the model is known to refuse tools."""
        if self.facts is None:
            return True
        try:
            found = await self.facts.facts([self._runtime.router.resolve(profile).ref])
        except ModelConfigError:
            return True
        return not any(item.tools is False for item in found)

    async def compact(
        self, session_id: str, action: Literal["clear", "summarise", "grow"], focus: str | None
    ) -> SessionCompactResult:
        """Clear old tool results, summarise old turns, or grow the window of an idle session.

        ``grow`` moves the planned window up one step for the next turn, with no test of how
        full the context is. Raises :class:`GrowRefusedError` when it cannot.

        Only the context view changes: the checkpoint keeps every message, and the next
        model call sends the smaller view. Stores ``context.changed`` (no run) unless there was
        nothing to do. The summary call can take a minute, and the session stays busy meanwhile.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`,
        :class:`SessionBusyError` when a run is open, waits for an approval, or a compaction
        is running, and whatever the summary call raises.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if (session.task is not None and not session.task.done()) or session.compacting:
                raise SessionBusyError(session_id)
            if await self._run_records.waiting(session_id) is not None:
                raise SessionBusyError(session_id)
            if action == "grow":
                return await self._grow_now(session)
            session.compacting = True
        try:
            system = await self._runtime.system_prompt(
                session_id,
                session.cwd,
                session.skills,
                sorted(session.mcp_servers),
                profile=session.model_profile,
                options=dict(session.options),
                tools=self._offered(session),
                memory=self._memory_access(session, session.model_profile, ""),
            )
            schemas = self._runtime.tools.scoped(_scope(session)).schemas()
            done = await self._runtime.compact(
                session_id,
                action,
                profile=session.model_profile,
                options=dict(session.options),
                focus=focus,
                system_chars=len(system),
                tools_chars=len(json.dumps(schemas, sort_keys=True, separators=(",", ":"))),
                local_only=self.local_only(session.cwd),
            )
            if done.view is not None:
                await self._events.emit(
                    session_id,
                    None,
                    "context.changed",
                    ContextChangedData(
                        action=done.action,
                        before_tokens=done.before_tokens,
                        after_tokens=done.after_tokens,
                        count=done.messages,
                        room=done.window,
                    ),
                )
        finally:
            session.compacting = False
        return SessionCompactResult(
            before_tokens=done.before_tokens,
            after_tokens=done.after_tokens,
            count=done.count,
            window=done.window,
            model=done.model,
        )

    async def trace(self, session_id: str) -> tuple[str | None, list[TraceRunSpan]]:
        """The session's title and its runs as a tree of spans. Does not start a run.

        A model span has its context window. One the event did not record gets
        today's window, marked estimated.

        Raises :class:`SessionNotFoundError` and :class:`SchemaMismatchError`, as
        :meth:`inspect` does.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            stored = await self._events.stored(session_id)
            runs = build_trace(stored, await self._helper_logs(stored))
            window_of = self._runtime.window_of
            if window_of is not None:
                runs = with_windows(
                    runs, lambda name: window_of(name, None).window, session.model_profile
                )
            return session.title, runs

    async def _helper_logs(self, events: Sequence[ChatEvent]) -> dict[str, list[list[ChatEvent]]]:
        """The stored events of each helper session of ``events``, by ``delegate`` call id."""
        return {
            call: [await self._events.stored(h) for h in ids]
            for call, ids in helper_ids(events).items()
        }

    async def traceparent_of(self, session_id: str) -> str | None:
        """The W3C ``traceparent`` an app sent when it made the session, or None."""
        for event in await self._events.stored(session_id):
            if event.type == "session.created":
                return getattr(event.data, "traceparent", None)
        return None

    async def trace_context_events(self, session_id: str) -> list[TraceContextEvent]:
        """The session's ``context.changed`` events, for the trace.

        Raises :class:`SessionNotFoundError` and :class:`SchemaMismatchError`.
        """
        async with self._lock:
            await self._resolve(session_id)
            return context_events(await self._events.stored(session_id))

    async def trace_span(self, session_id: str, span_id: str) -> TraceSpanResult:
        """The input and output of one span, with the stored system prompt and tools.

        A model span also has ``context``: what filled the call, by part, each
        estimated and scaled to the tokens the provider counted.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`, and
        :class:`SpanNotFoundError` when no span of the session has ``span_id``.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            events = await self._events.stored(session_id)
            logs = await self._helper_logs(events)
            runs = build_trace(events, logs)
            # A helper's calls are read from its own thread, not the session's.
            parent = helper_of(runs, span_id)
            thread = session_id if parent is None else child_thread(session_id, parent)
            if parent in logs:
                ids = helper_ids(events)[parent]
                at = helper_owning(logs[parent], span_id)
                if at is not None:
                    thread = ids[at]
                    events = [*events, *logs[parent][at]]
            messages = trace_messages(await self._runtime.values(thread))
        found = read_span(runs, events, messages, span_id)
        if found is None:
            raise SpanNotFoundError(span_id)
        updates: dict[str, object] = {}
        prompt: str | None = None
        tools: list[dict[str, object]] | None = None
        if self._blobs is not None:
            prompt = await self._blob(found.system_prompt_sha)
            tools = _schemas(await self._blob(found.tools_sha))
            updates["system_prompt"] = prompt
            updates["tools"] = tools
        span = found.result.span
        if span.kind == "model":
            window, estimated = found.context_window, found.window_estimated
            num_ctx = found.num_ctx
            window_of = self._runtime.window_of
            if window is None and window_of is not None:
                window, estimated = filled_window(
                    span, None, session.model_profile, lambda name: window_of(name, None).window
                )
                used = None if span.tokens is None else span.tokens.input
                if window is not None and used is not None and used > window:
                    window, estimated = None, False
            context, sized = context_breakdown(
                used=None if span.tokens is None else span.tokens.input,
                window=window,
                window_estimated=estimated,
                num_ctx=num_ctx,
                system_prompt=prompt,
                sections=found.result.system_sections,
                tools=tools,
                messages=found.result.messages,
                cleared_ids=found.cleared_ids,
                summary_chars=found.summary_chars,
                window_planned=found.window_planned,
                reserve=self._reply_reserve(),
                inputs=(
                    span.inputs if isinstance(span, TraceModelSpan | TraceHelperModelSpan) else ()
                ),
            )
            updates["context"] = context.model_copy(
                update={
                    "prompt_cut": found.cut.cut,
                    "prompt_cut_kind": found.cut.kind,
                    "dropped_message_ids": list(found.cut.dropped_message_ids),
                    "dropped_tokens": found.cut.dropped_tokens,
                }
            )
            updates["messages"] = sized
        return found.result.model_copy(update=updates)

    def _reply_reserve(self) -> int:
        runtime = self._runtime
        settings = runtime.context
        if settings is None:
            settings = runtime.router.context_settings()
        return settings.reply_reserve

    async def _blob(self, sha256: str | None) -> str | None:
        if sha256 is None or self._blobs is None:
            return None
        found = await self._blobs.get(sha256)
        return None if found is None else found[1]

    async def close(self, session_id: str) -> str:
        """Hide ``session_id`` from the list. Its events stay in the log.

        A run still in progress is cancelled first. Closing a session that is
        already hidden returns its id.

        The helpers of a lead are cancelled and closed first.

        Raises :class:`SessionNotFoundError`.
        """
        self._stopping.add(session_id)
        try:
            closed = await self._close(session_id)
            await self._remove_copies_of(closed)
            await self._forget_results(closed)
            await self._forget_files(closed)
            return closed
        finally:
            self._stopping.discard(session_id)

    async def _forget_results(self, session_id: str) -> None:
        """Delete the query results a closed session kept."""
        data = self._runtime.data
        if data is None:
            return
        try:
            await data.results.forget_session(session_id)
        except Exception:
            log.exception("could not remove the query results of session %s", session_id)

    async def _forget_files(self, session_id: str) -> None:
        """Delete the pictures and files a closed session held."""
        files = self._runtime.files
        if files is None:
            return
        try:
            await files.remove_session(session_id)
        except Exception:
            log.exception("could not remove the files of session %s", session_id)

    async def _remove_copies_of(self, lead_id: str) -> None:
        """Remove every copy of the helpers of ``lead_id``, whether the helper is closed or not.

        Only a lead's close gets here for a helper's copy: a helper closed on its own keeps its
        copy, so its diff can still be applied. A close of the lead has closed its helpers
        first. The folder is removed even if the record is gone (15.10.7).
        """
        root = resolve_paths().copies_dir.resolve()
        for helper_id, path in await self._records.copies_of_helpers(lead_id):
            if not Path(path).resolve().is_relative_to(root):
                continue  # never touch anything outside the copies folder
            try:
                await self._forget_copy(helper_id, copies.Copy(Path(path), ""))
            except Exception:
                log.exception("could not remove the copy of helper %s", helper_id)

    async def _close(self, session_id: str) -> str:
        for helper in await self._records.open_helpers(session_id):
            await self.close(helper)
        while True:
            async with self._lock:
                record = await self._records.get(session_id)
                if record is None:
                    raise SessionNotFoundError(session_id)
                if record.closed_at is not None:
                    self._sessions.pop(session_id, None)
                    return session_id
                session = self._sessions.get(session_id)
                if session is not None:
                    session.closed = True
                live = self._run_for(session)
                naming = [
                    task
                    for task in self._naming
                    if task.get_name() == f"golem-title-{session_id}" and not task.done()
                ]
                if live is None and not naming:
                    waiting = await self._run_records.waiting(session_id)
                    if waiting is not None:
                        await self._cancel_waiting(session_id, waiting.run_id)
                    await self._events.emit(session_id, None, "session.closed", EmptyEventData())
                    self._sessions.pop(session_id, None)
                    return session_id
            if live is not None:
                await self._stop([live], "user")
            for task in naming:
                task.cancel()
            if naming:
                await asyncio.wait(naming)

    async def rename(self, session_id: str, title: str) -> str:
        """Set the title by hand. Returns it cleaned.

        Raises :class:`BlankTitleError`, :class:`SessionNotFoundError`, or
        :class:`SchemaMismatchError`.
        """
        cleaned = clean_title(title)
        if cleaned == "":
            raise BlankTitleError(session_id)
        async with self._lock:
            session = await self._resolve(session_id)
            await self._set_title(session, cleaned)
        return cleaned

    @property
    def router(self) -> ModelRouter:
        return self._runtime.router

    async def set_model(self, session_id: str, model: str) -> ModelIdentity:
        """Use ``model`` from the session's next run, and store ``model.selected``.

        A run in progress keeps the model it started with. Choosing the
        model the session already uses stores nothing. On route ``auto`` the choice also
        stores ``session.updated`` with route ``pinned``.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`, or
        :class:`~golem.models.router.ModelConfigError` when ``model`` does not
        resolve or its provider has no key.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            router = self._runtime.router
            router.chat_model(model)
            identity = router.identity(model)
            if session.model_profile == model and session.route != "auto":
                return identity
            if session.model_profile == model:
                await self._events.emit(
                    session_id, None, "session.updated", SessionUpdatedData(route="pinned")
                )
                session.route = "pinned"
                return identity
            await self._events.emit(
                session_id,
                None,
                "model.selected",
                ModelSelectedData(
                    model_profile=model,
                    model_provider=identity.provider,
                    model_name=identity.name,
                    reason="user",
                ),
            )
            session.model_profile = model
            if session.route == "auto":
                # Choosing a model by hand on auto pins the chat to it.
                await self._events.emit(
                    session_id, None, "session.updated", SessionUpdatedData(route="pinned")
                )
                session.route = "pinned"
            return identity

    async def session_options(self, session_id: str) -> dict[str, float | str]:
        """The session's option overrides.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            return dict((await self._resolve(session_id)).options)

    async def cwd_of(self, session_id: str) -> str | None:
        """The folder the session works in, None for a session without one.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            return (await self._resolve(session_id)).cwd

    @asynccontextmanager
    async def idle(self, session_id: str) -> AsyncGenerator[str | None]:
        """Keep the session without a run while the block runs. Yields its folder.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`, or
        :class:`SessionBusyError` when a run is active or waits on an approval.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if session.task is not None and not session.task.done():
                raise SessionBusyError(session_id)
            if await self._run_records.waiting(session_id) is not None:
                raise SessionBusyError(session_id)
            yield session.cwd

    async def announce_change(self, session_id: str, data: FileChangedData) -> None:
        """Tell the session's screens about a change made between runs."""
        await self._events.emit(session_id, None, "file.changed", data)

    async def is_busy(self, session_id: str) -> bool:
        """Whether a run is active or waits for an approval.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if session.task is not None and not session.task.done():
                return True
            return await self._run_records.waiting(session_id) is not None

    async def model_profile(self, session_id: str) -> str:
        """The profile or ref the session runs on.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            return (await self._resolve(session_id)).model_profile

    async def set_options(
        self,
        session_id: str,
        change: dict[str, float | str | None],
        think_values: Sequence[str] | None = None,
    ) -> dict[str, float | str]:
        """Override options for this session, and store ``model.options.changed``.

        A value of None removes an override. The overrides apply from the next run.
        Nothing is stored when they do not change.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`, or
        ``ValueError`` for an unknown option or a value out of range. ``think_values`` is
        what ``think`` takes for the session's model, or None to accept every value.
        """
        for name, value in change.items():
            if value is not None:
                model_options.validate(name, value, think_values if name == "think" else None)
        async with self._lock:
            session = await self._resolve(session_id)
            merged = dict(session.options)
            for name, value in change.items():
                if value is None:
                    merged.pop(name, None)
                else:
                    merged[name] = value
            if merged == session.options:
                return merged
            await self._events.emit(
                session_id, None, "model.options.changed", ModelOptionsChangedData(options=merged)
            )
            session.options = merged
            return dict(merged)

    async def set_mode(
        self, session_id: str, mode: PermissionMode | None
    ) -> tuple[PermissionMode, bool]:
        """Set the session's permission mode, or with None remove its override.

        Stores ``session.mode.changed`` and returns the effective mode and whether the
        session set it. Nothing is stored when the override does not change. The mode
        applies from the next tool call.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if mode != session.permission_mode:
                await self._events.emit(
                    session_id, None, "session.mode.changed", SessionModeChangedData(mode=mode)
                )
                session.permission_mode = mode
            return self._effective_mode(session), session.permission_mode is not None

    async def set_checks(self, session_id: str, on: bool) -> bool:
        """Say whether golem may run the project's checks in this session.

        Stores ``session.checks.changed`` unless the answer is the one it already has.
        It applies from the next turn.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if on != session.checks:
                await self._events.emit(
                    session_id, None, "session.checks.changed", SessionChecksChangedData(on=on)
                )
                session.checks = on
            return on

    async def set_route(self, session_id: str, mode: RouteMode) -> RouteMode:
        """Set how the session picks the model of each turn.

        Stores ``session.updated`` with the route unless the session already has it.
        It applies from the next turn.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if mode != session.route:
                await self._events.emit(
                    session_id, None, "session.updated", SessionUpdatedData(route=mode)
                )
                session.route = mode
            return mode

    async def set_plan(self, session_id: str, on: bool) -> bool:
        """Put the session in plan first, or take it out.

        Stores ``session.plan.changed`` unless the session is already so. It applies
        from the next turn.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if on != session.plan_first:
                await self._events.emit(
                    session_id, None, "session.plan.changed", SessionPlanChangedData(on=on)
                )
                session.plan_first = on
            return on

    async def permission_mode(self, session_id: str) -> PermissionMode:
        """The mode the session runs in: its override, else the one in ``config.toml``.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            return self._effective_mode(await self._resolve(session_id))

    def _effective_mode(self, session: _LiveSession) -> PermissionMode:
        return session.permission_mode or self._runtime.policy.default_mode()

    def configured_model(self) -> ModelIdentity:
        """The model ``daemon.status`` reports for this process."""
        return self._runtime.router.identity()

    async def send(
        self,
        session_id: str,
        text: str,
        *,
        cwd: str | None = None,
        skill: SkillCall | None = None,
        stronger: bool = False,
        read_folders: tuple[str, ...] = (),
        files: Sequence[str] = (),
        model: str | None = None,
    ) -> str:
        """Start one graph run. Returns ``run_id`` before the model finishes.

        ``model`` runs this one turn on that model, which must run on this Mac. The session's
        model and route stay.

        ``files`` are ids of kept files. The send binds them to the session, and the user message
        carries them. :class:`~golem.store.files.FileError` when one is unknown, held by another
        session, or there are too many.

        The run's events go to the targets attached to ``session_id``. A
        session without a folder takes ``cwd`` first, with ``session.updated``.
        With ``skill``, the model gets that skill's filled-in body instead of
        ``text``, and ``text`` is kept as what the user typed.

        ``read_folders`` are folders the read tools may read from, for this session
        (a watched folder of a routine firing).

        With ``stronger``, this one turn runs on the tier above the model that wrote the
        last answer: only on route ``auto``, and the session's model and route stay.

        Raises :class:`SessionNotFoundError`, :class:`SessionBusyError`,
        :class:`SchemaMismatchError`, :class:`~golem.skills.invoke.SkillInvokeError`,
        :class:`~golem.models.router.ModelConfigError`, or :class:`HelperSessionError`
        for a helper session, which only its lead's ``delegate`` talks to.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if session.parent is not None:
                raise HelperSessionError
            return await self._send(
                session,
                text,
                cwd=cwd,
                skill=skill,
                stronger=stronger,
                read_folders=read_folders,
                files=files,
                model=model,
            )

    async def _send(
        self,
        session: _LiveSession,
        text: str,
        *,
        cwd: str | None = None,
        skill: SkillCall | None = None,
        stronger: bool = False,
        read_folders: tuple[str, ...] = (),
        files: Sequence[str] = (),
        model: str | None = None,
    ) -> str:
        """Start one run of ``session`` on ``text``, with the manager's lock held."""
        session_id = session.session_id
        if session.task is not None and not session.task.done():
            raise SessionBusyError(session_id)
        if session.compacting:
            raise SessionBusyError(session_id)
        if await self._run_records.waiting(session_id) is not None:
            raise SessionBusyError(session_id)
        sent = await self._bind_files(session_id, files)
        room = None if self.budget is None else await self.budget.room(session_id)
        # The folder may come with this message, so it is known before the model is chosen.
        folder = session.cwd if session.cwd is not None else cwd
        local_only = self.local_only(folder)
        routed = _Routed(session.model_profile, None)
        replaces = None
        if stronger:
            if local_only:
                raise ModelConfigError(LOCAL_ONLY_REFUSAL, code="local_only")
            if session.route != "auto":
                raise ModelConfigError(NO_STRONGER)
            replaces = await self._last_model(session_id)
            if replaces is None:
                raise ModelConfigError(NO_STRONGER)
        if model is not None:
            self._ensure_here(model)
            routed = _Routed(model, None)
        elif session.route != "pinned":
            routed = await self._route(
                session, text, room, local_only=local_only, replaces=replaces, fresh=sent
            )
        elif local_only:
            self._refuse_hosted(routed.profile)
        if session.route == "pinned" and session.helper_pick is not None:
            routed = _Routed(routed.profile, session.helper_pick, session.helper_ask)
            session.helper_pick = None
            session.helper_ask = None
        if routed.ask is None:
            self._check_budget(routed.profile, room)
        self._runtime.router.chat_model(routed.profile, local_only=local_only)
        growth = None
        if routed.ask is None:
            growth = await self._growth_for(session, routed.profile)
        invocation = None if skill is None else self._invoke(session_id, folder, skill)
        if session.cwd is None and cwd is not None:
            await self._events.emit(
                session_id, None, "session.updated", SessionUpdatedData(cwd=cwd)
            )
            session.cwd = cwd
        if session.title is None and session.parent is None:
            first = provisional_title(text)
            if first != "":
                await self._set_title(session, first, provisional=True)
        memory = self._memory_access(session, routed.profile, text)
        turn = self._turn_of(
            session,
            routed,
            run_id=new_id("r"),
            user_message_id=new_id("m"),
            text=text if invocation is None else invocation.text,
            skill=invocation,
            typed=None if invocation is None else text,
            growth=growth,
            local_only=local_only,
            read_folders=read_folders,
            memory=memory,
            files=sent,
        )
        if routed.ask is not None:
            await ask_consent(self._runtime, self._events, turn, routed.ask)
            return turn.run_id
        control = RunControl()
        await self._start(
            session,
            turn.run_id,
            control,
            self._turn(session, turn, control),
            memory,
        )
        return turn.run_id

    async def start_helper(
        self,
        parent: str,
        call_id: str,
        index: int,
        agent: AgentSnapshot,
        brief: str,
        model_profile: str,
        cwd: str | None,
        *,
        label: str = "",
        prompt: str = "",
        asked_model: str | None = None,
        gets: Sequence[str] = (),
        files: Sequence[str] = (),
    ) -> HelperRef:
        """Start the helper of the ``delegate`` call ``call_id`` of ``parent`` at ``index``, once.

        A helper that exists for this key is returned and nothing else happens. Otherwise this
        stores a session with origin ``agent:<type>``, route ``pinned``, the folder ``cwd``, the
        ``agent`` snapshot, the lead's allowances cut to the agent's tools and a mode that is
        careful for an agent that never asks, else the lead's. It then stores ``helper.started``
        and, for the first helper of the call, ``tool.started`` on the lead's log when the lead
        has a run, and sends
        ``brief`` as the helper's first message through the normal run path. ``prompt`` is the
        body of the agent's file, its system prompt.

        ``model_profile`` is the model the lead's run uses. The helper's model is what
        ``pick_helper`` makes of the agent's wish (see :meth:`_helper_model`), or of
        ``asked_model``, the model the lead named for this one helper, when there is one.
        ``gets`` is the agent file's ``gets``: for ``diff``, golem writes the lead's diff as an
        artifact of the helper and adds one line naming it to the brief (:meth:`_hand_diff`).
        The helper is pinned to it, and its first run writes the pick as ``model.routed``.
        ``files`` are ids the lead may name: those its session holds go with the brief, held by
        the helper too (no copy of the bytes), the rest are left out.

        Raises :class:`~golem.tools.registry.ToolError` for a helper of a helper, an agent with
        ``delegate`` in its tools, and a model that may not run here. Raises
        :class:`SessionNotFoundError` for an unknown lead.
        """
        check_agent(agent)
        # A stop (a daemon shutdown) that lands between storing the helper and sending its brief
        # would leave a helper that never runs, which the next start finds and takes for started.
        # So the start runs on to its end and only then lets the stop through.
        start = asyncio.ensure_future(
            self._start_helper(
                parent,
                call_id,
                index,
                agent,
                brief,
                model_profile,
                cwd,
                label=label,
                prompt=prompt,
                asked_model=asked_model,
                gets=gets,
                files=files,
            )
        )
        try:
            return await asyncio.shield(start)
        except asyncio.CancelledError:
            await asyncio.gather(start, return_exceptions=True)
            raise

    async def _lend_files(
        self, lead_id: str, helper_id: str, ids: Sequence[str]
    ) -> list[StoredFile]:
        """Let the helper hold the files ``ids`` that the lead holds, at most ``MAX_FILES``.

        An id the lead does not hold (unknown, or another session's) is left out: the tools node
        says so in the result. The bytes are not copied; the helper gets its own link.
        """
        store = self._runtime.files
        if store is None or not ids:
            return []
        held = {f.file_id: f for f in await store.list(lead_id)}
        chosen = [held[i] for i in dict.fromkeys(ids) if i in held][:MAX_FILES]
        if chosen:
            await store.fork_session(lead_id, helper_id, {f.file_id for f in chosen})
        return chosen

    async def _start_helper(
        self,
        parent: str,
        call_id: str,
        index: int,
        agent: AgentSnapshot,
        brief: str,
        model_profile: str,
        cwd: str | None,
        *,
        label: str,
        prompt: str,
        asked_model: str | None,
        gets: Sequence[str],
        files: Sequence[str] = (),
    ) -> HelperRef:
        async with self._lock:
            lead = await self._resolve(parent)
            if lead.parent is not None:
                raise ToolError(NO_NESTED)
            found = await self._records.helper(parent, call_id, index)
            if found is not None:
                return HelperRef(found.session_id, found.model_profile, False)
            local_only = self.local_only(cwd) or lead.route == "local"
            picked = await self._helper_model(
                lead, model_profile, agent, local_only, brief=brief, asked=asked_model
            )
            try:
                self._runtime.router.chat_model(picked.profile, local_only=local_only)
            except ModelConfigError as exc:
                raise ToolError(str(exc)) from exc
            allowed = cut_allowances(lead.allowed_tools, agent)
            helper_id = new_id("s")
            copy = await self._copy_for(agent, cwd, helper_id)
            helper = _LiveSession(
                session_id=helper_id,
                model_profile=picked.profile,
                schema_version=SCHEMA_VERSION,
                cwd=cwd,
                origin=origin_of(agent),
                parent=SessionParent(session_id=parent, call_id=call_id, index=index),
                agent=agent,
                prompt=prompt,
                allowed_tools=set(allowed),
                options=dict(lead.options) if picked.same_as_lead else {},
                helper_pick=picked.choice,
                lead_model=model_profile,
                asked_model=asked_model,
                permission_mode=helper_mode(agent, self._effective_mode(lead)),
                copy_path=None if copy is None else copy.path,
                copy_baseline=None if copy is None else copy.baseline_sha,
            )
            try:
                await self._announce(helper)
                if copy is not None:
                    await self._records.set_copy(helper_id, str(copy.path), copy.baseline_sha)
            except BaseException:
                if copy is not None:
                    await asyncio.shield(copies.remove(copy.path))
                raise
            sid = helper.session_id
            lent = await self._lend_files(parent, sid, files)
            helper.brief_files = tuple(f.file_id for f in lent)
            if "diff" in gets:
                brief = await self._hand_diff(helper, parent, brief)
            if allowed:
                items = [SessionAllowance(tool=name, subject=item) for name, item in allowed]
                await self._events.emit(
                    sid, None, "session.updated", SessionUpdatedData(allowed_tools=items)
                )
            await self._events.emit(
                sid,
                None,
                "session.mode.changed",
                SessionModeChangedData(mode=helper.permission_mode),
            )
            if helper.options:
                await self._events.emit(
                    sid,
                    None,
                    "model.options.changed",
                    ModelOptionsChangedData(options=dict(helper.options)),
                )
            if picked.ask is not None:
                sent, not_sent = what_is_sent(
                    agent, brief, cwd, helper.diff_lines, [f.name for f in lent]
                )
                helper.helper_ask = replace(
                    picked.ask,
                    helper_id=sid,
                    agent=agent.name,
                    label=label[:120] or None,
                    sent=sent,
                    not_sent=not_sent,
                    brief=question_brief(brief),
                    diff_artifact_id=helper.diff_artifact_id,
                    estimated_usd=self._with_diff(
                        picked.ask.estimated_usd, picked.profile, helper.diff_chars
                    ),
                )
            self._sessions[sid] = helper
            # A helper is named where it shows (a card, a panel, the Inbox), never untitled.
            await self._set_title(helper, helper_title(agent.name, label, brief))
            run_id = next((r for r, live in self._runs.items() if live.task is lead.task), None)
            await self._events.emit(
                parent,
                run_id,
                "helper.started",
                HelperStartedData(
                    call_id=call_id,
                    index=index,
                    helper_id=sid,
                    agent=agent.name,
                    label=label,
                    model=picked.profile,
                    wish=picked.wish,
                    pick_reason=picked.reason,
                ),
            )
            if index == 0 and run_id is not None:
                await self._events.emit(
                    parent, run_id, "tool.started", ToolStartedData(call_id=call_id)
                )
            if not self._turn_free(parent):
                # `at_once` helpers already run: the next ones take turns (ADR-059, section 2).
                self._queued.setdefault(parent, []).append((sid, brief))
                await self._events.emit(
                    parent,
                    run_id,
                    "helper.state",
                    HelperStateData(call_id=call_id, index=index, state="queued", reason=TEAM_WAIT),
                )
                return HelperRef(sid, picked.profile, True)
            held = await self._budget_hold(helper)
            if held is not None:
                # A spent cap holds the helper until the cap allows it (ADR-060, `budget`).
                self._queued.setdefault(parent, []).append((sid, brief))
                self._hold(sid)
                await self._emit_budget_wait(parent, run_id, call_id, index, held)
                return HelperRef(sid, picked.profile, True)
            try:
                await self._send(helper, brief, files=helper.brief_files)
            except BaseException:
                helper.closed = True
                await self._events.emit(sid, None, "session.closed", EmptyEventData())
                self._sessions.pop(sid, None)
                raise
            return HelperRef(sid, picked.profile, True)

    async def _copy_for(
        self, agent: AgentSnapshot, cwd: str | None, helper_id: str
    ) -> copies.Copy | None:
        """The git copy a helper of ``agent`` works in, None for an agent that only reads.

        Raises :class:`~golem.tools.registry.ToolError` with the reason when it cannot be made,
        so the ``delegate`` call fails with it.
        """
        if all(self._is_read_only(name) for name in agent.tools):
            return None
        if cwd is None:
            raise ToolError(
                f"agent {agent.name} is not available: it works in a copy of the folder, "
                "and this chat has no folder"
            )
        try:
            return await copies.create(cwd, helper_id)
        except copies.CopyError as exc:
            raise ToolError(f"agent {agent.name} is not available: {exc}") from exc

    async def _hand_diff(self, helper: _LiveSession, lead_id: str, brief: str) -> str:
        """``brief`` with a line on the lead's diff, which is stored as an artifact of ``helper``.

        The artifact belongs to the helper, not the lead: ``read_artifact`` reads the artifacts
        of the session that calls it (and of the helpers of that session), so a helper cannot
        read its lead's. No change, or no store to keep it in: no artifact, and the line says so.
        """
        changes, artifacts = self._runtime.changes, self._runtime.artifacts
        diff = "" if changes is None else await session_diff(changes, lead_id)
        if diff == "" or artifacts is None:
            return f"{brief}\n\n{NO_DIFF}"
        helper.diff_artifact_id = await artifacts.put(helper.session_id, None, "diff", diff)
        helper.diff_chars = len(diff)
        helper.diff_lines = diff.count("\n") + (0 if diff.endswith("\n") else 1)
        return f"{brief}\n\n{diff_line(helper.diff_artifact_id, diff)}"

    def _with_diff(self, estimate: float | None, profile: str, chars: int) -> float | None:
        """``estimate`` plus the input cost of a diff of ``chars`` characters, which the reviewer
        reads: the same four characters to the token as the brief's estimate."""
        price = None if self._runtime.price_of is None else self._runtime.price_of(profile)
        extra = cost_usd({"input": chars // 4, "output": 0}, price) if chars else 0.0
        if estimate is None or extra is None:
            return estimate
        return estimate + extra

    def diff_artifact_of(self, helper_id: str) -> str | None:
        """The artifact with the lead's diff that ``helper_id`` was started with, if any."""
        live = self._sessions.get(helper_id)
        return None if live is None else live.diff_artifact_id

    def _busy_helpers(self, lead_id: str) -> int:
        """How many helpers of ``lead_id`` hold a turn now: a live run that is not parked."""
        return sum(
            1
            for found in self._sessions.values()
            if found.parent is not None
            and found.parent.session_id == lead_id
            and not found.closed
            and found.session_id not in self._ended_helpers
            and found.task is not None
            and not found.task.done()
        )

    def _turn_free(self, lead_id: str) -> bool:
        """Whether a helper of ``lead_id`` may start now: fewer than ``[agents] at_once`` of
        its helpers hold a turn."""
        return self._busy_helpers(lead_id) < self._runtime.router.agent_settings().at_once

    def _hold(self, helper_id: str) -> None:
        """Note a helper held by a spent cap, and start the re-check if it is not running."""
        self._budget_held.add(helper_id)
        if self._recheck is None or self._recheck.done():
            self._recheck = asyncio.create_task(self._recheck_held(), name="golem-budget-recheck")

    async def _recheck_held(self) -> None:
        """Look again at held helpers every ``recheck_seconds`` (a day cap resets at midnight),
        until none is held."""
        while self._budget_held:
            await asyncio.sleep(self.recheck_seconds)
            await self.release_budget_held()

    async def release_budget_held(self) -> None:
        """Start the held helpers whose cap now allows them: after a change of ``[budget]``
        and on the re-check. Takes the manager's lock."""
        async with self._lock:
            for lead_id in [
                lead
                for lead, items in self._queued.items()
                if any(helper_id in self._budget_held for helper_id, _ in items)
            ]:
                await self._start_queued(lead_id)

    async def _budget_hold(self, helper: _LiveSession) -> Room | None:
        """The spent cap that holds ``helper`` back, None when it may start.

        Only a helper on a paid model is held: a local one never costs. This is the same test
        as :meth:`_check_budget`, made before the run so the wait shows as ``budget``.
        """
        if self.budget is None or self._runtime.tier_of is None:
            return None
        if self._runtime.tier_of(helper.model_profile) in (None, "local"):
            return None
        room = await self.budget.room(helper.session_id)
        return room if room.spent else None

    async def _emit_budget_wait(
        self, lead_id: str, run_id: str | None, call_id: str, index: int, room: Room
    ) -> None:
        cap = self._runtime.router.budget_settings()
        day = room.cap == "day"
        await self._events.emit(
            lead_id,
            run_id,
            "helper.state",
            HelperStateData(
                call_id=call_id,
                index=index,
                state="waiting",
                reason=BUDGET_WAIT,
                spent_usd=room.spent_today if day else room.spent_session,
                cap_usd=(cap.daily_usd if day else cap.session_usd) or 0.0,
            ),
        )

    async def _start_queued(self, lead_id: str) -> None:
        """Start the helpers of ``lead_id`` that wait for a turn, while a turn is free.

        With the manager's lock held. A helper that a spent cap holds stays queued, and the
        helpers behind it may start. A helper that fails to start is closed and ends.
        """
        waiting = self._queued.get(lead_id, [])
        for item in list(waiting):
            if not self._turn_free(lead_id):
                break
            helper_id, brief = item
            helper = self._sessions.get(helper_id)
            if helper is None or helper.closed or helper.parent is None:
                waiting.remove(item)
                self._budget_held.discard(helper_id)
                continue
            parent = helper.parent
            lead = await self._run_records.latest(lead_id)
            lead_run = None if lead is None else lead.run_id
            held = await self._budget_hold(helper)
            if held is not None:
                if helper_id not in self._budget_held:
                    self._hold(helper_id)
                    await self._emit_budget_wait(
                        lead_id, lead_run, parent.call_id, parent.index, held
                    )
                continue
            waiting.remove(item)
            self._budget_held.discard(helper_id)
            await self._events.emit(
                lead_id,
                lead_run,
                "helper.state",
                HelperStateData(call_id=parent.call_id, index=parent.index, state="running"),
            )
            try:
                await self._send(helper, brief, files=helper.brief_files)
            except Exception:
                log.exception("a queued helper could not start")
                helper.closed = True
                await self._events.emit(helper_id, None, "session.closed", EmptyEventData())
                self._sessions.pop(helper_id, None)
        if not waiting:
            self._queued.pop(lead_id, None)

    async def _drop_queued(self, lead_id: str, only: str | None = None) -> bool:
        """End the helpers of ``lead_id`` that never got a turn (all, or just ``only``): their
        session is closed and the lead's log says how they ended. True when one was dropped."""
        waiting = self._queued.get(lead_id, [])
        gone = [item for item in waiting if only is None or item[0] == only]
        if not gone:
            return False
        left = [item for item in waiting if item not in gone]
        if left:
            self._queued[lead_id] = left
        else:
            self._queued.pop(lead_id, None)
        for helper_id, _brief in gone:
            self._budget_held.discard(helper_id)
            helper = self._sessions.pop(helper_id, None)
            if helper is not None:
                helper.closed = True
            await self._events.emit(helper_id, None, "session.closed", EmptyEventData())
            await self._helper_ended(helper_id, None, "cancelled")
        return True

    async def _helper_model(
        self,
        lead: _LiveSession,
        model_profile: str,
        agent: AgentSnapshot,
        local_only: bool,
        *,
        brief: str = "",
        answer: ConsentAnswer | None = None,
        asked: str | None = None,
    ) -> _HelperModel:
        """The model of a helper of ``lead``, from the wish of its agent. Reads cached facts only.

        The candidates and the traits are the ones a turn of the lead builds (:meth:`_route`).
        Without model facts the helper runs on the lead's model, as the lead does.

        A pick that is paid, with a chat that has not agreed, comes back with the question to
        ask (``ask``) and the paid model; its reason says what a no becomes. ``answer`` is the
        user's answer to that question: a yes takes the paid pick, ``local`` the local one.

        ``asked`` is the model the lead named in its ``delegate`` call. It is the wish of this one
        helper: it replaces the agent's wish and ``[routing.roles] explore``, and goes through the
        same pick, so privacy, the paid question and the spent cap apply to it as to any wish.
        """
        settings = self._runtime.router.routing_settings()
        wish = asked or wish_of(agent, settings.roles)

        def said(detail: str) -> str:
            return detail if asked is None else f"the lead asked for {asked}: {detail}"

        setup = await self._helper_setup(
            wish,
            model_profile,
            lead.options,
            lead.session_id,
            interactive=not lead.origin.startswith("routine:"),
            local_only=local_only,
            chat_paid=lead.paid_ok,
            answer=answer,
        )
        if setup is None:
            # Only a setup without facts gets here (the daemon always has them).
            return _HelperModel(model_profile, wish, said("no budget model ready"), True)
        own, candidates, traits, room = setup.own, setup.candidates, setup.traits, setup.room
        choice = pick_helper(wish, own, candidates, traits, setup.held)
        if answer == "local":
            choice = pick_local(wish, own, candidates, traits)
        elif choice.needs_consent:
            local = pick_local(wish, own, candidates, traits)
            question = self._question(
                lead,
                choice.model.profile,
                choice.model.tier,
                choice.model.price,
                room,
                routed_of(wish, choice),
                brief,
                None,
                why=f"A helper ({agent.name}) wishes for a paid model: {choice.detail}.",
            )
            if question is None:  # nothing may ask: the answer that is left is the no
                choice = pick_local(
                    wish, own, candidates, traits, "the paid question cannot be asked here"
                )
            else:
                detail = said(_asks_first(choice, local))
                return _HelperModel(
                    choice.model.profile, wish, detail, False, routed_of(wish, choice), question
                )
        return _HelperModel(
            choice.model.profile,
            wish,
            said(choice.detail),
            choice.model.ref == own.ref,
            routed_of(wish, choice),
        )

    async def _helper_setup(
        self,
        wish: str,
        profile: str,
        options: Mapping[str, float | str],
        session_id: str | None,
        *,
        interactive: bool,
        local_only: bool,
        chat_paid: bool,
        answer: ConsentAnswer | None = None,
    ) -> _HelperSetup | None:
        """What :func:`pick_helper` needs for a lead on ``profile``: its facts, the candidates of
        the setup and the traits. None without model facts.

        The candidates and the traits are the ones a turn of the lead builds (:meth:`_route`).
        :meth:`_helper_model` and :meth:`resolve_wish` both take them from here, so a helper and
        ``agents.list`` never pick differently.
        """
        router = self._runtime.router
        settings = router.routing_settings()
        everything = await self._facts_for(profile, options, settings.ladder.model_dump().values())
        own = next((m for m in everything if profile in (m.profile, m.ref)), None)
        if own is None:
            return None
        candidates = ladder(settings.ladder, profile, everything)
        named = find_named(wish, everything)
        if named is not None and all(named.ref != m.ref for m in candidates):
            candidates.append(named)  # a model the agent names, though the ladder does not
        held: tuple[tuple[ModelFacts, str], ...] = ()
        if settings.paid == "never" or not interactive:  # privacy is the pick's own rule
            why = "paid models are off in your settings" if interactive else "a routine runs local"
            held = tuple((m, why) for m in candidates if m.tier != "local")
            candidates = [m for m in candidates if m.tier == "local"]
        room = (
            None
            if self.budget is None or session_id is None
            else await self.budget.room(session_id)
        )
        traits = Traits(
            reply_reserve=router.context_settings().reply_reserve,
            needs_tools=True,
            local_only=local_only,
            # A chat on a hosted model is paid already; on a local one the user has not agreed.
            paid_allowed=own.tier != "local"
            or answer in ("session", "once")
            or (chat_paid and settings.paid != "always_ask"),
            # A spent cap takes the paid models out, so the helper lands on a local one.
            paid_room_usd=None if room is None else room.usd,
        )
        return _HelperSetup(own, candidates, traits, room, held)

    async def resolve_wish(self, agent: Agent | AgentSnapshot, cwd: str | None) -> WishPick | None:
        """What the wish of ``agent`` becomes for a new chat in ``cwd``: the pick a helper of it
        would get, for the default model as the lead, with no paid consent given yet.

        None without model facts. A paid pick is reported as it is, and says it asks first.
        """
        settings = self._runtime.router.routing_settings()
        wish = wish_of(agent, settings.roles)
        lead = self._runtime.router.default
        if lead is None:
            return None
        setup = await self._helper_setup(
            wish,
            lead,
            {},
            None,
            interactive=True,
            local_only=self.local_only(cwd),
            chat_paid=False,
        )
        if setup is None:
            return None
        choice = pick_helper(wish, setup.own, setup.candidates, setup.traits, setup.held)
        detail = choice.detail
        if choice.needs_consent:
            local = pick_local(wish, setup.own, setup.candidates, setup.traits)
            detail = _asks_first(choice, local)
        override = wish != agent.wish
        return WishPick(
            profile=choice.model.profile,
            tier=choice.model.tier,
            detail=detail,
            fresh_window=choice.fresh_window,
            overridden_by=wish if override else None,
        )

    async def _plan_helpers(
        self, state: AgentState, config: RunnableConfig, helpers: Sequence[HelperSpec]
    ) -> tuple[str | None, list[tuple[AgentSnapshot, str]]]:
        """The folder of a ``delegate`` call and, for each spec, its agent and system prompt.

        Each agent is the file of that name as the folder of the call sees it: a project agent
        only in a trusted folder. Its tools are the ones its lead may use too, and its limits are
        resolved from ``config.toml`` and the file. Only an agent whose
        tools all read can run now. Raises :class:`~golem.tools.registry.ToolError` for an
        agent that is unknown, held back or not available yet.
        """
        configurable = cast(Mapping[str, object], config.get("configurable", {}))
        raw = configurable.get(CWD_KEY)
        cwd = raw if isinstance(raw, str) and raw != "" else None
        root = None if cwd is None else Path(cwd)
        view = self._agents.view(root)
        lead = self._sessions.get(state["session_id"])
        offered = set(
            self._runtime.tools.scoped(
                _scope(lead) if lead is not None else ToolScope(root=root)
            ).names
        )
        chosen: list[tuple[AgentSnapshot, str]] = []
        for spec in helpers:
            if spec.agent == "":
                names = ", ".join(a.name for a in view.usable())
                raise ToolError(f"delegate needs an agent: one of {names}")
            agent = view.get(spec.agent)
            if agent is None:
                held = {a.name for a in self._agents.blocked(root) if a.valid}
                if spec.agent in held:
                    raise ToolError(
                        f"agent {spec.agent} is in this project's .golem/agents, and the "
                        "project is not in trusted_projects, so it cannot run"
                    )
                names = ", ".join(a.name for a in view.usable())
                raise ToolError(f"unknown agent {spec.agent}; the agents are {names}")
            reason = unavailable_reason(agent, self._is_read_only, cwd)
            if reason is not None:
                raise ToolError(reason)
            source: AgentOrigin = next(e.origin for e in view.listed if e.agent is agent)
            tools = [name for name in agent.tools if name in offered or name == "delegate"]
            snapshot = snapshot_of(agent, source, tools, self._runtime.router.agent_settings())
            chosen.append((snapshot, agent.body))
        return cwd, chosen

    async def start_helpers(
        self,
        *,
        state: AgentState,
        config: RunnableConfig,
        call_id: str,
        helpers: Sequence[HelperSpec],
        cheaper: bool = False,
    ) -> None:
        """Start the helpers of the ``delegate`` call ``call_id``, or find them again.

        Every spec is checked (:meth:`_plan_helpers`) before any helper starts. Raises
        :class:`~golem.tools.registry.ToolError` for an agent that is unknown, held back or
        not available yet, and as :meth:`start_helper` does.

        ``cheaper`` is the answer "Use a cheaper model" to the estimate: every helper starts on
        the model :meth:`_cheaper_model` gives, as if its spec had named that model. Without
        one the helpers start as planned.
        """
        cwd, chosen = await self._plan_helpers(state, config, helpers)
        named: str | None = None
        if cheaper:
            async with self._lock:
                lead = await self._resolve(state["session_id"])
                local_only = self.local_only(cwd) or lead.route == "local"
                named = await self._cheaper_model(lead, state["model_profile"], local_only)
        view = self._agents.view(None if cwd is None else Path(cwd))
        for index, (spec, (snapshot, prompt)) in enumerate(zip(helpers, chosen, strict=True)):
            agent = view.get(snapshot.name)
            await self.start_helper(
                state["session_id"],
                call_id,
                index,
                snapshot,
                spec.brief,
                state["model_profile"],
                cwd,
                label=spec.label,
                prompt=prompt,
                asked_model=named or spec.model,
                gets=() if agent is None else agent.gets,
                files=spec.files,
            )

    async def estimate_helpers(
        self, *, state: AgentState, config: RunnableConfig, helpers: Sequence[HelperSpec]
    ) -> EstimateCard | None:
        """What the batch of a ``delegate`` call is estimated to cost, None when there is no
        estimate to show (step 15.6.5, ADR-059 section 5).

        The helpers' models are picked as :meth:`start_helper` will pick them (the same
        :meth:`_helper_model`, which reads cached facts and changes nothing). None for:

        - a batch of local helpers only, which costs nothing;
        - a batch where a helper's pick asks the paid question (a local lead, a paid helper):
          that question is asked anyway, and the estimate does not come on top of it;
        - a paid model with no known price (the batch cannot be called large);
        - a spec that does not resolve: :meth:`start_helpers` refuses it with its own message.
        """
        try:
            cwd, chosen = await self._plan_helpers(state, config, helpers)
        except ToolError:
            return None
        async with self._lock:
            lead = await self._resolve(state["session_id"])
            local_only = self.local_only(cwd) or lead.route == "local"
            plans: list[HelperPlan] = []
            for spec, (snapshot, _prompt) in zip(helpers, chosen, strict=True):
                picked = await self._helper_model(
                    lead,
                    state["model_profile"],
                    snapshot,
                    local_only,
                    brief=spec.brief,
                    asked=spec.model,
                )
                if picked.ask is not None:
                    return None
                if picked.choice is None or picked.choice.model is None:
                    return None  # no model facts: the tier and the price are not known
                facts = picked.choice.model
                plans.append(
                    HelperPlan(
                        model=picked.profile,
                        brief=spec.brief,
                        local=facts.tier == "local",
                        price=facts.price,
                        max_tokens=snapshot.limits.max_tokens,
                    )
                )
            batch = estimate_batch(plans)
            if batch is None:
                return None
            settings = self._runtime.router.agent_settings()
            return EstimateCard(
                estimate_usd=batch.total_usd,
                allowed_usd=settings.per_message_cost,
                ask_over_usd=settings.estimate_over,
                model=batch.model,
                cheaper_model=await self._cheaper_model(
                    lead, state["model_profile"], local_only, than=batch.model
                ),
            )

    async def _cheaper_model(
        self, lead: _LiveSession, model_profile: str, local_only: bool, than: str | None = None
    ) -> str | None:
        """The model "Use a cheaper model" starts helpers on: the pick for the wish ``cheapest``.

        None when it is the model the helpers run on already (``than``, else the lead's) or the
        lead's own, when the pick would ask the paid question, and without model facts. With the
        manager's lock held.
        """
        setup = await self._helper_setup(
            "cheapest",
            model_profile,
            lead.options,
            lead.session_id,
            interactive=not lead.origin.startswith("routine:"),
            local_only=local_only,
            chat_paid=lead.paid_ok,
        )
        if setup is None:
            return None
        pick = pick_helper("cheapest", setup.own, setup.candidates, setup.traits, setup.held)
        if pick.needs_consent or pick.model.profile in (than or model_profile, model_profile):
            return None
        return pick.model.profile

    def unavailable_reason(self, agent: Agent, cwd: str | None = None) -> str | None:
        """Why ``agent`` cannot be started now (the text ``delegate`` refuses with), or None.

        ``cwd`` is the lead's folder: an agent that changes files needs it to be a git checkout.
        """
        return unavailable_reason(agent, self._is_read_only, cwd)

    def changing_tools(self, agent: Agent) -> list[str]:
        """The tools of ``agent`` that are not read-only."""
        return writing_tools(agent, self._is_read_only)

    def _is_read_only(self, name: str) -> bool:
        tool = self._runtime.tools.get(name)
        return tool is not None and tool.read_only

    def _advisor_ready(self, cwd: str | None) -> bool:
        """Whether a lead in this folder can ask the advisor: ``delegate`` is offered and the
        agent is usable."""
        if self._runtime.router.agent_settings().use_helpers == "never":
            return False
        agent = self._agents.view(Path(cwd) if cwd else None).get("advisor")
        return agent is not None and unavailable_reason(agent, self._is_read_only, cwd) is None

    def _reader_ready(self, cwd: str | None) -> bool:
        """Whether a lead in this folder can hand reading to a helper: ``use_helpers`` is
        ``when_needed`` and a reading agent (the ``explorer``) is usable."""
        if self._runtime.router.agent_settings().use_helpers != "when_needed":
            return False
        agent = self._agents.view(Path(cwd) if cwd else None).get("explorer")
        return agent is not None and unavailable_reason(agent, self._is_read_only, cwd) is None

    def _delegate_text(self, root: Path | None) -> str:
        """The description of ``delegate`` for a folder: the agent types its sessions see."""
        agents = self._agents.view(root).usable()
        return describe([(agent.name, agent.description) for agent in agents], self._named_models())

    def _named_models(self) -> list[str]:
        """What a lead may name as a helper's ``model``, for the description of ``delegate``.

        Read from the settings and the cached listing (no call, no clock), so the text is the
        same on every turn until they change. The tiers that exist come first, then local
        models, then hosted ones, cheapest first. Local ones are profiles that can run and
        installed listed models, at most :data:`_LOCAL_NAMED` when a hosted one is ready, so the
        hosted ones stay within what ``delegate`` shows. Hosted ones are profiles with a key and
        listed models that are ready; a profile hides the listed model it points at.
        """
        router = self._runtime.router
        local: list[str] = []
        hosted: list[tuple[float, str]] = []
        seen: set[str] = set()
        for name, settings in sorted(router.profiles().items()):
            try:
                resolved = router.resolve(name)
                if is_local(resolved.provider):
                    local.append(name)
                elif router.has_key(resolved.provider_name):
                    cost = None if settings.price is None else blended(settings.price)
                    hosted.append((float("inf") if cost is None else cost, name))
                else:
                    continue
                seen.add(resolved.ref)
            except (ModelConfigError, KeyStoreError):
                continue
        for listed in sorted(self.listed_models(), key=lambda m: m.ref):
            if listed.status != "ready" or listed.ref in seen:
                continue
            seen.add(listed.ref)
            configured = router.provider(listed.provider)
            if is_local(configured) if configured is not None else listed.provider == "ollama":
                local.append(listed.ref)
            else:
                cost = None if listed.price is None else blended(listed.price)
                hosted.append((float("inf") if cost is None else cost, listed.ref))
        if hosted:
            local = local[:_LOCAL_NAMED]
        tiers = [*(["local"] if local else []), *(["budget", "frontier"] if hosted else [])]
        return [*tiers, *local, *(name for _, name in sorted(hosted))]

    async def helpers_ended(self, session_id: str, call_id: str, index: int | None = None) -> bool:
        """Whether every helper of the call has ended: its last run is over and its
        ``helper.ended`` is stored, or it was closed.

        A run is over before a worker's diff and checks are done, and ``helper.ended`` carries
        them: waiting for the event keeps the lead from reading a worker's line too early.
        A helper whose first send failed is closed and has no run: it counts as ended.
        ``index`` limits the check to the helper at that place in the call.
        """
        stored = await self._events.stored(session_id)
        done = {
            e.data.index
            for e in stored
            if isinstance(e, HelperEndedEvent) and e.data.call_id == call_id
        }
        for helper in await self._records.helpers_of(session_id, call_id):
            if index is not None and helper.helper_index != index:
                continue
            if helper.closed_at is not None:
                continue
            run = await self._run_records.latest(helper.session_id)
            if run is None or run.status in ("running", "waiting"):
                return False
            if helper.helper_index not in done:
                return False
        return True

    async def helper_results(
        self, session_id: str, call_id: str, index: int | None = None
    ) -> list[HelperOutcome]:
        """How each helper of the call ended, in the order of the call.

        ``index`` limits the list to the helper at that place in the call.
        """
        labels = {
            e.data.helper_id: e.data.label
            for e in await self._events.stored(session_id)
            if isinstance(e, HelperStartedEvent) and e.data.call_id == call_id
        }
        limit = self._runtime.child_limits.answer_chars
        found: list[HelperOutcome] = []
        given = 0
        ended = {
            e.data.index: e.data
            for e in await self._events.stored(session_id)
            if isinstance(e, HelperEndedEvent) and e.data.call_id == call_id
        }
        for helper in await self._records.helpers_of(session_id, call_id):
            if index is not None and helper.helper_index != index:
                continue
            run = await self._run_records.latest(helper.session_id)
            answer = ""
            run_events = [] if run is None else await self._events.for_run(run.run_id)
            if run is not None:
                answer = summarize_run(run_events).answer
            stopped = await self._stopped(helper.session_id, run, run_events)
            handed, over = await self._hand_back(
                session_id, helper.session_id, answer[:limit], MAX_BACK - given
            )
            given += len(handed)
            found.append(
                HelperOutcome(
                    agent=helper.agent or "explorer",
                    stopped=stopped,
                    text=answer[:limit],
                    files=handed,
                    files_cut=over,
                    label=labels.get(helper.session_id, ""),
                    covered=await self._covered(helper.session_id, stopped),
                    changes=_changes_line(ended.get(helper.helper_index or 0)),
                    worker=ended.get(helper.helper_index or 0),
                )
            )
        return found

    async def _hand_back(
        self, lead_id: str, helper_id: str, answer: str, room: int
    ) -> tuple[tuple[StoredFile, ...], int]:
        """The files a helper hands back: the ids its answer names that it holds, in the order
        named, at most ``room`` of them. Ids the lead already holds are left out.
        They go to the lead's session as links, not copies.
        Also how many more the answer named than there was room for."""
        store = self._runtime.files
        if store is None or not answer:
            return (), 0
        named = list(dict.fromkeys(FILE_ID.findall(answer)))
        if not named:
            return (), 0
        held = {f.file_id: f for f in await store.list(helper_id)}
        # A file the lead holds already (it lent it, or saw it itself) is not sent again.
        known = {f.file_id for f in await store.list(lead_id)}
        mine = [held[i] for i in named if i in held and i not in known]
        chosen = mine[: max(room, 0)]
        if chosen:
            await store.fork_session(helper_id, lead_id, {f.file_id for f in chosen})
        return tuple(chosen), len(mine) - len(chosen)

    async def _covered(self, helper_id: str, stopped: HelperStopped) -> str:
        """The line a helper's result starts with when it hit a limit: which one, and how far it
        got. Empty when it answered."""
        if stopped == "done":
            return ""
        stored = await self._events.stored(helper_id)
        created = next((e.data for e in stored if isinstance(e, SessionCreatedEvent)), None)
        brief = next(
            (
                e.data.text
                for e in stored
                if isinstance(e, MessageCompletedEvent) and e.data.role == "user"
            ),
            "",
        )
        limits = AgentLimits() if created is None or created.agent is None else created.agent.limits
        named = files_named(brief, None if created is None else created.cwd)
        return covered_line(limits, stopped, stored, named, calls_default=ChildLimits().max_calls)

    async def _stopped(
        self, helper_id: str, run: RunRecord | None, run_events: list[ChatEvent]
    ) -> HelperStopped:
        """Why the helper's last run ended: its status and events, and its agent's limits."""
        stored = await self._events.stored(helper_id)
        agent = next((e.data.agent for e in stored if isinstance(e, SessionCreatedEvent)), None)
        limit = None if agent is None else agent.limits.max_seconds
        ended = None if not run_events else run_events[-1].ts
        timed_out = helper_id in self._timed_out
        if not timed_out and limit is not None and ended is not None:
            # A stop at the limit that the daemon lost to a crash still reads as time.
            at = _epoch(ended)
            timed_out = (
                at is not None
                and run is not None
                and run.status == "cancelled"
                and working_ms(stored, at) >= limit * 1000
            )
        return stop_reason(
            None if run is None else run.status,
            run_events,
            agent,
            timed_out=timed_out,
            events=stored,
        )

    async def _helper_ended(
        self, session_id: str, run_id: str | None, stopped: HelperStopped | None = None
    ) -> None:
        """Store ``helper.ended`` in the lead's log, once, and see whether the lead can go on.

        ``stopped`` says how it ended when its run cannot: a helper that never got a turn."""
        record = await self._records.get(session_id)
        if (
            record is None
            or record.parent_session_id is None
            or record.parent_call_id is None
            or record.helper_index is None
        ):
            return
        lead, call_id, index = record.parent_session_id, record.parent_call_id, record.helper_index
        try:
            self._steps.pop(session_id, None)
            self._step_counts.pop(session_id, None)
            self._dispatcher_waits.discard(session_id)
            self._events.clear_step(session_id)
            stored = await self._events.stored(lead)
            if not any(
                isinstance(e, HelperEndedEvent)
                and e.data.call_id == call_id
                and e.data.index == index
                for e in stored
            ):
                started = next(
                    (
                        e
                        for e in stored
                        if isinstance(e, HelperStartedEvent) and e.data.helper_id == session_id
                    ),
                    None,
                )
                run = None if run_id is None else await self._run_records.get(run_id)
                run_events = [] if run_id is None else await self._events.for_run(run_id)
                summary = summarize_run(run_events)
                stopped_now = stopped or await self._stopped(session_id, run, run_events)
                cut: asyncio.CancelledError | None = None
                worker: dict[str, Any]
                try:
                    worker = await self._worker_result(session_id)
                except asyncio.CancelledError as exc:
                    # A Stop during the checks: say so, then let the cancellation go on.
                    cut = exc
                    worker = {"checks": "none", "checks_note": worker_result.STOPPED}
                await self._events.emit(
                    lead,
                    None if started is None else started.run_id,
                    "helper.ended",
                    HelperEndedData(
                        **worker,
                        call_id=call_id,
                        index=index,
                        stopped=stopped_now,
                        model_calls=summary.model_calls,
                        tokens=summary.tokens,
                        answer_tokens=len(summary.answer) // 4,
                        cost_usd=summary.cost_usd,
                        duration_ms=summary.duration_ms,
                        working_ms=summary.working_ms,
                    ),
                )
                if cut is not None:
                    raise cut
        finally:
            # The slot is freed only after `helper.ended` is stored: a helper that starts in it
            # must come after it in the lead's log, or the log shows more than `at_once`
            # running. Freed also when storing fails, so a queued helper is never stuck.
            self._ended_helpers.add(session_id)
        self._spawn_wake(lead)

    async def _worker_result(self, helper_id: str) -> dict[str, Any]:
        """The ``helper.ended`` fields of a helper with a copy: its diff and its checks.

        Empty for a helper without a copy. The diff is stored as an artifact of the helper, as
        the reviewer's is. The copy is kept. The checks run in the copy, after the helper's run
        and before ``helper.ended``, and are skipped for an empty diff.
        """
        live = self._sessions.get(helper_id)
        if live is not None and live.copy_path is not None and live.copy_baseline is not None:
            copy = copies.Copy(live.copy_path, live.copy_baseline)
        else:
            found = await self._records.copy_of(helper_id)
            if found is None:
                return {}
            copy = copies.Copy(Path(found[0]), found[1])
        try:
            diff = await copies.diff_since_baseline(copy)
        except copies.CopyError as exc:
            return {"checks": "none", "checks_note": f"the copy could not be read: {exc}"}
        files = worker_result.files_of(diff)
        artifacts = self._runtime.artifacts
        artifact_id = None
        if diff != "" and artifacts is not None:
            artifact_id = await artifacts.put(helper_id, None, "diff", diff)
        fields: dict[str, Any] = {
            "diff_artifact_id": artifact_id,
            "files": [WorkerFile(**asdict(f)) for f in files],
            "added": sum(f.added for f in files),
            "removed": sum(f.removed for f in files),
        }
        if diff == "":
            return {**fields, "checks": "none", "checks_note": worker_result.NO_CHANGES}
        policy = self._runtime.policy
        done = await worker_result.run_checks(
            copy.path, policy.coding(), self.check_runner, policy.shell()
        )
        return {
            **fields,
            "checks": done.checks,
            "checks_failed": done.failed or None,
            "checks_note": done.note,
        }

    async def _relay_wait(self, event: ModelWaitingEvent) -> None:
        """Tell the lead when a helper's model call waits in the dispatcher, and when it stops.

        The dispatcher's reason (``slot`` or ``provider``) goes to the lead's log as
        ``helper.state waiting`` with the line, the position, the holder and the backoff. The
        dispatcher already tells only on a new reason or position. The end is ``running``.
        """
        data = event.data
        helper = self._sessions.get(event.session_id)
        parent = None if helper is None else helper.parent
        if parent is None:
            return
        if data.waiting:
            if data.reason not in ("slot", "provider"):
                return
            state = HelperStateData(
                call_id=parent.call_id,
                index=parent.index,
                state="waiting",
                reason=data.reason,
                line=data.line,
                position=data.position,
                holder=data.holder,
                retry_in_ms=data.retry_in_ms,
            )
            self._dispatcher_waits.add(event.session_id)
        elif event.session_id in self._dispatcher_waits:
            self._dispatcher_waits.discard(event.session_id)
            state = HelperStateData(call_id=parent.call_id, index=parent.index, state="running")
        else:
            return
        lead = await self._run_records.latest(parent.session_id)
        await self._events.emit(
            parent.session_id, None if lead is None else lead.run_id, "helper.state", state
        )

    async def _relay_step(self, event: ChatEvent) -> None:
        """Put a tool call of a helper into its lead's log as ``helper.step``, thin on purpose."""
        if isinstance(event, ModelWaitingEvent):
            await self._relay_wait(event)
            return
        if not isinstance(
            event, ToolRequestedEvent | ToolStartedEvent | ToolCompletedEvent | ToolFailedEvent
        ):
            return
        helper = self._sessions.get(event.session_id)
        parent = None if helper is None else helper.parent
        if parent is None:
            return
        calls = self._steps.setdefault(event.session_id, {})
        status: Literal["running", "done", "failed"]
        if isinstance(event, ToolRequestedEvent):
            calls[event.data.call_id] = (event.data.name, _shown_args(event.data.args))
            if tokens_over(await self._events.for_run(event.run_id)):
                self._stop_for_limit(event.session_id, event.run_id, False)
            return
        if isinstance(event, ToolStartedEvent):
            status = "running"
            self._step_counts[event.session_id] = self._step_counts.get(event.session_id, 0) + 1
        elif isinstance(event, ToolFailedEvent) or event.data.failed:
            status = "failed"
        else:
            status = "done"
        known = calls.get(event.data.call_id)
        if known is None:
            return
        summary = _one_line(event.data.summary) if isinstance(event, ToolCompletedEvent) else None
        lead = await self._run_records.latest(parent.session_id)
        await self._events.emit(
            parent.session_id,
            None if lead is None else lead.run_id,
            "helper.step",
            HelperStepData(
                call_id=parent.call_id,
                index=parent.index,
                step_id=event.data.call_id,
                name=known[0],
                args=known[1],
                status=status,
                calls=self._step_counts.get(event.session_id, 0),
                summary=summary,
            ),
        )
        if summary is not None:
            # The run may have ended while the step was stored: its steps are cleared by then.
            await self._events.note_step(
                event.session_id,
                summary,
                lambda: self._steps.get(event.session_id) is calls,
            )

    def _stop_for_limit(self, helper_id: str, run_id: str, timed_out: bool) -> None:
        """Cancel the helper's run from a task of its own: the caller may be that run."""
        task = asyncio.create_task(self._limit_stop(helper_id, run_id, timed_out))
        self._limit_stops.add(task)
        task.add_done_callback(self._limit_stops.discard)

    async def _limit_stop(self, helper_id: str, run_id: str, timed_out: bool) -> None:
        live = self._runs.get(run_id)
        if live is None or live.task.done():
            return
        if timed_out:
            self._timed_out.add(helper_id)
        await self._stop([live], "user")

    def _arm_time_limit(self, session: _LiveSession, run_id: str) -> None:
        """Stop the helper's run when it has worked its agent's time limit."""
        seconds = None if session.agent is None else session.agent.limits.max_seconds
        if session.parent is None or seconds is None:
            return
        self._timers[run_id] = asyncio.create_task(
            self._time_limit(session.session_id, run_id, seconds)
        )

    async def _time_limit(self, helper_id: str, run_id: str, seconds: int) -> None:
        """Sleep for the working time left, and count again from the stored events.

        The clock stands still while the helper waits for you, a slot, a model load or a
        provider, so it is checked again every ``CLOCK_RECHECK`` seconds then.
        """
        live = self._runs.get(run_id)
        if live is not None:
            await live.control.started.wait()
        while True:
            stored = await self._events.stored(helper_id)
            if not any(isinstance(e, RunStartedEvent) and e.run_id == run_id for e in stored):
                await asyncio.sleep(0.01)  # the run is just starting: its first event is on the way
                continue
            now = self.wall_clock()
            left = seconds - working_ms(stored, now) / 1000
            if left <= 0:
                break
            await self.pause(CLOCK_RECHECK if clock_paused(stored, now) else left)
        await self._limit_stop(helper_id, run_id, True)

    def _spawn_wake(self, lead_id: str) -> None:
        task = asyncio.create_task(self._wake(lead_id), name=f"golem-wake-{lead_id}")
        self._wakes.add(task)
        task.add_done_callback(self._woke)

    def _woke(self, task: asyncio.Task[None]) -> None:
        self._wakes.discard(task)
        _report(task, "wake task failed")

    async def _wake(self, lead_id: str) -> None:
        """Go on with a lead parked for its helpers, when all of them have ended.

        Stores ``helper.wait`` resumed for each call it waited on, then runs the lead on with
        ``Answer.helpers_done()``. Does nothing for a lead that is not parked, that is being
        cancelled or closed, or that still has a helper at work.
        """
        async with self._lock:
            if lead_id in self._stopping:
                return
            await self._start_queued(lead_id)
            run = await self._run_records.waiting(lead_id)
            if run is None or run.wait_reason != "team":
                return
            try:
                session = await self._resolve(lead_id)
            except (SessionNotFoundError, SchemaMismatchError):
                return
            if session.task is not None and not session.task.done():
                # helper.wait is stored before the parked task has finished closing its stream.
                await asyncio.wait({session.task})
            found = await self._events.for_run(run.run_id)
            calls = parked_calls(found)
            for call_id in calls:
                if not await self.helpers_ended(lead_id, call_id):
                    return
            for call_id in calls:
                ids = [h.session_id for h in await self._records.helpers_of(lead_id, call_id)]
                await self._events.emit(
                    lead_id,
                    run.run_id,
                    "helper.wait",
                    HelperWaitData(call_id=call_id, state="resumed", helper_ids=ids),
                )
            turn = open_turn(found)
            asked = tuple(
                dict.fromkeys(e.data.call_id for e in found if e.type == "approval.needed")
            )
            prompt = next(
                (
                    e.data.text
                    for e in reversed(found)
                    if isinstance(e, MessageCompletedEvent) and e.data.role == "user"
                ),
                "",
            )
            # A woken lead is an ordinary session, so it carries memory like any other run.
            memory = self._memory_access(session, session.model_profile, prompt)
            resume = self._resume_of(
                session,
                run.run_id,
                "wake",
                turn.user_message_id,
                tuple(turn.open_calls),
                asked,
                memory,
            )
            control = RunControl()
            work = self._resumed(session, resume, control, None)
            await self._start(session, run.run_id, control, work, memory)

    def _resume_of(
        self,
        session: _LiveSession,
        run_id: str,
        go: Literal["wake", "continue"],
        user_message_id: str | None,
        open_calls: tuple[str, ...] = (),
        asked: tuple[str, ...] = (),
        memory: MemoryAccess | None = None,
    ) -> Resume:
        """A run that goes on with no answer from you, with the session as it is now.

        ``memory`` is for a woken lead. A helper's run never carries it.
        """
        return Resume(
            session_id=session.session_id,
            run_id=run_id,
            call_id="",
            name="",
            decision="allow",
            user_message_id=user_message_id,
            open_calls=open_calls,
            cwd=session.cwd,
            allowed_tools=_ordered(session.allowed_tools),
            asked=asked,
            mcp_servers=tuple(sorted(session.mcp_servers)),
            pinned=tuple(session.skills),
            pinned_folders=self._pinned_folders(session),
            options=dict(session.options),
            permission_mode=session.permission_mode,
            checks=session.checks,
            plan_first=session.plan_first,
            local_only=self.local_only(session.cwd) or session.route == "local",
            pins=session.pins,
            child=self._child_of(session),
            go=go,
            memory=memory if go == "wake" else None,
        )

    async def _after_run(self, session_id: str, run_id: str) -> None:
        """What a run that stopped without finishing means for its helpers.

        A failed lead takes its helpers with it. A lead parked for its helpers is looked at once
        more, since a helper may have ended before the park was stored.
        """
        run = await self._run_records.get(run_id)
        if run is None:
            return
        if run.status == "failed":
            await self._cancel_helpers(session_id)
        elif run.status == "waiting" and run.wait_reason == "team":
            self._spawn_wake(session_id)

    async def _cancel_helpers(self, lead_id: str) -> None:
        """Cancel the runs of the helpers of ``lead_id`` that have not ended.

        A stopped helper ends ``cancelled``. Their sessions stay open. A helper that never got a
        turn is closed and ends too.
        """
        await self._drop_queued(lead_id)
        for helper in await self._records.open_helpers(lead_id):
            run = await self._run_records.latest(helper)
            if run is None or run.status not in ("running", "waiting"):
                continue
            live = self._runs.get(run.run_id)
            if live is not None and not live.task.done():
                await self._stop([live], "user")
            elif run.status == "waiting":
                async with self._lock:
                    await self._cancel_waiting(helper, run.run_id)
            else:
                # A run a stopped daemon left open: it has no task to cancel.
                found = await self._events.for_run(run.run_id)
                cancelled = RunCancelledData(reason="shutdown")
                await end_run(run, found, self._events, self._runtime, cancelled)
                await self._ended(helper, run.run_id, None)

    async def is_helper(self, session_id: str) -> bool:
        """Whether the session is a helper session."""
        record = await self._records.get(session_id)
        return record is not None and record.parent_session_id is not None

    async def stop_helper(self, session_id: str) -> bool:
        """Cancel the run of one helper, a parked one too. The helper ends ``cancelled``, and its
        lead and the other helpers go on.

        Returns False when the helper has no run in progress. Raises
        :class:`SessionNotFoundError`, or :class:`NotAHelperError` for a session with no lead.
        """
        record = await self._records.get(session_id)
        if record is None:
            raise SessionNotFoundError(session_id)
        if record.parent_session_id is None:
            raise NotAHelperError
        if await self._drop_queued(record.parent_session_id, session_id):
            return True
        run = await self._run_records.latest(session_id)
        if run is None or run.status not in ("running", "waiting"):
            return False
        return await self._cancel_run(run.run_id)

    async def _worker_copy(self, lead_id: str, helper_id: str) -> tuple[copies.Copy, str, int]:
        """The copy, call id and index of an ended worker of ``lead_id``.

        Raises :class:`SessionNotFoundError` and :class:`HelperCopyError`.
        """
        record = await self._records.get(helper_id)
        if record is None or await self._records.get(lead_id) is None:
            raise SessionNotFoundError(helper_id)
        if (
            record.parent_session_id != lead_id
            or record.parent_call_id is None
            or record.helper_index is None
        ):
            raise HelperCopyError("this is not a helper of this session")
        call_id, index = record.parent_call_id, record.helper_index
        stored = await self._events.stored(lead_id)
        if not any(
            isinstance(e, HelperEndedEvent) and e.data.call_id == call_id and e.data.index == index
            for e in stored
        ):
            raise HelperCopyError("the worker is still working: wait for it to finish")
        found = await self._records.copy_of(helper_id)
        if found is None:
            raise HelperCopyError(
                "this worker has no diff: it was applied or discarded, or it only read"
            )
        return copies.Copy(Path(found[0]), found[1]), call_id, index

    async def _forget_copy(self, helper_id: str, copy: copies.Copy) -> None:
        """Remove the copy and clear it from the helper's record and its live session."""
        await asyncio.shield(copies.remove(copy.path))
        await self._records.clear_copy(helper_id)
        live = self._sessions.get(helper_id)
        if live is not None:
            live.copy_path = live.copy_baseline = None

    async def apply_helper(self, lead_id: str, helper_id: str) -> list[str]:
        """Take the diff of a worker into the lead's folder, through the change set.

        Every file is checked first: the project's file must be what the copy started from.
        Then each file is written and recorded as a change with source ``helper``, all under one
        fresh run id, so one ``changes.revert`` of that run restores the folder. That is a rewind
        of the folder to before the apply: it undoes later changes too, including a later apply.
        Stores
        ``file.changed`` for each and ``helper.applied``, and removes the copy. Returns the
        change ids. A file that is not UTF-8 text is written but cannot be recorded, so an undo
        leaves it.

        Raises :class:`SessionNotFoundError`, :class:`SessionBusyError` (the lead has a run),
        :class:`HelperCopyError` and :class:`HelperConflictError`.
        """
        changes = self._runtime.changes
        async with self.idle(lead_id) as folder:
            if folder is None or changes is None:
                raise HelperCopyError("this session has no folder to apply to")
            copy, _call, _index = await self._worker_copy(lead_id, helper_id)
            try:
                planned = await apply_worker.plan(copy, Path(folder))
            except apply_worker.ApplyConflict as exc:
                raise HelperConflictError(exc.path) from exc
            except (ToolError, copies.CopyError, OSError) as exc:
                raise HelperCopyError(str(exc)) from exc
            run_id = new_id("r")
            ids: list[str] = []
            for item in planned:
                try:
                    await asyncio.to_thread(apply_worker.write, item)
                except ToolError as exc:
                    raise HelperCopyError(str(exc)) from exc
                try:
                    before = apply_worker.text_of(item.before)
                    after = apply_worker.text_of(item.after)
                except UnicodeDecodeError:
                    continue
                change = await changes.record(
                    session_id=lead_id,
                    run_id=run_id,
                    call_id=None,
                    path=item.path,
                    before=before,
                    after=after,
                    source="helper",
                )
                ids.append(change.change_id)
                await self._events.emit(
                    lead_id,
                    run_id,
                    "file.changed",
                    FileChangedData(
                        change_id=change.change_id,
                        path=item.path,
                        status=status_of(change.before_sha, change.after_sha),
                        added=change.added,
                        removed=change.removed,
                        source="helper",
                    ),
                )
            await self._events.emit(
                lead_id,
                run_id,
                "helper.applied",
                HelperAppliedData(helper_id=helper_id, change_ids=ids),
            )
            await self._forget_copy(helper_id, copy)
            return ids

    async def discard_helper(self, lead_id: str, helper_id: str) -> None:
        """Drop the diff of a worker: store ``helper.discarded`` and remove its copy.

        Raises :class:`SessionNotFoundError` and :class:`HelperCopyError`.
        """
        copy, _call, _index = await self._worker_copy(lead_id, helper_id)
        await self._events.emit(
            lead_id, None, "helper.discarded", HelperDiscardedData(helper_id=helper_id)
        )
        await self._forget_copy(helper_id, copy)

    async def retry_helper(self, lead_id: str, helper_id: str) -> str:
        """Run a worker's brief again on a stronger model, in a fresh copy of the folder.

        The new helper is a sibling in the same ``delegate`` call (the next index): the call
        has returned, so it does not wait for it. The old copy is discarded. Returns the new
        helper's session id.

        Raises :class:`SessionNotFoundError`, :class:`HelperCopyError`, and as
        :meth:`start_helper` does.
        """
        _copy, call_id, _index = await self._worker_copy(lead_id, helper_id)
        async with self._lock:
            old = await self._resolve(helper_id)
            lead = await self._resolve(lead_id)
            agent = old.agent
            if agent is None or lead.cwd is None:
                raise HelperCopyError("this worker cannot be started again")
            prompt = old.prompt or self._prompt_of(agent, old)
            model, cwd = lead.model_profile, lead.cwd
        stored = await self._events.stored(lead_id)
        label = next(
            (
                e.data.label
                for e in stored
                if isinstance(e, HelperStartedEvent) and e.data.helper_id == helper_id
            ),
            "",
        )
        brief = next(
            (m.text for m in (await self.inspect(helper_id)).messages if m.role == "user"), ""
        )
        if brief == "":
            raise HelperCopyError("the worker's brief could not be read")
        index = len(await self._records.helpers_of(lead_id, call_id))
        ref = await self.start_helper(
            lead_id,
            call_id,
            index,
            agent,
            brief,
            model,
            cwd,
            label=label,
            prompt=prompt,
            asked_model="stronger",
        )
        await self.discard_helper(lead_id, helper_id)
        return ref.session_id

    async def cancel_helpers(self, lead_id: str) -> None:
        """End the runs of the helpers of ``lead_id`` that are still open."""
        await self._cancel_helpers(lead_id)

    async def resume_helper(self, run: RunRecord) -> None:
        """Run a helper's ``running`` run on from its checkpoint, with no new input.

        A helper that was closed meanwhile has its run cancelled instead.
        """
        async with self._lock:
            try:
                session = await self._resolve(run.session_id)
            except SessionNotFoundError:
                found = await self._events.for_run(run.run_id)
                cancelled = RunCancelledData(reason="shutdown")
                await end_run(run, found, self._events, self._runtime, cancelled)
                await self._ended(run.session_id, run.run_id, None)
                return
            resume = self._resume_of(session, run.run_id, "continue", None)
            control = RunControl()
            work = self._resumed(session, resume, control, None)
            await self._start(session, run.run_id, control, work)

    async def reconcile_helpers(self) -> None:
        """Write the ``helper.ended`` a crash lost, and wake each lead whose helpers have ended."""
        for run in await self._run_records.parked():
            found = await self._events.for_run(run.run_id)
            for call_id in parked_calls(found):
                for helper in await self._records.helpers_of(run.session_id, call_id):
                    last = await self._run_records.latest(helper.session_id)
                    if last is None or last.status not in ("running", "waiting"):
                        ended_run = None if last is None else last.run_id
                        await self._helper_ended(helper.session_id, ended_run)
            await self._wake(run.session_id)

    def _turn_of(
        self,
        session: _LiveSession,
        routed: _Routed,
        *,
        run_id: str,
        user_message_id: str,
        text: str,
        skill: Invocation | None,
        typed: str | None,
        begun: bool = False,
        growth: Growth | None = None,
        local_only: bool = False,
        read_folders: tuple[str, ...] = (),
        memory: MemoryAccess | None = None,
        files: tuple[FileInfo, ...] = (),
    ) -> Turn:
        return Turn(
            session_id=session.session_id,
            run_id=run_id,
            text=text,
            skill=skill,
            typed=typed,
            model_profile=routed.profile,
            schema_version=session.schema_version,
            user_message_id=user_message_id,
            assistant_message_id=new_id("m"),
            cwd=session.cwd,
            allowed_tools=_ordered(session.allowed_tools),
            mcp_servers=tuple(sorted(session.mcp_servers)),
            pinned=tuple(session.skills),
            pinned_folders=self._pinned_folders(session),
            options=dict(session.options),
            permission_mode=session.permission_mode,
            checks=session.checks,
            plan_first=session.plan_first,
            local_only=local_only or session.route == "local",
            pins=session.pins,
            routed=routed.choice,
            begun=begun,
            growth=growth,
            step_up=session.route == "auto",
            replaces=routed.replaces,
            read_folders=read_folders,
            child=self._child_of(session),
            memory=memory,
            files=files,
        )

    async def _pictures(self, session_id: str, fresh: Sequence[FileInfo] = ()) -> int:
        """How many pictures the session holds: the ones a call may send in picture form.

        ``fresh`` are files of a message that is not bound yet (:meth:`outlook`); one the session
        already holds counts once."""
        store = self._runtime.files
        if store is None:
            return 0
        ids = {f.file_id for f in await store.list(session_id) if f.mime.startswith("image/")}
        ids.update(f.id for f in fresh if f.mime.startswith("image/"))
        return len(ids)

    async def outlook(self, session_id: str, ids: Sequence[str], cwd: str | None = None) -> Outlook:
        """What the next turn of the session would do with the files ``ids``. Read-only: no
        file is bound, no model is loaded or called, nothing is stored.

        The model is the one :meth:`_send` would take (the same :meth:`_route`, with the files
        as the fresh ones), and the form of each file is the one :func:`hydrate` gives it: a
        picture for a model that sees, a description from the reader role, else a note.
        ``cwd`` is the folder of a session that has none yet.

        Raises :class:`SessionNotFoundError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            session = await self._resolve(session_id)
        store = self._runtime.files
        found = (
            [] if store is None else [f for i in dict.fromkeys(ids) if (f := await store.get(i))]
        )
        fresh = tuple(
            FileInfo(
                id=f.file_id, name=f.name, mime=f.mime, size=f.size, width=f.width, height=f.height
            )
            for f in found
        )
        folder = session.cwd if session.cwd is not None else cwd
        local_only = self.local_only(folder)
        profile = session.model_profile
        if session.route != "pinned":
            try:
                profile = (
                    await self._route(session, "", None, local_only=local_only, fresh=fresh)
                ).profile
            except ModelConfigError:
                profile = session.model_profile
        sees = bool(self._runtime.vision_of and self._runtime.vision_of(profile))
        reader = self._runtime.reader
        by = None if reader is None else reader.model_for(local_only=local_only)
        recognizer = self._runtime.recognizer
        pictures = any(f.mime.startswith("image/") for f in fresh)
        vision = None
        if pictures and not sees:
            vision = await self._vision_for(session, local_only)
        items: list[OutlookItem] = []
        for f in fresh:
            if not f.mime.startswith("image/"):
                form, why = await self._text_form(f)
                items.append(OutlookItem(f.id, f.name, form, why))
            elif sees:
                items.append(OutlookItem(f.id, f.name, "picture"))
            elif by is not None:
                items.append(OutlookItem(f.id, f.name, "description", by))
            elif recognizer is not None and recognizer.available:
                # Not run here: whether the picture has words is only known once it is read.
                items.append(OutlookItem(f.id, f.name, "text", RECOGNIZER_MODEL))
            else:
                items.append(OutlookItem(f.id, f.name, "note"))
        return Outlook(
            profile, sees, by, vision, local_only, folder if local_only else None, tuple(items)
        )

    async def _text_form(self, file: FileInfo) -> tuple[Literal["text", "note"], str | None]:
        """``text`` for a text file the next turn puts in the message; else ``note`` and why
        (``by``: read in pages, not text, or gone). Every model reads text."""
        store = self._runtime.files
        if store is None:
            return "note", GONE
        try:
            data = await store.open(file.id)
        except FileError:
            return "note", GONE
        text = decode_text(data)
        if text is None:
            return "note", NOT_TEXT
        form, why = text_form(file.name, text)
        return ("note", why) if form == "note" else ("text", None)

    async def look(self, session_id: str, file_id: str) -> None:
        """Send the picture ``file_id`` of the session in full on its next turn, "Look again".

        Kept in memory for that one turn; nothing is stored.

        Raises :class:`SessionNotFoundError`, :class:`SchemaMismatchError`, or
        :class:`UnknownFileError` when the file is not a picture the session holds.
        """
        async with self._lock:
            await self._resolve(session_id)
        store = self._runtime.files
        if store is None:
            raise UnknownFileError("this daemon keeps no files")
        held = {f.file_id for f in await store.list(session_id) if f.mime.startswith("image/")}
        if file_id not in held:
            raise UnknownFileError(f"no picture {file_id} in this session")
        self._runtime.look_again(session_id, file_id)

    async def _vision_for(self, session: _LiveSession, local_only: bool) -> str | None:
        """A model on this Mac that sees pictures and may run this turn: the pick among the
        local models that see, by the same rules as a routed turn. None when there is none."""
        router = self._runtime.router
        settings = router.routing_settings()
        everything = await self._facts_of(session, settings.ladder.model_dump().values())
        own = next((m for m in everything if session.model_profile in (m.profile, m.ref)), None)
        if own is None:
            return None
        seeing = [m for m in everything if m.vision and m.tier == "local" and m.ready]
        traits = Traits(
            reply_reserve=router.context_settings().reply_reserve,
            needs_tools=True,
            has_image=True,
            local_only=True,
        )
        choice = pick("auto", own, seeing, traits)
        return None if choice.model is None else choice.model.profile

    async def held_file_ids(self, session_id: str) -> list[str]:
        """The ids of the files the session holds, oldest first. Empty when there are none."""
        store = self._runtime.files
        if store is None:
            return []
        return [f.file_id for f in await store.list(session_id)]

    async def check_files(self, ids: Sequence[str]) -> None:
        """Raises :class:`~golem.store.files.FileError` when ``ids`` could not go with a message
        of a session that holds no file yet: too many, unknown, or held by another session."""
        if not ids:
            return
        store = self._runtime.files
        if store is None:
            raise UnknownFileError("this daemon keeps no files")
        store.ensure_count(len(ids))
        for file_id in dict.fromkeys(ids):
            await store.ensure_free(file_id)

    async def _bind_files(self, session_id: str, ids: Sequence[str]) -> tuple[FileInfo, ...]:
        """Hold the files ``ids`` for the session, in the order named, and say what they are.

        Raises :class:`~golem.store.files.FileError` at the first bad id."""
        if not ids:
            return ()
        store = self._runtime.files
        if store is None:
            raise UnknownFileError("this daemon keeps no files")
        store.ensure_count(len(ids))
        ordered = list(dict.fromkeys(ids))
        found = [await store.bind(file_id, session_id) for file_id in ordered]
        return tuple(
            FileInfo(
                id=item.file_id,
                name=item.name,
                mime=item.mime,
                size=item.size,
                width=item.width,
                height=item.height,
            )
            for item in found
        )

    async def answer_consent(self, session_id: str, run_id: str, answer: ConsentAnswer) -> str:
        """Answer the paid step-up question ``run_id`` waits on, and go on with that run.

        ``session`` allows paid models for the rest of the session (unless ``[routing] paid``
        is ``always_ask``) and runs the turn on the paid model. ``once`` runs this turn on it.
        ``local`` picks again among the local models. Returns the run's id.

        A helper's question (ADR-059) is answered the same way, addressed to the helper. The
        answer is the batch's: the other helpers of the same ``delegate`` call that wait on the
        same question are answered with it, so the question is asked once. A ``session`` yes
        is the lead's: ``paid_ok`` is set on the lead, not on the helper. ``local`` runs the
        helper on a local model, or the lead's, with a fresh window.

        Raises :class:`ApprovalNotFoundError`, :class:`ConsentAnswerError`,
        :class:`SessionNotFoundError`, or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            started = await self._answer_consent(session_id, run_id, answer)
            await self._answer_batch(session_id, answer)
            return started

    async def _answer_batch(self, helper_id: str, answer: ConsentAnswer) -> None:
        """Give ``answer`` to the helpers of the same call that wait on the same question."""
        record = await self._records.get(helper_id)
        if record is None or record.parent_session_id is None or record.parent_call_id is None:
            return
        for other in await self._records.helpers_of(
            record.parent_session_id, record.parent_call_id
        ):
            if other.session_id == helper_id:
                continue
            waiting = await self._run_records.waiting(other.session_id)
            if waiting is None:
                continue
            found = pending_consent(await self._events.for_run(waiting.run_id))
            if found is None or found.helper_id is None or answer not in found.alternatives:
                continue
            await self._answer_consent(other.session_id, waiting.run_id, answer)

    async def _answer_consent(self, session_id: str, run_id: str, answer: ConsentAnswer) -> str:
        """:meth:`answer_consent`, with the manager's lock held."""
        session = await self._resolve(session_id)
        waiting = await self._run_records.waiting(session_id)
        pending = None
        if waiting is not None and waiting.run_id == run_id:
            pending = pending_consent(await self._events.for_run(run_id))
        if pending is None:
            raise ApprovalNotFoundError(run_id)
        if answer not in pending.alternatives:
            raise ConsentAnswerError(f"this question does not offer {answer}")
        await self._events.emit(
            session_id,
            run_id,
            "route.consent.answered",
            RouteConsentAnsweredData(answer=answer),
        )
        if answer == "session" and self._runtime.router.routing_settings().paid != "always_ask":
            # A helper's yes is the chat's: it is the lead that has agreed.
            agreed = session
            if pending.helper_id is not None and session.parent is not None:
                agreed = await self._resolve(session.parent.session_id)
            if not agreed.paid_ok:
                await self._events.emit(
                    agreed.session_id, None, "session.updated", SessionUpdatedData(paid_ok=True)
                )
                agreed.paid_ok = True
        if pending.signal is not None:
            memory = self._memory_access(session, session.model_profile, pending.text)
            # The run is paused in its middle: it goes on with the answer, not a new turn.
            resume = Resume(
                session_id=session_id,
                run_id=run_id,
                call_id="",
                name="",
                decision="deny",
                user_message_id=pending.user_message_id,
                open_calls=(),
                consent=answer,
                cwd=session.cwd,
                allowed_tools=_ordered(session.allowed_tools),
                mcp_servers=tuple(sorted(session.mcp_servers)),
                pinned=tuple(session.skills),
                pinned_folders=self._pinned_folders(session),
                options=dict(session.options),
                permission_mode=session.permission_mode,
                checks=session.checks,
                plan_first=session.plan_first,
                local_only=self.local_only(session.cwd) or session.route == "local",
                pins=session.pins,
                child=self._child_of(session),
                memory=memory,
            )
            control = RunControl()
            work = self._resumed(session, resume, control, None)
            await self._start(session, run_id, control, work, memory)
            return run_id
        room = None if self.budget is None else await self.budget.room(session_id)
        try:
            local_only = self.local_only(session.cwd)
            if pending.helper_id is not None:
                routed, local_only = await self._answered_helper(session, answer, local_only)
            else:
                routed = await self._route(
                    session,
                    pending.text,
                    room,
                    answer,
                    local_only,
                    replaces=pending.replaces,
                    fresh=pending.files,
                )
            self._runtime.router.chat_model(routed.profile, local_only=local_only)
        except _NoLocalFit as exc:
            fit = exc.choice.reason == "fit"
            failed = RunFailedData(
                message=f"No local model can take this turn: {exc.choice.detail}.",
                code="context_full" if fit else None,
                hint="Use a model with a larger window, or start a new session." if fit else None,
            )
            await self._fail_waiting(session_id, run_id, failed)
            return run_id
        except ModelConfigError as exc:
            await self._fail_waiting(session_id, run_id, RunFailedData(message=str(exc)))
            return run_id
        invocation = None
        if pending.skill is not None:
            try:
                invocation = self._invoke(session_id, session.cwd, pending.skill)
            except SkillInvokeError:
                invocation = None
        memory = self._memory_access(session, routed.profile, pending.text)
        turn = self._turn_of(
            session,
            routed,
            run_id=run_id,
            user_message_id=pending.user_message_id,
            text=pending.text,
            skill=invocation,
            typed=None,
            begun=True,
            growth=await self._growth_for(session, routed.profile),
            local_only=local_only,
            memory=memory,
            files=pending.files,
        )
        if answer == "once" and room is not None and room.spent and self.budget is not None:
            self.budget.exempt(session_id)
        control = RunControl()
        await self._start(
            session,
            run_id,
            control,
            self._turn(session, turn, control),
            memory,
        )
        return run_id

    async def _answered_helper(
        self, helper: _LiveSession, answer: ConsentAnswer, local_only: bool
    ) -> tuple[_Routed, bool]:
        """The pick of a helper whose paid question was answered, and whether it stays local.

        It is the pick of the start made again with the answer: a yes takes the paid model it
        wished for, ``local`` a local one with a fresh window. The helper is pinned to it, which
        a ``model.selected`` stores when it is not the model it was made with.
        """
        if helper.parent is None or helper.agent is None:
            raise ModelConfigError("this session is not a helper")
        lead = await self._resolve(helper.parent.session_id)
        local_only = local_only or lead.route == "local"
        picked = await self._helper_model(
            lead,
            helper.lead_model or lead.model_profile,
            helper.agent,
            local_only,
            answer=answer,
            asked=helper.asked_model,
        )
        if picked.profile != helper.model_profile:
            identity = self._runtime.router.identity(picked.profile)
            await self._events.emit(
                helper.session_id,
                None,
                "model.selected",
                ModelSelectedData(
                    model_profile=picked.profile,
                    model_provider=identity.provider,
                    model_name=identity.name,
                    reason="user",
                ),
            )
            helper.model_profile = picked.profile
            # The lead's log named the paid model; it now says which one the helper runs on.
            await self._events.emit(
                helper.parent.session_id,
                None,
                "helper.model",
                HelperModelData(
                    call_id=helper.parent.call_id,
                    index=helper.parent.index,
                    helper_id=helper.session_id,
                    model=picked.profile,
                    pick_reason=picked.reason,
                ),
            )
        if picked.same_as_lead and not helper.options and lead.options:
            helper.options = dict(lead.options)
            await self._events.emit(
                helper.session_id,
                None,
                "model.options.changed",
                ModelOptionsChangedData(options=dict(helper.options)),
            )
        return _Routed(picked.profile, picked.choice), local_only

    async def _fail_waiting(self, session_id: str, run_id: str, failed: RunFailedData) -> None:
        await self._events.emit(session_id, run_id, "run.failed", failed)
        await self._ended(session_id, run_id, None)

    def _growth_step(self, session: _LiveSession, profile: str) -> _Step:
        """The next window of ``profile``'s model, or raise why it cannot grow."""
        router = self._runtime.router
        plans = router.plans
        resolved = router.resolve(profile)
        name = resolved.model_id
        if plans is None or resolved.provider.kind != "ollama":
            raise GrowRefusedError(f"{name} is not a local model with a window golem plans")
        set_by_user = (
            router.context_settings().window != "auto"
            or resolved.ctx is not None
            or "num_ctx" in router.ollama_options(name, session.options)
        )
        if set_by_user:
            raise GrowRefusedError("the window is set by you")
        current = plans.planned(name)
        if current is None:
            raise GrowRefusedError(f"golem has not planned a window for {name}")
        size = plans.next_up(name)
        if size is None:
            raise GrowRefusedError(f"this Mac cannot hold a larger window for {name}")
        return _Step(name, current, size)

    def _apply_growth(self, session: _LiveSession, step: _Step) -> Growth:
        plans = self._runtime.router.plans
        assert plans is not None
        plans.raised(step.model_id, step.size)
        session.grew_at = self.clock()
        log.info(
            "window grows session=%s model=%s %d -> %d",
            session.session_id,
            step.model_id,
            step.current,
            step.size,
        )
        return Growth(step.current, step.size)

    async def _grow_now(self, session: _LiveSession) -> SessionCompactResult:
        """The manual ``grow``: the next turn's first call loads the larger window."""
        step = self._growth_step(session, session.model_profile)
        session.growth = self._apply_growth(session, step)
        reserve = self._runtime.router.context_settings().reply_reserve
        used = await self._records.last_input(session.session_id) or 0
        return SessionCompactResult(
            before_tokens=used,
            after_tokens=used,
            count=0,
            window=max(1, step.size - reserve),
            model=step.model_id,
            window_from=step.current,
            window_to=step.size,
        )

    async def _growth_for(self, session: _LiveSession, profile: str) -> Growth | None:
        """The growth this turn's first call reports: the one asked for, or one the session earned.

        A local session on a planned window that is full again after clearing or summarising
        moves up one step, at most once in ``GROW_EVERY`` seconds. Never during a run.
        """
        asked, session.growth = session.growth, None
        if asked is not None:
            return asked
        try:
            step = self._growth_step(session, profile)
        except (GrowRefusedError, ModelConfigError):
            return None
        if session.grew_at is not None and self.clock() - session.grew_at < GROW_EVERY:
            return None
        used = await self._records.last_input(session.session_id)
        if used is None:
            return None
        reserve = self._runtime.router.context_settings().reply_reserve
        await self._count_context(session)
        if not should_grow(
            used=used,
            window=step.current,
            reserve=reserve,
            clears_this_session=session.clears,
            summaries_this_session=session.summaries,
        ):
            return None
        return self._apply_growth(session, step)

    async def _count_context(self, session: _LiveSession) -> None:
        """Count the clears and summaries in the events the session stored since last time."""
        for event in await self._events.since(session.session_id, session.counted_seq):
            session.counted_seq = max(session.counted_seq, event.seq)
            if event.type != "context.changed":
                continue
            if event.data.action == "cleared":
                session.clears += 1
            elif event.data.action == "summarised":
                session.summaries += 1

    def _check_budget(self, profile: str, room: Room | None) -> None:
        """Refuse a turn on a paid model while a cap is spent. A local model is never refused.

        A turn that waits on the paid question is not refused: its answer decides.
        """
        if room is None or not room.spent or self.budget is None:
            return
        tier = None if self._runtime.tier_of is None else self._runtime.tier_of(profile)
        if tier in (None, "local"):
            return
        raise BudgetSpentError(self._spent_message(room))

    def _spent_message(self, room: Room) -> str:
        spent = room.spent_today if room.cap == "day" else room.spent_session
        cap = self._runtime.router.budget_settings()
        limit = cap.daily_usd if room.cap == "day" else cap.session_usd
        return f"{spent_text(room)}: ${spent:.2f} of ${limit or 0:.2f}; {BUDGET_HINT}"

    def local_only(self, cwd: str | None) -> bool:
        """Whether chats in ``cwd`` stay on this Mac.

        True when ``[routing] local_only`` lists the folder or one above it, or a project
        file at or above it sets the flag. Read from the current files, so a change applies
        to the next turn.
        """
        listed = self._runtime.router.routing_settings().local_only
        return is_local_only(cwd, listed, project_local_only(cwd))

    def _ensure_here(self, profile: str) -> None:
        """Raise a :class:`~golem.models.router.ModelConfigError` unless ``profile`` runs here."""
        try:
            self._runtime.router.ensure_local(profile)
        except ModelConfigError as exc:
            raise ModelConfigError(
                f"{profile} is a hosted model; a model chosen for one turn must run on this Mac"
            ) from exc

    def _refuse_hosted(self, profile: str) -> None:
        """Raise a ``local_only`` error when ``profile`` is a hosted model."""
        try:
            self._runtime.router.ensure_local(profile)
        except ModelConfigError as exc:
            raise ModelConfigError(LOCAL_ONLY_REFUSAL, code="local_only") from exc

    async def _route(
        self,
        session: _LiveSession,
        text: str,
        room: Room | None = None,
        answer: ConsentAnswer | None = None,
        local_only: bool = False,
        replaces: str | None = None,
        fresh: Sequence[FileInfo] = (),
    ) -> _Routed:
        """The profile this turn runs on, and why. Reads cached facts, never the network.

        A session that holds pictures (``fresh`` are this turn's files, already bound) needs a
        model that can see: ``has_image`` is set for the pick. When no allowed model can see, the
        turn is picked again without it and runs in note form; it is never refused for that.

        ``replaces`` is the model whose answer the user asked to redo: the pick takes the
        tier above it, for this turn only, and raises ``NO_STRONGER`` when nothing may run.

        A paid model needs the user's yes first, so a pick that lands on one comes back with
        the question to ask (``ask``). ``answer`` is the user's answer to that question: a yes
        takes the paid model and passes the caps, ``local`` leaves the paid models out. A
        session of a routine never asks: its paid models are left out.

        Raises :class:`~golem.models.router.ModelConfigError` on route ``local`` when the
        session's model is hosted and no local model passes, and on ``auto`` when only a paid
        model is left and paid models are off. Raises :class:`_NoLocalFit` for ``local``.
        In a local-only folder it raises with the code ``local_only`` when only a hosted
        model is left.
        """
        router = self._runtime.router
        settings = router.routing_settings()
        over_ask = router.budget_settings().over == "ask"
        interactive = not session.origin.startswith("routine:")
        yes = answer in ("session", "once")
        everything = await self._facts_of(session, settings.ladder.model_dump().values())
        own = next((m for m in everything if session.model_profile in (m.profile, m.ref)), None)
        floor = None if local_only else session.step_floor
        if replaces is not None:
            floor = self._above(replaces, everything)
            if floor is None:
                raise ModelConfigError(NO_STRONGER)
        used = await self._records.last_input(session.session_id)
        base = None if used is None else used + len(text) // 4
        pictures = await self._pictures(session.session_id, fresh)
        new = [f for f in fresh if f.mime.startswith("image/")]
        reserve = router.context_settings().reply_reserve
        why_left = None
        if local_only:
            why_left = "this folder is local only"
        elif answer == "local":
            why_left = "you chose to stay local"
        elif settings.paid == "never" or not interactive:
            why_left = "paid models are turned off"

        def plan(seeing: bool) -> tuple[Traits, list[ModelFacts], list[ModelFacts]]:
            """The traits, the candidates and the pool of the pick. ``seeing``: the turn holds
            pictures that go in as pictures, so the pick needs a model that can see."""
            found = ladder(settings.ladder, session.model_profile, everything, has_image=seeing)
            prompt = base
            if seeing and new:
                # The newest call has not seen these pictures. The largest rule among the models
                # that see is used, so the fit check never under-counts.
                kinds = {router.kind(m.profile) for m in found if m.vision} or {None}
                added = sum(max(picture_tokens(k, f.width, f.height) for k in kinds) for f in new)
                prompt = (prompt if prompt is not None else len(text) // 4) + added
            traits = Traits(
                prompt_tokens=prompt,
                reply_reserve=reserve,
                needs_tools=True,
                has_image=seeing,
                local_only=local_only or session.route == "local",
                paid_allowed=yes or (session.paid_ok and settings.paid != "always_ask"),
                paid_room_usd=None
                if room is None or yes or (over_ask and interactive)
                else room.usd,
                min_tier=floor,
            )
            return traits, found, [m for m in found if m.tier == "local"]

        traits, candidates, locals_ = plan(pictures > 0)
        pool = candidates
        held: list[Rejected] = []
        if why_left is not None:
            pool = locals_
            held = [Rejected(m.ref, m.tier, why_left) for m in candidates if m.tier != "local"]
        choice = Choice(None, "fallback", "no model facts", ())
        if own is not None:
            choice = pick(session.route, own, pool, traits)
            if choice.model is None and traits.has_image:
                # No allowed model can see (none installed, a local-only folder, paid models off):
                # the turn runs on the normal pick, and each picture goes in as a note.
                traits, candidates, locals_ = plan(False)
                pool = candidates
                held = []
                if why_left is not None:
                    pool = locals_
                    held = [
                        Rejected(m.ref, m.tier, why_left) for m in candidates if m.tier != "local"
                    ]
                choice = pick(session.route, own, pool, traits)
        if held:
            choice = replace(choice, rejected=(*choice.rejected, *held))
        picked = choice.model
        if replaces is not None:
            if picked is None:
                if answer == "local":
                    raise ModelConfigError("You chose to stay local, so no stronger model runs.")
                raise ModelConfigError(NO_STRONGER)
            choice = replace(choice, reason="user", detail="you asked for a stronger model")
            ask = None
            if not yes:
                ask = self._question(
                    session,
                    picked.profile,
                    picked.tier,
                    picked.price,
                    room,
                    choice,
                    text,
                    traits.prompt_tokens,
                    why="You asked for a stronger model.",
                    replaces=replaces,
                    pictures=pictures if traits.has_image else 0,
                )
            return _Routed(picked.profile, choice, ask, replaces)
        if picked is not None:
            if answer == "local":
                choice = replace(choice, detail="you chose to stay local")
            elif choice.reason == "budget" and room is not None:
                choice = replace(choice, detail=spent_text(room))
            ask = None
            if not yes:
                ask = self._question(
                    session,
                    picked.profile,
                    picked.tier,
                    picked.price,
                    room,
                    choice,
                    text,
                    traits.prompt_tokens,
                    pictures=pictures if traits.has_image else 0,
                )
            return _Routed(picked.profile, choice, ask)
        tier = own.tier if own is not None else None
        if tier is None and self._runtime.tier_of is not None:
            tier = self._runtime.tier_of(session.model_profile)
        if local_only:
            self._refuse_hosted(session.model_profile)
        if session.route == "local" and tier != "local":
            raise ModelConfigError(
                "this session is local only and has no local model; pick one with /model"
            )
        if answer == "local":
            raise _NoLocalFit(choice)
        detail = f"no other model passed ({choice.detail}), so the session's model runs"
        fallback = Choice(own, "fallback", detail, choice.rejected)
        if tier not in (None, "local") and not yes:
            if why_left is not None:
                raise ModelConfigError(
                    f"no local model can take this turn ({choice.detail}), and {why_left}"
                )
            price = None if own is None else own.price
            ask = self._question(
                session,
                session.model_profile,
                tier,
                price,
                room,
                choice,
                text,
                traits.prompt_tokens,
                fallback=True,
                pictures=pictures if traits.has_image else 0,
            )
            return _Routed(session.model_profile, fallback, ask)
        return _Routed(session.model_profile, fallback)

    async def _next_model(
        self, session_id: str, profile: str, ask: StepRequest
    ) -> StepUp | StepAsk | None:
        """The model the rest of a run moves to, or None when it stays on ``profile``.

        A struggle asks for the tier above the current one, a prompt that does not fit for a
        model with a larger window. A failing provider (``fallback``) asks for another model:
        the same tier first, then the tier above, then, from a hosted model, a local one. The
        failed model and the providers marked in ``router.health`` are left out. The privacy,
        the caps and the paid question are the pick's own. A paid model needs a yes the session
        already gave (or ``ask.answer``). A struggle in an interactive session that may ask
        gets a :class:`StepAsk` instead: the run waits for the answer. A failing provider and
        a prompt that does not fit never ask: the run stays.
        """
        session = await self._resolve(session_id)
        router = self._runtime.router
        settings = router.routing_settings()
        local_only = self.local_only(session.cwd) or session.route == "local"
        tier = None if self._runtime.tier_of is None else self._runtime.tier_of(profile)
        fallback = ask.signal == "fallback"
        floor: Tier | None = None  # for a fallback, the failed model's tier, below
        if not fallback and ask.signal != "context_full":
            if tier is None or tier == TIERS[-1]:
                return None
            floor = TIERS[TIERS.index(tier) + 1]
        interactive = not session.origin.startswith("routine:")
        room = None if self.budget is None else await self.budget.room(session_id)
        everything = await self._facts_of(session, settings.ladder.model_dump().values())
        candidates = everything if fallback else ladder(settings.ladder, profile, everything)
        own = next((m for m in everything if profile in (m.profile, m.ref)), None)
        if fallback:
            tier = tier if own is None else own.tier
            floor = tier
            candidates = [m for m in candidates if self._usable(profile, m)]
            own = own or next(iter(candidates), None)
        if own is None or (fallback and tier is None):
            return None
        if local_only or settings.paid == "never" or not interactive:
            candidates = [m for m in candidates if m.tier == "local"]
        traits = Traits(
            prompt_tokens=ask.need,
            reply_reserve=router.context_settings().reply_reserve,
            local_only=local_only,
            paid_allowed=ask.answer in ("session", "once")
            or (session.paid_ok and settings.paid == "ask"),
            paid_room_usd=None if room is None else room.usd,
            min_tier=floor,
        )
        choice = pick("auto", own, candidates, traits)
        found = choice.model
        if fallback and (found is None or choice.needs_consent) and tier != "local":
            # No other hosted model is allowed: a local one does not need a yes.
            local = [m for m in candidates if m.tier == "local"]
            choice = pick("auto", own, local, replace(traits, min_tier=None))
            found = choice.model
        if found is None or found.ref == own.ref:
            return None
        if choice.needs_consent:
            if fallback or ask.signal == "context_full" or ask.answer is not None:
                return None
            if local_only or not interactive or settings.paid == "never":
                return None
            if ask.detail is None:
                return None
            question = self._question(
                session,
                found.profile,
                found.tier,
                found.price,
                room,
                choice,
                "",
                ask.prompt,
                why=ask.detail,
                signal=ask.signal,
            )
            if question is None:
                return None
            return StepAsk(found.profile, found.tier, choice, question)
        if local_only and found.tier != "local":
            return None
        if fallback:
            return StepUp(found.profile, found.tier, choice)
        count = session.step_ups.get(ask.signal, 0) + 1
        session.step_ups[ask.signal] = count
        if count >= 2 and not local_only and found.tier != "local":
            session.step_floor = found.tier
        return StepUp(found.profile, found.tier, choice)

    def _usable(self, failed: str, model: ModelFacts) -> bool:
        """Whether ``model`` may replace ``failed``: another, ready, with a healthy provider."""
        router = self._runtime.router
        try:
            if router.resolve(failed).ref == model.ref:
                return False
        except ModelConfigError:
            pass
        return model.ready and router.health.why(model.ref.partition("/")[0]) is None

    def _question(
        self,
        session: _LiveSession,
        profile: str,
        tier: Tier | None,
        price: ModelPrice | None,
        room: Room | None,
        choice: Choice,
        text: str,
        prompt: int | None,
        *,
        fallback: bool = False,
        why: str | None = None,
        signal: str | None = None,
        replaces: str | None = None,
        pictures: int = 0,
    ) -> Consent | None:
        """The question to ask before a turn runs on ``profile``, None when none is needed.

        A local model is never asked about. A spent cap with ``over = "ask"`` asks with only
        ``once`` and ``local``. Otherwise the first paid model of a session asks, and every
        one does with ``paid = "always_ask"``. A spent cap with ``over = "local"`` is
        refused by :meth:`_check_budget`, not asked.
        """
        if tier in (None, "local"):
            return None
        router = self._runtime.router
        settings = router.routing_settings()
        budget = router.budget_settings()
        caps = None
        if room is not None and (budget.daily_usd is not None or budget.session_usd is not None):
            caps = ConsentCaps(
                session_usd=budget.session_usd,
                daily_usd=budget.daily_usd,
                spent_session=room.spent_session,
                spent_today=room.spent_today,
            )
        answers: tuple[ConsentAnswer, ...] = ("session", "once", "local")
        if room is not None and room.spent:
            if budget.over != "ask":
                return None
            limit = budget.daily_usd if room.cap == "day" else budget.session_usd
            word = "daily" if room.cap == "day" else "session"
            why = f"The {word} budget (${limit or 0:.2f}) is spent."
            answers = ("once", "local")
        elif session.paid_ok and settings.paid != "always_ask":
            return None
        elif why is not None:
            pass
        elif fallback:
            why = (
                f"No other model can take this turn ({choice.detail}),"
                " so your own model, which is paid, would run."
            )
        else:
            why = f"No local model can take this turn: {choice.detail}."
        if pictures > 0:
            noun = "picture" if pictures == 1 else "pictures"
            why = f"{why} This turn sends {pictures} {noun} to it."
        if price is None and self._runtime.price_of is not None:
            price = self._runtime.price_of(profile)
        tokens = len(text) // 4 if prompt is None else prompt
        reserve = router.context_settings().reply_reserve
        estimate = cost_usd({"input": tokens, "output": reserve}, price)
        return Consent(profile, tier, why, estimate, answers, caps, signal, replaces)

    async def _last_model(self, session_id: str) -> str | None:
        """The ``provider/model`` that wrote the last answer, from the newest ``model.routed``."""
        for event in reversed(await self._events.stored(session_id)):
            if isinstance(event, ModelRoutedEvent):
                data = event.data
                if data.provider is not None and data.model is not None:
                    return f"{data.provider}/{data.model}"
                return data.model_profile
        return None

    def _above(self, ref: str, facts: Sequence[ModelFacts]) -> Tier | None:
        """The tier above ``ref``'s, None when it is the top one or its tier is not known."""
        known = next((m.tier for m in facts if ref in (m.ref, m.profile)), None)
        if known is None and self._runtime.tier_of is not None:
            known = self._runtime.tier_of(ref)
        if known is None or known == TIERS[-1]:
            return None
        return TIERS[TIERS.index(known) + 1]

    async def _facts_of(
        self, session: _LiveSession, named: Iterable[object], profile: str | None = None
    ) -> list[ModelFacts]:
        """The facts of the session's model (or ``profile``), the ladder's names and every listed
        model."""
        return await self._facts_for(profile or session.model_profile, session.options, named)

    async def _facts_for(
        self, profile: str, options: Mapping[str, float | str], named: Iterable[object]
    ) -> list[ModelFacts]:
        """The facts of ``profile``, the ladder's names and every listed model."""
        if self.facts is None:
            return []
        router = self._runtime.router
        refs: list[str] = []
        for name in (profile, *(n for n in named if isinstance(n, str))):
            try:
                refs.append(router.resolve(name).ref)
            except ModelConfigError:
                continue
        refs.extend(self.listed_refs())
        return await self.facts.facts(list(dict.fromkeys(refs)), overrides=dict(options))

    async def respond(
        self,
        session_id: str,
        call_id: str,
        decision: ApprovalDecision,
        args: dict[str, object] | None = None,
        scope: Literal["batch"] | None = None,
        *,
        device: str | None = None,
    ) -> str:
        """Answer the tool call ``session_id``'s run waits on, and go on with that run.

        Returns the run's id once ``approval.resolved`` is in the log.

        ``allow_always`` writes an allow rule for exactly this call first in
        the user's ``config.toml`` before the run goes on. ``args`` are the
        call's arguments as the user edited them, with ``allow``: the tool must
        accept them, and no rule may deny the edited call. ``device`` is the paired phone
        that answered, from its connection. It goes with the rule and into
        ``approval.resolved``.

        ``scope`` ``batch`` is for a helper's question (ADR-059, section 8). With an allow, the
        same call (the tool and its subject) is allowed in each unfinished helper of the same
        ``delegate`` call, for as long as that helper lives, and the helpers that wait on it now
        are answered with ``allow``: one that has not asked yet will not. With ``deny``, the
        helpers that wait on the same call now are denied; a deny is the answer to a question
        asked, so a helper that has not asked is still asked. Nothing reaches the lead.

        Raises :class:`ApprovalNotFoundError`, :class:`SessionNotFoundError`,
        :class:`SessionBusyError`, :class:`RuleWriteError`,
        :class:`InvalidToolArgsError`, :class:`NotAHelperBatchError`, or
        :class:`SchemaMismatchError`.
        """
        if self.claude_questions is not None and await self.is_claude(session_id):
            try:
                return await self.claude_questions.respond(session_id, call_id, decision, device)
            except QuestionNotFoundError as exc:
                raise ApprovalNotFoundError(call_id) from exc
            except QuestionRuleError as exc:
                raise RuleWriteError(str(exc)) from exc
        async with self._lock:
            if scope == "batch":
                return await self._respond_batch(session_id, call_id, decision, device)
            return await self._respond_one(session_id, call_id, decision, args, device)

    async def respond_helpers(
        self,
        session_id: str,
        call_id: str,
        run: bool,
        *,
        cheaper: bool = False,
        device: str | None = None,
    ) -> str:
        """Answer "start these helpers?" (``[agents] use_helpers = "ask"``) and go on.

        ``run`` starts the helpers of the ``delegate`` call. Without it the call gets a result
        that tells the model to do the work in the chat. ``cheaper``, with ``run``, starts them on
        the cheaper model of the estimate (see :meth:`start_helpers`). Returns the run's id once
        ``approval.resolved`` is in the log.

        Raises :class:`ApprovalNotFoundError` when the run waits on no such question,
        :class:`SessionNotFoundError`, :class:`SessionBusyError` or :class:`SchemaMismatchError`.
        """
        async with self._lock:
            await self._resolve(session_id)
            waiting = await self._run_records.waiting(session_id)
            if waiting is not None:
                found = pending_approval(await self._events.for_run(waiting.run_id))
                if found is None or found.call_id != call_id or found.source != HELPERS_ASK_SOURCE:
                    raise ApprovalNotFoundError(call_id)
            return await self._respond_one(
                session_id,
                call_id,
                "allow" if run else "deny",
                None,
                device,
                cheaper=run and cheaper,
            )

    async def _respond_batch(
        self, session_id: str, call_id: str, decision: ApprovalDecision, device: str | None
    ) -> str:
        """:meth:`respond` with ``scope`` ``batch``, with the manager's lock held."""
        await self._resolve(session_id)
        record = await self._records.get(session_id)
        if record is None or record.parent_session_id is None or record.parent_call_id is None:
            raise NotAHelperBatchError
        run = await self._run_records.waiting(session_id)
        found = None if run is None else pending_approval(await self._events.for_run(run.run_id))
        if found is None or found.call_id != call_id:
            # The same errors as an answer to this session alone.
            return await self._respond_one(session_id, call_id, decision, None, device)
        key = (found.name, found.subject)
        unfinished: list[str] = []
        for helper in await self._records.helpers_of(
            record.parent_session_id, record.parent_call_id
        ):
            last = await self._run_records.latest(helper.session_id)
            open_run = last is not None and last.status in ("running", "waiting")
            if helper.closed_at is None and open_run:
                unfinished.append(helper.session_id)
        if decision != "deny":
            # Each helper holds it in its own session: it is gone with the helper and never
            # reaches the lead's allowances.
            for helper_id in unfinished:
                held = await self._resolve(helper_id)
                if key in held.allowed_tools:
                    continue
                held.allowed_tools.add(key)
                await self._events.emit(
                    helper_id,
                    None,
                    "session.updated",
                    SessionUpdatedData(
                        allowed_tools=[
                            SessionAllowance(tool=name, subject=item)
                            for name, item in _ordered(held.allowed_tools)
                        ]
                    ),
                )
        run_id = await self._respond_one(session_id, call_id, decision, None, device)
        # allow_always wrote its rule with the first answer; the others take a plain allow.
        others = "deny" if decision == "deny" else "allow"
        for helper_id in unfinished:
            if helper_id == session_id:
                continue
            waiting = await self._run_records.waiting(helper_id)
            if waiting is None:
                continue
            asked = pending_approval(await self._events.for_run(waiting.run_id))
            if asked is None or (asked.name, asked.subject) != key:
                continue
            await self._respond_one(helper_id, asked.call_id, others, None, device)
        return run_id

    async def _respond_one(
        self,
        session_id: str,
        call_id: str,
        decision: ApprovalDecision,
        args: dict[str, object] | None,
        device: str | None,
        *,
        cheaper: bool = False,
    ) -> str:
        """The answer to one session's run, with the manager's lock held."""
        session = await self._resolve(session_id)
        run = await self._run_records.waiting(session_id)
        live = session.task is not None and not session.task.done()
        if run is None:
            if live:
                raise SessionBusyError(session_id)
            raise ApprovalNotFoundError(call_id)
        if live and session.task is not None:
            # approval.needed is stored before the paused task has finished closing its stream.
            await asyncio.wait({session.task})
        pending = pending_approval(await self._events.for_run(run.run_id))
        if pending is None or pending.call_id != call_id:
            raise ApprovalNotFoundError(call_id)
        if pending.source == HELPERS_ASK_SOURCE:
            # "Start these helpers?" is a yes or a no: no rule, no allowance, no edited call.
            decision = "deny" if decision == "deny" else "allow"
            args = None
        if args is not None and args == pending.args:
            args = None
        if args is not None:
            args = self._check_edited(session, pending.name, decision, args)
        rule: str | None = None
        if decision == "allow_always":
            rule = await self._remember(session, pending.name, pending.args, device)
        if decision == "allow_session":
            session.allowed_tools.add((pending.name, pending.subject))
        if pending.name == MCP_ENABLE and decision != "deny":
            # Approving "turn on X" also approves X's tools for the rest of the session.
            server = (args if args is not None else pending.args).get("name")
            if isinstance(server, str) and server != "":
                session.allowed_tools.add(server_grant(server))
        memory = self._memory_access(session, session.model_profile, pending.prompt or "")
        resume = Resume(
            session_id=session_id,
            run_id=run.run_id,
            call_id=call_id,
            name=pending.name,
            decision=decision,
            user_message_id=pending.user_message_id,
            open_calls=pending.open_calls,
            cwd=session.cwd,
            allowed_tools=_ordered(session.allowed_tools),
            asked=pending.asked,
            subject=pending.subject,
            rule=rule,
            device=device,
            diff=pending.diff,
            args=args,
            cheaper=cheaper,
            mcp_servers=tuple(sorted(session.mcp_servers)),
            pinned=tuple(session.skills),
            pinned_folders=self._pinned_folders(session),
            options=dict(session.options),
            permission_mode=session.permission_mode,
            checks=session.checks,
            plan_first=session.plan_first,
            local_only=self.local_only(session.cwd) or session.route == "local",
            pins=session.pins,
            child=self._child_of(session),
            memory=memory,
        )
        control = RunControl()
        work = self._resumed(session, resume, control, pending.prompt)
        await self._start(session, run.run_id, control, work, memory)
        return run.run_id

    async def allowances(self, session_id: str) -> list[Allowance]:
        """What ``session_id`` allows for the rest of the session."""
        async with self._lock:
            session = await self._resolve(session_id)
            return list(_ordered(session.allowed_tools))

    async def revoke(self, session_id: str, tool: str, subject: str | None) -> bool:
        """Stop allowing ``tool`` with ``subject`` for the rest of the session.

        Stores ``session.updated`` with the list that is left. Returns False
        when it was not allowed.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if (tool, subject) not in session.allowed_tools:
                return False
            session.allowed_tools.discard((tool, subject))
            left = [
                SessionAllowance(tool=name, subject=item)
                for name, item in _ordered(session.allowed_tools)
            ]
            await self._events.emit(
                session_id, None, "session.updated", SessionUpdatedData(allowed_tools=left)
            )
            return True

    async def tool_scope(self, session_id: str) -> ToolScope:
        """The outside tools ``session_id`` sees: its folder and its enabled MCP servers."""
        async with self._lock:
            return _scope(await self._resolve(session_id))

    async def set_mcp(self, session_id: str, name: str, enabled: bool) -> list[str]:
        """Turn the on-demand MCP server ``name`` on or off for the session.

        Stores ``session.updated`` with the whole list when it changed, so it
        survives a restart. Returns the list. Whether ``name`` is an
        on-demand server is the caller's check.
        """
        async with self._lock:
            session = await self._resolve(session_id)
            if (name in session.mcp_servers) != enabled:
                if enabled:
                    session.mcp_servers.add(name)
                else:
                    session.mcp_servers.discard(name)
                await self._events.emit(
                    session_id,
                    None,
                    "session.updated",
                    SessionUpdatedData(mcp_servers=sorted(session.mcp_servers)),
                )
            return sorted(session.mcp_servers)

    async def set_skills(
        self, session_id: str, pin: Sequence[str] = (), unpin: Sequence[str] = ()
    ) -> list[str]:
        """Pin skills for the whole session, or unpin them. Returns the pins, in order.

        Each new pin is ``skill.activated`` with ``how: "pinned"``, and each
        unpin is ``skill.deactivated``. Both are stored, so the pins survive a
        restart. From the next turn on, every model call has the pinned bodies
        in its system prompt.
        Pinning a pinned skill, or unpinning one that is not, changes nothing.

        Raises :class:`SessionNotFoundError`, or :class:`SkillPinError` when a
        name is in both lists or the session cannot pin it. Nothing changes then.
        """
        both = sorted(set(pin) & set(unpin))
        if both:
            raise SkillPinError(f"{both[0]} is in both pin and unpin")
        async with self._lock:
            session = await self._resolve(session_id)
            new = [name for name in dict.fromkeys(pin) if name not in session.skills]
            gone = [name for name in dict.fromkeys(unpin) if name in session.skills]
            found = []
            if new:
                if self._skills is None:
                    raise SkillPinError("skills are not loaded in this daemon")
                view = self._skills.view(None if session.cwd is None else Path(session.cwd))
                found = [pinnable(view, name) for name in new]
            for entry in found:
                skill = entry.skill
                await self._events.emit(
                    session_id,
                    None,
                    "skill.activated",
                    SkillActivatedData(
                        name=skill.name,
                        source=entry.origin,
                        how="pinned",
                        path=str(skill.path),
                        hash=skill.hash,
                    ),
                )
                session.skills.append(skill.name)
                session.pins.read(skill.name, skill.hash)
            for name in gone:
                await self._events.emit(
                    session_id,
                    None,
                    "skill.deactivated",
                    SkillDeactivatedData(name=name, reason="unpinned"),
                )
                session.skills.remove(name)
                session.pins.forget(name)
            return list(session.skills)

    def _pinned_folders(self, session: _LiveSession) -> tuple[str, ...]:
        """The folders of the session's pins that it can use now."""
        if self._skills is None or not session.skills:
            return ()
        return tuple(pinned_folders(self._skills, session.cwd, session.skills))

    def _check_edited(
        self, session: _LiveSession, name: str, decision: ApprovalDecision, args: dict[str, object]
    ) -> dict[str, object]:
        """The edited arguments as the tool reads them, once the tool and the rules accept them.

        The folder checks run when the call does: an earlier call of the same
        reply may create the file this one edits.
        """
        if decision != "allow":
            raise InvalidToolArgsError("edited arguments run once, so the answer must be allow")
        root = None if session.cwd is None else Path(session.cwd)
        tools, policy = self._runtime.tools.scoped(_scope(session)), self._runtime.policy
        try:
            checked = tools.validate(name, args)
        except ToolError as exc:
            raise InvalidToolArgsError(str(exc)) from exc
        verdict = policy.check(tools, name, checked, root, session.permission_mode)
        if verdict.action == "deny":
            raise InvalidToolArgsError(explain(verdict, name))
        return checked

    async def _remember(
        self, session: _LiveSession, name: str, args: dict[str, object], device: str | None = None
    ) -> str:
        root = None if session.cwd is None else Path(session.cwd)
        policy, tools = self._runtime.policy, self._runtime.tools.scoped(_scope(session))
        try:
            rule = await asyncio.to_thread(policy.remember, tools, name, args, root)
        except (OSError, ValueError) as exc:
            raise RuleWriteError(str(exc)) from exc
        if device is not None and self.devices is not None:
            # The origin sits in the database next to the rule, never in config.toml.
            await self.devices.note_rule(rule, device, datetime.now().astimezone().isoformat())
        return rule

    def _memory_access(self, session: _LiveSession, profile: str, text: str) -> MemoryAccess | None:
        """What a run carries of memory, built once as it starts. None when memory is off."""
        if self.memory is None or not self.memory.enabled:
            return None
        if session.agent is not None or session.parent is not None:
            return None
        tier = None if self._runtime.tier_of is None else self._runtime.tier_of(profile)
        chat = ChatPrivacy(
            local_only=self.local_only(session.cwd),
            route=session.route,
            model_local=tier == "local",
        )
        return MemoryAccess(
            self.memory,
            project_key(session.cwd, self.golem_home),
            chat,
            text,
            project_private=project_memory_private(session.cwd),
        )

    async def _start(
        self,
        session: _LiveSession,
        run_id: str,
        control: RunControl,
        work: Coroutine[None, None, None],
        memory: MemoryAccess | None = None,
    ) -> None:
        task = asyncio.create_task(work, name=f"golem-run-{run_id}")
        session.task = task
        self._runs[run_id] = _LiveRun(task=task, control=control, memory=memory)
        task.add_done_callback(lambda done: self._finished(run_id, done))
        self._arm_time_limit(session, run_id)
        await control.started.wait()

    async def cancel(self, run_id: str) -> bool:
        """Stop a run in progress. Returns once ``run.cancelled`` is in the log.

        Returns False for a run that already ended. Raises
        :class:`RunNotFoundError` for an id the daemon never ran.

        The helpers of a lead are cancelled first, also while the lead is parked for them.
        """
        record = await self._run_records.get(run_id)
        lead = None if record is None or record.status not in ("running", "waiting") else record
        if lead is None:
            return await self._cancel_run(run_id)
        self._stopping.add(lead.session_id)
        try:
            await self._cancel_helpers(lead.session_id)
            return await self._cancel_run(run_id)
        finally:
            self._stopping.discard(lead.session_id)

    async def _cancel_run(self, run_id: str) -> bool:
        live = self._runs.get(run_id)
        if live is not None and not live.task.done():
            await self._stop([live], "user")
            parked = await self._run_records.get(run_id)
            if parked is not None and parked.status == "waiting":
                # The run parked on a question in the moment it was stopped: its task ended
                # by itself, so nothing wrote ``run.cancelled``. End it as a waiting run.
                async with self._lock:
                    await self._cancel_waiting(parked.session_id, run_id)
            return True
        record = await self._run_records.get(run_id)
        if record is None:
            raise RunNotFoundError(run_id)
        if record.status == "waiting":
            async with self._lock:
                return await self._cancel_waiting(record.session_id, run_id)
        return False

    async def _cancel_waiting(self, session_id: str, run_id: str) -> bool:
        """End a run that waits for an approval. Its next turn repairs the checkpoint."""
        current = await self._run_records.get(run_id)
        if current is None or current.status != "waiting":
            return False
        found = await self._events.for_run(run_id)
        pending = pending_approval(found)
        if pending is not None:
            await fail_calls(self._events, session_id, run_id, pending.open_calls, NOT_APPROVED)
        elif current.wait_reason == "team":
            # A lead parked for its helpers: its open delegate calls end with it.
            calls = open_turn(found).open_calls
            await fail_calls(self._events, session_id, run_id, calls, CANCELLED_TOOL)
        await self._events.emit(
            session_id, run_id, "run.cancelled", RunCancelledData(reason="user")
        )
        await self._ended(session_id, run_id, None)
        return True

    async def cancel_all(self) -> None:
        """Stop every run in progress, with the reason ``shutdown``, and any title being chosen.

        A session whose title was cancelled gets one after its next completed run.
        """
        await self._stop(list(self._runs.values()), "shutdown")
        naming = set(self._naming) | set(self._wakes)
        if self._recheck is not None:
            naming.add(self._recheck)
        for task in naming:
            task.cancel()
        if naming:
            await asyncio.wait(naming)

    async def _stop(self, runs: list[_LiveRun], reason: CancelReason) -> None:
        for run in runs:
            if run.control.reason is None:
                run.control.reason = reason
                run.task.cancel()
        tasks = {run.task for run in runs}
        if tasks:
            await asyncio.wait(tasks)

    def _invoke(self, session_id: str, folder: str | None, call: SkillCall) -> Invocation:
        if self._skills is None:
            raise SkillInvokeError("skills are not loaded in this daemon")
        view = self._skills.view(None if folder is None else Path(folder))
        return invoke(view, call, session_id=session_id)

    async def _turn(self, session: _LiveSession, turn: Turn, control: RunControl) -> None:
        try:
            reply = await run_turn(self._runtime, self._events, turn, control)
        except asyncio.CancelledError:
            await self._ended(
                session.session_id, turn.run_id, None, stopping=control.reason == "shutdown"
            )
            raise
        finally:
            if self.budget is not None:
                self.budget.restore(session.session_id)
        await self._ended(session.session_id, turn.run_id, reply)
        if reply is None:
            # A run that answered has completed: it neither failed nor parked, so it has no
            # helpers to look at, and the session is free as soon as its task ends.
            await self._after_run(session.session_id, turn.run_id)
        self._title_after(
            session,
            turn.typed or turn.text,
            reply,
            local_only=turn.local_only,
            # A routed turn may run on another model than the session's own.
            profile=turn.model_profile if turn.local_only else None,
        )

    async def _resumed(
        self, session: _LiveSession, resume: Resume, control: RunControl, prompt: str | None
    ) -> None:
        try:
            reply = await resume_turn(self._runtime, self._events, resume, control)
        except asyncio.CancelledError:
            await self._ended(
                resume.session_id, resume.run_id, None, stopping=control.reason == "shutdown"
            )
            raise
        await self._ended(resume.session_id, resume.run_id, reply)
        if reply is None:
            await self._after_run(resume.session_id, resume.run_id)
        if prompt is not None:
            self._title_after(session, prompt, reply, local_only=resume.local_only)

    def helper_trimmer(
        self,
        settings: Callable[[], AgentSettings],
        now: Callable[[], datetime],
        drop_thread: Callable[[str], Awaitable[object]] | None = None,
    ) -> HelperTrimmer:
        """The job that cuts a finished helper's log to a receipt (ADR-059, section 9)."""
        return HelperTrimmer(self._records, self._events, settings, now, drop_thread)

    def label_of(self, session_id: str | None, role: str) -> str:
        """How a call of ``session_id`` is named to the calls waiting behind it (ADR-060).

        A chat is its title, a helper is ``a helper of`` its lead's title. A session that is
        not loaded or has no title yet is ``a chat`` or ``a helper``. It reads no storage.
        """
        live = None if session_id is None else self._sessions.get(session_id)
        if role == "helper":
            lead = None if live is None or live.parent is None else live.parent.session_id
            lead_live = None if lead is None else self._sessions.get(lead)
            title = None if lead_live is None else lead_live.title
            return f"a helper of {title}" if title else "a helper"
        return live.title if live is not None and live.title else "a chat"

    def origin_of(self, session_id: str) -> str | None:
        """The origin of a session that is loaded, else None. It reads no storage."""
        live = self._sessions.get(session_id)
        return None if live is None else live.origin

    async def _ended(
        self, session_id: str, run_id: str, reply: str | None, *, stopping: bool = False
    ) -> None:
        """Store ``session.completed`` when a run of a headless session ended.

        A run that stopped on an approval, or that is still open, says nothing:
        ``approval.needed`` is its event. ``reply`` is the model's answer of a
        run that completed. The end of a helper's run also stores ``helper.ended`` in its
        lead's log and may wake the lead, unless the daemon is ``stopping``: the next start
        reconciles it.
        """
        live = self._sessions.get(session_id)
        if live is not None:
            origin = live.origin
        else:
            record = await self._records.get(session_id)
            origin = "user" if record is None else record.origin
        if origin == "user":
            return
        run = await self._run_records.get(run_id)
        if run is None or run.status in ("running", "waiting"):
            return
        await self._events.emit(
            session_id,
            run_id,
            "session.completed",
            SessionCompletedData(
                run_id=run_id,
                status=run.status,
                summary=None if run.status != "completed" else cut_summary(reply),
            ),
        )
        if origin.startswith(ORIGIN_PREFIX) and not stopping:
            await self._helper_ended(session_id, run_id)

    def _title_after(
        self,
        session: _LiveSession,
        prompt: str,
        reply: str | None,
        *,
        local_only: bool = False,
        profile: str | None = None,
    ) -> None:
        if reply is None or self._titles is None or session.titling:
            return
        if session.title is not None and not session.provisional:
            return
        if session.parent is not None:
            return  # a helper is not in the list, so it has no title to show
        session.titling = True
        task = asyncio.create_task(
            self._name(session, self._titles, prompt, reply, local_only, profile),
            name=f"golem-title-{session.session_id}",
        )
        self._naming.add(task)
        task.add_done_callback(self._named)

    async def _name(
        self,
        session: _LiveSession,
        titles: TitleGenerator,
        prompt: str,
        reply: str,
        local_only: bool,
        profile: str | None,
    ) -> None:
        try:
            title = await choose_title(
                titles,
                model_profile=profile or session.model_profile,
                prompt=prompt,
                reply=reply,
                options=dict(session.options),
                session_id=session.session_id,
                local_only=local_only,
            )
            async with self._lock:
                if (session.title is None or session.provisional) and not session.closed:
                    await self._set_title(session, title)
        finally:
            session.titling = False

    async def _set_title(
        self, session: _LiveSession, title: str, *, provisional: bool = False
    ) -> None:
        await self._events.emit(
            session.session_id, None, "session.updated", SessionUpdatedData(title=title)
        )
        session.title = title
        session.provisional = provisional

    def _run_for(self, session: _LiveSession | None) -> _LiveRun | None:
        if session is None or session.task is None or session.task.done():
            return None
        for run in self._runs.values():
            if run.task is session.task:
                return run
        return None

    async def _resolve(self, session_id: str) -> _LiveSession:
        existing = self._sessions.get(session_id)
        if existing is not None:
            if existing.closed:
                raise SessionNotFoundError(session_id)
            return existing
        record = await self._records.get(session_id)
        if record is not None and record.closed_at is not None:
            raise SessionNotFoundError(session_id)
        values = await self._runtime.values(session_id)
        if values and values.get("schema_version") != SCHEMA_VERSION:
            raise SchemaMismatchError(values.get("schema_version"))
        if record is not None:
            profile = record.model_profile
        else:
            found = values.get("model_profile")
            if not isinstance(found, str) or found == "":
                raise SessionNotFoundError(session_id)
            profile = found
        session = _LiveSession(
            session_id=session_id,
            model_profile=profile,
            schema_version=SCHEMA_VERSION,
            title=None if record is None else record.title,
            cwd=None if record is None else record.cwd,
            origin="user" if record is None else record.origin,
            principal="" if record is None else record.principal,
            allowed_tools=set() if record is None else set(record.allowed_tools),
            mcp_servers=set() if record is None else set(record.mcp_servers),
            skills=[] if record is None else list(record.skills),
            options={} if record is None else dict(record.options),
            permission_mode=None if record is None else record.permission_mode,
            checks=None if record is None else record.checks,
            route="pinned" if record is None else record.route,
            paid_ok=False if record is None else record.paid_ok,
            plan_first=False if record is None else record.plan_first,
        )
        if record is not None and record.parent_session_id is not None:
            await self._load_helper(session)
        if session.skills:
            session.pins = PinMemory.from_events(await self._events.stored(session_id))
        if record is None:
            await self._announce(session)
        self._sessions[session_id] = session
        return session

    async def _load_helper(self, session: _LiveSession) -> None:
        """Read the lead and the agent of a helper session from its ``session.created``."""
        for event in await self._events.stored(session.session_id):
            if event.type == "session.created":
                session.parent = event.data.parent
                session.agent = event.data.agent
                found = await self._records.copy_of(session.session_id)
                if found is not None:
                    session.copy_path, session.copy_baseline = Path(found[0]), found[1]
                return

    def _child_of(self, session: _LiveSession) -> ChildScope | None:
        """The scope of a helper session, from its record. None for any other session."""
        if session.agent is None:
            return None
        scope = scope_of_agent(
            session.agent, session.prompt or self._prompt_of(session.agent, session)
        )
        # The helper's allowances are read live: a batch answer reaches a helper still running.
        return replace(
            scope,
            granted=lambda: tuple(session.allowed_tools),
            spent=self._spent_of(session),
            copy=session.copy_path,
            lead_folder=None
            if session.copy_path is None or session.cwd is None
            else Path(session.cwd),
        )

    def _spent_of(self, session: _LiveSession) -> Callable[[], Awaitable[bool]] | None:
        """Whether the helper has reached its cost or token limit, from its stored events."""
        agent = session.agent
        if agent is None or (
            agent.limits.max_cost_usd is None
            and agent.limits.max_tokens is None
            and agent.limits.max_seconds is None
        ):
            return None
        limits = agent.limits

        async def spent() -> bool:
            stored = await self._events.stored(session.session_id)
            used = used_of(stored)
            if reached(limits, Used(cost_usd=used.cost_usd, tokens=used.tokens)) is not None:
                return True
            return soft_time_reached(limits, working_ms(stored, self.wall_clock()))

        return spent

    def _prompt_of(self, agent: AgentSnapshot, session: _LiveSession) -> str:
        """The prompt of a helper that lost it, such as after a restart: its agent file, read
        again by name, else a plain default."""
        root = None if session.cwd is None else Path(session.cwd)
        found = self._agents.view(root).get(agent.name)
        session.prompt = DEFAULT_PROMPT if found is None else found.body
        return session.prompt

    async def _announce(self, session: _LiveSession, forked_from: ForkedFrom | None = None) -> None:
        chosen = self._runtime.router.identity(session.model_profile)
        await self._events.emit(
            session.session_id,
            None,
            "session.created",
            SessionCreatedData(
                model_profile=session.model_profile,
                model_provider=chosen.provider,
                model_name=chosen.name,
                forked_from=forked_from,
                cwd=session.cwd,
                origin=None if session.origin == "user" else session.origin,
                principal=session.principal or None,
                traceparent=session.traceparent,
                route=session.route,
                parent=session.parent,
                agent=session.agent,
            ),
        )

    def _finished(self, run_id: str, task: asyncio.Task[None]) -> None:
        self._runs.pop(run_id, None)
        timer = self._timers.pop(run_id, None)
        if timer is not None:
            timer.cancel()
        _report(task, "run task failed")

    def _named(self, task: asyncio.Task[None]) -> None:
        self._naming.discard(task)
        _report(task, "title task failed")


def _bundled_agents() -> AgentRegistry:
    """The agents that ship with golem, for a manager built without a registry."""
    return AgentRegistry(
        AgentSettings(),
        golem_agents=Path("/nonexistent/golem/agents"),
        trusted=lambda _root: False,
        bundled=bundled_agents_dir(),
    )


def _scope(session: _LiveSession) -> ToolScope:
    root = None if session.cwd is None else Path(session.cwd)
    return ToolScope(root=root, enabled=frozenset(session.mcp_servers))


def _ordered(allowed: set[Allowance]) -> tuple[Allowance, ...]:
    return tuple(sorted(allowed, key=lambda pair: (pair[0], pair[1] or "")))


def _pin_events(
    stored: Sequence[ChatEvent], names: Sequence[str]
) -> list[SkillActivatedEvent | SkillSkippedEvent]:
    """For each pin in ``names``, what the log last said about it, to copy into a fork.

    That is its newest pinned ``skill.activated``, and the ``skill.skipped``
    after it, if one came later.
    """
    copied: list[SkillActivatedEvent | SkillSkippedEvent] = []
    for name in names:
        activated: SkillActivatedEvent | None = None
        skipped: SkillSkippedEvent | None = None
        for event in stored:
            if isinstance(event, SkillActivatedEvent) and event.data.how == "pinned":
                if event.data.name == name:
                    activated, skipped = event, None
            elif isinstance(event, SkillSkippedEvent) and event.data.name == name:
                skipped = event
        copied.extend(event for event in (activated, skipped) if event is not None)
    return copied


def _completed_through(
    events: list[ChatEvent], message_id: str
) -> list[MessageCompletedEvent] | None:
    """The completed messages up to and including ``message_id``, or None if it never completed."""
    completed: list[MessageCompletedEvent] = []
    for event in events:
        if isinstance(event, MessageCompletedEvent):
            completed.append(event)
            if event.data.message_id == message_id:
                return completed
    return None


def _now() -> float:
    return time.time()


async def _pause(seconds: float) -> None:
    await asyncio.sleep(seconds)


def _epoch(ts: str) -> float | None:
    try:
        return datetime.fromisoformat(ts).timestamp()
    except ValueError:
        return None


_LOCAL_NAMED = 2
"""Local names in the model list of ``delegate`` when a hosted model is ready too."""

_SHOWN_ARGS = ("path", "pattern", "query", "ref")


def _shown_args(args: Mapping[str, object]) -> dict[str, object]:
    """The path, pattern, query or ref of a tool call: all the card of a helper shows."""
    return {key: args[key] for key in _SHOWN_ARGS if isinstance(args.get(key), str)}


_STEP_SUMMARY_CHARS = 200


def _one_line(text: str) -> str | None:
    """The text on one line, cut to 200 characters. None when nothing is left."""
    line = " ".join(text.split())
    return line[:_STEP_SUMMARY_CHARS] or None


def _report(task: asyncio.Task[None], message: str) -> None:
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        log.error(message, exc_info=exc)


__all__ = [
    "ApprovalNotFoundError",
    "BlankTitleError",
    "HelperConflictError",
    "HelperCopyError",
    "InvalidToolArgsError",
    "MessageNotFoundError",
    "RuleWriteError",
    "RunNotFoundError",
    "SchemaMismatchError",
    "SessionBusyError",
    "SessionManager",
    "SessionNotFoundError",
    "SessionView",
]


def _as_sent(values: Mapping[str, object]) -> dict[str, object]:
    """``values`` with its messages as the next model call would send them."""
    raw = values.get("messages")
    if not isinstance(raw, list):
        return dict(values)
    stored = [m for m in cast(list[object], raw) if isinstance(m, BaseMessage)]
    ctx = cast(ContextView | None, values.get("context_view"))
    return {**values, "messages": view(stored, ctx)}
