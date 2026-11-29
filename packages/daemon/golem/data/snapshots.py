"""The snapshots of the database sources: which one is being taken, how far it is, what failed.

One snapshot is taken for a source at a time, table by table. Each table is one request to the
worker, which copies it into the file this module names inside a staging folder. When every table
is in, the record is written and the staging folder is swapped for the old snapshot (see
:mod:`golem.data.snapshot`). A cancel or a failure removes the staging folder and leaves the
old snapshot as it was. When it ends, ``done`` is called so the source is opened again.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

from golem.data import snapshot as snap
from golem.data.snapshot import cap_text
from golem.data.types import DataError
from golem.paths import GolemPaths

if TYPE_CHECKING:
    from golem.data.client import DataWorker

log = logging.getLogger(__name__)


def local_now() -> datetime:
    return datetime.now().astimezone()


@dataclass(slots=True)
class Job:
    """A snapshot that is being taken."""

    total: int
    first: bool = False
    """True when the source had no snapshot before this one."""
    task: asyncio.Task[None] | None = None
    done: int = 0
    table: str | None = None
    cancelled: bool = False
    tag: str = field(default_factory=lambda: f"snapshot-{uuid.uuid4().hex}")


@dataclass(frozen=True, slots=True)
class Failure:
    reason: str
    at: str


class Snapshots:
    """Takes, tracks and cancels the snapshots of one daemon's database sources."""

    def __init__(
        self,
        paths: GolemPaths,
        worker: DataWorker,
        *,
        cap: int,
        now: Callable[[], datetime] = local_now,
    ) -> None:
        self._paths = paths
        self._worker = worker
        self.cap = cap
        self.now = now
        self._jobs: dict[str, Job] = {}
        self._failed: dict[str, Failure] = {}
        self._background: set[asyncio.Task[None]] = set()
        self.progress: Callable[[str, str], None] = lambda _key, _name: None
        self.done: Callable[[str, str, bool, bool], Awaitable[None]] = _nothing
        """Called when a take ends: the key, the name, whether it took a snapshot, and whether
        that was the first one of the source."""

    def folder(self, name: str, project: Path | None) -> Path:
        """Where the snapshot of a source is kept. A project's source has a folder of its own."""
        if project is None:
            return self._paths.data_snapshots_dir / name
        tag = hashlib.sha1(str(project).encode(), usedforsecurity=False).hexdigest()[:8]
        return self._paths.data_snapshots_dir / f"{name}-{tag}"

    def job(self, key: str) -> Job | None:
        return self._jobs.get(key)

    def failure(self, key: str) -> Failure | None:
        return self._failed.get(key)

    def start(self, key: str, name: str, folder: Path, tables: list[str]) -> bool:
        """Take a snapshot of ``tables`` now. False when this source is already being copied."""
        if key in self._jobs:
            return False
        self._failed.pop(key, None)
        job = Job(total=len(tables), first=snap.read_meta(folder) is None)
        self._jobs[key] = job
        job.task = asyncio.get_running_loop().create_task(self._run(key, name, folder, tables, job))
        return True

    def cancel(self, key: str) -> bool:
        """Stop the copy that is running. The snapshot the source had stays."""
        job = self._jobs.get(key)
        if job is None:
            return False
        job.cancelled = True
        task = asyncio.get_running_loop().create_task(self._stop(job))
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return True

    async def _stop(self, job: Job) -> None:
        with contextlib.suppress(DataError):
            await self._worker.cancel(job.tag)

    async def _run(self, key: str, name: str, folder: Path, tables: list[str], job: Job) -> None:
        taken = False
        try:
            await self._copy(key, name, folder, tables, job)
            taken = True
        except DataError as exc:
            await asyncio.to_thread(snap.discard_staging, folder)
            if not job.cancelled:
                self._fail(key, str(exc))
        except asyncio.CancelledError:
            await asyncio.to_thread(snap.discard_staging, folder)
            raise
        except Exception as exc:
            log.exception("snapshot of %s failed", name)
            await asyncio.to_thread(snap.discard_staging, folder)
            self._fail(key, f"{type(exc).__name__}: {exc}")
        finally:
            self._jobs.pop(key, None)
        with contextlib.suppress(Exception):
            await self.done(key, name, taken, job.first)

    def note_failure(self, key: str, reason: str) -> None:
        """Keep a sentence on why a snapshot could not be taken, for the source to show."""
        self._fail(key, reason)

    def _fail(self, key: str, reason: str) -> None:
        self._failed[key] = Failure(reason.strip().rstrip("."), self.now().isoformat())

    async def _copy(self, key: str, name: str, folder: Path, tables: list[str], job: Job) -> None:
        new = await asyncio.to_thread(snap.start, folder)
        used: set[str] = set()
        taken: list[snap.SnapshotTable] = []
        total = 0
        for index, table in enumerate(tables):
            if job.cancelled:
                raise DataError("The snapshot was cancelled.")
            job.done, job.table = index, table
            self.progress(key, name)
            file = snap.file_name(table, used)
            rows = await self._worker.snapshot_table(key, table, new / file, tag=job.tag)
            size = (new / file).stat().st_size
            total += size
            if total > self.cap:
                raise DataError(
                    f"The copy came to more than the {cap_text(self.cap)} cap "
                    f"[data] max_download. Pick fewer tables."
                )
            taken.append(snap.SnapshotTable(table, rows, size, file))
        if job.cancelled:
            raise DataError("The snapshot was cancelled.")
        job.done, job.table = len(tables), None
        await asyncio.to_thread(
            snap.write_meta, new, snap.Meta(self.now().isoformat(), tuple(taken))
        )
        await asyncio.to_thread(snap.place, folder)

    async def remove(self, key: str, folder: Path) -> None:
        """Stop a copy that is running and delete the snapshot, as a removed source does."""
        job = self._jobs.get(key)
        if job is not None:
            self.cancel(key)
            if job.task is not None:
                await asyncio.gather(job.task, return_exceptions=True)
        self._failed.pop(key, None)
        await asyncio.to_thread(snap.remove, folder)

    async def close(self) -> None:
        tasks = [job.task for job in self._jobs.values() if job.task is not None]
        for job in self._jobs.values():
            job.cancelled = True
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, *self._background, return_exceptions=True)


async def _nothing(_key: str, _name: str, _taken: bool, _first: bool) -> None:
    return None
