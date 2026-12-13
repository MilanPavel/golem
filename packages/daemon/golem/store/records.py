"""Read the projected ``sessions`` and ``runs`` tables."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal, cast

from golem.config import PERMISSION_MODES, PermissionMode, RouteMode
from golem.permissions.engine import Allowance
from golem.store.database import Database

RunStatus = Literal["running", "waiting", "completed", "failed", "cancelled"]

_ACTIVITY = (
    "SELECT s.session_id, s.model_profile, s.title, s.created_at, s.updated_at, s.closed_at,"
    " s.cwd, s.allowed_tools, s.mcp_servers, s.skills, s.options, s.permission_mode, s.checks,"
    " s.route,"
    " s.plan_first, s.paid_ok,"
    " s.forked_from_session_id, s.origin, s.principal,"
    " s.parent_session_id, s.parent_call_id, s.helper_index, s.agent, s.trimmed_at,"
    " s.group_id,"
    " (SELECT c.source_id FROM claude_sources c WHERE c.session_id = s.session_id)"
    " AS claude_source_id,"
    " (SELECT c.transcript_path FROM claude_sources c WHERE c.session_id = s.session_id)"
    " AS claude_path,"
    " (SELECT c.mtime FROM claude_sources c WHERE c.session_id = s.session_id)"
    " AS claude_mtime,"
    " (SELECT c.last_via FROM claude_sources c WHERE c.session_id = s.session_id)"
    " AS claude_via,"
    " EXISTS (SELECT 1 FROM runs r"
    "  WHERE r.session_id = s.session_id"
    "  AND (r.status = 'running' OR (r.status = 'waiting' AND r.wait_reason = 'team')))"
    " AS running,"
    " EXISTS (SELECT 1 FROM runs r"
    "  WHERE r.session_id = s.session_id AND r.status = 'waiting'"
    "  AND r.wait_reason IS NOT 'team') AS waiting,"
    " (SELECT COALESCE(MAX(e.seq), 0) FROM events e"
    "  WHERE e.session_id = s.session_id) AS last_seq"
    " FROM sessions s"
)


@dataclass(frozen=True, slots=True)
class WaitingHelper:
    """An open helper whose run waits for you, and the run."""

    session_id: str
    agent: str
    title: str | None
    index: int
    run_id: str


@dataclass(frozen=True, slots=True)
class FinishedHelper:
    """A helper whose last run ended, with the time it ended and how it ended."""

    session_id: str
    status: RunStatus
    ended_at: str
    asked: bool
    """Its log holds an approval or the paid question."""


@dataclass(frozen=True, slots=True)
class SessionRecord:
    session_id: str
    model_profile: str
    title: str | None
    created_at: str
    updated_at: str
    closed_at: str | None
    cwd: str | None = None
    allowed_tools: tuple[Allowance, ...] = ()
    mcp_servers: tuple[str, ...] = ()
    skills: tuple[str, ...] = ()
    """The pinned skills, in the order they were pinned."""
    forked_from: str | None = None
    """The session this one was forked from."""
    options: dict[str, float | str] = field(default_factory=dict[str, float | str])
    """The session's Ollama option overrides, from ``model.options.changed``."""
    permission_mode: PermissionMode | None = None
    """The session's permission mode override, from ``session.mode.changed``."""
    checks: bool | None = None
    """Whether the session lets golem run checks, from ``session.checks.changed``. None: unasked."""
    route: RouteMode = "pinned"
    """The session's route mode, from ``session.created`` and ``session.updated``."""
    plan_first: bool = False
    """Whether the session is in plan first, from ``session.plan.changed``."""
    paid_ok: bool = False
    """The user agreed to paid models for this session, from ``session.updated``."""
    origin: str = "user"
    """Who started the session: ``user``, ``cli``, ``routine:<name>``. Never changes."""
    principal: str = ""
    """Whose session it is, as an app named them. Empty is "you". Never changes (ADR-064)."""
    parent_session_id: str | None = None
    """The lead of a helper session, None for any other."""
    parent_call_id: str | None = None
    """The ``delegate`` call that started a helper session."""
    helper_index: int | None = None
    """A helper's place in that call."""
    agent: str | None = None
    """The agent type of a helper session."""
    trimmed_at: str | None = None
    """When a helper's steps were removed (``session.trimmed``), None until then."""
    claude_source_id: str | None = None
    """For a mirrored Claude Code session: Claude Code's own session id. Read with the
    activity row only."""
    claude_path: str | None = None
    """For a mirrored Claude Code session: the transcript file."""
    claude_mtime: float | None = None
    """For a mirrored Claude Code session: when the transcript last changed, as the watcher saw
    it (seconds since the epoch)."""
    claude_via: str | None = None
    """For a mirrored Claude Code session: the last Continue choice, None before the first."""
    group_id: str | None = None
    """The group the person put the session in, None for none."""


