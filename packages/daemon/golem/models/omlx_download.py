"""golem's own download of an MLX model from Hugging Face, over plain HTTPS.

oMLX's downloader uses Xet, which gets almost nothing through a corporate proxy such as
Zscaler. golem lists the repo's files with the Hugging Face API and fetches each one from
``/resolve/<sha>/<file>`` with httpx (redirects to the CDN followed), straight into oMLX's
models folder as ``<folder>/<org>/<repo>/<file>``.

* The revision is pinned: the repo's commit ``sha`` is read once and every file comes from it.
* A file is written to ``<file>.part`` and renamed when complete. A stopped or failed download
  keeps its ``.part`` files, and the next one resumes them with a ``Range`` request.
* ``config.json`` goes last, so a half-done folder is not taken for a model.
* No bytes for ``stall`` seconds (2 minutes) is said in the status and the download keeps
  waiting. After ``give_up`` seconds (10 minutes) with no bytes the download fails, keeping
  its ``.part`` files for the next try.
* Every failure is one plain sentence, never a stack.

``HF_ENDPOINT`` replaces ``https://huggingface.co`` (the variable Hugging Face's own tools read).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast
from urllib.parse import quote

import httpx

log = logging.getLogger(__name__)

HF_ENDPOINT = "https://huggingface.co"
STALL_SECONDS = 120.0
GIVE_UP_SECONDS = 600.0
_CHUNK = 1 << 20
_SPACE_MARGIN = 1.05
_RETRIES = 3
_SPEED_WINDOW = 5.0

# Called with (bytes done, bytes total, status text).
Progress = Callable[[int, int, str], None]


class DownloadError(Exception):
    """The download cannot go on. The message is one plain sentence."""


@dataclass(frozen=True, slots=True)
class RepoFile:
    name: str
    size: int | None


def endpoint() -> str:
    return os.environ.get("HF_ENDPOINT", "").strip().rstrip("/") or HF_ENDPOINT


def short_reason(exc: BaseException) -> str:
    """One short line for an exception: its first line, cut at 120 characters."""
    lines = str(exc).strip().splitlines()
    text = lines[0].strip() if lines else ""
    return (text or type(exc).__name__)[:120]


def _unreachable(exc: BaseException) -> DownloadError:
    return DownloadError(f"Hugging Face could not be reached: {short_reason(exc)}")


def _headers(token: str | None) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"} if token else {}


def _refused(response: httpx.Response, repo: str, token: str | None) -> DownloadError | None:
    code = response.status_code
    if code == 404:
        return DownloadError(f"There is no model {repo} on Hugging Face.")
    if code in (401, 403):
        hint = "The token was refused." if token else "Set HF_TOKEN to a token that may read it."
        return DownloadError(f"Hugging Face does not let golem read {repo}. {hint}")
    if code >= 400:
        return DownloadError(f"Hugging Face answered HTTP {code} for {repo}.")
    return None


def _safe_name(name: str) -> bool:
    parts = Path(name).parts
    return bool(parts) and not Path(name).is_absolute() and ".." not in parts and "." not in parts


async def list_files(
    client: httpx.AsyncClient, repo: str, token: str | None
) -> tuple[str, list[RepoFile]]:
    """``(revision sha, files)`` of the repo's main branch; sizes when Hugging Face says them."""
    url = f"{endpoint()}/api/models/{quote(repo, safe='/')}"
    try:
        response = await client.get(
            url, params={"blobs": "true"}, headers=_headers(token), timeout=30.0
        )
    except httpx.HTTPError as exc:
        raise _unreachable(exc) from exc
    problem = _refused(response, repo, token)
    if problem is not None:
        raise problem
    try:
        body: object = response.json()
    except ValueError as exc:
        raise DownloadError("Hugging Face answered in a form golem does not know.") from exc
    data = cast("dict[str, Any]", body) if isinstance(body, dict) else {}
    sha = data.get("sha")
    siblings = data.get("siblings")
    if not isinstance(sha, str) or not sha or not isinstance(siblings, list):
        raise DownloadError("Hugging Face answered in a form golem does not know.")
    files: list[RepoFile] = []
    for item in cast("list[object]", siblings):
        entry = cast("dict[str, Any]", item) if isinstance(item, dict) else {}
        name = entry.get("rfilename")
        if not isinstance(name, str) or not name or name == ".gitattributes":
            continue
        if not _safe_name(name):
            raise DownloadError(f"{repo} has a file name golem will not write: {name}")
        size = entry.get("size")
        ok = isinstance(size, int) and not isinstance(size, bool) and size >= 0
        files.append(RepoFile(name, size if ok else None))
    if not files:
        raise DownloadError(f"{repo} has no files on Hugging Face.")
    # config.json last: oMLX takes a folder with one for a finished model.
    files.sort(key=lambda f: (f.name == "config.json", f.name))
    return sha, files


