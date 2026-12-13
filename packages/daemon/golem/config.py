"""Layered configuration.

Precedence, highest first:

1. ``overrides`` passed to :func:`load_settings`
2. Environment variables prefixed with ``GOLEM_``
3. ``<project>/.golem/config.toml``
4. ``$GOLEM_HOME/config.toml`` (default ``~/.golem/config.toml``)
5. Field defaults
"""

from __future__ import annotations

import re
import shlex
import tomllib
from collections.abc import Mapping
from contextvars import ContextVar
from dataclasses import dataclass
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Annotated, Any, Literal, Self, cast
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    TypeAdapter,
    field_validator,
    model_validator,
)
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    TomlConfigSettingsSource,
)

from golem.paths import resolve_paths
from golem.routines import ScheduleError, parse_schedule
from golem.secrets import PREFIX_PATTERN, PREFIXES, SecretRef

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR"]
ModelProvider = Literal["anthropic", "openai", "openai_compat"]
Mode = Literal["personal", "serve"]

# The hosted providers golem offers, and Ollama for models on this machine.
HOSTED_PROVIDERS = ("openai", "anthropic", "google", "deepseek", "xai", "moonshot")
PROVIDER_NAMES = frozenset({*HOSTED_PROVIDERS, "ollama", "omlx"})


def unknown_provider_message(name: str) -> str:
    """The error for a provider name golem does not offer. It lists the six."""
    names = ", ".join(HOSTED_PROVIDERS)
    return f"unknown model provider: {name}. Choose one of {names}, ollama, or omlx"


ProviderKind = Literal["anthropic", "openai", "google", "xai", "ollama", "omlx", "openai_compat"]
RuleAction = Literal["allow", "ask", "deny"]


def _normalize_log_level(value: object) -> object:
    if isinstance(value, str):
        return value.strip().upper()
    return value


def _blank_to_none(value: object) -> object:
    if isinstance(value, str) and value.strip() == "":
        return None
    return value


SECRET_KEY = re.compile(
    r"(^|_)(api_?key|key|token|password|passwd|secret|credentials?|authorization|bearer)$",
    re.IGNORECASE,
)
INLINE_SECRET = (
    "{key} looks like a secret, and golem keeps secrets out of config files: "
    "store a provider key with `golem auth set` or /login, and name an environment "
    "variable with api_key_env"
)


def _no_inline_secrets(data: object) -> object:
    """Refuse a table with a key such as ``api_key`` or ``token`` before anything else."""
    if isinstance(data, dict):
        for key in cast(dict[object, object], data):
            if isinstance(key, str) and SECRET_KEY.search(key):
                raise ValueError(INLINE_SECRET.format(key=key))
    return cast(object, data)


@dataclass(frozen=True, slots=True)
class _ConfigFiles:
    user_config: Path
    project_config: Path


_config_files: ContextVar[_ConfigFiles | None] = ContextVar("golem_config_files", default=None)


class ProviderSettings(BaseModel):
    """``[providers.<name>]``. For a built-in provider, each set field overrides its preset.

    A new name needs ``base_url``, and ``kind`` defaults to ``openai_compat``.
    ``api_key_env`` names the environment variable that holds the key.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    _no_secrets = model_validator(mode="before")(_no_inline_secrets)

    kind: ProviderKind | None = None
    base_url: Annotated[str | None, BeforeValidator(_blank_to_none)] = None
    api_key_env: str | None = Field(default=None, min_length=1)
    at_once: int = Field(default=4, ge=1)  # calls to this provider at once, for any model


class ModelPrice(BaseModel):
    """USD per million tokens."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    input: float = Field(ge=0)
    output: float = Field(ge=0)
    cached_input: float | None = Field(default=None, ge=0)


class ModelSettings(BaseModel):
    """``[models.<name>]``, a named alias for a ``provider/model`` ref.

    ``price`` overrides the price golem discovers for the model.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    model: str = Field(min_length=3, pattern=r"^[^/\s]+/\S+$")
    ctx: int | None = Field(default=None, gt=0)
    price: ModelPrice | None = None


class PolicyRule(BaseModel):
    """One ``[[rule]]``: which tool calls it covers, and what happens to them.

    ``tool`` is a glob on the tool name. ``match`` is a glob on the tool's
    subject, such as a search pattern or later a shell command, with ``|``
    between alternatives. ``path`` is a glob on the resolved path the call
    touches: ``*`` stays inside one folder, ``**`` crosses folders, ``~`` is
    the home folder, and a relative glob is relative to the session folder.
    A rule matches when every field it sets matches.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    tool: str = Field(default="*", min_length=1)
    match: str | None = Field(default=None, min_length=1)
    path: str | None = Field(default=None, min_length=1)
    action: RuleAction


PermissionMode = Literal["careful", "balanced", "autopilot"]
"""How much the built-in default rules allow without asking (ADR-047)."""

PERMISSION_MODES: tuple[PermissionMode, ...] = ("careful", "balanced", "autopilot")


class PermissionSettings(BaseModel):
    """``[permissions]``. The mode new sessions start in, unless the session sets its own.

    The mode changes only the built-in default rules. Rules you write, in
    ``config.toml`` or a project's ``policy.toml``, are checked first.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    mode: PermissionMode = "balanced"


class ShellSettings(BaseModel):
    """``[shell]``. What a ``shell`` command may reach besides the session folder.

    ``network`` lets commands use the network. ``writable`` adds folders they
    may write to, with ``~`` for the home folder. ``timeout_seconds`` is the
    longest a command may run before it is killed, unless the call asks for
    less.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    network: bool = False
    writable: list[str] = Field(default_factory=list[str])
    timeout_seconds: int = Field(default=120, gt=0, le=3600)


class CheckSettings(BaseModel):
    """``[[coding.check]]``. One command golem runs to check a project."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(min_length=1, max_length=40)
    command: str = Field(min_length=1)
    timeout_seconds: int = Field(default=120, gt=0, le=1800)


class CodingSettings(BaseModel):
    """``[coding]``. Checks golem runs after it changed files.

    ``checks`` says whether it asks first, runs them on its own, or never runs
    them. ``fix_rounds`` is how many times it may fix what a check found.
    ``check`` lists the commands. With none, golem detects them from the project.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    checks: Literal["ask", "auto", "off"] = "ask"
    fix_rounds: int = Field(default=2, ge=0, le=5)
    check: list[CheckSettings] = Field(default_factory=list[CheckSettings])


class SkillSettings(BaseModel):
    """``[skills]``. Which skill folders golem reads, and which skills it leaves off.

    ``disabled`` names skills that are listed but never used. ``claude_dirs``
    reads Claude Code's ``.claude/skills`` folders, in the project and in the
    home folder. ``extra_dirs`` adds folders of skills, with ``~`` for the home
    folder, after the user's own. ``index_budget`` is how many characters the
    skill index in the system prompt may use. Skills that do not fit are left
    out of it, and ``skill.list`` says so.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    index_budget: int = Field(default=4000, gt=0)
    disabled: list[str] = Field(default_factory=list[str])
    claude_dirs: bool = True
    extra_dirs: list[str] = Field(default_factory=list[str])


class ModelOptions(BaseModel):
    """``[ollama.models."<name>"]``. The Ollama options saved for one model.

    Each field is one row of ``golem.models.options.OPTIONS``. A field left out
    is not set, so the model's own default applies. The daemon writes this
    table, and checks each value against the table's range first.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None
    min_p: float | None = None
    repeat_penalty: float | None = None
    num_ctx: int | None = None
    num_predict: int | None = None
    seed: int | None = None
    keep_alive: str | int | None = None
    think: Literal["off", "on", "low", "medium", "high"] | None = None


