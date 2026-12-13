"""The file store: bytes kept once, the kind read from the first bytes, limits, binding, sweep."""

from __future__ import annotations

import asyncio
import os
import stat
import struct
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path

import pytest

from golem.config import FileSettings
from golem.store.database import Database
from golem.store.files import (
    FileLimitError,
    FileStore,
    UnknownFileError,
    UnsupportedFileError,
    sniff,
)

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)


def png(width: int = 3, height: int = 2, extra: bytes = b"") -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + b"\0\0\0\0" + extra


def gif(width: int = 5, height: int = 4) -> bytes:
    return b"GIF89a" + struct.pack("<HH", width, height) + b"\x00\x00\x00;"


def jpeg(width: int = 640, height: int = 480, exif: int = 70_000) -> bytes:
    pad = b"\xff\xe1" + struct.pack(">H", min(exif, 65_000) + 2) + b"\0" * min(exif, 65_000)
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 11, 8, height, width, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + pad + b"\xff\xff" + sof + b"\xff\xd9"


def webp_lossy(width: int = 40, height: int = 30) -> bytes:
    data = b"\0\0\0" + b"\x9d\x01\x2a" + struct.pack("<HH", width, height) + b"\0" * 8
    return b"RIFF" + struct.pack("<I", 4 + 8 + len(data)) + b"WEBP" + b"VP8 " + _le32(data) + data


def webp_lossless(width: int = 41, height: int = 31) -> bytes:
    bits = (width - 1) | ((height - 1) << 14)
    data = b"\x2f" + bits.to_bytes(4, "little") + b"\0" * 8
    return b"RIFF" + struct.pack("<I", 4 + 8 + len(data)) + b"WEBP" + b"VP8L" + _le32(data) + data


def webp_extended(width: int = 4000, height: int = 3000) -> bytes:
    data = b"\0\0\0\0" + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    return b"RIFF" + struct.pack("<I", 4 + 8 + len(data)) + b"WEBP" + b"VP8X" + _le32(data) + data


def _le32(data: bytes) -> bytes:
    return struct.pack("<I", len(data))


@pytest.fixture
def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files", clock=lambda: NOW)


def on_disk(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file() and ".partial" not in p.parts)


def test_sizes_are_read_from_each_head() -> None:
    cases = [
        (png(3, 2), "image/png", 3, 2),
        (gif(5, 4), "image/gif", 5, 4),
        (jpeg(640, 480), "image/jpeg", 640, 480),
        (webp_lossy(40, 30), "image/webp", 40, 30),
        (webp_lossless(41, 31), "image/webp", 41, 31),
        (webp_extended(4000, 3000), "image/webp", 4000, 3000),
    ]
    for data, mime, width, height in cases:
        found = sniff(BytesIO(data))
        assert (found.mime, found.width, found.height) == (mime, width, height)


@pytest.mark.parametrize(
    "data",
    [png()[:20], gif()[:8], jpeg()[:200], b"\xff\xd8\xff", webp_lossy()[:20], webp_extended()[:16]],
)
def test_a_truncated_head_is_refused(data: bytes) -> None:
    with pytest.raises(UnsupportedFileError, match="cut off or damaged"):
        sniff(BytesIO(data))


async def test_usage_counts_the_bytes_and_files_kept_once(store: FileStore) -> None:
    assert await store.usage() == (0, 0)
    await store.put("a.png", png())
    await store.put("b.png", png())
    await store.put("c.png", png(extra=b"more"))
    assert await store.usage() == (len(png()) + len(png(extra=b"more")), 2)


async def test_the_same_bytes_twice_is_one_file_on_disk(store: FileStore, tmp_path: Path) -> None:
    first = await store.put("a.png", png())
    second = await store.put("b.png", png())
    assert first.file_id != second.file_id
    assert first.file_id.startswith("f_")
    assert first.sha256 == second.sha256
    files = on_disk(tmp_path / "files")
    assert files == [tmp_path / "files" / first.sha256[:2] / first.sha256]
    assert stat.S_IMODE(files[0].stat().st_mode) == 0o600
    assert stat.S_IMODE(files[0].parent.stat().st_mode) == 0o700
    assert (first.mime, first.width, first.height, first.size) == ("image/png", 3, 2, len(png()))
    assert await store.get(first.file_id) == first
    assert list((tmp_path / "files" / ".partial").iterdir()) == []


