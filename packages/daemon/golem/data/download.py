"""A data file on the web, downloaded by the daemon under the rules of ``web_fetch``.

The data engine never goes on the network: it stays locked and reads the local copy this
module writes. The rules are those of :mod:`golem.tools.web`, reused as they are:

- ``https`` only (``_checked`` with a narrower list of schemes);
- a host with a loopback, private, link-local or reserved address is refused, unless
  ``[web] allow_private`` (``_guard``, which looks at every address the name resolves to);
- a redirect is followed only on the same host, and each hop is checked again;
- the size is capped: ``Content-Length`` is read first, and the stream stops when it goes over.

The file is written to a temporary name and renamed into place, so a reader never sees half
of it and a cancelled download leaves nothing behind. A ``.gz`` file is unpacked, and so is a
``.zip`` that holds exactly one CSV, Parquet or JSON file; any other archive is refused. What
was fetched (time, size, ETag, Last-Modified) is kept in ``download.json`` next to the copy.
"""

from __future__ import annotations

import asyncio
import contextlib
import gzip
import json
import os
import re
import shutil
import threading
import uuid
import zipfile
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any, cast
from urllib.parse import unquote, urljoin, urlsplit

import httpx

from golem.data.types import DataError
from golem.net_tls import tls_context

if TYPE_CHECKING:
    from golem.tools.registry import Network


META_FILE = "download.json"
"""The small file next to a copy that says where it came from and when."""
CHUNK = 256 * 1024
PROGRESS_STEP = 0.25
"""Seconds between two progress reports, so a fast download does not flood the clients."""
_SIZES = {"b": 1, "kb": 10**3, "mb": 10**6, "gb": 10**9, "tb": 10**12}
_BINARY_SIZES = {"kib": 2**10, "mib": 2**20, "gib": 2**30, "tib": 2**40}
_EXTENSIONS = {
    ".csv": "csv",
    ".tsv": "tsv",
    ".parquet": "parquet",
    ".json": "json",
    ".jsonl": "jsonl",
    ".ndjson": "jsonl",
}
_TYPES = {
    "text/csv": "csv",
    "application/csv": "csv",
    "text/tab-separated-values": "tsv",
    "application/json": "json",
    "text/json": "json",
    "application/x-ndjson": "jsonl",
    "application/jsonl": "jsonl",
    "application/vnd.apache.parquet": "parquet",
    "application/x-parquet": "parquet",
    "application/parquet": "parquet",
}
_ARCHIVES = (".tar", ".tgz", ".tar.gz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz", ".7z", ".rar")
_WRONG = "golem reads CSV, TSV, Parquet and JSON files (and a .gz or .zip of one of them)"


class Refused(DataError):
    """The address, the host or the file is not one golem downloads. The text says why."""


@dataclass(frozen=True, slots=True)
class Rules:
    """What a download may reach. Production uses ``[web]``; a test widens it."""

    allow_private: bool = False
    schemes: tuple[str, ...] = ("https",)
    """``https`` only. A test may add ``http`` to reach a server on 127.0.0.1."""
    timeout: float = 20.0


@dataclass(frozen=True, slots=True)
class UrlInfo:
    """What a ``HEAD`` says about an address, before anything is downloaded."""

    kind: str
    size: int | None
    host: str


@dataclass(frozen=True, slots=True)
class Meta:
    """What ``download.json`` holds."""

    url: str
    file: str
    kind: str
    size: int
    downloaded_at: str
    checked_at: str
    etag: str | None = None
    last_modified: str | None = None
    failed_at: str | None = None
    error: str | None = None
    """Why the last refresh failed, such as ``404 Not Found``. None after a good one."""

    def to_json(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.__dataclass_fields__}


@dataclass(slots=True)
class Progress:
    """Bytes written so far and, when the server said, how many to expect."""

    done: int = 0
    total: int | None = None
    at: float = 0.0
    report: Callable[[int, int | None], None] | None = field(default=None, repr=False)

    def add(self, count: int, now: float) -> None:
        self.done += count
        if self.report is not None and now - self.at >= PROGRESS_STEP:
            self.at = now
            self.report(self.done, self.total)


