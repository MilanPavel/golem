"""Read and write ``claude_sources``: which Claude Code transcripts golem mirrors, and how far."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass

from golem.store.database import Database

__all__ = ["ClaudeSource", "ClaudeSources"]


@dataclass(frozen=True, slots=True)
class ClaudeSource:
    """One transcript file. ``offset`` is the byte after the last line golem has read."""

    transcript_path: str
    source_id: str | None
    session_id: str | None
    offset: int
    mtime: float | None
    size: int | None
    ignored: bool


def _source(row: sqlite3.Row) -> ClaudeSource:
    return ClaudeSource(
        transcript_path=row["transcript_path"],
        source_id=row["source_id"],
        session_id=row["session_id"],
        offset=int(row["offset"]),
        mtime=row["mtime"],
        size=row["size"],
        ignored=bool(row["ignored"]),
    )


_COLUMNS = "transcript_path, source_id, session_id, offset, mtime, size, ignored"


class ClaudeSources:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def all(self) -> dict[str, ClaudeSource]:
        rows = await self._database.fetch_all(f"SELECT {_COLUMNS} FROM claude_sources")
        return {source.transcript_path: source for source in map(_source, rows)}

    async def get(self, transcript_path: str) -> ClaudeSource | None:
        row = await self._database.fetch_one(
            f"SELECT {_COLUMNS} FROM claude_sources WHERE transcript_path = ?",
            (transcript_path,),
        )
        return None if row is None else _source(row)

    async def put(self, source: ClaudeSource) -> None:
        """Insert the row, or replace it. A row already ignored stays ignored."""
        async with self._database.transaction() as tx:
            await tx.execute(
                "INSERT INTO claude_sources"
                " (transcript_path, source_id, session_id, offset, mtime, size, ignored)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT (transcript_path) DO UPDATE SET source_id = excluded.source_id,"
                " session_id = excluded.session_id, offset = excluded.offset,"
                " mtime = excluded.mtime, size = excluded.size,"
                " ignored = MAX(ignored, excluded.ignored)",
                (
                    source.transcript_path,
                    source.source_id,
                    source.session_id,
                    source.offset,
                    source.mtime,
                    source.size,
                    int(source.ignored),
                ),
            )

    async def ignore_session(self, session_id: str) -> bool:
        """Remember not to import the file of ``session_id`` again. False when it has none."""
        async with self._database.transaction() as tx:
            changed = await tx.execute(
                "UPDATE claude_sources SET ignored = 1 WHERE session_id = ?", (session_id,)
            )
        return changed > 0

    async def by_session(self, session_id: str) -> ClaudeSource | None:
        row = await self._database.fetch_one(
            f"SELECT {_COLUMNS} FROM claude_sources WHERE session_id = ?", (session_id,)
        )
        return None if row is None else _source(row)

    async def by_source_id(self, source_id: str) -> ClaudeSource | None:
        """The transcript of Claude Code's own session id that has a golem session, if any."""
        row = await self._database.fetch_one(
            f"SELECT {_COLUMNS} FROM claude_sources WHERE source_id = ?"
            " AND session_id IS NOT NULL AND ignored = 0 ORDER BY mtime DESC LIMIT 1",
            (source_id,),
        )
        return None if row is None else _source(row)

    async def open_questions(self) -> list[tuple[str, str]]:
        """``(session_id, run_id)`` of every mirrored session whose run waits for an answer."""
        rows = await self._database.fetch_all(
            "SELECT r.session_id, r.run_id FROM runs r JOIN sessions s"
            " ON s.session_id = r.session_id"
            " WHERE r.status = 'waiting' AND s.origin = 'claude-code'",
        )
        return [(str(row["session_id"]), str(row["run_id"])) for row in rows]

    async def last_turn(self, session_id: str) -> str | None:
        """The id the events of the newest prompt of the session carry, None before a prompt.

        After a restart the mirror goes on with it, so a turn is not split in two."""
        row = await self._database.fetch_one(
            "SELECT run_id FROM events WHERE session_id = ? AND type = 'message.completed'"
            " AND json_extract(data, '$.role') = 'user' ORDER BY seq DESC LIMIT 1",
            (session_id,),
        )
        return None if row is None or row["run_id"] is None else str(row["run_id"])

    async def last_via(self, session_id: str) -> str | None:
        """The last Continue choice of the session, None before the first."""
        row = await self._database.fetch_one(
            "SELECT last_via FROM claude_sources WHERE session_id = ?", (session_id,)
        )
        return None if row is None or row["last_via"] is None else str(row["last_via"])

    async def set_last_via(self, session_id: str, via: str) -> None:
        async with self._database.transaction() as tx:
            await tx.execute(
                "UPDATE claude_sources SET last_via = ? WHERE session_id = ?", (via, session_id)
            )