async def test_the_kind_comes_from_the_bytes_not_the_name(store: FileStore) -> None:
    found = await store.put("holiday.txt", jpeg())
    assert found.mime == "image/jpeg"
    with pytest.raises(UnsupportedFileError, match=r"pictures .* and text files"):
        await store.put("cat.png", b"\x00\x01\x02 binary, not a picture")
    with pytest.raises(UnsupportedFileError, match="empty"):
        await store.put("empty.png", b"")


async def test_chunks_and_a_path_are_kept_like_bytes(store: FileStore, tmp_path: Path) -> None:
    data = png(extra=b"x" * 5000)

    async def pieces() -> AsyncIterator[bytes]:
        for start in range(0, len(data), 1000):
            yield data[start : start + 1000]

    from_async = await store.put("a.png", pieces())
    from_list = await store.put("b.png", [data[:10], data[10:]])
    source = tmp_path / "pic.png"
    source.write_bytes(data)
    from_path = await store.put_path(source)
    assert {from_async.sha256, from_list.sha256, from_path.sha256} == {from_async.sha256}
    assert from_path.name == "pic.png"
    assert await store.open(from_async.file_id) == data


async def test_open_reads_a_range(store: FileStore) -> None:
    data = png(extra=bytes(range(200)))
    found = await store.put("a.png", data)
    assert await store.open(found.file_id, 8, 4) == data[8:12]
    assert await store.open(found.file_id, len(data) - 3) == data[-3:]
    assert await store.open(found.file_id, len(data) + 10, 5) == b""
    with pytest.raises(UnknownFileError):
        await store.open("f_missing")


async def test_a_file_over_the_size_limit_is_refused_while_it_streams(
    database: Database, tmp_path: Path
) -> None:
    small = FileStore(database, tmp_path / "files", lambda: FileSettings(max_file_mb=0.001))
    with pytest.raises(FileLimitError, match="max_file_mb") as raised:
        await small.put("big.png", png(extra=b"x" * 5000))
    assert raised.value.limit == "max_file_mb"
    assert "limit of 0.001 MB" in raised.value.reason
    assert on_disk(tmp_path / "files") == []
    source = tmp_path / "big.png"
    source.write_bytes(png(extra=b"x" * 5000))
    with pytest.raises(FileLimitError, match="max_file_mb"):
        await small.put_path(source)


async def test_a_picture_over_the_pixel_limit_is_refused(
    database: Database, tmp_path: Path
) -> None:
    store = FileStore(database, tmp_path / "files", lambda: FileSettings(max_pixels=100))
    await store.put("ok.png", png(10, 10))
    with pytest.raises(FileLimitError, match="max_pixels") as raised:
        await store.put("big.png", png(11, 10))
    assert raised.value.limit == "max_pixels"
    assert len(on_disk(tmp_path / "files")) == 1


async def test_the_store_total_counts_a_shared_file_once(
    database: Database, tmp_path: Path
) -> None:
    one = png()
    room = len(one) + len(gif()) + 5
    limit = room / 1024**3
    store = FileStore(database, tmp_path / "files", lambda: FileSettings(max_total_gb=limit))
    await store.put("a.png", one)
    await store.put("again.png", one)  # the same bytes cost nothing more
    await store.put("g.gif", gif())
    with pytest.raises(FileLimitError, match="max_total_gb") as raised:
        await store.put("j.jpg", jpeg(exif=10))
    assert raised.value.limit == "max_total_gb"
    assert len(on_disk(tmp_path / "files")) == 2


async def test_a_message_may_name_only_so_many_files(database: Database, tmp_path: Path) -> None:
    store = FileStore(database, tmp_path / "files", lambda: FileSettings(max_per_message=2))
    store.ensure_count(2)
    with pytest.raises(FileLimitError, match="max_per_message"):
        store.ensure_count(3)


async def test_bind_and_list(store: FileStore) -> None:
    a = await store.put("a.png", png(1, 1))
    b = await store.put("b.png", png(2, 2))
    assert (await store.bind(a.file_id, "s_1")).file_id == a.file_id
    assert (await store.bind(a.file_id, "s_1")).file_id == a.file_id
    with pytest.raises(UnknownFileError):
        await store.bind(a.file_id, "s_2")  # held by another session
    with pytest.raises(UnknownFileError):
        await store.bind("f_missing", "s_1")
    await store.bind(b.file_id, "s_1")
    assert [f.file_id for f in await store.list("s_1")] == [a.file_id, b.file_id]
    assert await store.list("s_2") == []


