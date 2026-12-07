"""URL sources: golem downloads the file under the rules of web_fetch, the engine reads the copy.

Nothing here reaches the real network. A small HTTP server runs on 127.0.0.1 in a thread.
Most tests give the downloader a transport that sends every request there, whatever host and
scheme the address names, and a resolver that says the host is public, so the real rules
(https only, public addresses, same-host redirects, the size cap) are the ones under test.
"""

from __future__ import annotations

import asyncio
import gzip
import io
import ipaddress
import json
import threading
import zipfile
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, cast

import duckdb
import httpx
import pytest
from test_server import HELLO, RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.config import DataSettings, DataSourceSettings
from golem.data import download as dl
from golem.data.client import DataWorker, Timing
from golem.data.engine import Limits, Source
from golem.data.sources import DataSources
from golem.data.tools import download_line
from golem.data.types import DataError, SourceSpec
from golem.paths import GolemPaths
from golem.server.dispatcher import INVALID_PARAMS
from golem.tools.registry import Network

FAST = Timing(backoff_first=0.05, backoff_max=0.2, kill_after=0.3, stop_seconds=1.0)
HOST = "data.example.test"
URL = f"https://{HOST}/trips.csv"
CSV = b"id,city\n1,Prague\n2,Brno\n3,Plzen\n"
NOW = datetime(2026, 11, 29, 6, 0, tzinfo=UTC)


# -- a small web server --------------------------------------------------------------------


@dataclass
class Reply:
    body: bytes = b""
    status: int = 200
    headers: dict[str, str] = field(default_factory=dict[str, str])
    length: bool = True
    """False: no Content-Length, so the body ends when the connection closes."""
    declared: int | None = None
    """A Content-Length that says more than the body holds."""
    head: int | None = None
    """The status of a HEAD request, when it is not the same as for GET."""
    hold: threading.Event | None = None
    """The server sends the first chunk, then waits for this event."""


class Site:
    def __init__(self) -> None:
        self.routes: dict[str, Reply] = {}
        self.seen: list[tuple[str, str, dict[str, str]]] = []
        site = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _answer(self, send_body: bool) -> None:
                headers = {k.lower(): v for k, v in self.headers.items()}
                site.seen.append((self.command, self.path, headers))
                reply = site.routes.get(self.path)
                if reply is None:
                    reply = Reply(b"not here", 404)
                status = reply.status
                if self.command == "HEAD" and reply.head is not None:
                    status = reply.head
                etag = reply.headers.get("ETag")
                if etag and headers.get("if-none-match") == etag:
                    status = 304
                self.send_response(status)
                for name, value in reply.headers.items():
                    self.send_header(name, value)
                if status == 304:
                    self.end_headers()
                    return
                if reply.length:
                    size = reply.declared if reply.declared is not None else len(reply.body)
                    self.send_header("Content-Length", str(size))
                self.end_headers()
                if not send_body or status in (204, 304):
                    return
                try:
                    if reply.hold is not None:
                        self.wfile.write(reply.body[:1000])
                        self.wfile.flush()
                        reply.hold.wait(10)
                        return
                    self.wfile.write(reply.body)
                except (BrokenPipeError, ConnectionResetError):
                    return

            def do_GET(self) -> None:
                self._answer(True)

            def do_HEAD(self) -> None:
                self._answer(False)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = int(self.server.server_address[1])
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self) -> Site:
        self.thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        for reply in self.routes.values():
            if reply.hold is not None:
                reply.hold.set()
        self.server.shutdown()
        self.server.server_close()

    def add(self, path: str, body: bytes = b"", **options: Any) -> Reply:
        reply = Reply(body, **options)
        self.routes[path] = reply
        return reply

    def requests(self, method: str) -> list[str]:
        return [path for verb, path, _ in self.seen if verb == method]


class ToSite(httpx.AsyncBaseTransport):
    """Sends every request to the local server, whatever the address says."""

    def __init__(self, port: int) -> None:
        self._port = port
        self._inner = httpx.AsyncHTTPTransport()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=self._port)
        return await self._inner.handle_async_request(request)


async def _public(host: str) -> list[str]:
    """Every name is a public host; an address is itself, as the real resolver says."""
    try:
        return [str(ipaddress.ip_address(host.strip("[]")))]
    except ValueError:
        return ["93.184.216.34"]


