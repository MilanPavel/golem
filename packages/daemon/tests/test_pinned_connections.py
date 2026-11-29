"""web_fetch and data downloads connect only to an address golem checked (DNS rebinding)."""

from __future__ import annotations

import asyncio
import ssl
import subprocess
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from golem.config import WebSettings
from golem.data import download as dl
from golem.tools import default_registry
from golem.tools.registry import Network, ToolContext, ToolError
from golem.tools.web import pinned_stream

CSV = b"id,city\n1,Prague\n2,Brno\n"
NOW = datetime(2026, 11, 29, 6, 0, tzinfo=UTC)


class Rebinding:
    """Public on the first lookup of a host, private on every later one."""

    def __init__(self, first: str = "93.184.216.34", later: str = "10.0.0.5") -> None:
        self.first, self.later, self.calls = first, later, 0

    async def __call__(self, host: str) -> list[str]:
        self.calls += 1
        return [self.first if self.calls == 1 else self.later]


class Recorder:
    def __init__(self, handler: Callable[[httpx.Request], httpx.Response] | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self._handler = handler
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self._handler:
            return self._handler(request)
        return httpx.Response(200, text="page", headers={"content-type": "text/plain"})

    @property
    def hosts(self) -> list[str]:
        return [r.url.host for r in self.requests]


def _web_ctx(network: Network, **web: object) -> ToolContext:
    return ToolContext(root=None, web=WebSettings.model_validate(web), network=network)


# -- the rebinding resolver -----------------------------------------------------------------


async def test_web_fetch_never_connects_to_the_address_a_later_lookup_gives() -> None:
    resolver, seen = Rebinding(), Recorder()
    ctx = _web_ctx(Network(transport=seen.transport, resolve=resolver))
    await default_registry().call("web_fetch", {"url": "https://docs.example.com/a"}, ctx)
    assert seen.hosts == ["93.184.216.34"]
    assert resolver.calls == 1  # the request itself did no lookup of its own


async def test_a_data_download_never_connects_to_the_address_a_later_lookup_gives(
    tmp_path: Path,
) -> None:
    resolver = Rebinding()
    seen = Recorder(
        lambda r: httpx.Response(200, content=CSV, headers={"content-type": "text/csv"})
    )
    await dl.download(
        "https://data.example.test/trips.csv",
        tmp_path / "dl",
        "trips",
        cap=1_000_000,
        rules=dl.Rules(),
        network=Network(transport=seen.transport, resolve=resolver),
        now=lambda: NOW,
        previous=None,
        progress=None,
    )
    assert seen.hosts and set(seen.hosts) == {"93.184.216.34"}


# -- what a pinned request looks like -------------------------------------------------------


async def test_a_pinned_request_keeps_the_host_header_and_the_tls_name() -> None:
    seen = Recorder()
    ctx = _web_ctx(Network(transport=seen.transport, resolve=Rebinding()))
    await default_registry().call("web_fetch", {"url": "https://docs.example.com:8443/a"}, ctx)
    (request,) = seen.requests
    assert request.url.host == "93.184.216.34" and request.url.port == 8443
    assert request.headers["host"] == "docs.example.com:8443"
    assert request.extensions["sni_hostname"] == "docs.example.com"


async def test_an_ipv6_address_is_bracketed_in_the_pinned_url() -> None:
    seen = Recorder()
    async with (
        httpx.AsyncClient(transport=seen.transport) as client,
        pinned_stream(client, "GET", "https://v6.example.com/x", ["2606:2800::1"]),
    ):
        pass
    (request,) = seen.requests
    assert request.url.host == "2606:2800::1"
    assert str(request.url) == "https://[2606:2800::1]/x"
    assert request.headers["host"] == "v6.example.com"


async def test_a_literal_ipv6_url_keeps_its_brackets_in_the_host_header() -> None:
    seen = Recorder()
    async with (
        httpx.AsyncClient(transport=seen.transport) as client,
        pinned_stream(client, "GET", "http://[2606:2800::1]:81/", ["2606:2800::1"]),
    ):
        pass
    assert seen.requests[0].headers["host"] == "[2606:2800::1]:81"


async def test_every_redirect_hop_is_checked_and_pinned_again() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/old":
            return httpx.Response(302, headers={"location": "/new"})
        return httpx.Response(200, text="done", headers={"content-type": "text/plain"})

    seen = Recorder(handler)
    lookups: list[str] = []

    async def resolve(host: str) -> list[str]:
        lookups.append(host)
        return ["93.184.216.34"] if len(lookups) == 1 else ["93.184.216.35"]

    ctx = _web_ctx(Network(transport=seen.transport, resolve=resolve))
    await default_registry().call("web_fetch", {"url": "https://docs.example.com/old"}, ctx)
    assert seen.hosts == ["93.184.216.34", "93.184.216.35"]
    assert {r.headers["host"] for r in seen.requests} == {"docs.example.com"}


async def test_a_hop_that_resolves_private_is_refused_before_connecting() -> None:
    seen = Recorder(lambda r: httpx.Response(302, headers={"location": "/next"}))
    ctx = _web_ctx(Network(transport=seen.transport, resolve=Rebinding()))
    with pytest.raises(ToolError, match="private address"):
        await default_registry().call("web_fetch", {"url": "https://docs.example.com/old"}, ctx)
    assert seen.hosts == ["93.184.216.34"]


async def test_allow_private_still_pins_to_the_resolved_address() -> None:
    seen = Recorder()

    async def resolve(host: str) -> list[str]:
        return ["127.0.0.1"]

    ctx = _web_ctx(Network(transport=seen.transport, resolve=resolve), allow_private=True)
    await default_registry().call("web_fetch", {"url": "http://localhost:8000/"}, ctx)
    assert seen.hosts == ["127.0.0.1"]
    assert seen.requests[0].headers["host"] == "localhost:8000"


# -- the certificate is checked against the name, not the address --------------------------


def _certificate(folder: Path, sans: str) -> tuple[Path, Path]:
    cert, key = folder / "cert.pem", folder / "key.pem"
    subprocess.run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
            "-keyout", str(key), "-out", str(cert), "-subj", "/CN=golem-test",
            "-addext", f"subjectAltName={sans}",
        ],
        check=True,
        capture_output=True,
    )  # fmt: skip
    return cert, key