@dataclass(frozen=True, slots=True)
class SessionActivity:
    """A session row, whether a run is open or waits for an approval, and its newest ``seq``."""

    session: SessionRecord
    running: bool
    last_seq: int
    waiting: bool = False


@dataclass(frozen=True, slots=True)
class RunRecord:
    run_id: str
    session_id: str
    status: RunStatus
    started_at: str
    ended_at: str | None
    error: str | None
    wait_reason: str | None = None
    """Why a ``waiting`` run waits, ``team`` for a lead parked for its helpers. None: for you."""


@dataclass(frozen=True, slots=True)
class CopyOwner:
    """A helper session that names a copy, and whether its lead is still open."""

    helper_id: str
    path: str
    lead_cwd: str | None
    lead_open: bool


class SessionRecords:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def last_input(self, session_id: str) -> int | None:
        """The input tokens of the newest chat model call of the session, None when unknown."""
        row = await self._database.fetch_one(
            "SELECT input FROM model_calls WHERE session_id = ? AND role = 'chat'"
            " AND input IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None else int(row["input"])

    async def get(self, session_id: str, principal: str | None = None) -> SessionRecord | None:
        """One session. With ``principal``, only when it is that person's: another's answers None
        as an unknown id does. None for ``principal`` is the owner's view of every session."""
        row = await self._database.fetch_one(
            "SELECT session_id, model_profile, title, created_at, updated_at, closed_at, cwd,"
            " allowed_tools, mcp_servers, skills, options, permission_mode, checks, route,"
            " plan_first, paid_ok,"
            " forked_from_session_id, origin, principal,"
            " parent_session_id, parent_call_id, helper_index, agent, trimmed_at"
            " FROM sessions WHERE session_id = ? AND (? IS NULL OR principal = ?)",
            (session_id, principal, principal),
        )
        return None if row is None else _session(row)

    async def set_copy(self, session_id: str, path: str, baseline_sha: str) -> None:
        """Keep the git copy a helper works in (15.10.1) and the commit it started from."""
        async with self._database.transaction() as tx:
            await tx.execute(
                "UPDATE sessions SET copy_path = ?, copy_baseline = ? WHERE session_id = ?",
                (path, baseline_sha, session_id),
            )

    async def clear_copy(self, session_id: str) -> None:
        """Forget the copy of a helper, once it is removed."""
        async with self._database.transaction() as tx:
            await tx.execute(
                "UPDATE sessions SET copy_path = NULL, copy_baseline = NULL WHERE session_id = ?",
                (session_id,),
            )

    async def copy_of(self, session_id: str) -> tuple[str, str] | None:
        """``(path, baseline sha)`` of the copy of a helper session, None when it has none."""
        row = await self._database.fetch_one(
            "SELECT copy_path, copy_baseline FROM sessions"
            " WHERE session_id = ? AND copy_path IS NOT NULL",
            (session_id,),
        )
        return None if row is None else (str(row["copy_path"]), str(row["copy_baseline"] or ""))

    async def copies_of_helpers(self, lead_id: str) -> list[tuple[str, str]]:
        """``(helper id, copy path)`` of every helper of ``lead_id`` that still has a copy."""
        rows = await self._database.fetch_all(
            "SELECT session_id, copy_path FROM sessions"
            " WHERE parent_session_id = ? AND copy_path IS NOT NULL ORDER BY session_id",
            (lead_id,),
        )
        return [(str(row["session_id"]), str(row["copy_path"])) for row in rows]

    async def all_copies(self) -> list[CopyOwner]:
        """Every session record that names a copy, with the state of its lead."""
        rows = await self._database.fetch_all(
            "SELECT s.session_id, s.copy_path, s.parent_session_id AS lead_id,"
            " p.cwd AS lead_cwd, p.session_id AS lead_found, p.closed_at AS lead_closed_at"
            " FROM sessions s LEFT JOIN sessions p ON p.session_id = s.parent_session_id"
            " WHERE s.copy_path IS NOT NULL ORDER BY s.session_id"
        )
        return [
            CopyOwner(
                helper_id=str(row["session_id"]),
                path=str(row["copy_path"]),
                lead_cwd=None if row["lead_cwd"] is None else str(row["lead_cwd"]),
                lead_open=row["lead_found"] is not None and row["lead_closed_at"] is None,
            )
            for row in rows
        ]

    async def helper(
        self, parent_session_id: str, call_id: str, index: int
    ) -> SessionRecord | None:
        """The helper session made for ``call_id`` of ``parent_session_id`` at ``index``, if any."""
        row = await self._database.fetch_one(
            "SELECT session_id, model_profile, title, created_at, updated_at, closed_at, cwd,"
            " allowed_tools, mcp_servers, skills, options, permission_mode, checks, route,"
            " plan_first, paid_ok,"
            " forked_from_session_id, origin, principal,"
            " parent_session_id, parent_call_id, helper_index, agent, trimmed_at"
            " FROM sessions WHERE parent_session_id = ? AND parent_call_id = ?"
            " AND helper_index = ?",
            (parent_session_id, call_id, index),
        )
        return None if row is None else _session(row)

    async def helpers_of(self, parent_session_id: str, call_id: str) -> list[SessionRecord]:
        """Every helper session made for ``call_id`` of ``parent_session_id``, closed ones too.

        In the order of the call.
        """
        rows = await self._database.fetch_all(
            "SELECT session_id, model_profile, title, created_at, updated_at, closed_at, cwd,"
            " allowed_tools, mcp_servers, skills, options, permission_mode, checks, route,"
            " plan_first, paid_ok,"
            " forked_from_session_id, origin, principal,"
            " parent_session_id, parent_call_id, helper_index, agent, trimmed_at"
            " FROM sessions WHERE parent_session_id = ? AND parent_call_id = ?"
            " ORDER BY helper_index",
            (parent_session_id, call_id),
        )
        return [_session(row) for row in rows]

    async def open_helpers(self, parent_session_id: str) -> list[str]:
        """The ids of the helper sessions of ``parent_session_id`` that are not closed."""
        rows = await self._database.fetch_all(
            "SELECT session_id FROM sessions WHERE parent_session_id = ? AND closed_at IS NULL"
            " ORDER BY created_at, session_id",
            (parent_session_id,),
        )
        return [str(row["session_id"]) for row in rows]

    async def helper_counts(self, parent_session_id: str) -> tuple[int, int]:
        """How many open helpers of ``parent_session_id`` run, and how many wait for an answer,
        as ``(running, waiting)``. A helper is in one of the two while its run is open."""
        row = await self._database.fetch_one(
            "SELECT"
            " COUNT(DISTINCT CASE WHEN r.status = 'running' THEN s.session_id END),"
            " COUNT(DISTINCT CASE WHEN r.status = 'waiting' THEN s.session_id END)"
            " FROM sessions s JOIN runs r ON r.session_id = s.session_id"
            " WHERE s.parent_session_id = ? AND s.closed_at IS NULL",
            (parent_session_id,),
        )
        return (0, 0) if row is None else (int(row[0]), int(row[1]))

    async def waiting_helpers(self, parent_session_id: str) -> list[WaitingHelper]:
        """The open helpers of ``parent_session_id`` whose newest run waits for you, oldest
        first. One query."""
        rows = await self._database.fetch_all(
            "SELECT s.session_id, s.agent, s.title, s.helper_index, r.run_id"
            " FROM sessions s JOIN runs r ON r.session_id = s.session_id"
            " WHERE s.parent_session_id = ? AND s.closed_at IS NULL"
            " AND r.status = 'waiting' AND r.wait_reason IS NOT 'team'"
            " ORDER BY r.started_at DESC, r.run_id DESC",
            (parent_session_id,),
        )
        seen: set[str] = set()
        found: list[WaitingHelper] = []
        for row in rows:
            session_id = str(row["session_id"])
            if session_id in seen:
                continue
            seen.add(session_id)
            title = None if row["title"] is None else str(row["title"])
            found.append(
                WaitingHelper(
                    session_id=session_id,
                    agent=str(row["agent"]) if row["agent"] is not None else "",
                    title=title,
                    index=int(row["helper_index"] or 0),
                    run_id=str(row["run_id"]),
                )
            )
        found.reverse()
        return found

    async def finished_helpers(self) -> list[FinishedHelper]:
        """The helper sessions not yet trimmed whose newest run has ended, oldest end first.

        A helper with a run open is left out, and so is one whose lead has a run open: a lead
        that goes on may read its helpers' logs again.
        ``asked`` says whether its log holds an approval or the paid question.
        """
        rows = await self._database.fetch_all(
            "SELECT s.session_id, r.status, r.ended_at,"
            " EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.session_id"
            "  AND e.type IN ('approval.needed', 'route.consent.needed')) AS asked"
            " FROM sessions s JOIN runs r ON r.run_id ="
            "  (SELECT run_id FROM runs WHERE session_id = s.session_id"
            "   ORDER BY started_at DESC, rowid DESC LIMIT 1)"
            " WHERE s.parent_session_id IS NOT NULL AND s.trimmed_at IS NULL"
            " AND r.ended_at IS NOT NULL AND r.status IN ('completed', 'failed', 'cancelled')"
            " AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.session_id = s.session_id"
            "  AND o.status IN ('running', 'waiting'))"
            " AND NOT EXISTS (SELECT 1 FROM runs l WHERE l.session_id = s.parent_session_id"
            "  AND l.status IN ('running', 'waiting'))"
            " ORDER BY r.ended_at, s.session_id",
            (),
        )
        return [
            FinishedHelper(
                session_id=str(row["session_id"]),
                status=cast(RunStatus, row["status"]),
                ended_at=str(row["ended_at"]),
                asked=bool(row["asked"]),
            )
            for row in rows
        ]

    async def activity(
        self, session_id: str, principal: str | None = None
    ) -> SessionActivity | None:
        """One session's row, whether a run is open, and its newest ``seq``. ``principal`` as in
        :meth:`get`."""
        row = await self._database.fetch_one(
            f"{_ACTIVITY} WHERE s.session_id = ? AND (? IS NULL OR s.principal = ?)",
            (session_id, principal, principal),
        )
        return None if row is None else _activity(row)

    async def recent(
        self,
        limit: int,
        cwd: str | None = None,
        principal: str | None = None,
        *,
        hide_claude: bool = False,
        claude_root: str | None = None,
    ) -> list[SessionActivity]:
        """Open sessions with the newest activity first. Closed ones stay in the log.

        With ``cwd``, only the sessions in that folder. The headless session of a workflow run
        (origin ``workflow:*``) is never listed; it opens by its id. With ``principal``, only that
        person's sessions; None lists every one. With ``hide_claude``, the mirrored Claude Code
        sessions are left out (``[claude_code] show_sessions = false``). With ``claude_root``, only
        the Claude Code sessions whose transcript is under that folder are listed; the others
        stay stored and come back when their folder is chosen again.
        """
        root = None if claude_root is None else claude_root.rstrip("/") + "/"
        rows = await self._database.fetch_all(
            f"{_ACTIVITY} WHERE s.closed_at IS NULL AND s.parent_session_id IS NULL"
            " AND COALESCE(s.origin, 'user') NOT LIKE 'workflow:%'"
            " AND (? IS NULL OR s.cwd = ?) AND (? IS NULL OR s.principal = ?)"
            " AND (? = 0 OR COALESCE(s.origin, 'user') != 'claude-code')"
            " AND (? IS NULL OR COALESCE(s.origin, 'user') != 'claude-code'"
            "  OR substr((SELECT c.transcript_path FROM claude_sources c"
            "   WHERE c.session_id = s.session_id), 1, length(?)) = ?)"
            " ORDER BY s.updated_at DESC, s.session_id DESC LIMIT ?",
            (cwd, cwd, principal, principal, int(hide_claude), root, root, root, limit),
        )
        return [_activity(row) for row in rows]

    async def updated_since(self, cutoff: datetime) -> list[str]:
        """Ids of the sessions, closed ones too, with an event at or after ``cutoff``."""
        rows = await self._database.fetch_all(
            "SELECT session_id, updated_at FROM sessions ORDER BY updated_at, session_id", ()
        )
        found: list[str] = []
        for row in rows:
            try:
                when = datetime.fromisoformat(str(row["updated_at"]))
            except ValueError:
                continue
            if when.tzinfo is None:
                when = when.replace(tzinfo=cutoff.tzinfo)
            if when >= cutoff:
                found.append(str(row["session_id"]))
        return found

    async def waiting_run_id(self, session_id: str) -> str | None:
        """The newest run of ``session_id`` that waits for an answer, if any."""
        row = await self._database.fetch_one(
            "SELECT run_id FROM runs WHERE session_id = ? AND status = 'waiting'"
            " ORDER BY started_at DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None else str(row[0])

    async def running_run_id(self, session_id: str) -> str | None:
        """The newest run of ``session_id`` whose status is ``running``, if any."""
        row = await self._database.fetch_one(
            "SELECT run_id FROM runs WHERE session_id = ? AND status = 'running'"
            " ORDER BY started_at DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None else str(row[0])


class RunRecords:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def get(self, run_id: str) -> RunRecord | None:
        row = await self._database.fetch_one(
            "SELECT run_id, session_id, status, started_at, ended_at, error, wait_reason"
            " FROM runs WHERE run_id = ?",
            (run_id,),
        )
        return None if row is None else _run(row)

    async def waiting(self, session_id: str) -> RunRecord | None:
        """The run of ``session_id`` that waits for an approval, if any."""
        row = await self._database.fetch_one(
            "SELECT run_id, session_id, status, started_at, ended_at, error, wait_reason"
            " FROM runs WHERE session_id = ? AND status = 'waiting'"
            " ORDER BY started_at DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None else _run(row)

    async def latest(self, session_id: str) -> RunRecord | None:
        """The newest run of ``session_id``, if it has one."""
        row = await self._database.fetch_one(
            "SELECT run_id, session_id, status, started_at, ended_at, error, wait_reason"
            " FROM runs WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None else _run(row)

    async def parked(self) -> list[RunRecord]:
        """Runs of leads that wait for their helpers, oldest first."""
        rows = await self._database.fetch_all(
            "SELECT run_id, session_id, status, started_at, ended_at, error, wait_reason"
            " FROM runs WHERE status = 'waiting' AND wait_reason = 'team' ORDER BY started_at",
        )
        return [_run(row) for row in rows]

    async def running(self) -> list[RunRecord]:
        """Runs a stopped daemon left open, oldest first."""
        rows = await self._database.fetch_all(
            "SELECT run_id, session_id, status, started_at, ended_at, error, wait_reason"
            " FROM runs WHERE status = 'running' ORDER BY started_at",
        )
        return [_run(row) for row in rows]


def decode_allowances(raw: object) -> list[Allowance]:
    """``sessions.allowed_tools``: ``[tool, subject]`` pairs.

    A bare name, as older rows hold, is a tool with no subject.
    """
    if not isinstance(raw, str):
        return []
    parsed = json.loads(raw)
    if not isinstance(parsed, list):
        return []
    found: list[Allowance] = []
    for item in cast(list[object], parsed):
        if isinstance(item, str):
            found.append((item, None))
        elif isinstance(item, list) and len(cast(list[object], item)) == 2:
            tool, subject = cast(list[object], item)
            if isinstance(tool, str) and (subject is None or isinstance(subject, str)):
                found.append((tool, subject))
    return found


def decode_names(raw: object) -> tuple[str, ...]:
    """``sessions.mcp_servers`` and ``sessions.skills``: a JSON list of names."""
    if not isinstance(raw, str):
        return ()
    parsed = json.loads(raw)
    if not isinstance(parsed, list):
        return ()
    return tuple(item for item in cast(list[object], parsed) if isinstance(item, str))


def decode_options(raw: object) -> dict[str, float | str]:
    """``sessions.options``: a JSON object of option values."""
    if not isinstance(raw, str):
        return {}
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        return {}
    return {
        key: value
        for key, value in cast(dict[str, object], parsed).items()
        if isinstance(value, (int, float, str)) and not isinstance(value, bool)
    }


def decode_mode(raw: object) -> PermissionMode | None:
    """``sessions.permission_mode``: a mode name, or null for no override."""
    return next((mode for mode in PERMISSION_MODES if mode == raw), None)


def decode_route(raw: object) -> RouteMode:
    """``sessions.route``: a route mode name, ``pinned`` for anything else."""
    if raw == "local":
        return "local"
    return "auto" if raw == "auto" else "pinned"


def encode_allowances(allowed: list[Allowance]) -> str:
    return json.dumps([[tool, subject] for tool, subject in allowed])


def _session(row: sqlite3.Row) -> SessionRecord:
    columns = set(row.keys())  # only the activity query reads the Claude Code columns
    return SessionRecord(
        session_id=row["session_id"],
        model_profile=row["model_profile"],
        title=row["title"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        closed_at=row["closed_at"],
        cwd=row["cwd"],
        allowed_tools=tuple(decode_allowances(row["allowed_tools"])),
        mcp_servers=decode_names(row["mcp_servers"]),
        skills=decode_names(row["skills"]),
        forked_from=row["forked_from_session_id"],
        options=decode_options(row["options"]),
        permission_mode=decode_mode(row["permission_mode"]),
        checks=None if row["checks"] is None else bool(row["checks"]),
        route=decode_route(row["route"]),
        plan_first=bool(row["plan_first"]),
        paid_ok=bool(row["paid_ok"]),
        origin=row["origin"] or "user",
        principal=row["principal"],
        parent_session_id=row["parent_session_id"],
        parent_call_id=row["parent_call_id"],
        helper_index=row["helper_index"],
        agent=row["agent"],
        trimmed_at=row["trimmed_at"],
        claude_source_id=row["claude_source_id"] if "claude_source_id" in columns else None,
        claude_path=row["claude_path"] if "claude_path" in columns else None,
        claude_mtime=row["claude_mtime"] if "claude_mtime" in columns else None,
        claude_via=row["claude_via"] if "claude_via" in columns else None,
        group_id=row["group_id"] if "group_id" in columns else None,
    )


def _activity(row: sqlite3.Row) -> SessionActivity:
    return SessionActivity(
        session=_session(row),
        running=bool(row["running"]),
        last_seq=int(row["last_seq"]),
        waiting=bool(row["waiting"]),
    )


def _run(row: sqlite3.Row) -> RunRecord:
    return RunRecord(
        run_id=row["run_id"],
        session_id=row["session_id"],
        status=cast(RunStatus, row["status"]),
        started_at=row["started_at"],
        ended_at=row["ended_at"],
        error=row["error"],
        wait_reason=row["wait_reason"],
    )


__all__ = [
    "RunRecord",
    "RunRecords",
    "RunStatus",
    "SessionActivity",
    "SessionRecord",
    "SessionRecords",
    "WaitingHelper",
]