def parse_size(text: str) -> int:
    """``"2GB"`` as bytes. Raises ``ValueError`` for anything else."""
    found = re.fullmatch(r"(\d+(?:\.\d+)?)\s?([A-Za-z]+)", text.strip())
    unit = found.group(2).lower() if found else ""
    factor = _SIZES.get(unit) or _BINARY_SIZES.get(unit)
    if found is None or factor is None:
        raise ValueError(f"{text!r} is not a size such as 2GB")
    return int(float(found.group(1)) * factor)


def human(size: int) -> str:
    """``184 MB``, with the decimal units a download page shows."""
    value = float(size)
    for unit in ("B", "kB", "MB", "GB", "TB"):
        if value < 1000 or unit == "TB":
            text = f"{value:.0f}" if unit == "B" or value >= 100 else f"{value:.1f}"
            return f"{text} {unit}"
        value /= 1000
    return f"{size} B"


def short_url(url: str, limit: int = 48) -> str:
    """An address cut to ``limit`` characters with an ellipsis, for one line of text."""
    return url if len(url) <= limit else f"{url[: limit - 1]}…"


_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def when_text(stamp: str, now: datetime) -> str:
    """A time in a person's words: ``today 06:00``, ``yesterday 06:00``, ``27 Nov 06:00``."""
    at = datetime.fromisoformat(stamp).astimezone(now.tzinfo)
    clock = f"{at:%H:%M}"
    days = (now.date() - at.date()).days
    if days == 0:
        return f"today {clock}"
    if days == 1:
        return f"yesterday {clock}"
    return f"{at.day} {_MONTHS[at.month - 1]} {clock}"


def date_time_text(stamp: str) -> str:
    """The time as a model reads it, with no word that needs a clock: ``27 Nov 06:00``."""
    at = datetime.fromisoformat(stamp)
    return f"{at.day} {_MONTHS[at.month - 1]} {at:%H:%M}"


def plain_url(url: str, limit: int = 48) -> str:
    """An address with no query or fragment (which may hold a token), cut for one line."""
    parts = urlsplit(url)
    return short_url(f"{parts.scheme}://{parts.netloc}{parts.path}", limit)


# -- the copy and its record ----------------------------------------------------------------


def read_meta(folder: Path) -> Meta | None:
    """The record of the copy in ``folder``, or None when there is no good copy."""
    try:
        raw = cast(dict[str, Any], json.loads((folder / META_FILE).read_text(encoding="utf-8")))
        meta = Meta(
            url=str(raw["url"]),
            file=str(raw["file"]),
            kind=str(raw["kind"]),
            size=int(raw["size"]),
            downloaded_at=str(raw["downloaded_at"]),
            checked_at=str(raw["checked_at"]),
            etag=_maybe(raw.get("etag")),
            last_modified=_maybe(raw.get("last_modified")),
            failed_at=_maybe(raw.get("failed_at")),
            error=_maybe(raw.get("error")),
        )
    except (OSError, ValueError, TypeError, KeyError):
        return None
    if Path(meta.file).name != meta.file or not (folder / meta.file).is_file():
        return None
    return meta


def _maybe(value: object) -> str | None:
    return None if value is None else str(value)


def write_meta(folder: Path, meta: Meta) -> None:
    """Replace the record in one step."""
    temporary = folder / f".{META_FILE}.{uuid.uuid4().hex}"
    try:
        temporary.write_text(json.dumps(meta.to_json(), indent=2), encoding="utf-8")
        os.replace(temporary, folder / META_FILE)
    finally:
        temporary.unlink(missing_ok=True)


def note_failure(folder: Path, reason: str, now: datetime) -> Meta | None:
    """Keep the last good copy and write down why the refresh failed. None: there is no copy."""
    meta = read_meta(folder)
    if meta is None:
        return None
    noted = replace(meta, failed_at=now.isoformat(), error=reason)
    write_meta(folder, noted)
    return noted


def copy_of(folder: Path, meta: Meta) -> Path:
    return folder / meta.file


# -- reading an address ---------------------------------------------------------------------


def _kind_of(url: str, content_type: str | None) -> tuple[str | None, str | None]:
    """The kind of file an address is, and how it is packed (``gz``, ``zip`` or None).

    The extension decides. When it says nothing the ``Content-Type`` does.
    """
    path = unquote(urlsplit(url).path).lower()
    if path.endswith(_ARCHIVES):
        return None, "archive"
    packed: str | None = None
    if path.endswith(".gz"):
        packed, path = "gz", path[:-3]
    elif path.endswith(".zip"):
        return "zip", "zip"
    kind = _EXTENSIONS.get(PurePosixPath(path).suffix)
    if kind is None and content_type:
        kind = _TYPES.get(content_type.split(";")[0].strip().lower())
    return kind, packed