class OllamaSettings(BaseModel):
    """``[ollama]``. Whether golem starts a local Ollama, and when it stops it.

    ``start`` lets golem run ``ollama serve`` when a local model is needed and
    nothing answers. ``idle_stop_minutes`` stops a server golem started after
    that long unused, and 0 keeps it running. A server golem did not start is
    never stopped. ``parallel`` is how many generations golem sends to a local server at
    once, 1 to 8 (the default is 1), or ``"auto"``: the most slots, up to 4, for which the
    model still fits in memory with its planned window. golem passes a number to the
    ``ollama serve`` it starts as ``OLLAMA_NUM_PARALLEL`` and restarts that server between
    calls when it changes. A server golem did not start keeps whatever it was started with,
    so set ``OLLAMA_NUM_PARALLEL`` there yourself.
    ``models`` holds the options saved for each model, by its Ollama name, such as
    ``qwen3:8b``.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    start: bool = True
    idle_stop_minutes: int = Field(default=30, ge=0)
    # "auto" loads but is not the default yet: it needs the real KV size of a model (from
    # /api/ps), or a higher KV_GB_PER_1K_TOKENS, or it picks too many slots (ADR-060).
    parallel: Annotated[int, Field(ge=1, le=8)] | Literal["auto"] = 1
    models: dict[str, ModelOptions] = Field(default_factory=dict[str, ModelOptions])

    @property
    def fixed_parallel(self) -> int:
        """The number in ``parallel``, or 1 for ``"auto"``, which a server start does not read."""
        return 1 if self.parallel == "auto" else self.parallel


class OmlxSettings(BaseModel):
    """``[omlx]``. Where golem finds oMLX and whether it starts it.

    ``base_url`` is the server's OpenAI-compatible address, and ``port`` is the one
    ``omlx serve --headless --port`` gets when golem starts it. A server on loopback takes no
    key; one that does has its key in the environment variable ``api_key_env`` names. ``start``
    is ``"auto"`` (golem starts oMLX when a local model needs it and nothing answers on the
    port) or ``"manual"`` (it never does). ``idle_stop_minutes`` stops a server golem started
    after that long unused, and 0 keeps it running. A server golem did not start is never stopped.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    _no_secrets = model_validator(mode="before")(_no_inline_secrets)

    base_url: str = "http://127.0.0.1:8000/v1"
    port: int = Field(default=8000, ge=1, le=65535)
    api_key_env: str | None = Field(default=None, min_length=1)
    start: Literal["auto", "manual"] = "auto"
    idle_stop_minutes: int = Field(default=30, ge=0)


class FileSettings(BaseModel):
    """``[files]``. What the file store keeps of the pictures and files people give golem.

    ``max_file_mb`` is the most one file may weigh, ``max_per_message`` the most files one message
    may name, ``max_total_gb`` the most the store holds in all (a file kept twice counts once),
    and ``max_pixels`` the most a picture may have (width times height).

    ``whisper_cli`` is the whisper.cpp program that reads sound files (a path, or a name found on
    PATH; unset means ``whisper-cli``), and ``whisper_model`` the path of its ggml model file.
    Without both, a sound file reaches the model as a note.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    max_file_mb: float = Field(default=20, gt=0)
    max_per_message: int = Field(default=10, ge=1)
    max_total_gb: float = Field(default=2, gt=0)
    max_pixels: int = Field(default=50_000_000, ge=1)
    whisper_cli: str | None = Field(default=None, min_length=1)
    whisper_model: str | None = Field(default=None, min_length=1)


Role = Literal["titles", "summarise", "explore", "reader"]
"""An internal job golem runs with a model of its own choosing."""


class RoleSettings(BaseModel):
    """``[routing.roles]``. The model for each internal job.

    A value is ``"session"``, a profile name, or a ``provider/model`` ref. ``"session"``
    means the session's own model, or a ready budget model when the session is hosted.
    ``reader`` writes the description of a picture for a model that cannot see: ``auto`` is the
    best local vision model that is ready (``golem.models.roles.reader_for``).
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    titles: str = Field(default="session", min_length=1)
    summarise: str = Field(default="session", min_length=1)
    explore: str = Field(default="session", min_length=1)
    reader: str = Field(default="auto", min_length=1)


RouteMode = Literal["pinned", "local", "auto"]
"""How a session picks its model: the one it names, a local one only, or by the rules."""


class LadderSettings(BaseModel):
    """``[routing.ladder]``. The model to use in each tier. None means golem chooses."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    local: str | None = Field(default=None, min_length=1)
    budget: str | None = Field(default=None, min_length=1)
    frontier: str | None = Field(default=None, min_length=1)


class RoutingSettings(BaseModel):
    """``[routing]``. How golem files models into tiers and picks between them.

    ``budget_max_price`` is the most a hosted model may cost, in USD per million tokens and
    blended as ``(3 * input + output) / 4``, to be in the budget tier. A model above it is
    frontier. ``roles`` picks the model for each internal job. ``mode`` is the default route
    mode, ``paid`` says when to ask before a paid model, ``local_only`` lists folders that
    stay on this Mac, and ``ladder`` names the model of each tier.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    mode: RouteMode = "pinned"
    paid: Literal["ask", "always_ask", "never"] = "ask"
    budget_max_price: float = Field(default=1.50, gt=0)
    local_only: list[str] = Field(default_factory=list[str])
    ladder: LadderSettings = Field(default_factory=LadderSettings)
    roles: RoleSettings = Field(default_factory=RoleSettings)


class ContextSettings(BaseModel):
    """``[context]``. The window golem asks Ollama for.

    ``window`` is ``"auto"`` (golem plans it from the model and this Mac's memory),
    ``"ollama"`` (golem sends none and Ollama picks), or a number of tokens.
    ``keep_alive`` is sent with a planned window when no other ``keep_alive`` is set.

    ``reply_reserve`` is the tokens kept free for the reply. When the history passes
    ``clear_at`` of the rest of the window, old tool results go out as one line each
    until it is down to ``clear_to``. The newest ``keep_results`` results are kept.
    When clearing is not enough and the history is still past ``compact_at``, every turn
    but the last ``keep_turns`` is replaced by a summary in what is sent.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    window: Literal["auto", "ollama"] | Annotated[int, Field(ge=512, le=262144)] = "auto"
    keep_alive: str | None = "30m"
    reply_reserve: int = Field(default=4096, ge=0)
    clear_at: float = 0.70
    clear_to: float = 0.40
    compact_at: float = 0.85
    keep_results: int = Field(default=4, ge=0)
    keep_turns: int = Field(default=4, ge=1)

    @model_validator(mode="after")
    def _ordered(self) -> ContextSettings:
        if not 0 < self.clear_to < self.clear_at < self.compact_at < 1:
            raise ValueError("[context] needs 0 < clear_to < clear_at < compact_at < 1")
        return self


class BudgetSettings(BaseModel):
    """``[budget]``. Caps on paid models, in USD. None means no cap."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    daily_usd: float | None = Field(default=None, ge=0)
    session_usd: float | None = Field(default=None, ge=0)
    over: Literal["local", "ask"] = "local"


