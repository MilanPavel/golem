"""Mirror Claude Code's transcripts into golem's Sessions, read-only (ADR-065, step 24.4).

A polling watcher, in the style of :class:`golem.routine_watcher.FileWatcher`: every 2 seconds
while a client is attached, every 30 otherwise, it lists ``<config dir>/projects/*/*.jsonl``
(sub-agent files ``agent-*.jsonl`` are left out, their lines are inside the parent's).

* A new file becomes a session with ``origin = "claude-code"``. On the first start only files
  changed in the last 30 days are imported.
* A file that grew has its new lines read, and their events go through the normal event log
  (:meth:`golem.sessions.log.SessionLog.emit`), so attached clients see them live and the
  projections run. An event keeps the time of its transcript line.
* golem never writes to a transcript. Files are opened ``rb``.

``claude_sources`` keeps the byte offset read so far. The reader's :class:`ReadState` (the open
tool calls) lives in memory only, so after a restart the file is read again from byte 0 with a
fresh state, the events before the stored offset are dropped, and emitting goes on from the
offset. A crash between emitting a batch and storing its offset repeats at most that batch.

A bad file is logged and skipped, never fatal. A big file does not hold the others back: a pass
emits at most ``IMPORT_SECONDS`` of its events, stores the offset reached (with no size and time,
so the next pass reads on), and goes to the next file.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path

from golem.claude_code.transcript import (
    ClaudeMeta,
    PriceFor,
    ReadState,
    TranscriptEvent,
    read_lines,
)
from golem.config import ClaudeCodeSettings
from golem.sessions.ids import new_id
from golem.sessions.log import SessionLog
from golem.sessions.summaries import CLAUDE_ORIGIN, WORKING_SECONDS
from golem.store.claude_sources import ClaudeSource, ClaudeSources
from golem.store.records import SessionRecords
from golem_protocol.events import SessionCreatedData, SessionUpdatedData

__all__ = ["ClaudeMirror", "config_dir"]

log = logging.getLogger("golem.claude")

FAST = 2.0
"""Seconds between two passes while a client is attached."""

SLOW = 30.0
"""Seconds between two passes while none is."""

IMPORT_DAYS = 30
"""On the first start, only transcripts changed within this many days are imported."""

KEEP_STATE = 600.0
"""A file idle this long drops its in-memory read state. A later growth rebuilds it."""

IMPORT_SECONDS = 20.0
"""A pass emits events of one file for this long, then stores how far it got and goes on to the
next file. The rest of the file is read in the next pass."""

HANG_SECONDS = 300.0
"""A file whose read or import is still going after this long is given up for this pass."""

CHUNK_EVENTS = 500
"""Events emitted between two stores of the offset, so an interrupted import resumes."""

SLOW_IMPORT = 5.0
"""A file that took longer than this many seconds to read is logged."""

DEFAULT_PROFILE = "claude-code"
"""The ``model_profile`` of a session whose transcript names no model."""


def config_dir(settings: ClaudeCodeSettings, env: Mapping[str, str], home: Path) -> Path:
    """Claude Code's folder: ``config_dir``, else ``CLAUDE_CONFIG_DIR``, else ``~/.claude``."""
    chosen = settings.config_dir or env.get("CLAUDE_CONFIG_DIR") or ""
    return Path(chosen).expanduser() if chosen.strip() else home / ".claude"


def _iso(ts: str | None) -> str | None:
    """``ts`` as the ISO time the log stores (UTC, with an offset), None when unreadable."""
    if ts is None:
        return None
    try:
        return datetime.fromisoformat(ts).astimezone(UTC).isoformat()
    except ValueError:
        return None


def _is_prompt(event: TranscriptEvent) -> bool:
    return event.kind == "message.completed" and getattr(event.data, "role", None) == "user"


def _split(data: bytes) -> list[bytes]:
    return data.splitlines(keepends=True)