def _refuse_kind(url: str, content_type: str | None) -> Refused:
    name = PurePosixPath(unquote(urlsplit(url).path)).name or url
    if name.lower().endswith(_ARCHIVES):
        return Refused(
            f"{name} is an archive with several files in it. golem unpacks a .gz or a .zip of "
            "one file; download and unpack this one yourself, then add the file."
        )
    seen = f" ({content_type.split(';')[0].strip()})" if content_type else ""
    return Refused(f"golem cannot tell what {name} is{seen}. {_WRONG}.")


def _public_reason(response: httpx.Response) -> str:
    return f"{response.status_code} {response.reason_phrase}".strip()


@contextlib.asynccontextmanager
async def _hops(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    headers: dict[str, str],
    rules: Rules,
    network: Network,
) -> AsyncGenerator[httpx.Response]:
    """The final response of ``url``. A redirect is followed on the same host only."""
    from golem.tools.web import MAX_REDIRECTS, pinned_stream

    host = urlsplit(url).hostname
    for _ in range(MAX_REDIRECTS + 1):
        addresses = await _vet(url, rules, network)
        async with pinned_stream(client, method, url, addresses, headers=headers) as response:
            if response.is_redirect and "location" in response.headers:
                target = _vet_url(urljoin(url, response.headers["location"]), rules)
                if urlsplit(target).hostname != host:
                    raise Refused(
                        f"{url} redirects to {urlsplit(target).hostname}, another host. "
                        "golem only follows a redirect on the same host; use the final "
                        "address instead."
                    )
                url = target
                continue
            yield response
            return
    raise Refused(f"More than {MAX_REDIRECTS} redirects from {url}.")


def _vet_url(raw: str, rules: Rules) -> str:
    # Imported here: the tool registry imports the data sources, which import this module.
    from golem.tools.registry import ToolError
    from golem.tools.web import _checked  # pyright: ignore[reportPrivateUsage]

    try:
        return _checked(raw, rules.schemes)
    except ToolError as exc:
        raise Refused(_sentence(str(exc))) from exc


async def _vet(url: str, rules: Rules, network: Network) -> list[str]:
    from golem.tools.registry import ToolError
    from golem.tools.web import guard_public

    try:
        return await guard_public(url, allow_private=rules.allow_private, resolve=network.resolve)
    except ToolError as exc:
        raise Refused(_sentence(str(exc))) from exc


def _sentence(text: str) -> str:
    text = text.replace("set [web] allow_private = true to allow it", "")
    text = text.rstrip("; ").rstrip()
    return text[:1].upper() + text[1:] + ("" if text.endswith(".") else ".")


def _client(rules: Rules, network: Network) -> httpx.AsyncClient:
    from golem.tools.web import USER_AGENT

    return httpx.AsyncClient(
        transport=network.transport,
        follow_redirects=False,
        timeout=rules.timeout,
        headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"},
        trust_env=False,
        verify=tls_context(),
    )


def _size_of(response: httpx.Response) -> int | None:
    ranged = response.headers.get("content-range", "")
    found = re.fullmatch(r"bytes\s+\d+-\d+/(\d+)", ranged.strip())
    if found:
        return int(found.group(1))
    length = response.headers.get("content-length", "")
    return int(length) if length.isdigit() and response.status_code != 206 else None


async def check(url: str, *, cap: int, rules: Rules, network: Network) -> UrlInfo:
    """What ``url`` is, how big, and on which host. Nothing is downloaded.

    A ``HEAD`` request. A server that does not answer it gets a ``GET`` of the first byte
    instead, under the same rules. Raises :class:`Refused` with a sentence.
    """
    url = _vet_url(url, rules)
    host = urlsplit(url).hostname or ""
    try:
        async with _client(rules, network) as client:
            async with _hops(client, "HEAD", url, {}, rules, network) as response:
                answered = response.status_code < 400
                found = response if answered else None
                info = _read(url, found, cap, host) if found is not None else None
            if info is None:
                headers = {"Range": "bytes=0-0"}
                async with _hops(client, "GET", url, headers, rules, network) as response:
                    if response.status_code >= 400:
                        raise Refused(f"{url} answered {_public_reason(response)}.")
                    info = _read(url, response, cap, host)
    except httpx.HTTPError as exc:
        raise Refused(f"Cannot reach {host}: {_why(exc)}.") from exc
    return info


