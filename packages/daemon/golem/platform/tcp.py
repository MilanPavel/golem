"""The Windows transport: loopback TCP, and a connection file only the user can read (ADR-067).

The "socket path" (``run/golem.sock``) is a small JSON file on this transport:
``{"host", "port", "token"}``. The daemon writes it after it binds a free loopback port, and
deletes it on exit, so every check that a socket file exists, is ours, or is gone works as it
does on Unix. The file lives in the user's profile folder, which only the user, SYSTEM, and
administrators can read. A client reads the file, connects, and sends the token as its first
line. Another local user can reach the port but has no token.
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import os
import secrets
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import cast

from golem.platform.base import Endpoint

HOST = "127.0.0.1"
TOKEN_TIMEOUT_SECONDS = 5.0
_TOKEN_LINE_LIMIT = 4096

ClientHandler = Callable[[asyncio.StreamReader, asyncio.StreamWriter], Awaitable[None] | None]


class ConnectionFileError(OSError):
    """The connection file is missing or not what the daemon writes."""


class ConnectionFileMissing(ConnectionFileError, FileNotFoundError):
    """No daemon has written the file: what a missing socket file is on Unix."""


def write_connection_file(path: Path, port: int, token: str) -> None:
    """Write the file whole or not at all, so a client never reads half of it."""
    payload = json.dumps({"host": HOST, "port": port, "token": token})
    temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temporary.write_text(payload, encoding="utf-8")
    os.replace(temporary, path)


def read_connection_file(path: Path) -> tuple[str, int, str]:
    """The host, port, and token a daemon wrote, or :class:`ConnectionFileError`."""
    try:
        raw: object = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ConnectionFileMissing(f"cannot read {path}: {exc}") from exc
    except (OSError, ValueError) as exc:
        raise ConnectionFileError(f"cannot read {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ConnectionFileError(f"{path} is not a connection file")
    data = cast(dict[str, object], raw)
    host, port, token = data.get("host"), data.get("port"), data.get("token")
    if not isinstance(host, str) or not isinstance(port, int) or not isinstance(token, str):
        raise ConnectionFileError(f"{path} is not a connection file")
    return host, port, token


async def listen(path: Path, on_client: ClientHandler, *, limit: int) -> asyncio.Server:
    """Bind a loopback port, publish it in ``path``, and pass each authorized client on."""
    token = secrets.token_urlsafe(32)

    async def guarded(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if not await _authorized(reader, token):
            writer.close()
            with contextlib.suppress(ConnectionError, OSError):
                await writer.wait_closed()
            return
        outcome = on_client(reader, writer)
        if outcome is not None:
            await outcome

    server = await asyncio.start_server(guarded, host=HOST, port=0, limit=limit)
    port = cast(int, server.sockets[0].getsockname()[1])
    try:
        write_connection_file(path, port, token)
    except BaseException:
        server.close()
        raise
    return server


async def _authorized(reader: asyncio.StreamReader, token: str) -> bool:
    try:
        async with asyncio.timeout(TOKEN_TIMEOUT_SECONDS):
            line = await reader.readuntil(b"\n")
    except (TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
        return False
    if len(line) > _TOKEN_LINE_LIMIT:
        return False
    return hmac.compare_digest(line.strip(), token.encode())


async def open_endpoint(
    endpoint: Endpoint, *, limit: int = 2**16
) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    """Open a stream to the daemon at ``endpoint``, on whichever transport it names."""
    if endpoint.kind == "tcp":
        host, port, token = read_connection_file(Path(endpoint.address))
        reader, writer = await asyncio.open_connection(host, port, limit=limit)
        writer.write(token.encode() + b"\n")
        await writer.drain()
        return reader, writer
    if endpoint.kind == "unix":
        if not hasattr(asyncio, "open_unix_connection"):  # Windows has no Unix sockets
            raise ConnectionFileError(f"this system has no Unix sockets for {endpoint.uri}")
        return await asyncio.open_unix_connection(endpoint.address, limit=limit)
    raise ConnectionFileError(f"no client for {endpoint.uri}")