class ClaudeMirror:
    """Owns the watcher task and the pass that reads transcripts."""

    def __init__(
        self,
        sources: ClaudeSources,
        sessions: SessionLog,
        records: SessionRecords,
        settings: Callable[[], ClaudeCodeSettings],
        *,
        attached: Callable[[], bool] = lambda: False,
        env: Mapping[str, str] | None = None,
        home: Path | None = None,
        clock: Callable[[], float] = time.time,
        price_for: PriceFor | None = None,
    ) -> None:
        self._sources = sources
        self._log = sessions
        self._records = records
        self._settings = settings
        self._attached = attached
        self._env = os.environ if env is None else env
        self._home = Path.home() if home is None else home
        self._clock = clock
        self._price_for = price_for
        self._task: asyncio.Task[None] | None = None
        self._wake = asyncio.Event()
        self._states: dict[str, tuple[ReadState, float]] = {}
        """The read state of each followed file and when it last grew, on ``clock``."""
        self._turns: dict[str, str] = {}
        """The id the events of each session's open turn carry, since the last prompt. golem
        opens no run for a mirrored session: the id only groups a prompt with its answer."""
        self._working: dict[str, str] = {}
        """Session ids shown as working, by file: told again once they turn idle."""
        self._busy = asyncio.Lock()
        """One reader at a time: a hook may ask for a file while a pass reads it."""
        self.on_progress: Callable[[str, list[TranscriptEvent]], Awaitable[None]] | None = None
        """Told the session id and the events a pass just read: how an open question learns that
        the terminal answered it (step 24.7)."""

    @property
    def sources(self) -> ClaudeSources:
        return self._sources

    @property
    def records(self) -> SessionRecords:
        return self._records

    @property
    def log(self) -> SessionLog:
        return self._log

    # -- lifecycle

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._loop(), name="golem-claude-mirror")

    async def aclose(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def apply(self) -> None:
        """The settings changed: run the watcher while ``show_sessions`` is true, else stop it."""
        if self._settings().show_sessions:
            self.start()
            self._wake.set()
        elif self._task is not None:
            task, self._task = self._task, None
            task.cancel()

    @property
    def running(self) -> bool:
        return self._task is not None

    async def _loop(self) -> None:
        while True:
            # Cleared before the pass, not after: an apply() that lands while the pass runs
            # (the folder changed after it listed the old one) must start the next pass at once,
            # not wait out SLOW with nobody attached.
            self._wake.clear()
            try:
                if self._settings().show_sessions:
                    await self.scan()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("the Claude Code watcher failed; it goes on")
            wait = FAST if self._attached() else SLOW
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), wait)

    # -- one pass

    def files(self) -> list[Path]:
        """The transcripts under the config dir, sub-agent files left out."""
        root = config_dir(self._settings(), self._env, self._home) / "projects"
        try:
            found = sorted(root.glob("*/*.jsonl"))
        except OSError as exc:
            log.warning("cannot list %s: %s", root, exc)
            return []
        return [path for path in found if not path.name.startswith("agent-")]

    async def scan(self) -> None:
        """One pass over every transcript."""
        known = await self._sources.all()
        now = self._clock()
        for path in self.files():
            key = str(path)
            row = known.get(key)
            if row is not None and row.ignored:
                continue
            try:
                stat = await asyncio.to_thread(path.stat)
            except OSError:
                continue
            if row is None and stat.st_mtime < now - IMPORT_DAYS * 86400:
                continue
            if row is not None and row.size == stat.st_size and row.mtime == stat.st_mtime:
                await self._cool(key, row, now)
                continue
            try:
                await asyncio.wait_for(self._read(path, stat, now), HANG_SECONDS)
            except asyncio.CancelledError:
                raise
            except TimeoutError:
                log.error(
                    "the Claude Code transcript %s (%d bytes) took over %.0f seconds; "
                    "skipped for now, tried again next pass",
                    path,
                    stat.st_size,
                    HANG_SECONDS,
                )
            except Exception:
                log.exception("could not read the Claude Code transcript %s; skipped", path)
        for key in [k for k, (_, at) in self._states.items() if now - at > KEEP_STATE]:
            del self._states[key]

    async def _read(self, path: Path, stat: os.stat_result, now: float) -> None:
        async with self._busy:
            # A hook may have read the file since the pass listed its rows.
            row = await self._sources.get(str(path))
            began = time.monotonic()
            await self._follow(path, row, stat.st_size, stat.st_mtime, now)
        took = time.monotonic() - began
        if took > SLOW_IMPORT:
            log.info("read %s (%d bytes) in %.1f seconds", path, stat.st_size, took)

    @property
    def folder(self) -> Path:
        """Claude Code's folder now (see :func:`config_dir`)."""
        return config_dir(self._settings(), self._env, self._home)

    def inside(self, path: Path) -> bool:
        """Whether ``path`` is a transcript under the config dir's ``projects`` folder."""
        root = config_dir(self._settings(), self._env, self._home) / "projects"
        try:
            return path.suffix == ".jsonl" and path.resolve().is_relative_to(root.resolve())
        except OSError:
            return False

    async def ingest(self, path: Path) -> str | None:
        """Read one transcript now, for a hook that names it. Returns its session id, None when
        the file is not one to mirror or there is nothing in it yet."""
        if path.name.startswith("agent-") or not self.inside(path):
            return None
        key = str(path)
        try:
            stat = await asyncio.to_thread(path.stat)
        except OSError:
            return None
        async with self._busy:
            row = await self._sources.get(key)
            if row is not None and row.ignored:
                return None
            await self._follow(path, row, stat.st_size, stat.st_mtime, self._clock())
            row = await self._sources.get(key)
        return None if row is None else row.session_id

    async def _cool(self, key: str, row: ClaudeSource, now: float) -> None:
        """A file that did not change and is no longer working: send its summary again."""
        sid = self._working.get(key)
        if sid is not None and row.mtime is not None and now - row.mtime >= WORKING_SECONDS:
            del self._working[key]
            await self._log.touch(sid)

    async def _follow(
        self, path: Path, row: ClaudeSource | None, size: int, mtime: float, now: float
    ) -> None:
        key = str(path)
        offset = 0 if row is None else row.offset
        if row is not None and size < offset:
            log.warning("%s shrank; it is not read again", path)
            await self._sources.put(
                ClaudeSource(key, row.source_id, row.session_id, offset, mtime, size, False)
            )
            return
        cached = self._states.get(key)
        if cached is None:
            read = await asyncio.to_thread(self._read_all, path, offset)
            if read is None:
                return
            state, events, end = read
        else:
            state = cached[0]
            chunk = await asyncio.to_thread(self._read_from, path, offset)
            if chunk is None:
                return
            events, end, _ = read_lines(
                _split(chunk), offset, state=state, price_for=self._price_for
            )
        meta = state.meta
        session_id = None if row is None else row.session_id
        source_id = meta.session_id or (None if row is None else row.source_id) or path.stem
        if session_id is None and (events or meta.session_id is not None):
            session_id = new_id("s")
            # The row first, so the summary of the new session already carries its file, and
            # a crash after it is repaired below. It has no size and time, which no file
            # matches, so an import that does not end is read on in the next pass.
            await self._sources.put(
                ClaudeSource(key, source_id, session_id, offset, None, None, False)
            )
        if session_id is not None and await self._records.get(session_id) is None:
            await self._create(session_id, path, meta, events[0].ts if events else None)
        if session_id is not None:
            turn = self._turns.get(session_id)
            if turn is None and events:
                turn = await self._sources.last_turn(session_id)
            deadline = time.monotonic() + IMPORT_SECONDS
            emitted = 0
            for count, event in enumerate(events, start=1):
                if _is_prompt(event) or turn is None:
                    turn = new_id("r")
                await self._log.emit(session_id, turn, event.kind, event.data, ts=_iso(event.ts))
                emitted = count
                if count % 200 == 0:
                    await asyncio.sleep(0)
                last = count == len(events) or events[count].end != event.end
                if last and count % CHUNK_EVENTS == 0 and count < len(events):
                    # A line's events are never split: the offset is the byte after a whole line.
                    await self._sources.put(
                        ClaudeSource(key, source_id, session_id, event.end, None, None, False)
                    )
                    if time.monotonic() > deadline:
                        break
            if turn is not None:
                self._turns[session_id] = turn
            await self._label(session_id, meta)
            if emitted and self.on_progress is not None:
                await self.on_progress(session_id, events[:emitted])
            if emitted < len(events):
                log.info(
                    "%s: %d of %d events imported; the rest is read in the next pass",
                    path,
                    emitted,
                    len(events),
                )
                return
        await self._sources.put(ClaudeSource(key, source_id, session_id, end, mtime, size, False))
        self._states[key] = (state, now)
        if session_id is not None:
            if now - mtime < WORKING_SECONDS:
                self._working[key] = session_id
            if not events:
                await self._log.touch(session_id)

    def _read_all(
        self, path: Path, offset: int
    ) -> tuple[ReadState, list[TranscriptEvent], int] | None:
        """Read the file from byte 0 with a fresh state. The events of the first ``offset``
        bytes are read to rebuild the open tool calls and the meta, and dropped."""
        try:
            with path.open("rb") as handle:
                data = handle.read()
        except OSError as exc:
            log.warning("cannot read %s: %s", path, exc)
            return None
        state = ReadState()
        if offset > len(data):
            offset = 0
        if offset > 0:
            _, offset, _ = read_lines(
                _split(data[:offset]), 0, state=state, price_for=self._price_for
            )
        events, end, _ = read_lines(
            _split(data[offset:]), offset, state=state, price_for=self._price_for
        )
        return state, events, end

    def _read_from(self, path: Path, offset: int) -> bytes | None:
        try:
            with path.open("rb") as handle:
                handle.seek(offset)
                return handle.read()
        except OSError as exc:
            log.warning("cannot read %s: %s", path, exc)
            return None

    # -- sessions

    async def _create(
        self, session_id: str, path: Path, meta: ClaudeMeta, first: str | None
    ) -> None:
        model = meta.model
        when = _iso(meta.first_ts) or _iso(first)
        if when is None:
            when = datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat()
        await self._log.emit(
            session_id,
            None,
            "session.created",
            SessionCreatedData(
                model_profile=model or DEFAULT_PROFILE,
                model_provider="anthropic" if model else None,
                model_name=model,
                cwd=meta.cwd,
                origin=CLAUDE_ORIGIN,
                route="pinned",
            ),
            ts=when,
        )

    async def _label(self, session_id: str, meta: ClaudeMeta) -> None:
        """Set the title and the folder when the transcript says something the session lacks."""
        record = await self._records.get(session_id)
        if record is None:
            return
        title = meta.title if meta.title and meta.title != record.title else None
        cwd = meta.cwd if meta.cwd and record.cwd is None else None
        if title is None and cwd is None:
            return
        await self._log.emit(
            session_id,
            None,
            "session.updated",
            SessionUpdatedData(title=title, cwd=cwd),
            ts=_iso(meta.last_ts),
        )

    async def delete(self, session_id: str) -> None:
        """Remember not to import this session's file again (its mirror is being deleted)."""
        await self._sources.ignore_session(session_id)
        self._working = {k: v for k, v in self._working.items() if v != session_id}
        self._turns.pop(session_id, None)
