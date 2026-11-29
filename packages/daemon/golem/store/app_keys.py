"""The keys of an app: only the digest is stored (ADR-064, ``golem serve keys``)."""

from __future__ import annotations

import secrets
import sqlite3
from dataclasses import dataclass
from datetime import datetime

from golem.store.database import Database

__all__ = ["LAST_USED_EVERY", "AppKey", "AppKeyStore"]

LAST_USED_EVERY = 60.0
"""``last_used_at`` is written at most this often, in seconds."""

_COLUMNS = "key_id, name, kind, created_at, last_used_at, revoked_at"


@dataclass(frozen=True, slots=True)
class AppKey:
    id: str
    name: str
    kind: str
    created_at: str
    last_used_at: str | None
    revoked_at: str | None

    @property
    def revoked(self) -> bool:
        return self.revoked_at is not None


def _key(row: sqlite3.Row) -> AppKey:
    return AppKey(
        id=row["key_id"],
        name=row["name"],
        kind=row["kind"],
        created_at=row["created_at"],
        last_used_at=row["last_used_at"],
        revoked_at=row["revoked_at"],
    )


class AppKeyStore:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def add(self, name: str, kind: str, key_digest: bytes, at: str) -> AppKey:
        key_id = "key_" + secrets.token_hex(5)
        async with self._database.transaction() as tx:
            await tx.execute(
                "INSERT INTO app_keys (key_id, name, kind, digest, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (key_id, name, kind, key_digest, at),
            )
        created = await self.get(key_id)
        assert created is not None
        return created

    async def get(self, key_id: str) -> AppKey | None:
        row = await self._database.fetch_one(
            f"SELECT {_COLUMNS} FROM app_keys WHERE key_id = ?", (key_id,)
        )
        return None if row is None else _key(row)

    async def find(self, key_digest: bytes) -> AppKey | None:
        """The key with this digest, revoked or not."""
        row = await self._database.fetch_one(
            f"SELECT {_COLUMNS} FROM app_keys WHERE digest = ?", (key_digest,)
        )
        return None if row is None else _key(row)

    async def active(self, key_id: str) -> bool:
        row = await self._database.fetch_one(
            "SELECT 1 FROM app_keys WHERE key_id = ? AND revoked_at IS NULL", (key_id,)
        )
        return row is not None

    async def list(self) -> list[AppKey]:
        rows = await self._database.fetch_all(
            f"SELECT {_COLUMNS} FROM app_keys ORDER BY revoked_at IS NOT NULL, created_at, key_id"
        )
        return [_key(row) for row in rows]

    async def named(self, name: str) -> list[AppKey]:
        """Active keys called ``name``."""
        rows = await self._database.fetch_all(
            f"SELECT {_COLUMNS} FROM app_keys WHERE name = ? AND revoked_at IS NULL", (name,)
        )
        return [_key(row) for row in rows]

    async def revoke(self, key_id: str, at: str) -> bool:
        """False when unknown or already revoked."""
        async with self._database.transaction() as tx:
            changed = await tx.execute(
                "UPDATE app_keys SET revoked_at = ? WHERE key_id = ? AND revoked_at IS NULL",
                (at, key_id),
            )
        return bool(changed)

    async def touch(self, key_id: str, now: datetime) -> None:
        """Write ``last_used_at``, at most once a minute."""
        async with self._database.transaction() as tx:
            rows = await tx.fetch_all(
                "SELECT last_used_at FROM app_keys WHERE key_id = ?", (key_id,)
            )
            if not rows:
                return
            last = rows[0]["last_used_at"]
            if last is not None:
                try:
                    if (now - datetime.fromisoformat(last)).total_seconds() < LAST_USED_EVERY:
                        return
                except ValueError:
                    pass
            await tx.execute(
                "UPDATE app_keys SET last_used_at = ? WHERE key_id = ?", (now.isoformat(), key_id)
            )
