"""The pictures people give golem: bytes on disk once, a row each in ``golem.db``'s ``files``.

The bytes live under ``<home>/files/ab/<sha256>`` (``ab`` is the first two hex digits). A file is
written to a partial name and moved into place, so a crash leaves no half file under a real name.
Giving the same bytes twice keeps them once: a second row points at the same sha256. The bytes go
when no row names their sha256 any more.

The kind of a file comes from its first bytes, never from its name. PNG, JPEG, WebP and GIF are
read; anything else is refused with a plain reason. The width and height are read from the file
head by hand, with no picture package.

A file starts with no session. The first message that names it binds it (``bind``). A file no
session holds for a day is swept. Removing a session removes its rows and, with them, any bytes
nothing else names. A fork gets rows of its own that share the bytes (``fork_session``).

Every disk call runs in a thread. Limits come from ``[files]``: a file over one is an error that
names the setting.
"""

from __future__ import annotations

import asyncio
import builtins
import contextlib
import hashlib
import logging
import os
import sqlite3
import struct
from collections.abc import AsyncIterable, Awaitable, Callable, Collection, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import BinaryIO

from golem.config import FileSettings
from golem.sessions.ids import new_id
from golem.store.database import Database

log = logging.getLogger("golem.files")

MB = 1024 * 1024
GB = 1024 * MB
CHUNK = MB
"""Bytes read from a path at a time."""

SWEEP_EVERY = 86400.0
"""Seconds between two sweeps."""

KEEP_UNBOUND = timedelta(hours=24)
"""How long a file no session holds is kept."""

_PARTIAL = ".partial"
_SOF = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
"""JPEG markers that start a frame and so carry the size."""


class FileError(Exception):
    """A file golem cannot take. ``reason`` is plain words for the person; ``limit`` is the name of
    the ``[files]`` setting when a limit was hit, else None."""

    def __init__(self, reason: str, limit: str | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.limit = limit


class UnsupportedFileError(FileError):
    """The first bytes are not a kind golem reads, or the head is cut off."""


class FileLimitError(FileError):
    """A ``[files]`` limit would be passed."""


class UnknownFileError(FileError):
    """No file has this id (or it belongs to another session)."""


@dataclass(frozen=True)
class StoredFile:
    """One row of ``files``."""

    file_id: str
    sha256: str
    name: str
    mime: str
    size: int
    width: int | None
    height: int | None
    session_id: str | None
    created_at: str


@dataclass(frozen=True)
class Sniffed:
    """What the first bytes say a file is."""

    mime: str
    width: int
    height: int


def sniff(source: BinaryIO) -> Sniffed:
    """The kind and size of the picture in ``source``, read from its head.

    Raises :class:`UnsupportedFileError` for a kind golem does not read and for a head that is
    cut off or empty of size."""
    source.seek(0)
    head = source.read(16)
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        mime, size = "image/png", _png(source)
    elif head[:3] == b"\xff\xd8\xff":
        mime, size = "image/jpeg", _jpeg(source)
    elif head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        mime, size = "image/webp", _webp(source)
    elif head[:6] in (b"GIF87a", b"GIF89a"):
        mime, size = "image/gif", _gif(source)
    else:
        raise UnsupportedFileError("golem reads PNG, JPEG, WebP and GIF pictures; this is not one")
    if size is None or size[0] < 1 or size[1] < 1:
        raise UnsupportedFileError(f"this {mime.split('/')[1].upper()} is cut off or damaged")
    return Sniffed(mime, size[0], size[1])


def _png(source: BinaryIO) -> tuple[int, int] | None:
    source.seek(8)
    head = source.read(16)
    if len(head) < 16 or head[4:8] != b"IHDR":
        return None
    width, height = struct.unpack(">II", head[8:16])
    return width, height


def _gif(source: BinaryIO) -> tuple[int, int] | None:
    source.seek(6)
    head = source.read(4)
    if len(head) < 4:
        return None
    width, height = struct.unpack("<HH", head)
    return width, height


def _webp(source: BinaryIO) -> tuple[int, int] | None:
    source.seek(12)
    head = source.read(18)  # the chunk name, its length and the start of its data
    if len(head) < 18:
        return None
    kind, body = head[:4], head[8:]
    if kind == b"VP8X":
        return (
            1 + int.from_bytes(body[4:7], "little"),
            1 + int.from_bytes(body[7:10], "little"),
        )
    if kind == b"VP8L":
        if body[0] != 0x2F:
            return None
        bits = int.from_bytes(body[1:5], "little")
        return 1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF)
    if kind == b"VP8 ":
        if body[3:6] != b"\x9d\x01\x2a":
            return None
        width, height = struct.unpack("<HH", body[6:10])
        return width & 0x3FFF, height & 0x3FFF
    return None


