"""Read and write ``session_groups``, and the group of each session (step 28.4, ADR-069)."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass

from golem.sessions.ids import new_id
from golem.store.database import Database, Transaction

__all__ = [
    "MAX_NAME",
    "BlankNameError",
    "GroupNotFoundError",
    "NameTakenError",
    "SessionGroupRecord",
    "SessionGroups",
    "SessionMissingError",
    "clean_name",
]

MAX_NAME = 60


class BlankNameError(ValueError):
    """The name is empty once trimmed."""


class NameTakenError(ValueError):
    """Another group has this name, compared without case."""


class GroupNotFoundError(LookupError):
    """No group has this id."""


class SessionMissingError(LookupError):
    """No open session has this id."""


@dataclass(frozen=True, slots=True)
class SessionGroupRecord:
    group_id: str
    name: str
    position: int


def clean_name(name: str) -> str:
    """The name trimmed, with its inner spaces kept. Raises :class:`BlankNameError` when it is
    empty and :class:`ValueError` when it is longer than :data:`MAX_NAME`."""
    cleaned = name.strip()
    if cleaned == "":
        raise BlankNameError
    if len(cleaned) > MAX_NAME:
        raise ValueError(f"a group name is at most {MAX_NAME} characters")
    return cleaned


def _record(row: sqlite3.Row) -> SessionGroupRecord:
    return SessionGroupRecord(row["group_id"], row["name"], row["position"])


class SessionGroups:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def list(self) -> list[SessionGroupRecord]:
        """Every group, in the order the person keeps them."""
        rows = await self._database.fetch_all(
            "SELECT group_id, name, position FROM session_groups ORDER BY position, rowid"
        )
        return [_record(row) for row in rows]

    async def get(self, group_id: str) -> SessionGroupRecord | None:
        row = await self._database.fetch_one(
            "SELECT group_id, name, position FROM session_groups WHERE group_id = ?", (group_id,)
        )
        return None if row is None else _record(row)

    async def create(self, name: str, at: str) -> SessionGroupRecord:
        """Add a group after the others. Raises :class:`BlankNameError`, :class:`ValueError`, or
        :class:`NameTakenError`."""
        cleaned = clean_name(name)
        async with self._database.transaction() as tx:
            await self._check_free(tx, cleaned, None)
            rows = await tx.fetch_all(
                "SELECT COALESCE(MAX(position), -1) + 1 AS next FROM session_groups"
            )
            position = int(rows[0]["next"])
            group_id = new_id("g")
            await tx.execute(
                "INSERT INTO session_groups (group_id, name, name_key, position, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (group_id, cleaned, _key(cleaned), position, at),
            )
        return SessionGroupRecord(group_id, cleaned, position)

    async def rename(self, group_id: str, name: str) -> SessionGroupRecord:
        """Raises :class:`BlankNameError`, :class:`ValueError`, :class:`NameTakenError`, or
        :class:`GroupNotFoundError`."""
        cleaned = clean_name(name)
        async with self._database.transaction() as tx:
            rows = await tx.fetch_all(
                "SELECT position FROM session_groups WHERE group_id = ?", (group_id,)
            )
            if not rows:
                raise GroupNotFoundError(group_id)
            await self._check_free(tx, cleaned, group_id)
            await tx.execute(
                "UPDATE session_groups SET name = ?, name_key = ? WHERE group_id = ?",
                (cleaned, _key(cleaned), group_id),
            )
        return SessionGroupRecord(group_id, cleaned, int(rows[0]["position"]))

    async def delete(self, group_id: str) -> list[str]:
        """Remove a group and put its sessions back in no group. Returns their ids.

        Raises :class:`GroupNotFoundError`."""
        async with self._database.transaction() as tx:
            if not await tx.fetch_all(
                "SELECT 1 FROM session_groups WHERE group_id = ?", (group_id,)
            ):
                raise GroupNotFoundError(group_id)
            members = await tx.fetch_all(
                "SELECT session_id FROM sessions WHERE group_id = ?", (group_id,)
            )
            await tx.execute("UPDATE sessions SET group_id = NULL WHERE group_id = ?", (group_id,))
            await tx.execute("DELETE FROM session_groups WHERE group_id = ?", (group_id,))
        return [str(row["session_id"]) for row in members]

    async def move(self, session_id: str, group_id: str | None) -> bool:
        """Put a session in a group, or in none with ``None``. Returns whether the group of the
        session changed. Raises :class:`GroupNotFoundError` or :class:`SessionMissingError`."""
        async with self._database.transaction() as tx:
            if group_id is not None and not await tx.fetch_all(
                "SELECT 1 FROM session_groups WHERE group_id = ?", (group_id,)
            ):
                raise GroupNotFoundError(group_id)
            rows = await tx.fetch_all(
                "SELECT group_id FROM sessions WHERE session_id = ? AND closed_at IS NULL",
                (session_id,),
            )
            if not rows:
                raise SessionMissingError(session_id)
            if rows[0]["group_id"] == group_id:
                return False
            await tx.execute(
                "UPDATE sessions SET group_id = ? WHERE session_id = ?", (group_id, session_id)
            )
        return True

    async def of(self, session_id: str) -> str | None:
        """The group of a session, None for none."""
        row = await self._database.fetch_one(
            "SELECT group_id FROM sessions WHERE session_id = ?", (session_id,)
        )
        return None if row is None else row["group_id"]

    @staticmethod
    async def _check_free(tx: Transaction, name: str, own: str | None) -> None:
        rows = await tx.fetch_all(
            "SELECT group_id FROM session_groups WHERE name_key = ?", (_key(name),)
        )
        if any(row["group_id"] != own for row in rows):
            raise NameTakenError(name)


def _key(name: str) -> str:
    return name.casefold()
