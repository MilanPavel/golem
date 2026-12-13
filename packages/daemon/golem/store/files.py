"""The pictures people give golem: bytes on disk once, a row each in ``golem.db``'s ``files``.

The bytes live under ``<home>/files/ab/<sha256>`` (``ab`` is the first two hex digits). A file is
written to a partial name and moved into place, so a crash leaves no half file under a real name.
Giving the same bytes twice keeps them once: a second row points at the same sha256. The bytes go
when no row names their sha256 any more.

The kind of a picture comes from its first bytes, never from its name. PNG, JPEG, WebP and GIF
are read. The width and height are read from the file head by hand, with no picture package.

Anything else is a text file when it decodes: valid UTF-8, or UTF-16 or UTF-32 with a byte order
mark, with no NUL in it (:func:`decode_text`). Its mime comes from its name. A file whose name
says it is text (a known extension) but that does not decode is kept all the same, so the model
can be told it could not be read; any other file is refused with a plain reason. A text file has
no width or height.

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
    """One row of ``files``. The sessions that hold it are in ``file_sessions``."""

    file_id: str
    sha256: str
    name: str
    mime: str
    size: int
    width: int | None
    height: int | None
    created_at: str


@dataclass(frozen=True)
class StoredReading:
    """One row of ``readings``: the form of a file a model that cannot see takes. ``model`` is the
    ref of the model that wrote ``text``."""

    file_id: str
    kind: str
    model: str
    text: str
    tokens: int
    created_at: str


@dataclass(frozen=True)
class Sniffed:
    """What the first bytes say a file is. A text file has no size in pixels."""

    mime: str
    width: int | None
    height: int | None


TEXT_MIMES = {
    "md": "text/markdown",
    "markdown": "text/markdown",
    "json": "application/json",
    "yaml": "application/yaml",
    "yml": "application/yaml",
    "csv": "text/csv",
    "tsv": "text/tab-separated-values",
    "html": "text/html",
    "htm": "text/html",
    "xml": "application/xml",
    "svg": "text/svg+xml",
    "css": "text/css",
}
"""Text extensions with a mime of their own. Other known extensions are ``text/plain``."""

TEXT_EXTENSIONS = frozenset(
    {
        *TEXT_MIMES,
        "txt",
        "text",
        "log",
        "rst",
        "org",
        "tex",
        "toml",
        "ini",
        "cfg",
        "conf",
        "env",
        "properties",
        "py",
        "pyi",
        "js",
        "mjs",
        "cjs",
        "jsx",
        "ts",
        "tsx",
        "vue",
        "svelte",
        "astro",
        "scss",
        "sass",
        "less",
        "java",
        "kt",
        "kts",
        "scala",
        "groovy",
        "c",
        "h",
        "cc",
        "cpp",
        "cxx",
        "hpp",
        "hh",
        "cs",
        "go",
        "rs",
        "swift",
        "m",
        "mm",
        "rb",
        "php",
        "pl",
        "pm",
        "lua",
        "r",
        "jl",
        "dart",
        "ex",
        "exs",
        "erl",
        "hs",
        "ml",
        "clj",
        "cljs",
        "lisp",
        "el",
        "zig",
        "nim",
        "sql",
        "sh",
        "bash",
        "zsh",
        "fish",
        "ps1",
        "bat",
        "cmd",
        "mk",
        "make",
        "cmake",
        "gradle",
        "dockerfile",
        "proto",
        "graphql",
        "gql",
        "tf",
        "hcl",
        "nix",
        "lock",
        "diff",
        "patch",
        "ndjson",
        "jsonl",
        "srt",
        "vtt",
        "ipynb",
        "gitignore",
        "editorconfig",
    }
)
"""Extensions that say a file is text, so a file that does not decode is kept and reported."""

_TEXT_NAMES = frozenset({"makefile", "dockerfile", "readme", "license", "changelog", "procfile"})

_BOMS = (
    (b"\xff\xfe\x00\x00", "utf-32"),
    (b"\x00\x00\xfe\xff", "utf-32"),
    (b"\xef\xbb\xbf", "utf-8-sig"),
    (b"\xff\xfe", "utf-16"),
    (b"\xfe\xff", "utf-16"),
)


def decode_text(data: bytes) -> str | None:
    """``data`` as text, or None when it is not text: not valid UTF-8 (or UTF-16 or UTF-32 with a
    byte order mark), or it has a NUL in it."""
    encoding = next((name for mark, name in _BOMS if data.startswith(mark)), "utf-8")
    try:
        text = data.decode(encoding)
    except UnicodeDecodeError:
        return None
    return None if "\x00" in text else text


SOUND_MIMES = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/opus",
    "flac": "audio/flac",
    "webm": "audio/webm",
    "weba": "audio/webm",
    "amr": "audio/amr",
    "aif": "audio/aiff",
    "aiff": "audio/aiff",
    "caf": "audio/x-caf",
}
"""Sound extensions golem keeps, and the mime each gets (#2520)."""


def sound_mime(name: str) -> str | None:
    """The mime of a file named ``name`` that says it is a sound, else None."""
    lower = name.lower()
    ext = lower.rsplit(".", 1)[-1] if "." in lower else ""
    return SOUND_MIMES.get(ext)


def text_mime(name: str) -> str | None:
    """The mime of a file named ``name`` that says it is text, else None."""
    lower = name.lower()
    ext = lower.rsplit(".", 1)[-1] if "." in lower else ""
    if ext in TEXT_EXTENSIONS:
        return TEXT_MIMES.get(ext, "text/plain")
    return "text/plain" if lower in _TEXT_NAMES else None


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

    @property
    def settings(self) -> FileSettings:
        """The ``[files]`` settings as they are now."""
        return self._settings()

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

    def ensure_size(self, size: int) -> None:
        """Raises :class:`FileLimitError` when a file of ``size`` bytes is over ``max_file_mb``."""
        self._check_size(size, self._settings())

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
        sniffed = await asyncio.to_thread(_classify_path, partial, name)
        if sniffed.width is not None and sniffed.height is not None:
            pixels = sniffed.width * sniffed.height
            if pixels > limits.max_pixels:
                raise FileLimitError(
                    f"the picture is {sniffed.width} by {sniffed.height} pixels ({pixels:,}), "
                    f"over the limit of {limits.max_pixels:,} pixels (max_pixels)",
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
                    " created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        file_id,
                        digest,
                        name,
                        sniffed.mime,
                        size,
                        sniffed.width,
                        sniffed.height,
                        created,
                    ),
                )
                if session_id is not None:
                    await tx.execute(
                        "INSERT INTO file_sessions (file_id, session_id) VALUES (?, ?)",
                        (file_id, session_id),
                    )
        return StoredFile(
            file_id,
            digest,
            name,
            sniffed.mime,
            size,
            sniffed.width,
            sniffed.height,
            created,
        )

    async def usage(self) -> tuple[int, int]:
        """``(bytes, files)`` kept on disk. The same bytes given twice count once."""
        row = await self._database.fetch_one(
            "SELECT COALESCE(SUM(size), 0), COUNT(*) FROM"
            " (SELECT MAX(size) AS size FROM files GROUP BY sha256)"
        )
        return (0, 0) if row is None else (int(row[0]), int(row[1]))

    async def held_by(self, principal: str) -> tuple[int, int]:
        """``(bytes, files)`` kept for the sessions of app user ``principal``. A file counts once
        for each row, so the same picture sent twice counts twice."""
        row = await self._database.fetch_one(
            "SELECT COALESCE(SUM(size), 0), COUNT(*) FROM files WHERE file_id IN"
            " (SELECT fs.file_id FROM file_sessions fs JOIN sessions s"
            " ON s.session_id = fs.session_id WHERE s.principal = ?)",
            (principal,),
        )
        return (0, 0) if row is None else (int(row[0]), int(row[1]))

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

    async def reading(self, file_id: str, kind: str = "description") -> StoredReading | None:
        """The kept reading of ``file_id`` of ``kind``, or None when none was made."""
        row = await self._database.fetch_one(
            "SELECT file_id, kind, model, text, tokens, created_at FROM readings"
            " WHERE file_id = ? AND kind = ?",
            (file_id, kind),
        )
        if row is None:
            return None
        return StoredReading(
            str(row[0]), str(row[1]), str(row[2]), str(row[3]), int(row[4]), str(row[5])
        )

    async def put_reading(
        self, file_id: str, kind: str, model: str, text: str, tokens: int
    ) -> StoredReading | None:
        """Keep a reading, in place of an older one of the same kind. None when the file is gone."""
        async with self._lock:
            if await self.get(file_id) is None:
                return None
            made = self._clock().isoformat()
            async with self._database.transaction() as tx:
                await tx.execute(
                    "INSERT OR REPLACE INTO readings (file_id, kind, model, text, tokens,"
                    " created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (file_id, kind, model, text, tokens, made),
                )
        return StoredReading(file_id, kind, model, text, tokens, made)

    async def list(self, session_id: str) -> builtins.list[StoredFile]:
        """The files bound to ``session_id``, oldest first."""
        rows = await self._database.fetch_all(
            _SELECT + " WHERE file_id IN (SELECT file_id FROM file_sessions WHERE session_id = ?)"
            " ORDER BY rowid",
            (session_id,),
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

    async def ensure_free(self, file_id: str) -> None:
        """Raises :class:`UnknownFileError` unless ``file_id`` exists and no session holds it."""
        async with self._lock:
            if await self.get(file_id) is None:
                raise UnknownFileError(f"there is no file {file_id}")
            holders = await self._database.fetch_all(
                "SELECT session_id FROM file_sessions WHERE file_id = ?", (file_id,)
            )
            if holders:
                raise UnknownFileError(f"there is no file {file_id}")

    async def bind(self, file_id: str, session_id: str) -> StoredFile:
        """Add ``session_id`` to the sessions that hold ``file_id``.

        Allowed when no session holds the file yet or this one already does. Raises
        :class:`UnknownFileError` for an unknown file, or one only other sessions hold: a session
        cannot take another's file by guessing its id."""
        async with self._lock:
            found = await self.get(file_id)
            if found is None:
                raise UnknownFileError(f"there is no file {file_id}")
            holders = await self._database.fetch_all(
                "SELECT session_id FROM file_sessions WHERE file_id = ?", (file_id,)
            )
            if holders and session_id not in {str(row[0]) for row in holders}:
                raise UnknownFileError(f"there is no file {file_id}")
            async with self._database.transaction() as tx:
                await tx.execute(
                    "INSERT OR IGNORE INTO file_sessions (file_id, session_id) VALUES (?, ?)",
                    (file_id, session_id),
                )
            return found

    async def fork_session(
        self, source_id: str, fork_id: str, only: Collection[str] | None = None
    ) -> int:
        """Let ``fork_id`` hold the files ``source_id`` holds (or those in ``only``), under the
        same file ids. Returns how many links were added. Removing either session leaves the
        other's files."""
        async with self._lock:
            async with self._database.transaction() as tx:
                rows = await tx.fetch_all(
                    "SELECT file_id FROM file_sessions WHERE session_id = ?", (source_id,)
                )
                added = 0
                for row in rows:
                    file_id = str(row[0])
                    if only is not None and file_id not in only:
                        continue
                    added += max(
                        await tx.execute(
                            "INSERT OR IGNORE INTO file_sessions (file_id, session_id)"
                            " VALUES (?, ?)",
                            (file_id, fork_id),
                        ),
                        0,
                    )
            return added

    # Removing

    async def remove_session(self, session_id: str) -> int:
        """Remove ``session_id``'s links. A file no session holds any more goes, and so do its
        bytes when no other row names them. Returns how many links went."""
        async with self._lock:
            rows = await self._database.fetch_all(
                "SELECT file_id FROM file_sessions WHERE session_id = ?", (session_id,)
            )
            async with self._database.transaction() as tx:
                gone = await tx.execute(
                    "DELETE FROM file_sessions WHERE session_id = ?", (session_id,)
                )
            await self._drop_files([str(row[0]) for row in rows])
            return max(gone, 0)

    async def sweep_unbound(self, older_than: timedelta = KEEP_UNBOUND) -> int:
        """Remove the files no session holds that are older than ``older_than``, and leftover
        partial files. Returns how many files went."""
        cutoff = (self._clock() - older_than).isoformat()
        await asyncio.to_thread(self._clear_partials, older_than.total_seconds())
        async with self._lock:
            rows = await self._database.fetch_all(
                "SELECT file_id FROM files WHERE created_at < ?"
                " AND NOT EXISTS (SELECT 1 FROM file_sessions s WHERE s.file_id = files.file_id)",
                (cutoff,),
            )
            return await self._drop_files([str(row[0]) for row in rows])

    async def _drop_files(self, file_ids: builtins.list[str]) -> int:
        """Remove those of ``file_ids`` that no session holds, then the bytes nothing names."""
        shas: set[str] = set()
        gone = 0
        async with self._database.transaction() as tx:
            for file_id in file_ids:
                rows = await tx.fetch_all(
                    "SELECT sha256 FROM files WHERE file_id = ? AND NOT EXISTS"
                    " (SELECT 1 FROM file_sessions WHERE file_id = ?)",
                    (file_id, file_id),
                )
                if rows:
                    shas.add(str(rows[0][0]))
                    await tx.execute("DELETE FROM readings WHERE file_id = ?", (file_id,))
                    gone += max(
                        await tx.execute("DELETE FROM files WHERE file_id = ?", (file_id,)), 0
                    )
        for sha in shas:
            left = await self._database.fetch_one(
                "SELECT 1 FROM files WHERE sha256 = ? LIMIT 1", (sha,)
            )
            if left is None:
                await asyncio.to_thread(self._drop_bytes, sha)
        return gone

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


_SELECT = "SELECT file_id, sha256, name, mime, size, width, height, created_at FROM files"


def _stored(row: sqlite3.Row) -> StoredFile:
    width, height = row["width"], row["height"]
    return StoredFile(
        file_id=str(row["file_id"]),
        sha256=str(row["sha256"]),
        name=str(row["name"]),
        mime=str(row["mime"]),
        size=int(row["size"]),
        width=None if width is None else int(width),
        height=None if height is None else int(height),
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


_PICTURE_HEADS = (b"\x89PNG", b"\xff\xd8\xff", b"RIFF", b"GIF8")


def _classify_path(path: Path, name: str) -> Sniffed:
    """A picture by its head, else a text file: by its bytes, or by its name when it claims to be
    text and does not decode."""
    sound = sound_mime(name)
    if sound is not None:
        return Sniffed(sound, None, None)
    with path.open("rb") as handle:
        head = handle.read(16)
        if head.startswith(_PICTURE_HEADS):
            try:
                return sniff(handle)
            except UnsupportedFileError:
                if not _decodes(path) and text_mime(name) is None:
                    raise
    claimed = text_mime(name)
    if _decodes(path):
        return Sniffed(claimed or "text/plain", None, None)
    if claimed is not None:
        return Sniffed(claimed, None, None)
    raise UnsupportedFileError(
        "golem reads pictures (PNG, JPEG, WebP, GIF), sound and text files; this is none of them"
    )


def _decodes(path: Path) -> bool:
    return decode_text(path.read_bytes()) is not None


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
    "decode_text",
    "sniff",
    "text_mime",
]