async def _tls_server(cert: Path, key: Path) -> tuple[asyncio.Server, int]:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            await reader.readuntil(b"\r\n\r\n")
            writer.write(
                b"HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 2\r\n"
                b"connection: close\r\n\r\nhi"
            )
            await writer.drain()
        except (ssl.SSLError, ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()

    server = await asyncio.start_server(serve, "127.0.0.1", 0, ssl=context)
    return server, server.sockets[0].getsockname()[1]


async def _fetch_over_tls(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, sans: str) -> str:
    cert, key = _certificate(tmp_path, sans)
    client_context = ssl.create_default_context(cafile=str(cert))
    monkeypatch.setattr("golem.tools.web.tls_context", lambda: client_context)
    server, port = await _tls_server(cert, key)

    async def resolve(host: str) -> list[str]:
        return ["127.0.0.1"]

    ctx = _web_ctx(Network(resolve=resolve), allow_private=True)
    try:
        result = await default_registry().call(
            "web_fetch", {"url": f"https://example.test:{port}/"}, ctx
        )
    finally:
        server.close()
        await server.wait_closed()
    return result.output


async def test_the_certificate_is_verified_against_the_host_name(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The connection goes to 127.0.0.1; the certificate names only example.test."""
    assert "hi" in await _fetch_over_tls(monkeypatch, tmp_path, "DNS:example.test")


async def test_a_certificate_that_names_only_the_address_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    with pytest.raises(ToolError, match=r"(?i)certificate"):
        await _fetch_over_tls(monkeypatch, tmp_path, "IP:127.0.0.1")