async def test_removing_a_session_keeps_bytes_another_row_names(
    store: FileStore, tmp_path: Path
) -> None:
    mine = await store.put("a.png", png(), "s_1")
    other = await store.put("b.png", png(), "s_2")
    alone = await store.put("c.png", gif(), "s_1")
    assert mine.sha256 == other.sha256
    assert len(on_disk(tmp_path / "files")) == 2
    assert await store.remove_session("s_1") == 2
    assert [p.name for p in on_disk(tmp_path / "files")] == [other.sha256]
    assert await store.get(mine.file_id) is None
    assert await store.get(alone.file_id) is None
    assert (await store.open(other.file_id)) == png()
    assert await store.remove_session("s_2") == 1
    assert on_disk(tmp_path / "files") == []
    assert await store.remove_session("s_2") == 0


async def test_a_fork_holds_the_same_file_ids_and_survives_the_source(
    store: FileStore, tmp_path: Path
) -> None:
    a = await store.put("a.png", png(), "s_1")
    b = await store.put("b.gif", gif(), "s_1")
    assert await store.fork_session("s_1", "s_2") == 2
    assert await store.fork_session("s_1", "s_2") == 0
    assert len(on_disk(tmp_path / "files")) == 2
    assert [f.file_id for f in await store.list("s_2")] == [a.file_id, b.file_id]
    assert (await store.bind(a.file_id, "s_2")).file_id == a.file_id
    with pytest.raises(UnknownFileError):
        await store.bind(a.file_id, "s_9")  # held, but not by s_9
    await store.remove_session("s_1")
    assert len(on_disk(tmp_path / "files")) == 2
    assert await store.open(a.file_id) == png()
    assert await store.fork_session("s_2", "s_3", only={b.file_id}) == 1
    await store.remove_session("s_2")
    assert [f.file_id for f in await store.list("s_3")] == [b.file_id]
    assert [p.name for p in on_disk(tmp_path / "files")] == [b.sha256]
    assert await store.get(a.file_id) is None
    await store.remove_session("s_3")
    assert on_disk(tmp_path / "files") == []


async def test_the_sweep_removes_what_no_session_holds_after_a_day(
    database: Database, tmp_path: Path
) -> None:
    now = [NOW]
    store = FileStore(database, tmp_path / "files", clock=lambda: now[0])
    old = await store.put("old.png", png(1, 1))
    held = await store.put("held.png", png(2, 2), "s_1")
    shared = await store.put("shared.png", gif(), "s_1")
    now[0] = NOW + timedelta(hours=23)
    fresh = await store.put("fresh.png", png(3, 3))
    twin = await store.put("twin.png", gif())  # the bytes of a file a session holds
    assert await store.sweep_unbound() == 0
    now[0] = NOW + timedelta(hours=25)
    assert await store.sweep_unbound() == 1  # only `old`; `fresh` and `twin` are 2 hours old
    assert await store.get(old.file_id) is None
    assert await store.get(fresh.file_id) is not None
    now[0] = NOW + timedelta(hours=49)
    assert await store.sweep_unbound() == 2
    assert await store.get(twin.file_id) is None
    assert await store.get(held.file_id) is not None
    assert await store.open(shared.file_id) == gif()  # its bytes stayed: a row still names them
    assert {p.name for p in on_disk(tmp_path / "files")} == {held.sha256, shared.sha256}


async def test_the_sweep_clears_old_partial_files(database: Database, tmp_path: Path) -> None:
    store = FileStore(database, tmp_path / "files", clock=lambda: NOW + timedelta(days=2))
    await store.put("a.png", png(), "s_1")
    stale = tmp_path / "files" / ".partial" / "p_stale"
    stale.write_bytes(b"half")
    os.utime(stale, (NOW.timestamp(), NOW.timestamp()))  # old by the test clock, not the real one
    await store.sweep_unbound()
    assert not stale.exists()


async def test_the_daily_loop_sweeps_at_start_and_again(database: Database, tmp_path: Path) -> None:
    sleeps: list[float] = []
    release = asyncio.Event()

    async def sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(sleeps) == 2:
            release.set()
        await asyncio.sleep(0)

    now = [NOW]
    store = FileStore(database, tmp_path / "files", clock=lambda: now[0], sleep=sleep)
    old = await store.put("old.png", png())
    now[0] = NOW + timedelta(days=2)
    store.start_sweeping()
    await asyncio.wait_for(release.wait(), 5)
    await store.aclose()
    assert sleeps[0] == 86400.0
    assert await store.get(old.file_id) is None
