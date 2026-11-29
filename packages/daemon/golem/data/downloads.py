"""The downloads of the url sources: which one is running, how far it is, and what went wrong.

One download runs for a source at a time. It writes into ``<home>/data/downloads/<source>/``
(see :mod:`golem.data.download` for the rules and the files). When it ends, ``done`` is called
so the source is opened again over the new copy.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

from golem.config import WebSettings
from golem.data import download as dl
from golem.data.types import DataError
from golem.paths import GolemPaths

if TYPE_CHECKING:
    from golem.tools.registry import Network

log = logging.getLogger(__name__)

DEFAULT_CAP = "2GB"


def local_now() -> datetime:
    return datetime.now().astimezone()


@dataclass(slots=True)
class Job:
    """A download that is running."""

    task: asyncio.Task[None] | None = None
    progress: dl.Progress = field(default_factory=dl.Progress)


class Downloads:
    """Starts, tracks and cancels the downloads of the url sources of one daemon."""

    def __init__(
        self,
        paths: GolemPaths,
        *,
        network: Network | None = None,
        web: Callable[[], WebSettings] = WebSettings,
        cap: int | None = None,
        now: Callable[[], datetime] = local_now,
    ) -> None:
        self._paths = paths
        from golem.tools.registry import Network

        self.network = network or Network()
        self._web = web
        self.cap = cap if cap is not None else dl.parse_size(DEFAULT_CAP)
        self.now = now
        self.rules_override: dl.Rules | None = None
        """Tests only: a wider set of rules, such as ``http`` to 127.0.0.1. Never set in the app."""
        self._jobs: dict[str, Job] = {}
        self._failed: dict[str, str] = {}
        """Why a source with no copy at all has none, by source key."""
        self.progress: Callable[[str, str], None] = lambda _key, _name: None
        self.done: Callable[[str, str], Awaitable[None]] = _nothing

    def rules(self) -> dl.Rules:
        if self.rules_override is not None:
            return self.rules_override
        web = self._web()
        return dl.Rules(allow_private=web.allow_private, timeout=float(web.timeout_seconds))

    def folder(self, name: str, project: Path | None) -> Path:
        """Where the copy of a source is kept. A project's source has a folder of its own."""
        if project is None:
            return self._paths.data_downloads_dir / name
        tag = hashlib.sha1(str(project).encode(), usedforsecurity=False).hexdigest()[:8]
        return self._paths.data_downloads_dir / f"{name}-{tag}"

    def job(self, key: str) -> Job | None:
        return self._jobs.get(key)

    def failure(self, key: str) -> str | None:
        return self._failed.get(key)

    def start(self, key: str, name: str, url: str, folder: Path) -> bool:
        """Download ``url`` now. False when this source is already downloading."""
        if key in self._jobs:
            return False
        self._failed.pop(key, None)
        job = Job()
        job.progress.report = lambda _done, _total: self.progress(key, name)
        self._jobs[key] = job
        job.task = asyncio.get_running_loop().create_task(self._run(key, name, url, folder, job))
        return True

    def cancel(self, key: str) -> bool:
        job = self._jobs.get(key)
        if job is None or job.task is None:
            return False
        job.task.cancel()
        return True

    async def _run(self, key: str, name: str, url: str, folder: Path, job: Job) -> None:
        previous = await asyncio.to_thread(dl.read_meta, folder)
        try:
            await dl.download(
                url,
                folder,
                name,
                cap=self.cap,
                rules=self.rules(),
                network=self.network,
                now=self.now,
                previous=previous,
                progress=job.progress,
            )
        except asyncio.CancelledError:
            if previous is None:
                self._failed[key] = "The download was cancelled. Press Refresh now to try again."
        except DataError as exc:
            await self._failure(key, folder, str(exc), previous)
        except Exception as exc:
            log.exception("download of %s failed", name)
            await self._failure(key, folder, f"{type(exc).__name__}: {exc}", previous)
        finally:
            self._jobs.pop(key, None)
        with contextlib.suppress(Exception):
            await self.done(key, name)

    async def _failure(self, key: str, folder: Path, reason: str, previous: dl.Meta | None) -> None:
        reason = reason.strip().rstrip(".")
        if previous is not None:
            await asyncio.to_thread(dl.note_failure, folder, reason, self.now())
        else:
            self._failed[key] = f"The download failed: {reason}."

    async def close(self) -> None:
        tasks = [job.task for job in self._jobs.values() if job.task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _nothing(_key: str, _name: str) -> None:
    return None