@pytest.fixture
def site() -> Iterator[Site]:
    with Site() as found:
        yield found


@pytest.fixture
def network(site: Site) -> Network:
    return Network(transport=ToSite(site.port), resolve=_public)


RULES = dl.Rules()
CAP = 1_000_000


def _fetch(
    network: Network,
    folder: Path,
    url: str = URL,
    *,
    cap: int = CAP,
    previous: dl.Meta | None = None,
    rules: dl.Rules = RULES,
    progress: dl.Progress | None = None,
    now: datetime = NOW,
) -> Any:
    return dl.download(
        url,
        folder,
        "trips",
        cap=cap,
        rules=rules,
        network=network,
        now=lambda: now,
        previous=previous,
        progress=progress,
    )


# -- a download ----------------------------------------------------------------------------


async def test_a_download_is_written_recorded_and_leaves_no_temporary_file(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add(
        "/trips.csv",
        CSV,
        headers={"ETag": '"v1"', "Last-Modified": "Fri, 27 Nov 2026 06:00:00 GMT"},
    )
    meta = await _fetch(network, tmp_path / "dl")
    assert (tmp_path / "dl" / "trips.csv").read_bytes() == CSV
    assert (meta.size, meta.kind, meta.etag) == (len(CSV), "csv", '"v1"')
    assert meta.last_modified == "Fri, 27 Nov 2026 06:00:00 GMT"
    assert meta.downloaded_at == NOW.isoformat() == meta.checked_at
    saved = json.loads((tmp_path / "dl" / "download.json").read_text())
    assert saved["url"] == URL and saved["etag"] == '"v1"' and saved["size"] == len(CSV)
    assert sorted(p.name for p in (tmp_path / "dl").iterdir()) == ["download.json", "trips.csv"]
    assert dl.read_meta(tmp_path / "dl") == meta


async def test_the_type_comes_from_the_extension_else_the_content_type(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/export", CSV, headers={"Content-Type": "text/csv; charset=utf-8"})
    meta = await _fetch(network, tmp_path / "dl", f"https://{HOST}/export")
    assert (tmp_path / "dl" / "trips.csv").exists() and meta.kind == "csv"


async def test_a_page_that_is_not_a_data_file_is_refused_with_a_sentence(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/page", b"<html></html>", headers={"Content-Type": "text/html"})
    with pytest.raises(
        dl.Refused, match=r"golem cannot tell what page is .*CSV, TSV, Parquet and JSON"
    ):
        await _fetch(network, tmp_path / "dl", f"https://{HOST}/page")
    assert not (tmp_path / "dl" / "trips.csv").exists()


# -- the refusals --------------------------------------------------------------------------


async def test_http_is_refused_and_the_server_is_never_asked(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/trips.csv", CSV)
    with pytest.raises(dl.Refused, match="Only https URLs can be fetched, not 'http'"):
        await _fetch(network, tmp_path / "dl", f"http://{HOST}/trips.csv")
    with pytest.raises(dl.Refused, match="Only https"):
        await dl.check(f"http://{HOST}/trips.csv", cap=CAP, rules=RULES, network=network)
    assert site.seen == []


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "10.0.0.5", "169.254.169.254", "[::1]"])
async def test_a_private_address_is_refused_without_allow_private(
    site: Site, tmp_path: Path, host: str
) -> None:
    site.add("/trips.csv", CSV)
    network = Network(
        transport=ToSite(site.port)
    )  # the real resolver: nothing is looked up for an IP
    url = f"https://{host}/trips.csv"
    with pytest.raises(dl.Refused, match="private address"):
        await _fetch(network, tmp_path / "dl", url)
    with pytest.raises(dl.Refused, match="private address"):
        await dl.check(url, cap=CAP, rules=RULES, network=network)
    assert site.seen == []


async def test_a_name_that_resolves_to_a_private_address_is_refused(
    site: Site, tmp_path: Path
) -> None:
    async def rebinding(host: str) -> list[str]:
        return ["93.184.216.34", "192.168.1.9"]

    network = Network(transport=ToSite(site.port), resolve=rebinding)
    with pytest.raises(dl.Refused, match="private address"):
        await _fetch(network, tmp_path / "dl")
    assert site.seen == []


async def test_allow_private_reaches_a_local_server_over_plain_http(
    site: Site, tmp_path: Path
) -> None:
    """The test-only switch: [web] allow_private plus http, against the real local server."""
    site.add("/trips.csv", CSV)
    rules = dl.Rules(allow_private=True, schemes=("http", "https"))
    meta = await _fetch(
        Network(), tmp_path / "dl", f"http://127.0.0.1:{site.port}/trips.csv", rules=rules
    )
    assert meta.size == len(CSV)


async def test_a_redirect_to_another_host_is_refused_and_not_followed(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add(
        "/trips.csv", status=302, headers={"Location": "https://elsewhere.example.test/trips.csv"}
    )
    with pytest.raises(dl.Refused, match=r"redirects to elsewhere\.example\.test, another host"):
        await _fetch(network, tmp_path / "dl")
    assert site.requests("GET") == ["/trips.csv"]


async def test_a_redirect_to_http_is_refused(site: Site, network: Network, tmp_path: Path) -> None:
    site.add("/trips.csv", status=302, headers={"Location": f"http://{HOST}/trips.csv"})
    with pytest.raises(dl.Refused, match="Only https"):
        await _fetch(network, tmp_path / "dl")


async def test_a_redirect_on_the_same_host_is_followed(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/old.csv", status=301, headers={"Location": "/trips.csv"})
    site.add("/trips.csv", CSV)
    meta = await _fetch(network, tmp_path / "dl", f"https://{HOST}/old.csv")
    assert meta.size == len(CSV)
    assert site.requests("GET") == ["/old.csv", "/trips.csv"]


async def test_a_file_over_the_cap_is_refused_by_its_content_length_before_a_byte_is_read(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/trips.csv", b"x" * 100, declared=5_000)
    with pytest.raises(dl.Refused, match=r"The file is 5\.0 kB, over the limit of 2\.0 kB"):
        await _fetch(network, tmp_path / "dl", cap=2_000)
    assert not any((tmp_path / "dl").iterdir())


async def test_a_file_over_the_cap_is_cut_off_while_it_streams(
    site: Site, network: Network, tmp_path: Path
) -> None:
    """No Content-Length: the size is only known by counting what arrives."""
    site.add("/trips.csv", b"x" * 100_000, length=False)
    with pytest.raises(dl.Refused, match=r"over the limit of 2\.0 kB.*max_download"):
        await _fetch(network, tmp_path / "dl", cap=2_000)
    assert not any((tmp_path / "dl").iterdir())  # the partial file is gone


async def test_http_errors_say_what_the_server_said(
    site: Site, network: Network, tmp_path: Path
) -> None:
    with pytest.raises(dl.Refused, match="404 Not Found"):
        await _fetch(network, tmp_path / "dl")


# -- gzip and zip --------------------------------------------------------------------------


def _zip(files: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, body in files.items():
            archive.writestr(name, body)
    return out.getvalue()


async def test_a_gzip_file_is_unpacked(site: Site, network: Network, tmp_path: Path) -> None:
    site.add("/trips.csv.gz", gzip.compress(CSV))
    meta = await _fetch(network, tmp_path / "dl", f"https://{HOST}/trips.csv.gz")
    assert (tmp_path / "dl" / "trips.csv").read_bytes() == CSV and meta.kind == "csv"
    assert meta.size == len(CSV)


async def test_a_zip_with_one_data_file_is_unpacked(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/pack.zip", _zip({"inner/2025.parquet": b"PAR1....PAR1"}))
    meta = await _fetch(network, tmp_path / "dl", f"https://{HOST}/pack.zip")
    assert (tmp_path / "dl" / "trips.parquet").read_bytes() == b"PAR1....PAR1"
    assert meta.kind == "parquet"


async def test_a_zip_with_two_files_is_refused(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/pack.zip", _zip({"a.csv": CSV, "b.csv": CSV}))
    with pytest.raises(dl.Refused, match=r"holds 2 files.*exactly one CSV, Parquet or JSON file"):
        await _fetch(network, tmp_path / "dl", f"https://{HOST}/pack.zip")
    assert not any((tmp_path / "dl").iterdir())


async def test_a_zip_of_something_else_is_refused(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/pack.zip", _zip({"notes.txt": b"hello"}))
    with pytest.raises(dl.Refused, match="not a data file"):
        await _fetch(network, tmp_path / "dl", f"https://{HOST}/pack.zip")


async def test_a_tar_archive_is_refused_with_a_sentence(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/pack.tar.gz", b"\x1f\x8b....")
    with pytest.raises(dl.Refused, match="archive with several files"):
        await _fetch(network, tmp_path / "dl", f"https://{HOST}/pack.tar.gz")
    with pytest.raises(dl.Refused, match="archive with several files"):
        await dl.check(f"https://{HOST}/pack.tar.gz", cap=CAP, rules=RULES, network=network)


async def test_a_file_that_unpacks_past_the_cap_is_refused(
    site: Site, network: Network, tmp_path: Path
) -> None:
    """A small download that is a big file once unpacked cannot fill the disk."""
    site.add("/big.csv.gz", gzip.compress(b"a,b\n" + b"1,2\n" * 200_000))
    site.add("/big.zip", _zip({"big.csv": b"a,b\n" + b"1,2\n" * 200_000}))
    for name in ("big.csv.gz", "big.zip"):
        with pytest.raises(dl.Refused, match="over the limit"):
            await _fetch(network, tmp_path / "dl", f"https://{HOST}/{name}", cap=100_000)
        assert not any((tmp_path / "dl").iterdir())


async def test_a_parquet_name_with_other_bytes_is_refused(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/trips.parquet", b"<html>sorry</html>")
    with pytest.raises(dl.Refused, match="not a Parquet file"):
        await _fetch(network, tmp_path / "dl", f"https://{HOST}/trips.parquet")


# -- refreshing ----------------------------------------------------------------------------


async def test_a_refresh_asks_for_a_newer_copy_and_a_304_keeps_the_old_one(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add(
        "/trips.csv",
        CSV,
        headers={"ETag": '"v1"', "Last-Modified": "Fri, 27 Nov 2026 06:00:00 GMT"},
    )
    first = await _fetch(network, tmp_path / "dl")
    later = NOW + timedelta(days=1)
    again = await _fetch(network, tmp_path / "dl", previous=first, now=later)
    sent = site.seen[-1][2]
    assert sent["if-none-match"] == '"v1"'
    assert sent["if-modified-since"] == "Fri, 27 Nov 2026 06:00:00 GMT"
    assert (tmp_path / "dl" / "trips.csv").read_bytes() == CSV
    assert again.downloaded_at == first.downloaded_at  # the copy is as old as before
    assert again.checked_at == later.isoformat()  # only the check time moved


async def test_a_new_copy_replaces_the_old_one(
    site: Site, network: Network, tmp_path: Path
) -> None:
    site.add("/trips.csv", CSV, headers={"ETag": '"v1"'})
    first = await _fetch(network, tmp_path / "dl")
    site.add("/trips.csv", CSV + b"4,Ostrava\n", headers={"ETag": '"v2"'})
    later = NOW + timedelta(days=1)
    again = await _fetch(network, tmp_path / "dl", previous=first, now=later)
    assert (again.etag, again.downloaded_at) == ('"v2"', later.isoformat())
    assert b"Ostrava" in (tmp_path / "dl" / "trips.csv").read_bytes()


async def test_cancelling_removes_the_temporary_file_and_keeps_no_copy(
    site: Site, network: Network, tmp_path: Path
) -> None:
    hold = threading.Event()
    site.add("/trips.csv", b"x" * 5_000, declared=500_000, hold=hold)
    folder = tmp_path / "dl"
    progress = dl.Progress()
    task = asyncio.ensure_future(_fetch(network, folder, progress=progress))
    for _ in range(200):
        await asyncio.sleep(0.02)
        if progress.done > 0:
            break
    assert progress.done > 0 and progress.total == 500_000
    assert any(p.name.startswith(".part-") for p in folder.iterdir())
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    hold.set()
    assert list(folder.iterdir()) == []


def test_a_refresh_is_due_daily_and_weekly() -> None:
    hour = timedelta(hours=1)
    assert dl.is_due("daily", NOW, NOW + 23 * hour) is False
    assert dl.is_due("daily", NOW, NOW + 24 * hour) is True
    assert dl.is_due("weekly", NOW, NOW + 24 * hour * 6) is False
    assert dl.is_due("weekly", NOW, NOW + 24 * hour * 7) is True
    assert dl.is_due(None, NOW, NOW + 24 * hour * 400) is False
    assert dl.is_due("daily", None, NOW) is True


def test_a_time_is_said_in_words() -> None:
    now = datetime(2026, 11, 29, 9, 30, tzinfo=UTC)
    assert dl.when_text("2026-11-29T06:00:00+00:00", now) == "today 06:00"
    assert dl.when_text("2026-11-28T06:00:00+00:00", now) == "yesterday 06:00"
    assert dl.when_text("2026-11-27T06:00:00+00:00", now) == "27 Nov 06:00"
    assert dl.date_time_text("2026-11-27T06:00:00+00:00") == "27 Nov 06:00"
    assert dl.parse_size("2GB") == 2 * 10**9 and dl.parse_size("1.5 MiB") == 1_572_864
    assert dl.human(184_000_000) == "184 MB" and dl.human(1_500) == "1.5 kB"
    assert dl.plain_url("https://h.test/a/b.csv?token=secret#x") == "https://h.test/a/b.csv"
    assert dl.short_url("https://data.example.org/" + "a" * 60).endswith("…")


# -- check ---------------------------------------------------------------------------------


async def test_check_reads_the_headers_and_downloads_nothing(site: Site, network: Network) -> None:
    site.add("/trips.csv", CSV)
    found = await dl.check(URL, cap=CAP, rules=RULES, network=network)
    assert (found.kind, found.size, found.host) == ("csv", len(CSV), HOST)
    assert site.requests("HEAD") == ["/trips.csv"] and site.requests("GET") == []


async def test_check_falls_back_to_a_ranged_get_when_head_is_refused(
    site: Site, network: Network
) -> None:
    site.add(
        "/trips.csv",
        CSV,
        head=405,
        status=200,
        headers={"Content-Range": f"bytes 0-0/{len(CSV)}"},
    )
    found = await dl.check(URL, cap=CAP, rules=RULES, network=network)
    assert found.size == len(CSV)
    assert site.seen[-1][0] == "GET" and site.seen[-1][2]["range"] == "bytes=0-0"


async def test_check_refuses_a_file_over_the_cap_and_a_page(site: Site, network: Network) -> None:
    site.add("/trips.csv", b"x" * 10, declared=9_000_000)
    with pytest.raises(dl.Refused, match=r"over the limit of 1\.0 MB"):
        await dl.check(URL, cap=CAP, rules=RULES, network=network)
    site.add("/page", b"x", headers={"Content-Type": "text/html"})
    with pytest.raises(dl.Refused, match="text/html"):
        await dl.check(f"https://{HOST}/page", cap=CAP, rules=RULES, network=network)


async def test_check_refuses_a_redirect_to_another_host(site: Site, network: Network) -> None:
    site.add("/trips.csv", status=302, headers={"Location": "https://elsewhere.example.test/x.csv"})
    with pytest.raises(dl.Refused, match="another host"):
        await dl.check(URL, cap=CAP, rules=RULES, network=network)


# -- the source ----------------------------------------------------------------------------


@pytest.fixture
def paths(tmp_path: Path) -> GolemPaths:
    found = GolemPaths(tmp_path / "home")
    found.ensure_layout()
    return found


@pytest.fixture
async def sources(paths: GolemPaths, network: Network) -> AsyncIterator[DataSources]:
    worker = DataWorker(DataSettings(query_timeout_seconds=10, threads=1), paths, timing=FAST)
    found = DataSources(worker, paths, network=network, max_download=CAP)
    found.downloads.now = lambda: NOW
    yield found
    await found.close()


def _config(paths: GolemPaths, refresh: str | None = None, url: str = URL) -> None:
    extra = f'refresh = "{refresh}"\n' if refresh else ""
    paths.config_file.write_text(
        f'[data.trips]\nurl = "{url}"\nprivacy = "open"\n{extra}', encoding="utf-8"
    )


async def _settle(sources: DataSources) -> None:
    while any(job.task for job in sources.downloads._jobs.values()):  # pyright: ignore[reportPrivateUsage]
        tasks = [j.task for j in sources.downloads._jobs.values() if j.task]  # pyright: ignore[reportPrivateUsage]
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.sleep(0)


def _info(sources: DataSources, name: str = "trips") -> Any:
    return next(i for i in sources.snapshot(None) if i.name == name)


async def test_a_url_source_is_reading_then_downloaded_opened_and_queried(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV, headers={"ETag": '"v1"'})
    _config(paths, "daily")
    changes: list[tuple[str, str]] = []
    sources.changed = lambda name, reason: changes.append((name, reason))
    await sources.download(None, "trips")
    assert _info(sources).status == "reading"
    await _settle(sources)
    info = _info(sources)
    assert (info.status, info.refresh, info.downloaded_at) == ("ready", "daily", NOW.isoformat())
    assert info.download_bytes == len(CSV) and info.download_done is None
    assert ("trips", "updated") in changes
    listed = (await sources.list(None))[1]
    assert listed.status == "ready" and listed.tables is not None and listed.rows == 3
    result = await sources.query(None, "trips", "select count(*) as n, min(city) from trips")
    assert result.rows == [[3, "Brno"]]
    assert (paths.data_downloads_dir / "trips" / "trips.csv").exists()


async def test_before_the_first_download_the_source_shows_progress(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    hold = threading.Event()
    site.add("/trips.csv", b"x" * 5_000, declared=500_000, hold=hold)
    _config(paths)
    seen: list[str] = []
    sources.changed = lambda name, reason: seen.append(reason)
    await sources.download(None, "trips")
    for _ in range(200):
        await asyncio.sleep(0.02)
        if _info(sources).download_done:
            break
    info = _info(sources)
    assert info.status == "reading" and info.download_total == 500_000 and info.download_done
    assert "progress" in seen
    sources.cancel_download(None, "trips")
    await _settle(sources)
    hold.set()
    info = _info(sources)
    assert info.status == "ready"  # nothing cached yet: the list opens it and finds no copy
    listed = (await sources.list(None))[1]
    assert listed.status == "error" and "cancelled" in (listed.error or "")
    assert list((paths.data_downloads_dir / "trips").iterdir()) == []


async def test_a_failed_refresh_keeps_the_last_copy_and_says_so(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV)
    _config(paths, "daily")
    await sources.download(None, "trips")
    await _settle(sources)
    assert _info(sources).warning is None
    del site.routes["/trips.csv"]  # the site now answers 404
    sources.downloads.now = lambda: NOW + timedelta(days=1, hours=0)
    await sources.download(None, "trips")
    await _settle(sources)
    info = _info(sources)
    assert info.warning == (
        "Refresh failed at 06:00: 404 Not Found. Showing the copy from yesterday 06:00."
    )
    assert info.status == "ready" and info.downloaded_at == NOW.isoformat()
    result = await sources.query(None, "trips", "select count(*) from trips")
    assert result.rows == [[3]]  # saved queries go on working on the old copy


async def test_a_304_refresh_keeps_the_copy_and_clears_an_old_warning(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV, headers={"ETag": '"v1"'})
    _config(paths)
    await sources.download(None, "trips")
    await _settle(sources)
    folder = paths.data_downloads_dir / "trips"
    dl.note_failure(folder, "503 Service Unavailable", NOW)
    assert _info(sources).warning is not None
    await sources.download(None, "trips")
    await _settle(sources)
    meta = dl.read_meta(folder)
    assert meta is not None and meta.error is None and _info(sources).warning is None
    assert site.seen[-1][2]["if-none-match"] == '"v1"'


async def test_with_no_copy_a_failed_download_is_an_error_source_with_the_sentence(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)  # the server has nothing: 404
    await sources.download(None, "trips")
    await _settle(sources)
    listed = (await sources.list(None))[1]
    assert listed.status == "error"
    assert listed.error == "The download failed: 404 Not Found."


async def test_a_source_that_was_never_downloaded_says_how_to_get_it(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    listed = (await sources.list(None))[1]
    assert listed.status == "error" and "Press Refresh now" in (listed.error or "")


async def test_refresh_is_due_daily_and_weekly_on_the_timer(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV)
    _config(paths, "daily")
    assert await sources.refresh_due() == ["trips"]  # no copy yet and not failed: fetch it
    await _settle(sources)
    assert await sources.refresh_due() == []
    sources.downloads.now = lambda: NOW + timedelta(hours=23)
    assert await sources.refresh_due() == []
    sources.downloads.now = lambda: NOW + timedelta(hours=25)
    assert await sources.refresh_due() == ["trips"]
    await _settle(sources)
    _config(paths, "weekly")
    sources.downloads.now = lambda: NOW + timedelta(hours=25 + 24 * 6)
    assert await sources.refresh_due() == []
    sources.downloads.now = lambda: NOW + timedelta(hours=25 + 24 * 7)
    assert await sources.refresh_due() == ["trips"]
    await _settle(sources)
    _config(paths)  # by hand: never on the timer
    sources.downloads.now = lambda: NOW + timedelta(days=400)
    assert await sources.refresh_due() == []


async def test_a_failed_first_download_is_not_retried_on_every_pass(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths, "daily")
    assert await sources.refresh_due() == ["trips"]
    await _settle(sources)
    assert await sources.refresh_due() == []


async def test_data_describe_has_the_age_line(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV)
    _config(paths, url=f"{URL}?token=secret")
    site.add("/trips.csv?token=secret", CSV)
    await sources.download(None, "trips")
    assert download_line(_info(sources)) == (
        "rows: still downloading (https://data.example.test/trips.csv)"
    )
    await _settle(sources)
    found = await sources.describe(None, "trips")
    line = download_line(found.source)
    assert line == "rows from a download of 29 Nov 06:00 (https://data.example.test/trips.csv)"
    assert "secret" not in (line or "")
    assert download_line(_info(sources, "golem")) is None


async def test_removing_a_source_deletes_its_copy_and_cancels_its_download(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV)
    _config(paths)
    await sources.download(None, "trips")
    await _settle(sources)
    folder = paths.data_downloads_dir / "trips"
    assert folder.exists()
    await sources.discard("trips")
    assert not folder.exists()


async def test_only_a_url_source_can_be_downloaded(
    sources: DataSources, paths: GolemPaths, tmp_path: Path
) -> None:
    (tmp_path / "a.csv").write_text("x\n1\n")
    paths.config_file.write_text(
        f'[data.local]\npath = "{(tmp_path / "a.csv").as_posix()}"\n', encoding="utf-8"
    )
    with pytest.raises(DataError, match="not a file on the web"):
        await sources.download(None, "local")
    with pytest.raises(DataError, match="not a file on the web"):
        await sources.download(None, "golem")


# -- the engine stays off the network ------------------------------------------------------


async def test_the_engine_still_has_external_access_off_for_a_url_source(
    site: Site, sources: DataSources, paths: GolemPaths
) -> None:
    site.add("/trips.csv", CSV)
    _config(paths)
    await sources.download(None, "trips")
    await _settle(sources)
    settings = await sources.query(
        None,
        "trips",
        "select name, value from duckdb_settings() "
        "where name in ('enable_external_access', 'lock_configuration') order by name",
    )
    assert settings.rows == [["enable_external_access", "false"], ["lock_configuration", "true"]]
    for sql in (
        "set enable_external_access = true",
        "select * from read_csv('https://data.example.test/trips.csv')",
        "install httpfs",
        "load httpfs",
    ):
        with pytest.raises(DataError):
            await sources.query(None, "trips", sql)
    assert site.requests("GET") == ["/trips.csv"]  # the daemon asked once; the engine never did


def test_the_engine_has_no_way_to_open_an_address(tmp_path: Path) -> None:
    spec = SourceSpec("s", "url", "https://data.example.test/trips.csv")  # type: ignore[arg-type]
    with pytest.raises(DataError, match="not url sources"):
        Source(spec, Limits(memory="512MB", threads=1))
    assert DataSourceSettings(url=URL, kind="url").resolved_kind == "url"
    con = duckdb.connect()
    assert (
        con.execute("select current_setting('autoinstall_known_extensions')").fetchone() is not None
    )


# -- settings ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("fields", "message"),
    [
        ({"url": "http://h.test/a.csv"}, "https"),
        ({"url": "https://user:pw@h.test/a.csv"}, "password"),
        ({"url": "https://h.test/a.csv", "refresh": "hourly"}, "daily"),
        ({"path": "/tmp/a.csv", "refresh": "daily"}, "refresh is for a file on the web"),
    ],
)
def test_a_url_source_needs_https_and_refresh_is_daily_or_weekly(
    fields: dict[str, Any], message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        DataSourceSettings.model_validate(fields)


def test_refresh_and_max_download_are_settings() -> None:
    settings = DataSourceSettings(url=URL, refresh="weekly")
    assert settings.resolved_kind == "url" and settings.refresh == "weekly"
    assert DataSettings().max_download == "2GB"
    assert DataSettings(max_download="500MB").max_download == "500MB"
    with pytest.raises(ValueError, match="max_download"):
        DataSettings(max_download="lots")
    assert DataSourceSettings(url="postgres://u@h/db").refresh is None


# -- over the socket -----------------------------------------------------------------------


async def _call(client: RpcClient, method: str, **params: object) -> dict[str, Any]:
    return cast(dict[str, Any], rpc_result(await client.call(method, dict(params), timeout=20)))


async def test_the_methods_check_add_refresh_cancel_and_remove(
    site: Site, short_home: Path
) -> None:
    site.add("/trips.csv", CSV, headers={"ETag": '"v1"'})
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        data = app.state.data
        assert data is not None
        data.downloads.network = Network(transport=ToSite(site.port), resolve=_public)

        refused = await client.call("data.url.check", {"url": f"http://{HOST}/trips.csv"})
        assert error_code(refused) == INVALID_PARAMS
        assert "Only https" in json.dumps(refused)
        refused = await client.call("data.url.check", {"url": "https://127.0.0.1/trips.csv"})
        assert "private address" in json.dumps(refused)

        found = await _call(client, "data.url.check", url=URL)
        assert found == {"kind": "csv", "size": len(CSV), "host": HOST}

        for bad in ("http://data.example.test/trips.csv", "https://u:p@data.example.test/a.csv"):
            refused = await client.call(
                "data.add",
                {"name": "bad", "location": bad, "privacy": "open", "scope": "user", "kind": "url"},
            )
            assert error_code(refused) == INVALID_PARAMS

        added = (
            await _call(
                client,
                "data.add",
                name="trips",
                location=URL,
                privacy="open",
                scope="user",
                refresh="daily",
            )
        )["source"]
        assert added["kind"] == "url" and added["refresh"] == "daily"
        assert added["status"] in ("reading", "ready")  # a local server can answer at once
        assert 'refresh = "daily"' in app.paths.config_file.read_text()
        assert 'url = "https://data.example.test/trips.csv"' in app.paths.config_file.read_text()

        await _settle(data)
        listed = {s["name"]: s for s in (await _call(client, "data.list"))["sources"]}
        assert listed["trips"]["status"] == "ready" and listed["trips"]["rows"] == 3
        assert listed["trips"]["download_bytes"] == len(CSV) and listed["trips"]["downloaded_at"]

        await _call(client, "data.refresh", source="trips")
        await _settle(data)
        assert site.seen[-1][2]["if-none-match"] == '"v1"'

        updated = (await _call(client, "data.update", name="trips", refresh="weekly"))["source"]
        assert updated["refresh"] == "weekly"
        updated = (await _call(client, "data.update", name="trips", refresh="manual"))["source"]
        assert updated["refresh"] is None and "refresh" not in app.paths.config_file.read_text()

        no = await client.call("data.refresh", {"source": "golem"})
        assert error_code(no) == INVALID_PARAMS and "not a file on the web" in json.dumps(no)
        await _call(client, "data.download.cancel", source="trips")

        folder = app.paths.data_downloads_dir / "trips"
        assert folder.exists()
        await _call(client, "data.remove", name="trips")
        assert not folder.exists()
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_the_list_of_a_daemon_with_a_local_file_source_has_no_download_fields(
    short_home: Path, tmp_path: Path
) -> None:
    (tmp_path / "a.csv").write_text("x\n1\n")
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        await _call(
            client,
            "data.add",
            name="local",
            location=str(tmp_path / "a.csv"),
            privacy="open",
            scope="user",
        )
        local = {s["name"]: s for s in (await _call(client, "data.list"))["sources"]}["local"]
        assert local["refresh"] is None and local["downloaded_at"] is None
        no = await client.call(
            "data.add",
            {
                "name": "other",
                "location": str(tmp_path / "a.csv"),
                "privacy": "open",
                "scope": "user",
                "refresh": "daily",
            },
        )
        assert error_code(no) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)