def _read(url: str, response: httpx.Response, cap: int, host: str) -> UrlInfo:
    content_type = response.headers.get("content-type")
    kind, _packed = _kind_of(url, content_type)
    if kind is None:
        raise _refuse_kind(url, content_type)
    size = _size_of(response)
    if size is not None and size > cap:
        raise _too_big(size, cap)
    return UrlInfo(kind=kind, size=size, host=host)


def _too_big(size: int | None, cap: int) -> Refused:
    shown = "more than" if size is None else human(size)
    return Refused(
        f"The file is {shown}, over the limit of {human(cap)}. "
        "Raise [data] max_download in config.toml to download it."
    )


def _why(exc: Exception) -> str:
    return str(exc) or type(exc).__name__


# -- downloading ----------------------------------------------------------------------------


async def download(
    url: str,
    folder: Path,
    stem: str,
    *,
    cap: int,
    rules: Rules,
    network: Network,
    now: Callable[[], datetime],
    previous: Meta | None = None,
    progress: Progress | None = None,
) -> Meta:
    """Download ``url`` into ``folder`` as ``<stem>.<kind>`` and record it.

    With a ``previous`` copy the request asks only for a newer one (``If-None-Match`` and
    ``If-Modified-Since``), and a ``304`` answer keeps the copy and only moves its check time.
    Raises :class:`Refused` for a refused address, file or size, and :class:`DataError` for a
    server that failed. Cancelling removes the temporary files.
    """
    url = _vet_url(url, rules)
    progress = progress or Progress()
    folder.mkdir(parents=True, exist_ok=True)
    temporary = folder / f".part-{uuid.uuid4().hex}"
    stop = threading.Event()
    try:
        async with _client(rules, network) as client:
            headers = _conditions(previous, folder)
            async with _hops(client, "GET", url, headers, rules, network) as response:
                if response.status_code == 304 and previous is not None:
                    kept = replace(
                        previous, checked_at=now().isoformat(), failed_at=None, error=None
                    )
                    write_meta(folder, kept)
                    return kept
                if response.status_code >= 400:
                    raise Refused(f"{_public_reason(response)}")
                content_type = response.headers.get("content-type")
                kind, packed = _kind_of(url, content_type)
                if kind is None:
                    raise _refuse_kind(url, content_type)
                total = _size_of(response)
                if total is not None and total > cap:
                    raise _too_big(total, cap)
                progress.total = total
                await _stream(response, temporary, cap, progress)
        if packed is not None:
            kind = await asyncio.to_thread(_unpack, temporary, packed, kind, cap, stop)
        else:
            kind = await asyncio.to_thread(_confirm, temporary, kind)
        return await asyncio.to_thread(
            _keep, temporary, folder, stem, kind, url, response, now(), previous
        )
    except httpx.HTTPError as exc:
        raise DataError(f"Cannot reach {urlsplit(url).hostname}: {_why(exc)}.") from exc
    finally:
        stop.set()
        temporary.unlink(missing_ok=True)


def _conditions(previous: Meta | None, folder: Path) -> dict[str, str]:
    if previous is None or not (folder / previous.file).is_file():
        return {}
    found: dict[str, str] = {}
    if previous.etag:
        found["If-None-Match"] = previous.etag
    if previous.last_modified:
        found["If-Modified-Since"] = previous.last_modified
    return found


async def _stream(response: httpx.Response, target: Path, cap: int, progress: Progress) -> None:
    """Write the body to ``target``, and stop with a refusal the moment it passes ``cap``."""
    loop = asyncio.get_running_loop()
    written = 0
    with target.open("wb") as handle:
        async for chunk in response.aiter_bytes():
            written += len(chunk)
            if written > cap:
                raise _too_big(None, cap)
            handle.write(chunk)
            progress.add(len(chunk), loop.time())
    if progress.report is not None:
        progress.report(written, progress.total)