MemoryScope = Literal["you", "project", "history"]
MemoryPrivacyLevel = Literal["chat", "local"]


class MemorySettings(BaseModel):
    """``[memory]``. Long-term memory (ADR-061).

    ``enabled`` turns it on. ``share`` is the part of the model's window the memory block may
    use, between ``min_tokens`` and ``max_tokens``; a helper gets ``helper_share``. ``you``,
    ``projects`` and ``history`` set the privacy of each scope: ``chat`` goes where the chat
    goes, ``local`` goes to local models only. ``auto_keep`` lists folders where a note with
    sources is kept without asking. It is read from the user's file only.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = True
    share: float = Field(default=0.02, gt=0, le=1)
    min_tokens: int = Field(default=200, ge=1)
    max_tokens: int = Field(default=1500, ge=1)
    helper_share: float = Field(default=0.01, gt=0, le=1)
    you: MemoryPrivacyLevel = "chat"
    projects: MemoryPrivacyLevel = "chat"
    history: MemoryPrivacyLevel = "chat"
    auto_keep: list[str] = Field(default_factory=list[str])

    @model_validator(mode="after")
    def _ordered(self) -> MemorySettings:
        if self.min_tokens > self.max_tokens:
            raise ValueError("[memory] needs min_tokens <= max_tokens")
        return self


def _relay_url(value: str | None) -> str | None:
    if value is None:
        return None
    parts = urlsplit(value)
    if parts.scheme not in ("wss", "ws") or not parts.hostname:
        raise ValueError("[relay] url must be a wss:// address")
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        raise ValueError("[relay] url has no user, query, or fragment")
    if parts.scheme == "ws" and parts.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("[relay] url must be wss://; ws:// is for a loopback address in tests")
    return value


DATA_SOURCE_NAME = r"^[A-Za-z][A-Za-z0-9_]{0,31}$"
"""A source name: letters, digits and ``_``, starting with a letter. Tables of SQL use it."""
DATA_RESERVED = frozenset({"golem"})
"""Names a user's source may not take: ``golem`` is the built-in source."""
DATA_SECRET = re.compile(rf"^{PREFIX_PATTERN}data/([A-Za-z0-9][A-Za-z0-9._-]*)$")

DataPrivacyLevel = Literal["open", "local", "schema"]
DataRefresh = Literal["daily", "weekly"]
DataKind = Literal["files", "sqlite", "duckdb", "postgres", "mysql", "url"]


class DataTableFilter(BaseModel):
    """``tables = { include, exclude }`` of a source: which of its tables are shown."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    include: list[str] = Field(default_factory=list[str])
    exclude: list[str] = Field(default_factory=list[str])


class DataSourceSettings(BaseModel):
    """``[data.<name>]``. A named, read-only view of some data.

    ``path`` is a file, a folder or a glob, and ``url`` a database address. Exactly one is set.
    ``kind`` is guessed from the path or the address when it is left out. ``privacy`` is what
    a model may read: ``open`` anything, ``local`` only a local model, ``schema`` names and
    types only. ``password`` is only ever ``keychain:data/<name>``.
    """

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    path: str | None = Field(default=None, min_length=1)
    url: str | None = Field(default=None, min_length=1)
    kind: DataKind | None = None
    timeout_s: float | None = Field(default=None, gt=0, le=3600)
    """Seconds a query on a database may run on the server. 15 when left out."""
    privacy: DataPrivacyLevel = "local"
    watch: bool = False
    refresh: DataRefresh | None = None
    """For a ``url`` source: how often golem downloads it again. For a database with a
    snapshot: how often the snapshot is taken again. Left out: only by hand."""
    snapshot: bool = False
    """For a database: read the snapshot files instead of the server."""
    password: str | None = None
    tables: DataTableFilter = Field(default_factory=DataTableFilter)

    @model_validator(mode="after")
    def _one_place(self) -> DataSourceSettings:
        if (self.path is None) == (self.url is None):
            raise ValueError("a data source needs either path (files) or url (a database)")
        if self.url is not None and urlsplit(self.url).password is not None:
            raise ValueError("url has a password in it; golem keeps it in the Keychain (password)")
        if self.resolved_kind == "url":
            parts = urlsplit(self.url or "")
            if parts.scheme.lower() != "https" or not parts.hostname:
                raise ValueError("a file on the web needs an https:// address")
            if parts.username is not None:
                raise ValueError("a file on the web cannot have a user name or password in its url")
        elif self.refresh is not None and self.resolved_kind not in ("postgres", "mysql"):
            raise ValueError("refresh is for a file on the web or a database snapshot")
        if self.snapshot and self.resolved_kind not in ("postgres", "mysql"):
            raise ValueError("snapshot is for a Postgres or MySQL database")
        if self.password is not None and DATA_SECRET.match(self.password) is None:
            raise ValueError("password is only secret:data/<name>, never the password itself")
        return self

    @property
    def location(self) -> str:
        return self.path or self.url or ""

    @property
    def resolved_kind(self) -> DataKind:
        """``kind``, or what the path or the address says it is."""
        if self.kind is not None:
            return self.kind
        if self.url is not None:
            scheme = urlsplit(self.url).scheme.lower()
            if scheme in ("postgres", "postgresql"):
                return "postgres"
            return "mysql" if scheme == "mysql" else "url"
        suffix = Path(self.path or "").suffix.lower()
        if suffix in (".sqlite", ".sqlite3", ".db"):
            return "sqlite"
        return "duckdb" if suffix in (".duckdb", ".ddb") else "files"


DataSourceTables = dict[str, DataSourceSettings]


def check_data_sources(sources: Mapping[str, DataSourceSettings]) -> None:
    """Raise ``ValueError`` for a bad name, ``golem``, or a password of another source."""
    for name, source in sources.items():
        if re.match(DATA_SOURCE_NAME, name) is None:
            raise ValueError(
                f"{name!r} is not a source name: letters, digits and _, starting with a letter"
            )
        if name.lower() in DATA_RESERVED:
            raise ValueError(f"{name} is the built-in source and cannot be redefined")
        if source.password is not None:
            found = DATA_SECRET.match(source.password)
            if found is None or found.group(1) != name:
                raise ValueError(f"{name}: password must be secret:data/{name}")


def split_data_table(table: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """The limits and the sources of a ``[data]`` table: its sub-tables are sources."""
    limits: dict[str, Any] = {}
    sources: dict[str, Any] = {}
    for key, value in table.items():
        (sources if isinstance(value, dict) else limits)[key] = value
    return limits, sources


class DataSettings(BaseModel):
    """``[data]``. Limits for the data engine, which runs SQL over files and databases.

    A query is cut after ``query_timeout_seconds`` and returns at most ``max_rows`` rows.
    The worker process may use ``worker_memory`` (a size such as ``"2GB"``) and ``threads``.
    ``max_download`` is the most one url source may download.
    A sub-table, ``[data.<name>]``, is a source (:class:`DataSourceSettings`), kept in
    ``sources``.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    query_timeout_seconds: float = Field(default=15.0, gt=0)
    max_rows: int = Field(default=10000, ge=1)
    worker_memory: str = Field(
        default="2GB", pattern=r"^\d+(\.\d+)?\s?(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$"
    )
    threads: int = Field(default=4, ge=1)
    max_download: str = Field(
        default="2GB", pattern=r"^\d+(\.\d+)?\s?(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$"
    )
    """The most golem downloads for one url source. A longer file is refused."""
    sources: dict[str, DataSourceSettings] = Field(default_factory=dict[str, DataSourceSettings])

    @model_validator(mode="before")
    @classmethod
    def _sub_tables_are_sources(cls, data: Any) -> Any:
        if not isinstance(data, dict) or "sources" in data:
            return cast(object, data)
        limits, sources = split_data_table(cast(dict[str, Any], data))
        return {**limits, "sources": sources} if sources else limits

    @model_validator(mode="after")
    def _names_and_secrets(self) -> DataSettings:
        check_data_sources(self.sources)
        return self


