"""A local copy of some tables of a database source: Parquet files and a record beside them.

A snapshot of a source lives in ``<home>/data/snapshots/<source>/``: one ``<table>.parquet``
for each copied table and ``snapshot.json`` (when it was taken, the tables, the bytes). A new
snapshot is written into a folder next to it and swapped in when it is whole, so a reader sees
the old files or the new ones, never a mix, and a cancelled take leaves nothing behind.

This module is plain bookkeeping that the daemon uses. The copy itself is made by the worker
(see ``Source.snapshot_table`` in :mod:`golem.data.engine`), which writes only the one path the
daemon names.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from golem.data.download import human

META_FILE = "snapshot.json"
"""The small file next to the copies that says what was copied and when."""
NEW_SUFFIX = ".new"
OLD_SUFFIX = ".old"

_WIDTHS = {
    "BOOLEAN": 1, "TINYINT": 1, "UTINYINT": 1, "SMALLINT": 2, "USMALLINT": 2,
    "INTEGER": 4, "UINTEGER": 4, "FLOAT": 4, "REAL": 4, "DATE": 4,
    "BIGINT": 8, "UBIGINT": 8, "DOUBLE": 8, "TIME": 8, "TIMESTAMP": 8,
    "UUID": 16, "HUGEINT": 16, "VARCHAR": 24, "BLOB": 24, "JSON": 32,
}  # fmt: skip
_OTHER_WIDTH = 16
_COMPRESSION = 2
"""Parquet takes about half of the raw width: dictionaries, encodings and a codec."""
_UNSAFE = re.compile(r"[^A-Za-z0-9_.-]+")


@dataclass(frozen=True, slots=True)
class SnapshotTable:
    """One copied table."""

    name: str
    rows: int
    bytes: int
    file: str


@dataclass(frozen=True, slots=True)
class Meta:
    """What ``snapshot.json`` holds."""

    taken_at: str
    tables: tuple[SnapshotTable, ...]

    @property
    def bytes(self) -> int:
        return sum(table.bytes for table in self.tables)

    def to_json(self) -> dict[str, Any]:
        return {
            "taken_at": self.taken_at,
            "bytes": self.bytes,
            "tables": [
                {"name": t.name, "rows": t.rows, "bytes": t.bytes, "file": t.file}
                for t in self.tables
            ],
        }


@dataclass(frozen=True, slots=True)
class Candidate:
    """A table that could be copied, as the plan shows it."""

    name: str
    rows: int | None
    bytes: int | None
    """The estimate of its Parquet size. None: the server gave no row count."""
    fits: bool
    reason: str | None = None


def estimate(rows: int | None, types: list[str]) -> int | None:
    """About how many bytes ``rows`` rows of columns of ``types`` take as Parquet."""
    if rows is None:
        return None
    width = 0
    for kind in types:
        base = kind.upper().split("(")[0].strip()
        width += _WIDTHS.get(base, 8 if base == "DECIMAL" else _OTHER_WIDTH)
    return rows * max(width, 1) // _COMPRESSION


def cap_text(cap: int) -> str:
    """``2 GB``: the cap as a person says it, with no ``.0``."""
    return human(cap).replace(".0 ", " ")


def too_big(cap: int) -> str:
    return f"too big for a snapshot at the {cap_text(cap)} cap"


def candidate(name: str, rows: int | None, types: list[str], cap: int) -> Candidate:
    size = estimate(rows, types)
    if size is not None and size > cap:
        return Candidate(name, rows, size, False, too_big(cap))
    return Candidate(name, rows, size, True)


def file_name(table: str, taken: set[str]) -> str:
    """A file name for ``table`` that is safe on any disk and not one of ``taken``."""
    stem = _UNSAFE.sub("_", table).strip("._") or "table"
    name, count = f"{stem}.parquet", 1
    while name.lower() in taken:
        count += 1
        name = f"{stem}-{count}.parquet"
    taken.add(name.lower())
    return name


def read_meta(folder: Path) -> Meta | None:
    """The record of the snapshot in ``folder``, or None when there is no good snapshot."""
    try:
        raw = cast(dict[str, Any], json.loads((folder / META_FILE).read_text(encoding="utf-8")))
        tables = tuple(
            SnapshotTable(
                name=str(item["name"]),
                rows=int(item["rows"]),
                bytes=int(item["bytes"]),
                file=str(item["file"]),
            )
            for item in cast(list[dict[str, Any]], raw["tables"])
        )
        meta = Meta(taken_at=str(raw["taken_at"]), tables=tables)
    except (OSError, ValueError, TypeError, KeyError):
        return None
    for table in meta.tables:
        if Path(table.file).name != table.file or not (folder / table.file).is_file():
            return None
    return meta


def write_meta(folder: Path, meta: Meta) -> None:
    temporary = folder / f".{META_FILE}.{uuid.uuid4().hex}"
    try:
        temporary.write_text(json.dumps(meta.to_json(), indent=2), encoding="utf-8")
        os.replace(temporary, folder / META_FILE)
    finally:
        temporary.unlink(missing_ok=True)


def staging(folder: Path) -> Path:
    """Where a new snapshot is written before it replaces ``folder``."""
    return folder.with_name(folder.name + NEW_SUFFIX)


def start(folder: Path) -> Path:
    """An empty staging folder for a new snapshot of ``folder``."""
    new = staging(folder)
    shutil.rmtree(new, ignore_errors=True)
    new.mkdir(parents=True)
    return new


def place(folder: Path) -> None:
    """Swap the finished staging folder in for ``folder``, and delete the old files."""
    new, old = staging(folder), folder.with_name(folder.name + OLD_SUFFIX)
    shutil.rmtree(old, ignore_errors=True)
    if folder.exists():
        os.replace(folder, old)
    os.replace(new, folder)
    shutil.rmtree(old, ignore_errors=True)


def discard_staging(folder: Path) -> None:
    shutil.rmtree(staging(folder), ignore_errors=True)


def remove(folder: Path) -> None:
    """Delete a source's snapshot, with the source or when a person asks."""
    for path in (folder, staging(folder), folder.with_name(folder.name + OLD_SUFFIX)):
        shutil.rmtree(path, ignore_errors=True)