def _confirm(path: Path, kind: str) -> str:
    """The kind a plain file turns out to be. A Parquet file must start with ``PAR1``."""
    if kind == "zip":  # pragma: no cover - a .zip is unpacked first
        raise Refused("golem could not read the zip file.")
    if kind == "parquet":
        with path.open("rb") as handle:
            if handle.read(4) != b"PAR1":
                raise Refused("The file is not a Parquet file, although its name says so.")
    return kind


def _unpack(path: Path, packed: str, kind: str, cap: int, stop: threading.Event) -> str:
    """Unpack ``path`` in place: a gzip file of a ``kind`` file, or a zip with one data file."""
    out = path.with_name(f"{path.name}.unpacked")
    try:
        if packed == "gz":
            _gunzip(path, out, cap, stop)
        else:
            kind = _unzip(path, out, cap, stop)
        os.replace(out, path)
        return _confirm(path, kind)
    finally:
        out.unlink(missing_ok=True)


def _gunzip(path: Path, out: Path, cap: int, stop: threading.Event) -> None:
    try:
        with gzip.open(path, "rb") as source:
            _copy_capped(source, out, cap, stop)
    except (OSError, EOFError) as exc:
        raise Refused(f"The file is not a valid gzip file: {_why(exc)}.") from exc


def _copy_capped(source: Any, out: Path, cap: int, stop: threading.Event) -> None:
    """Copy ``source`` to ``out`` and refuse past ``cap`` bytes, so a bomb cannot fill the disk."""
    written = 0
    with out.open("wb") as handle:
        while chunk := source.read(CHUNK):
            if stop.is_set():
                raise asyncio.CancelledError
            written += len(chunk)
            if written > cap:
                raise _too_big(None, cap)
            handle.write(chunk)


def _unzip(path: Path, out: Path, cap: int, stop: threading.Event) -> str:
    try:
        with zipfile.ZipFile(path) as archive:
            files = [
                item
                for item in archive.infolist()
                if not item.is_dir() and not item.filename.startswith("__MACOSX/")
            ]
            if len(files) != 1:
                raise Refused(
                    f"The zip file holds {len(files)} files. golem unpacks a zip with exactly "
                    "one CSV, Parquet or JSON file; unpack this one yourself and add the files."
                )
            item = files[0]
            kind = _EXTENSIONS.get(PurePosixPath(item.filename.lower()).suffix)
            if kind is None:
                raise Refused(
                    f"The file in the zip, {item.filename}, is not a data file. {_WRONG}."
                )
            if item.file_size > cap:
                raise _too_big(item.file_size, cap)
            with archive.open(item) as source:
                _copy_capped(source, out, cap, stop)
            return kind
    except zipfile.BadZipFile as exc:
        raise Refused("The file is not a valid zip file.") from exc


def _keep(
    temporary: Path,
    folder: Path,
    stem: str,
    kind: str,
    url: str,
    response: httpx.Response,
    now: datetime,
    previous: Meta | None,
) -> Meta:
    suffix = {"jsonl": "jsonl", "tsv": "tsv"}.get(kind, kind)
    name = f"{stem}.{suffix}"
    target = folder / name
    os.replace(temporary, target)
    if previous is not None and previous.file != name:
        (folder / previous.file).unlink(missing_ok=True)
    stamp = now.isoformat()
    meta = Meta(
        url=url,
        file=name,
        kind=kind,
        size=target.stat().st_size,
        downloaded_at=stamp,
        checked_at=stamp,
        etag=response.headers.get("etag"),
        last_modified=response.headers.get("last-modified"),
    )
    write_meta(folder, meta)
    return meta


def remove_copy(folder: Path) -> None:
    """Delete a source's downloads, with the source."""
    shutil.rmtree(folder, ignore_errors=True)


# -- when a refresh is due ------------------------------------------------------------------

_EVERY = {"daily": 86_400, "weekly": 7 * 86_400}


def is_due(refresh: str | None, last: datetime | None, now: datetime) -> bool:
    """True when a source set to ``daily`` or ``weekly`` should be fetched again.

    ``last`` is when it was last tried: a download, a check that found nothing new, or a
    failure, so a source that fails is tried again on the next period, not every minute.
    """
    if refresh not in _EVERY:
        return False
    if last is None:
        return True
    return (now - last).total_seconds() >= _EVERY[refresh]