def _free_bytes(path: Path) -> int | None:
    while not path.exists() and path != path.parent:
        path = path.parent
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return None


class Downloader:
    """Downloads one repo into ``dest``. ``clock`` and the waits are replaced in tests."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        token: str | None = None,
        progress: Progress,
        stall: float = STALL_SECONDS,
        give_up: float = GIVE_UP_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = client
        self._token = token
        self._progress = progress
        self._stall = stall
        self._give_up = give_up
        self._clock = clock
        self._done = 0
        self._total = 0
        self._marks: list[tuple[float, int]] = []
        self._sent = float("-inf")

    async def run(self, repo: str, dest: Path) -> None:
        sha, files = await list_files(self._client, repo, self._token)
        sizes = await self._sizes(repo, sha, files)
        await asyncio.to_thread(dest.mkdir, parents=True, exist_ok=True)
        self._total = sum(sizes.values())
        self._done = sum(self._have(dest, f.name, sizes[f.name]) for f in files)
        free = _free_bytes(dest)
        need = self._total - self._done
        if free is not None and free < need * _SPACE_MARGIN:
            raise DownloadError(
                f"Not enough disk space: {free / 1e9:.1f} GB free, {need / 1e9:.1f} GB needed."
            )
        self._send("downloading", force=True)
        for file in files:
            await self._fetch(repo, sha, file.name, sizes[file.name], dest)
        self._send("downloading", force=True)

    async def _sizes(self, repo: str, sha: str, files: list[RepoFile]) -> dict[str, int]:
        """Each file's size: from the listing, else from a ``HEAD`` of the file."""
        sizes: dict[str, int] = {}
        for file in files:
            if file.size is not None:
                sizes[file.name] = file.size
                continue
            try:
                response = await self._client.head(
                    self._url(repo, sha, file.name),
                    headers=_headers(self._token),
                    follow_redirects=True,
                    timeout=30.0,
                )
            except httpx.HTTPError as exc:
                raise _unreachable(exc) from exc
            problem = _refused(response, repo, self._token)
            if problem is not None:
                raise problem
            length = response.headers.get("content-length", "")
            sizes[file.name] = int(length) if length.isdigit() else 0
        return sizes

    def _url(self, repo: str, sha: str, name: str) -> str:
        return f"{endpoint()}/{quote(repo, safe='/')}/resolve/{sha}/{quote(name, safe='/')}"

    def _have(self, dest: Path, name: str, size: int) -> int:
        """The bytes of ``name`` already on disk: all of it when finished, else its ``.part``."""
        final = dest / name
        with contextlib.suppress(OSError):
            if final.is_file() and (size == 0 or final.stat().st_size == size):
                return size
        part = final.with_name(final.name + ".part")
        with contextlib.suppress(OSError):
            if part.is_file():
                return min(part.stat().st_size, size) if size else part.stat().st_size
        return 0

    async def _fetch(self, repo: str, sha: str, name: str, size: int, dest: Path) -> None:
        final = dest / name
        part = final.with_name(final.name + ".part")
        if self._have(dest, name, size) == size and final.is_file():
            return
        await asyncio.to_thread(final.parent.mkdir, parents=True, exist_ok=True)
        failures = 0
        while True:
            try:
                await self._stream(repo, sha, name, size, part)
                break
            except (httpx.TransportError, httpx.DecodingError) as exc:
                failures += 1
                log.info("omlx download %s/%s attempt %d failed: %s", repo, name, failures, exc)
                if failures >= _RETRIES:
                    raise _unreachable(exc) from exc
                await asyncio.sleep(min(2.0 * failures, 5.0))
        await asyncio.to_thread(os.replace, part, final)

    async def _stream(self, repo: str, sha: str, name: str, size: int, part: Path) -> None:
        have = part.stat().st_size if part.is_file() else 0
        if size and have > size:
            part.unlink()
            have = 0
        headers = _headers(self._token)
        if have:
            headers["Range"] = f"bytes={have}-"
        url = self._url(repo, sha, name)
        async with self._client.stream(
            "GET",
            url,
            headers=headers,
            follow_redirects=True,
            timeout=httpx.Timeout(30.0, read=self._give_up + 30.0),
        ) as response:
            if response.status_code == 416 and have and (not size or have == size):
                return  # the .part already holds the whole file
            if response.status_code == 416:
                part.unlink()
                raise httpx.ReadError("the partial file did not fit; starting it again")
            problem = _refused(response, repo, self._token)
            if problem is not None:
                raise problem
            if have and response.status_code != 206:
                # The server ignored Range and sends it all: start the file again.
                self._done -= have
                have = 0
            mode = "ab" if have else "wb"
            with part.open(mode) as out:
                async for chunk in self._chunks(response):
                    await asyncio.to_thread(out.write, chunk)
                    self._done += len(chunk)
                    self._send("downloading")
        written = part.stat().st_size
        if size and written != size:
            self._done -= written
            part.unlink()
            raise httpx.ReadError(f"{name} came short: {written} of {size} bytes")

    async def _chunks(self, response: httpx.Response) -> AsyncIterator[bytes]:
        """The body's chunks. Silence is said at ``stall`` seconds and ends at ``give_up``."""
        chunks = response.aiter_bytes(_CHUNK)
        waited = 0.0
        pending: asyncio.Task[bytes | None] | None = None
        try:
            while True:
                if pending is None:
                    pending = asyncio.ensure_future(_next(chunks))
                done, _ = await asyncio.wait({pending}, timeout=self._stall)
                if not done:
                    waited += self._stall
                    if waited >= self._give_up:
                        raise DownloadError(
                            f"No data for {_minutes(waited)}. Stopped; try again to resume."
                        )
                    self._send(
                        f"No data for {_minutes(waited)}. "
                        "Your network may be slow or blocking Hugging Face.",
                        force=True,
                    )
                    continue
                waited = 0.0
                task, pending = pending, None
                chunk = task.result()
                if chunk is None:
                    return
                yield chunk
        finally:
            if pending is not None:
                pending.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await pending

    def _send(self, text: str, *, force: bool = False) -> None:
        now = self._clock()
        self._marks.append((now, self._done))
        while len(self._marks) > 1 and now - self._marks[0][0] > _SPEED_WINDOW:
            self._marks.pop(0)
        if not force and now - self._sent < 0.25:
            return
        self._sent = now
        status = text
        if text == "downloading":
            status = _speed_text(self._marks, self._done, self._total)
        self._progress(self._done, self._total, status)


async def _next(chunks: AsyncIterator[bytes]) -> bytes | None:
    try:
        return await anext(chunks)
    except StopAsyncIteration:
        return None


def _minutes(seconds: float) -> str:
    whole = int(seconds // 60)
    if whole >= 1:
        return f"{whole} minute{'s' if whole != 1 else ''}"
    return f"{int(seconds)} seconds"


def _speed_text(marks: list[tuple[float, int]], done: int, total: int) -> str:
    """``downloading · 5.0 MB/s · 1 min 30 s left`` from the recent marks."""
    parts = ["downloading"]
    first, last = marks[0], marks[-1]
    span = last[0] - first[0]
    rate = (last[1] - first[1]) / span if span > 0 else 0.0
    if rate > 0:
        parts.append(f"{rate / 1e6:.1f} MB/s")
        left = int((total - done) / rate) if total > done else 0
        if left > 0:
            parts.append(
                f"{left // 60} min {left % 60:02d} s left" if left >= 60 else f"{left} s left"
            )
    return " · ".join(parts)