_DATA_SOURCES: TypeAdapter[DataSourceTables] = TypeAdapter(
    DataSourceTables, config=ConfigDict(hide_input_in_errors=True)
)


def load_data_sources(path: Path) -> DataSourceTables:
    """The ``[data.<name>]`` tables of one TOML file, and nothing else of it.

    A missing file has none. Raises ``ValueError`` when the file or a table does not validate.
    """
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    table = data.get("data", {})
    if not isinstance(table, dict):
        raise ValueError("data must be a table")
    sources = _DATA_SOURCES.validate_python(split_data_table(cast(dict[str, Any], table))[1])
    check_data_sources(sources)
    return sources


class RelaySettings(BaseModel):
    """``[relay]``. The relay a paired phone reaches this Mac through (ADR-051).

    ``url`` is its ``wss://`` address, or a loopback ``ws://`` address for tests. Without it the
    gateway opens no connection. It is read from the user's file only, and the browser may
    not change it.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    url: Annotated[str | None, AfterValidator(_relay_url)] = None


TerminalApp = Literal["Terminal", "iTerm", "Ghostty"]
TERMINAL_APPS: tuple[TerminalApp, ...] = ("Terminal", "iTerm", "Ghostty")
"""The terminal apps a click can open a session in."""


class NotificationSettings(BaseModel):
    """``[notifications]``. What tells you, and where a click on a notice lands.

    ``needs_you`` cannot be turned off: ``false`` is an error. ``failed`` and ``finished``
    say whether a failed or a finished run of a session nobody watches is announced. A
    ``[[routine]]`` may override those two with ``notify_failed`` and ``notify_finished``.
    ``open_in`` is where a click lands: the web page on that session (``web``, the default)
    or the terminal chat (``terminal``), opened in ``terminal_app``.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    needs_you: bool = True
    failed: bool = True
    finished: bool = False
    open_in: Literal["web", "terminal"] = "web"
    terminal_app: TerminalApp = "Terminal"

    @field_validator("needs_you")
    @classmethod
    def _needs_you_stays_on(cls, value: bool) -> bool:
        if not value:
            raise ValueError("needs_you cannot be turned off; a session that waits for you says so")
        return value


class ClaudeCodeSettings(BaseModel):
    """``[claude_code]``. Claude Code sessions in golem's Sessions (ADR-065, Phase 24).

    ``show_sessions`` mirrors the transcripts under ``<config_dir>/projects`` as read-only
    sessions. ``config_dir`` is Claude Code's folder: unset or empty follows
    ``CLAUDE_CONFIG_DIR``, else ``~/.claude``. ``answer_questions`` and ``send_to_phone`` say
    whether golem and the paired iPhone answer Claude Code's permission questions.
    ``continue_in`` is where "Continue" starts. ``wait_seconds`` is how long golem waits for
    an answer before the terminal asks; 0 holds the question until it is answered.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    show_sessions: bool = True
    config_dir: str | None = None
    answer_questions: bool = True
    send_to_phone: bool = True
    continue_in: Literal["claude-code", "golem"] = "claude-code"
    wait_seconds: Literal[0, 15, 30, 120] = 30

    @field_validator("config_dir")
    @classmethod
    def _blank_is_unset(cls, value: str | None) -> str | None:
        return None if value is None or value.strip() == "" else value.strip()


INSTRUCTION_LINES_MAX = 30
"""The most instruction lines ``[chat] instructions`` may hold."""
INSTRUCTION_CHARS_MAX = 300
"""The longest an instruction line may be, after trimming."""


def check_instructions(lines: list[str]) -> list[str]:
    """The lines trimmed, with blank ones dropped. Raises ``ValueError`` naming a bad line.

    Line numbers count the lines as given, blank ones included.
    """
    kept: list[str] = []
    for number, line in enumerate(lines, start=1):
        text = line.strip()
        if text == "":
            continue
        if len(text) > INSTRUCTION_CHARS_MAX:
            raise ValueError(
                f"line {number} is {len(text)} characters; "
                f"a line may have at most {INSTRUCTION_CHARS_MAX}"
            )
        kept.append(text)
    if len(kept) > INSTRUCTION_LINES_MAX:
        raise ValueError(
            f"line {INSTRUCTION_LINES_MAX + 1} is one too many; "
            f"at most {INSTRUCTION_LINES_MAX} lines are kept"
        )
    return kept


class ChatSettings(BaseModel):
    """``[chat]``. The defaults for every new chat.

    ``instructions`` are your lines on how golem should answer. The model reads them on
    every call, so a change shows on the next call. ``plan_first`` says whether a new
    session starts in plan first. A session that is already open is not changed.
    ``max_model_calls`` is the most model calls one message may make before the lead must answer.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    instructions: list[str] = Field(default_factory=list[str])
    plan_first: bool = False
    max_model_calls: int = Field(default=25, ge=5, le=200)

    @field_validator("instructions")
    @classmethod
    def _instruction_lines(cls, value: list[str]) -> list[str]:
        return check_instructions(value)


class ModelMenuSettings(BaseModel):
    """``[model_menu]``. The models you starred, which the model menu lists.

    ``starred`` is a list of ``provider/model`` refs. While the key is unset (None), the menu
    shows the curated hosted models that can be called and the installed local ones. The first
    star or unstar writes the whole list.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    starred: list[str] | None = None


class AgentModelSettings(BaseModel):
    """``[agents.<name>]`` of a bundled type: the wish and the limits that win over its file.

    ``model`` is a wish word or a model name (ADR-059, section 4). The prompt and the tools stay
    the bundled ones of the running release. A limit that is not set leaves the agent file's
    value (or ``[agents]``, or the built-in default: :func:`golem.agents.limits.resolve_limits`).
    ``max_cost`` is in US dollars.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    model: str | None = None
    max_calls: int | None = Field(default=None, ge=1)
    working_seconds: int | None = Field(default=None, ge=1)
    max_cost: float | None = Field(default=None, ge=0)
    max_tokens: int | None = Field(default=None, ge=1)

    @field_validator("model")
    @classmethod
    def _model_is_one_word(cls, value: str | None) -> str | None:
        if value is not None and (value != value.strip() or not value or len(value.split()) != 1):
            raise ValueError("model is a wish or a model name, with no spaces")
        return value

    def given(self, key: str) -> Any:
        """The value of ``key`` when the file sets it, else None. A default is not given."""
        return cast(object, getattr(self, key)) if key in self.model_fields_set else None