def _jpeg(source: BinaryIO) -> tuple[int, int] | None:
    source.seek(2)
    while True:
        byte = source.read(1)
        if not byte:
            return None
        if byte != b"\xff":
            continue
        marker = source.read(1)
        while marker == b"\xff":  # fill bytes
            marker = source.read(1)
        if not marker:
            return None
        code = marker[0]
        if code == 0x00 or code == 0x01 or 0xD0 <= code <= 0xD8:
            continue  # no length: a stuffed byte, TEM, RSTn or SOI
        if code in (0xD9, 0xDA):
            return None  # the image ended or its data began before any size
        length = source.read(2)
        if len(length) < 2:
            return None
        (size,) = struct.unpack(">H", length)
        if code in _SOF:
            frame = source.read(5)
            if len(frame) < 5:
                return None
            _, height, width = struct.unpack(">BHH", frame)
            return width, height
        if size < 2:
            return None
        source.seek(size - 2, os.SEEK_CUR)


Bytes = bytes | Iterable[bytes] | AsyncIterable[bytes]


class FileStore:
    """Keeps the bytes of pictures once and one row for each way a person gave them."""

    def __init__(
        self,
        database: Database,
        root: Path,
        settings: Callable[[], FileSettings] = FileSettings,
        *,
        clock: Callable[[], datetime] | None = None,
        sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
    ) -> None:
        self._database = database
        self._root = root
        self._settings = settings
        self._clock = clock or (lambda: datetime.now(UTC))
        self._sleep = sleep
        self._lock = asyncio.Lock()
        """One change of rows and bytes at a time, so a put never races a removal."""
        self._task: asyncio.Task[None] | None = None

    # Writing

    async def put(self, name: str, data: Bytes, session_id: str | None = None) -> StoredFile:
        """Keep ``data`` (bytes, or chunks) under a new file id.

        The same bytes given again make a new row and no new bytes on disk.
        Raises :class:`UnsupportedFileError` or :class:`FileLimitError`."""
        limits = self._settings()
        await asyncio.to_thread(self._ensure_dirs)
        partial = self._root / _PARTIAL / new_id("p")
        try:
            digest, size = await self._write_partial(partial, data, limits)
            return await self._finish(name, partial, digest, size, session_id, limits)
        finally:
            await asyncio.to_thread(_unlink, partial)

    async def put_path(self, path: Path, session_id: str | None = None) -> StoredFile:
        """Keep a copy of the file at ``path``, named by its last part."""
        limits = self._settings()
        size = await asyncio.to_thread(lambda: path.stat().st_size)
        self._check_size(size, limits)
        return await self.put(path.name, _read_chunks(path), session_id)

    async def _write_partial(
        self, partial: Path, data: Bytes, limits: FileSettings
    ) -> tuple[str, int]:
        digest = hashlib.sha256()
        size = 0
        handle = await asyncio.to_thread(_create, partial)
        try:
            async for chunk in _chunks(data):
                size += len(chunk)
                self._check_size(size, limits)
                digest.update(chunk)
                await asyncio.to_thread(handle.write, chunk)
        finally:
            await asyncio.to_thread(handle.close)
        if size == 0:
            raise UnsupportedFileError("the file is empty")
        return digest.hexdigest(), size

    def _check_size(self, size: int, limits: FileSettings) -> None:
        if size > int(limits.max_file_mb * MB):
            raise FileLimitError(
                f"the file is {_mb(size)}, over the limit of {_number(limits.max_file_mb)} MB "
                "for one file (max_file_mb)",
                "max_file_mb",
            )

    async def _finish(
        self,
        name: str,
        partial: Path,
        digest: str,
        size: int,
        session_id: str | None,
        limits: FileSettings,
    ) -> StoredFile:
        sniffed = await asyncio.to_thread(_sniff_path, partial)
        pixels = sniffed.width * sniffed.height
        if pixels > limits.max_pixels:
            raise FileLimitError(
                f"the picture is {sniffed.width} by {sniffed.height} pixels ({pixels:,}), over "
                f"the limit of {limits.max_pixels:,} pixels (max_pixels)",
                "max_pixels",
            )
        async with self._lock:
            kept = await self._database.fetch_one(
                "SELECT 1 FROM files WHERE sha256 = ? LIMIT 1", (digest,)
            )
            if kept is None:
                held = await self._bytes_held()
                if held + size > int(limits.max_total_gb * GB):
                    raise FileLimitError(
                        f"the file store holds {_gb(held)} GB and this file would pass the limit "
                        f"of {_number(limits.max_total_gb)} GB in all (max_total_gb)",
                        "max_total_gb",
                    )
            target = self.path_of(digest)
            await asyncio.to_thread(_move_in, partial, target)
            file_id = new_id("f")
            created = self._clock().isoformat()
            async with self._database.transaction() as tx:
                await tx.execute(
                    "INSERT INTO files (file_id, sha256, name, mime, size, width, height,"
                    " session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        file_id,
                        digest,
                        name,
                        sniffed.mime,
                        size,
                        sniffed.width,
                        sniffed.height,
                        session_id,
                        created,
                    ),
                )
        return StoredFile(
            file_id,
            digest,
            name,
            sniffed.mime,
            size,
            sniffed.width,
            sniffed.height,
            session_id,
            created,
        )

    async def _bytes_held(self) -> int:
        row = await self._database.fetch_one(
            "SELECT COALESCE(SUM(size), 0) FROM (SELECT MAX(size) AS size FROM files"
            " GROUP BY sha256)"
        )
        return 0 if row is None else int(row[0])

    # Reading

    def path_of(self, sha256: str) -> Path:
        """Where the bytes of ``sha256`` are (or would be) on disk."""
        return self._root / sha256[:2] / sha256

    async def get(self, file_id: str) -> StoredFile | None:
        """The row of ``file_id``, or None."""
        row = await self._database.fetch_one(_SELECT + " WHERE file_id = ?", (file_id,))
        return None if row is None else _stored(row)

    async def open(self, file_id: str, offset: int = 0, length: int | None = None) -> bytes:
        """The bytes of ``file_id`` from ``offset``, ``length`` of them (to the end when None).

        Raises :class:`UnknownFileError` when there is no such file or its bytes are gone."""
        found = await self.get(file_id)
        if found is None:
            raise UnknownFileError(f"there is no file {file_id}")
        try:
            return await asyncio.to_thread(
                _read_range, self.path_of(found.sha256), max(offset, 0), length
            )
        except OSError as error:
            raise UnknownFileError(f"the bytes of file {file_id} are gone") from error

    async def list(self, session_id: str) -> builtins.list[StoredFile]:
        """The files bound to ``session_id``, oldest first."""
        rows = await self._database.fetch_all(
            _SELECT + " WHERE session_id = ? ORDER BY rowid", (session_id,)
        )
        return [_stored(row) for row in rows]

    # Binding

    def ensure_count(self, count: int) -> None:
        """Raises :class:`FileLimitError` when a message names more files than allowed."""
        most = self._settings().max_per_message
        if count > most:
            raise FileLimitError(
                f"a message may name {most} files at most and this one names {count} "
                "(max_per_message)",
                "max_per_message",
            )

    async def bind(self, file_id: str, session_id: str) -> StoredFile:
        """Give ``file_id`` to ``session_id``. A file a session already holds stays with it.

        Raises :class:`UnknownFileError` for an unknown file or one another session holds."""
        async with self._lock:
            found = await self.get(file_id)
            if found is None or found.session_id not in (None, session_id):
                raise UnknownFileError(f"there is no file {file_id}")
            if found.session_id is None:
                async with self._database.transaction() as tx:
                    await tx.execute(
                        "UPDATE files SET session_id = ? WHERE file_id = ?", (session_id, file_id)
                    )
                found = await self.get(file_id)
            assert found is not None
            return found

    async def fork_session(
        self, source_id: str, fork_id: str, only: Collection[str] | None = None
    ) -> dict[str, str]:
        """Give ``fork_id`` its own row for each file of ``source_id`` (or those in ``only``).

        The bytes are shared. Returns the new id of each old id, so the fork's messages can name
        them. Removing either session leaves the other's files."""
        async with self._lock:
            mapping: dict[str, str] = {}
            async with self._database.transaction() as tx:
                rows = await tx.fetch_all(
                    _SELECT + " WHERE session_id = ? ORDER BY rowid", (source_id,)
                )
                for row in rows:
                    old = _stored(row)
                    if only is not None and old.file_id not in only:
                        continue
                    new = new_id("f")
                    mapping[old.file_id] = new
                    await tx.execute(
                        "INSERT INTO files (file_id, sha256, name, mime, size, width, height,"
                        " session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            new,
                            old.sha256,
                            old.name,
                            old.mime,
                            old.size,
                            old.width,
                            old.height,
                            fork_id,
                            old.created_at,
                        ),
                    )
            return mapping

    # Removing

    async def remove_session(self, session_id: str) -> int:
        """Remove the files of ``session_id``. Returns how many rows went. Bytes that another row
        names stay."""
        async with self._lock:
            return await self._delete("session_id = ?", (session_id,))

    async def sweep_unbound(self, older_than: timedelta = KEEP_UNBOUND) -> int:
        """Remove the files no session holds that are older than ``older_than``, and leftover
        partial files. Returns how many rows went."""
        cutoff = (self._clock() - older_than).isoformat()
        await asyncio.to_thread(self._clear_partials, older_than.total_seconds())
        async with self._lock:
            return await self._delete("session_id IS NULL AND created_at < ?", (cutoff,))

    async def _delete(self, where: str, args: tuple[object, ...]) -> int:
        rows = await self._database.fetch_all(
            f"SELECT DISTINCT sha256 FROM files WHERE {where}", args
        )
        shas = [str(row[0]) for row in rows]
        async with self._database.transaction() as tx:
            gone = await tx.execute(f"DELETE FROM files WHERE {where}", args)
        for sha in shas:
            left = await self._database.fetch_one(
                "SELECT 1 FROM files WHERE sha256 = ? LIMIT 1", (sha,)
            )
            if left is None:
                await asyncio.to_thread(self._drop_bytes, sha)
        return max(gone, 0)

    def _drop_bytes(self, sha256: str) -> None:
        target = self.path_of(sha256)
        _unlink(target)
        with contextlib.suppress(OSError):
            target.parent.rmdir()  # only when empty

    def _ensure_dirs(self) -> None:
        for directory in (self._root, self._root / _PARTIAL):
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)

    def _clear_partials(self, older_seconds: float) -> None:
        folder = self._root / _PARTIAL
        if not folder.is_dir():
            return
        now = self._clock().timestamp()
        for entry in folder.iterdir():
            with contextlib.suppress(OSError):
                if now - entry.stat().st_mtime > older_seconds:
                    entry.unlink()

    # The daily sweep

    def start_sweeping(self) -> None:
        """Sweep now and then once a day, until :meth:`aclose`."""
        if self._task is None:
            self._task = asyncio.create_task(self._loop(), name="golem-file-sweep")

    async def aclose(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _loop(self) -> None:
        while True:
            try:
                gone = await self.sweep_unbound()
                if gone:
                    log.info("removed %d files no session held", gone)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("the file sweep failed")
            await self._sleep(SWEEP_EVERY)


_SELECT = (
    "SELECT file_id, sha256, name, mime, size, width, height, session_id, created_at FROM files"
)


def _stored(row: sqlite3.Row) -> StoredFile:
    width, height, session = row["width"], row["height"], row["session_id"]
    return StoredFile(
        file_id=str(row["file_id"]),
        sha256=str(row["sha256"]),
        name=str(row["name"]),
        mime=str(row["mime"]),
        size=int(row["size"]),
        width=None if width is None else int(width),
        height=None if height is None else int(height),
        session_id=None if session is None else str(session),
        created_at=str(row["created_at"]),
    )


async def _chunks(data: Bytes) -> AsyncIterable[bytes]:
    if isinstance(data, bytes):
        yield data
    elif isinstance(data, AsyncIterable):
        async for chunk in data:
            yield chunk
    else:
        for chunk in data:
            yield chunk


async def _read_chunks(path: Path) -> AsyncIterable[bytes]:
    handle = await asyncio.to_thread(path.open, "rb")
    try:
        while chunk := await asyncio.to_thread(handle.read, CHUNK):
            yield chunk
    finally:
        await asyncio.to_thread(handle.close)


def _create(path: Path) -> BinaryIO:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    return os.fdopen(fd, "wb")


def _sniff_path(path: Path) -> Sniffed:
    with path.open("rb") as handle:
        return sniff(handle)


def _move_in(partial: Path, target: Path) -> None:
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if target.exists():
        return  # the same bytes are already kept
    os.replace(partial, target)
    target.chmod(0o600)


def _read_range(path: Path, offset: int, length: int | None) -> bytes:
    with path.open("rb") as handle:
        handle.seek(offset)
        return handle.read() if length is None else handle.read(max(length, 0))


def _unlink(path: Path) -> None:
    with contextlib.suppress(OSError):
        path.unlink()


def _number(value: float) -> str:
    return f"{value:g}"


def _mb(size: int) -> str:
    return f"{size / MB:.1f} MB"


def _gb(size: int) -> str:
    return f"{size / GB:.2f}"


__all__ = [
    "FileError",
    "FileLimitError",
    "FileStore",
    "Sniffed",
    "StoredFile",
    "UnknownFileError",
    "UnsupportedFileError",
    "sniff",
]