class ExplorerSettings(AgentModelSettings):
    """``[agents.explorer]``. The keys of every bundled type, and the explorer's older names.

    ``timeout_seconds`` is the old name of ``working_seconds``. ``max_per_turn`` is the
    explorer's old name of ``[agents] max_per_batch``: the most helpers one message may start.
    ``max_calls`` keeps its name. Setting an old name and the new one to different values is an
    error. ``answer_chars`` cuts the helper's answer and has no new name.

    The old names keep their values from before (15 calls, 300 s, 6000 characters, 3 per
    message), but a default is not a setting: only a key written in the file overrides the
    explorer's agent file, so an existing ``config.toml`` runs the explorer as it did.
    """

    max_calls: int | None = Field(default=15, ge=1, le=50)
    timeout_seconds: int = Field(default=300, ge=1)
    answer_chars: int = Field(default=6_000, ge=1)
    max_per_turn: int = Field(default=3, ge=1)

    @model_validator(mode="before")
    @classmethod
    def _old_names(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        table = cast(dict[str, Any], data)
        old, new = table.get("timeout_seconds"), table.get("working_seconds")
        if old is not None and new is not None and old != new:
            raise ValueError(
                "timeout_seconds is the old name of working_seconds: "
                f"set one of them, or the same value in both (not {old} and {new})"
            )
        value = new if new is not None else old
        if value is None:
            return table
        return {**table, "timeout_seconds": value, "working_seconds": value}


class AdvisorSettings(AgentModelSettings):
    """``[agents.advisor]``. The keys of every bundled type, and ``max_per_message``: how many
    advisors one message of the lead may start, counting every ``delegate`` call in it."""

    max_per_message: int = Field(default=1, ge=1, le=10)


BUNDLED_TYPES = ("explorer", "worker", "reviewer", "advisor", "analyst")
"""The agent types that ship with golem: the names ``[agents.<name>]`` may set."""

DEFAULT_MAX_PER_BATCH = 3
"""How many helpers one message may start, when neither ``max_per_batch`` nor ``max_per_turn``
is set."""


class DelegateSettings(BaseModel):
    """``[agents.delegate]``. When a helper is worth starting (ADR-059, section 2).

    Every threshold is a share of the lead's window or a price ratio, never a token count, so
    one setting fits a 32K local model and a 1M cloud one. The defaults are a first guess: the
    eval of step 15.4 (#1212) tunes them.

    ``read_share``: a job that reads this share of the window crowds out the task. ``fill_share``:
    the share of the window the chat would reach with the reading added; past it the reading does
    not fit. ``job_share``: the least a job reads, as a share of the window, to be worth its own
    helper (reasons 2 and 3). ``price_ratio``: how many times dearer the lead must be than the
    helper's model before a large read moves there.

    ``work_window``: the shares above are shares of the first ``work_window`` tokens of the
    window, not of all of it, so a 1M window acts like a 128K one. Every later message pays for
    the reading again, and answers get worse long before a big window is full. A window smaller
    than this counts in full. 0 turns it off: the shares are of the whole window.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    read_share: float = Field(default=0.3, gt=0, le=1)
    fill_share: float = Field(default=0.85, gt=0, le=1)
    job_share: float = Field(default=0.1, gt=0, le=1)
    price_ratio: float = Field(default=3.0, gt=1)
    work_window: int = Field(default=128_000, ge=0)


class AgentSettings(BaseModel):
    """``[agents]``. Limits for every helper, one table for each bundled type, and where files are.

    ``extra_dirs`` adds folders of ``<name>.md`` agent files, with ``~`` for
    the home folder, after ``~/.golem/agents``.

    ``max_calls``, ``working_seconds``, ``max_cost`` (US dollars) and ``max_tokens`` bound each
    helper of every type that its file and its own table leave open. ``at_once`` is how many
    helpers run at once, ``max_per_batch`` how many one message of the lead may start,
    ``per_message_cost`` the most (US dollars) all helpers of one message may cost, and
    ``estimate_over`` the estimate (US dollars) above which a batch asks you first.
    ``use_helpers`` is the setting "Use helpers" (``when_needed``, ``ask``, ``never``). They are
    only read and checked here: a later step enforces them. ``max_per_batch`` is the one key that
    ``[agents.explorer] max_per_turn`` also sets, so the two must agree when both are given.

    A finished helper keeps its steps for ``keep_days`` days from its end, then only a receipt
    stays. One that failed, was cancelled or asked you something keeps them for
    ``keep_problem_days``. 0 keeps them for ever.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    extra_dirs: list[str] = Field(default_factory=list[str])
    keep_days: int = Field(default=7, ge=0)
    keep_problem_days: int = Field(default=30, ge=0)
    max_calls: int | None = Field(default=None, ge=1)
    working_seconds: int | None = Field(default=None, ge=1)
    max_cost: float | None = Field(default=None, ge=0)
    max_tokens: int | None = Field(default=None, ge=1)
    at_once: int = Field(default=3, ge=1, le=16)
    max_per_batch: int | None = Field(default=None, ge=1, le=20)
    per_message_cost: float = Field(default=1.0, ge=0)
    estimate_over: float = Field(default=0.25, ge=0)
    delegate: DelegateSettings = Field(default_factory=DelegateSettings)
    use_helpers: Literal["when_needed", "ask", "never"] = "when_needed"
    explorer: ExplorerSettings = Field(default_factory=ExplorerSettings)
    worker: AgentModelSettings = Field(default_factory=AgentModelSettings)
    reviewer: AgentModelSettings = Field(default_factory=AgentModelSettings)
    advisor: AdvisorSettings = Field(default_factory=AdvisorSettings)
    analyst: AgentModelSettings = Field(default_factory=AgentModelSettings)

    @model_validator(mode="after")
    def _one_batch_limit(self) -> Self:
        turn = self.explorer.given("max_per_turn")
        if turn is not None and self.max_per_batch is not None and turn != self.max_per_batch:
            raise ValueError(
                "[agents.explorer] max_per_turn is the old name of [agents] max_per_batch: "
                f"set one of them, or the same value in both (not {turn} and {self.max_per_batch})"
            )
        return self

    @property
    def batch_limit(self) -> int:
        """How many helpers one message may start: ``max_per_batch``, else the explorer's
        ``max_per_turn``, else :data:`DEFAULT_MAX_PER_BATCH`."""
        if self.max_per_batch is not None:
            return self.max_per_batch
        turn = self.explorer.given("max_per_turn")
        return DEFAULT_MAX_PER_BATCH if turn is None else turn

    def table_for(self, name: str) -> AgentModelSettings | None:
        """``[agents.<name>]`` of a bundled type, or None for any other name."""
        table = cast(object, getattr(self, name, None)) if name in BUNDLED_TYPES else None
        return table if isinstance(table, AgentModelSettings) else None

    def wish_for(self, name: str) -> str | None:
        """``model`` of ``[agents.<name>]``, or None when unset or not a bundled type."""
        table = self.table_for(name)
        return None if table is None else table.model


class WebSettings(BaseModel):
    """``[web]``. What ``web_fetch`` may reach and how much it reads, and who searches.

    ``allow_private`` lets it reach loopback, private, and link-local
    addresses, such as a dev server on ``localhost``. ``max_bytes`` is the most
    of a response it reads, and ``timeout_seconds`` the longest it waits.
    ``search`` names the provider ``web_search`` asks, or ``"off"``, which
    leaves the tool out.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    allow_private: bool = False
    max_bytes: int = Field(default=5_000_000, gt=0, le=50_000_000)
    timeout_seconds: int = Field(default=20, gt=0, le=300)
    search: Literal["duckduckgo", "off"] = "duckduckgo"


ServeAsk = Literal["deny", "app", "owner"]


class ServeLimits(BaseModel):
    """``[serve.limits]``. What one key and one user of the app may use (ADR-064, step 21.12).

    ``requests_per_minute`` and ``streams_at_once`` (open event and chat streams) are per key and
    kept by the gateway. ``runs_at_once`` is per user and ``runs_at_once_total`` for the whole
    deployment, counted over runs and chat turns that are executing (a run that waits for a
    review does not count). ``user_usd_per_day`` and ``key_usd_per_day`` are money per UTC day;
    unset means no limit. ``max_body_mb`` is the largest request body, ``user_files`` and
    ``user_file_mb`` the pictures (count and size) kept for one user. Personal mode ignores the
    section.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    requests_per_minute: int = Field(default=600, gt=0)
    runs_at_once: int = Field(default=4, gt=0)
    runs_at_once_total: int = Field(default=32, gt=0)
    streams_at_once: int = Field(default=64, gt=0)
    user_usd_per_day: float | None = Field(default=None, gt=0)
    key_usd_per_day: float | None = Field(default=None, gt=0)
    max_body_mb: float = Field(default=25, gt=0, le=1024)
    """The largest request body of the HTTP API, in MB (pictures in a chat message are in it).
    The gateway reads it from the file; the daemon takes lines that long from the gateway."""
    user_files: int = Field(default=200, gt=0)
    """The most pictures kept for one user (the ones sent to the chat API)."""
    user_file_mb: float = Field(default=500, gt=0)
    """The most bytes of pictures kept for one user, in MB."""


WEBHOOK_EVENTS = ("run.completed", "run.failed", "run.canceled", "run.input_required")
"""The events a webhook can carry (ADR-064, step 21.13)."""


class ServeWebhooks(BaseModel):
    """``[serve.webhooks]``. Where golem tells the app that a run ended or needs an answer.

    ``url`` is the receiver. ``secret`` is a reference to the signing secret, ``whsec_`` and base64
    (Standard Webhooks), as ``secret:webhook/<name>``. ``events`` are the ones sent; the names are
    in :data:`WEBHOOK_EVENTS`. ``golem serve check`` refuses a URL that is not https (plain http is
    for localhost and private names only), a secret that is not set and an unknown event. Personal
    mode ignores the section.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    url: str = Field(min_length=1)
    secret: SecretRef
    events: list[str] = Field(default_factory=lambda: list(WEBHOOK_EVENTS))


class ServeSettings(BaseModel):
    """``[serve]``. How a ``golem serve`` deployment behaves (ADR-064).

    ``drain_seconds`` is how long a stop (SIGTERM) lets running requests and streams finish
    before the process exits. ``ask`` says who answers an ask: ``deny`` (nobody, at once),
    ``app`` (the app's own user), ``owner`` (not in version 1; ``golem serve check`` refuses it).
    ``keep_events_days`` is how long the stored events of a run that has ended are kept in full:
    after that the daemon trims them to the run's end events. 0 keeps them for ever.
    ``keep_days`` is how long a run that has ended, and what belongs to it, is kept (step 21.14):
    after that a daily sweep removes it, and app chats that old. 0 (the default) keeps them for
    ever. ``keep_events_days`` may not be longer than it (``golem serve check``).
    ``limits`` is ``[serve.limits]`` and ``webhooks`` is ``[serve.webhooks]`` (none when absent).
    ``metrics`` turns on ``GET /metrics`` in the gateway (the gateway reads it from the file
    itself; the daemon only accepts the key).
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    drain_seconds: int = Field(default=25, ge=0, le=3600)
    ask: ServeAsk = "deny"
    keep_events_days: int = Field(default=30, ge=0, le=36500)
    keep_days: int = Field(default=0, ge=0, le=36500)
    limits: ServeLimits = Field(default_factory=ServeLimits)
    metrics: bool = False
    webhooks: ServeWebhooks | None = None


MCP_SECRET = re.compile(rf"{PREFIX_PATTERN}(mcp/[A-Za-z0-9][A-Za-z0-9._-]*)")
"""A secret an MCP setting names. Only ``mcp/…``: a server never gets a model provider's key."""

McpEnabled = bool | Literal["on_demand"]

ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class McpToolFilter(BaseModel):
    """``tools`` of a server: which of its tools the model gets.

    Both lists are ``fnmatch`` patterns on the server's own tool name, not the
    ``mcp__<server>__<tool>`` name. An empty ``include`` means every tool, and
    ``exclude`` wins over ``include``.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    include: list[str] = Field(default_factory=list[str])
    exclude: list[str] = Field(default_factory=list[str])

    def allows(self, name: str) -> bool:
        if any(fnmatchcase(name, pattern) for pattern in self.exclude):
            return False
        return not self.include or any(fnmatchcase(name, pattern) for pattern in self.include)


McpApproval = Literal["ask", "read-only", "allow"]


class McpOAuthSettings(BaseModel):
    """``oauth`` in an HTTP server's table: a client id for a server that cannot register one.

    A hosted server that signs in with OAuth needs nothing here when it
    registers clients by itself. ``client_id`` is for one that does not, and
    ``scopes`` asks for scopes other than the server's own list. The tokens are
    kept in the Keychain as ``mcp/<name>-oauth``, never in the file.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    client_id: str | None = Field(default=None, min_length=1)
    scopes: list[str] = Field(default_factory=list[str])


class McpServerSettings(BaseModel):
    """``[mcp.<name>]``. An MCP server golem starts over stdio, or reaches over HTTP.

    A stdio server has ``command``, a program on ``PATH`` or an absolute path,
    with ``args``, ``env``, and ``cwd`` (home by default, ``~`` for home). An
    HTTP server has ``url`` and ``headers``. A value in ``env`` or ``headers``
    can name a secret, ``keychain:mcp/<name>``, alone or inside the text, as in
    ``Bearer keychain:mcp/github``. A variable or header whose name looks like a
    secret must name one, so a token never sits in the file.

    ``enabled`` is ``true`` for every session, ``"on_demand"`` for the sessions
    that turn it on with ``/mcp enable``, or ``false``. ``timeout_seconds`` is
    the longest one tool call may take. ``auto_enable`` (default true) lets the
    model see an on-demand server in the system prompt and ask to turn it on;
    ``false`` keeps it out, so only you turn it on.

    ``tools`` hides some of the server's tools from the model. ``approval`` is
    ``"ask"`` (every call asks, the default), ``"read-only"`` (a tool the server
    marks ``readOnlyHint`` runs without asking in balanced and autopilot), or
    ``"allow"`` (every call runs without asking), all after the user's own
    ``[[rule]]``s. ``env_passthrough``
    names variables of the daemon's own environment to hand to a stdio server;
    a secret goes through the Keychain instead.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    _no_secrets = model_validator(mode="before")(_no_inline_secrets)

    command: str | None = Field(default=None, min_length=1)
    args: list[str] = Field(default_factory=list[str])
    env: dict[str, str] = Field(default_factory=dict[str, str])
    cwd: str | None = Field(default=None, min_length=1)
    url: str | None = Field(default=None, pattern=r"^https?://\S+$")
    headers: dict[str, str] = Field(default_factory=dict[str, str])
    enabled: McpEnabled = True
    timeout_seconds: int = Field(default=120, gt=0, le=3600)
    tools: McpToolFilter = Field(default_factory=McpToolFilter)
    approval: McpApproval = "ask"
    env_passthrough: list[str] = Field(default_factory=list[str])
    oauth: McpOAuthSettings | None = None
    auto_enable: bool = True

    @model_validator(mode="after")
    def _one_transport(self) -> McpServerSettings:
        if (self.command is None) == (self.url is None):
            raise ValueError("an MCP server needs either command (stdio) or url (HTTP)")
        if self.url is not None and (self.args or self.env or self.cwd):
            raise ValueError("args, env, and cwd are for a command; an HTTP server takes headers")
        if self.command is not None and self.headers:
            raise ValueError("headers are for an HTTP server; a command takes env")
        if self.url is not None and self.env_passthrough:
            raise ValueError("env_passthrough is for a command; an HTTP server takes headers")
        if self.command is not None and self.oauth is not None:
            raise ValueError("oauth is for an HTTP server; a command takes env")
        for name in self.env_passthrough:
            if ENV_NAME.match(name) is None:
                raise ValueError(f"{name!r} is not a variable name in env_passthrough")
            if SECRET_KEY.search(name):
                raise ValueError(
                    f"{name} looks like a secret: set it in env as secret:mcp/<name> "
                    "instead of passing it through"
                )
        for table in (self.env, self.headers):
            for key, value in table.items():
                if SECRET_KEY.search(key) and MCP_SECRET.search(value) is None:
                    raise ValueError(
                        f"{key} looks like a secret: set it to secret:mcp/<name> and store "
                        "the value with golem auth set mcp/<name>"
                    )
                if any(p in value for p in PREFIXES) and MCP_SECRET.search(value) is None:
                    raise ValueError(f"{key} names a secret outside mcp/: use secret:mcp/<name>")
        return self

    @property
    def secrets(self) -> list[str]:
        """The secrets this server needs, as ``mcp/<name>``."""
        values = [*self.env.values(), *self.headers.values()]
        return sorted({found for value in values for found in MCP_SECRET.findall(value)})

    @property
    def target(self) -> str:
        """What golem runs or reaches: the command line, or the URL."""
        if self.url is not None:
            return self.url
        return shlex.join([self.command or "", *self.args])


MCP_SERVER_NAME = r"^[A-Za-z0-9][A-Za-z0-9-]{0,31}$"
"""Server names go into tool names, ``mcp__<server>__<tool>``, so no ``_`` and no dots."""

McpServers = dict[Annotated[str, Field(pattern=MCP_SERVER_NAME)], McpServerSettings]
_MCP_SERVERS: TypeAdapter[McpServers] = TypeAdapter(McpServers)


def load_mcp(path: Path) -> McpServers:
    """The ``[mcp.*]`` tables of one TOML file, and nothing else of it.

    A missing file has none. Raises ``ValueError`` when the file or a table
    does not validate.
    """
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    return _MCP_SERVERS.validate_python(data.get("mcp", {}))


ROUTINE_NAME = r"^[a-z0-9][a-z0-9-]{0,39}$"
"""A routine name: lowercase letters, digits and dashes. It becomes part of a session origin."""

RoutineMissed = Literal["skip", "run_once"]


class RoutineWatch(BaseModel):
    """``on = { watch, glob }``. Start when a file matching ``glob`` appears in ``watch`` (4.3)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    watch: str = Field(min_length=1)
    glob: str = Field(default="*", min_length=1)


class RoutineQuery(BaseModel):
    """``query = { source, saved }``: the saved query of a data source that a routine runs."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    source: str = Field(min_length=1)
    saved: str = Field(min_length=1)


RoutinePost = Literal["always", "rows"]
"""What a query routine posts: ``always`` the result every time, ``rows`` only when it has rows."""


class RoutineSettings(BaseModel):
    """One ``[[routine]]``: a trigger, and what to run when it fires (ADR-050).

    Exactly one of ``schedule`` (cron, or ``every 15m``, ``daily 08:30``,
    ``weekdays 08:30``, ``weekly mon 06:00``) and ``on`` sets the trigger. ``prompt``
    is the text or the ``/skill`` the session starts with, in ``folder`` with
    ``model`` and the on-demand MCP servers in ``mcp``. Instead of
    ``prompt``, ``workflow`` names a workflow to start, with ``inputs`` (a watch routine
    adds ``path``). Or ``query`` runs a saved query of a data source with no model and no
    session, and ``post`` says when the result goes to the Inbox. ``missed`` says what happens
    to a firing that came due while the daemon was down or the Mac asleep:
    ``skip`` drops it, ``run_once`` fires it once, late. ``notify_finished`` and
    ``notify_failed`` override the notification settings for this routine. ``files`` are paths of
    files on this Mac that a prompt routine starts with, read again at each run.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    _no_secrets = model_validator(mode="before")(_no_inline_secrets)

    name: str = Field(pattern=ROUTINE_NAME)
    schedule: str | None = Field(default=None, min_length=1)
    on: RoutineWatch | None = None
    prompt: str | None = Field(default=None, min_length=1)
    workflow: str | None = Field(default=None, min_length=1)
    query: RoutineQuery | None = None
    post: RoutinePost | None = None
    inputs: dict[str, str | int | float | bool] = Field(
        default_factory=dict[str, str | int | float | bool]
    )
    folder: str | None = Field(default=None, min_length=1)
    model: str | None = Field(default=None, min_length=1)
    mcp: list[str] = Field(default_factory=list[str])
    missed: RoutineMissed = "skip"
    enabled: bool = True
    notify_finished: bool | None = None
    notify_failed: bool | None = None
    files: list[str] = Field(default_factory=list[str], max_length=20)

    @field_validator("schedule")
    @classmethod
    def _schedule_parses(cls, value: str | None) -> str | None:
        if value is not None:
            try:
                parse_schedule(value)
            except ScheduleError as exc:
                raise ValueError(str(exc)) from exc
        return value

    @model_validator(mode="after")
    def _one_trigger(self) -> RoutineSettings:
        if (self.schedule is None) == (self.on is None):
            raise ValueError("a routine needs exactly one of schedule and on")
        kinds = [self.prompt, self.workflow, self.query]
        if sum(kind is not None for kind in kinds) != 1:
            raise ValueError("a routine needs exactly one of prompt, workflow and query")
        if self.workflow is None and self.inputs:
            raise ValueError("inputs belong to a routine that starts a workflow")
        if self.query is None and self.post is not None:
            raise ValueError("post belongs to a routine that runs a query")
        if self.files and self.prompt is None:
            raise ValueError("files belong to a routine that starts with a prompt")
        if self.workflow is not None:
            for name in ("folder", "model", "mcp"):
                if getattr(self, name):
                    raise ValueError(f"{name} is for a prompt routine: a workflow chooses its own")
        if self.query is not None:
            for name in ("folder", "model", "mcp"):
                if getattr(self, name):
                    raise ValueError(f"{name} is for a prompt routine: a query uses no model")
        return self

    @property
    def posts(self) -> RoutinePost:
        """When a query routine posts to the Inbox. ``always`` unless ``post`` says otherwise."""
        return self.post or "always"

    @property
    def text(self) -> str:
        """The prompt of a prompt routine. Empty for a workflow routine."""
        return self.prompt or ""


PROTECTED_SETTINGS = frozenset(
    {
        "mode",
        "providers",
        "model_provider",
        "model_name",
        "model_profile",
        "model_base_url",
        "trusted_projects",
        "shell",
        "web",
        "permissions",
        "coding",
        "relay",
        "serve",
    }
)
"""Top-level settings the browser's ``config.raw.set`` may not change (ADR-037).

Each one decides where a key goes, what a project may run, or where a sandbox's
walls are. ``skills.extra_dirs`` and ``skills.claude_dirs`` are protected too,
see ``PROTECTED_SKILL_SETTINGS``.
"""

PROTECTED_SKILL_SETTINGS = frozenset({"extra_dirs", "claude_dirs"})

PROTECTED_MEMORY_SETTINGS = frozenset({"auto_keep"})
"""``[memory]`` keys the browser may not change: they widen what golem trusts (ADR-061)."""

BROWSER_SETTINGS = frozenset(
    {
        "log_level",
        "default_model",
        "models",
        "session_titles",
        "rule",
        "mcp",
        "routine",
        "skills",
        "ollama",
        "omlx",
        "routing",
        "notifications",
        "chat",
        "model_menu",
        "context",
        "budget",
        "memory",
        "agents",
        "data",
        "files",
        "claude_code",
    }
)
"""Top-level settings the browser may edit. Every ``GolemSettings`` field is in one list."""


class _ProjectToml(TomlConfigSettingsSource):
    """A project's ``.golem/config.toml``, without its ``[[routine]]`` list.

    A list from a higher layer replaces the user's whole list, and this layer is read
    whether or not the folder is trusted. A project's routines reach the daemon only
    through ``golem.routine_files``, which checks trust (ADR-050).

    ``[routing] local_only`` is a flag there (``true``), not the user's list of folders. The
    flag is read by ``golem.models.project_privacy``, so it is dropped here. The whole
    ``[memory]`` table is dropped too: a project may only set ``private = true``, which
    ``golem.memory.project_privacy`` reads, and never ``auto_keep`` or the budget. So is
    ``[relay]``: a project never chooses where a phone connects.
    """

    def __call__(self) -> dict[str, Any]:
        data = dict(super().__call__())
        data.pop("routine", None)
        data.pop("memory", None)
        data.pop("relay", None)
        table = data.get("data")
        if isinstance(table, dict):
            # A project's sources are read by ``load_data_sources`` after the trust check.
            data["data"] = split_data_table(cast(dict[str, Any], table))[0]
        routing = data.get("routing")
        if isinstance(routing, dict) and "local_only" in routing:
            data["routing"] = {k: v for k, v in routing.items() if k != "local_only"}  # pyright: ignore[reportUnknownVariableType]
        return data


class GolemSettings(BaseSettings):
    """Runtime settings for the daemon.

    Construct this through :func:`load_settings`. Calling it directly applies
    environment variables and defaults, and skips the TOML files.
    """

    model_config = SettingsConfigDict(
        env_prefix="GOLEM_",
        extra="forbid",
        env_ignore_empty=True,
        hide_input_in_errors=True,
    )

    mode: Mode = "personal"
    """What kind of golem this is. ``GOLEM_MODE`` wins over the file; see ``golem.modes``."""
    log_level: Annotated[LogLevel, BeforeValidator(_normalize_log_level)] = "INFO"
    default_model: str | None = Field(default=None, min_length=1)
    providers: dict[str, ProviderSettings] = Field(default_factory=dict)

    @field_validator("providers")
    @classmethod
    def _known_providers(cls, value: dict[str, ProviderSettings]) -> dict[str, ProviderSettings]:
        for name in value:
            if name not in PROVIDER_NAMES:
                raise ValueError(unknown_provider_message(name))
        return value

    models: dict[str, ModelSettings] = Field(default_factory=dict)
    # The flat settings from before named profiles. They load as one profile named model_profile.
    model_profile: str | None = Field(default=None, min_length=1)
    model_provider: ModelProvider | None = None
    model_name: str | None = Field(default=None, min_length=1)
    model_base_url: Annotated[str | None, BeforeValidator(_blank_to_none)] = None
    session_titles: bool = True
    rule: list[PolicyRule] = Field(default_factory=list[PolicyRule])
    # Project folders whose .golem/policy.toml may allow tools. Ask and deny rules apply anywhere.
    trusted_projects: list[str] = Field(default_factory=list[str])
    shell: ShellSettings = Field(default_factory=ShellSettings)
    coding: CodingSettings = Field(default_factory=CodingSettings)
    permissions: PermissionSettings = Field(default_factory=PermissionSettings)
    web: WebSettings = Field(default_factory=WebSettings)
    mcp: McpServers = Field(default_factory=dict)
    skills: SkillSettings = Field(default_factory=SkillSettings)
    ollama: OllamaSettings = Field(default_factory=OllamaSettings)
    omlx: OmlxSettings = Field(default_factory=OmlxSettings)
    files: FileSettings = Field(default_factory=FileSettings)
    routing: RoutingSettings = Field(default_factory=RoutingSettings)
    context: ContextSettings = Field(default_factory=ContextSettings)
    budget: BudgetSettings = Field(default_factory=BudgetSettings)
    memory: MemorySettings = Field(default_factory=MemorySettings)
    relay: RelaySettings = Field(default_factory=RelaySettings)
    data: DataSettings = Field(default_factory=DataSettings)
    agents: AgentSettings = Field(default_factory=AgentSettings)
    notifications: NotificationSettings = Field(default_factory=NotificationSettings)
    claude_code: ClaudeCodeSettings = Field(default_factory=ClaudeCodeSettings)
    serve: ServeSettings = Field(default_factory=ServeSettings)
    chat: ChatSettings = Field(default_factory=ChatSettings)
    model_menu: ModelMenuSettings = Field(default_factory=ModelMenuSettings)
    routine: list[RoutineSettings] = Field(default_factory=list[RoutineSettings])

    @field_validator("routine")
    @classmethod
    def _unique_routines(cls, value: list[RoutineSettings]) -> list[RoutineSettings]:
        seen: set[str] = set()
        for routine in value:
            if routine.name in seen:
                raise ValueError(f"two routines are called {routine.name}")
            seen.add(routine.name)
        return value

    _no_secrets = model_validator(mode="before")(_no_inline_secrets)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        # Init, then env, then project toml, then user toml. No dotenv file and no secrets dir.
        del dotenv_settings, file_secret_settings
        sources: list[PydanticBaseSettingsSource] = [init_settings, env_settings]
        files = _config_files.get()
        if files is not None:
            for path in (files.project_config, files.user_config):
                if path.is_file():
                    source: PydanticBaseSettingsSource = (
                        _ProjectToml(settings_cls, toml_file=path)
                        if path == files.project_config and path != files.user_config
                        else TomlConfigSettingsSource(settings_cls, toml_file=path)
                    )
                    sources.append(source)
        return tuple(sources)


def load_settings(
    *,
    home: Path | None = None,
    project_dir: Path | None = None,
    log_level: LogLevel | None = None,
) -> GolemSettings:
    """Load settings for ``home`` and an optional project directory.

    ``project_dir`` defaults to the current working directory.
    ``log_level`` is the session override and wins over files and the environment.
    """
    paths = resolve_paths(home)
    project = (project_dir if project_dir is not None else Path.cwd()).expanduser().resolve()
    token = _config_files.set(
        _ConfigFiles(
            user_config=paths.config_file,
            project_config=project / ".golem" / "config.toml",
        )
    )
    try:
        if log_level is None:
            return GolemSettings()
        return GolemSettings(log_level=log_level)
    finally:
        _config_files.reset(token)
