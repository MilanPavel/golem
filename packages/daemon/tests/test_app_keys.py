"""Step 21.7: the keys of an app, the check, and the app identity of a connection."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem import app_keys
from golem.modes import REFUSED_FOR_APP
from golem.server.app import DaemonApp

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _swap_last(text: str) -> str:
    return text[:-1] + ("a" if text[-1] != "a" else "b")


def test_a_key_has_the_shape_and_a_checksum() -> None:
    key = app_keys.new_key()
    assert key.startswith("gk_app_")
    assert app_keys.well_formed(key)
    assert app_keys.new_key() != key
    assert not app_keys.well_formed(_swap_last(key))
    typo = key[:10] + ("a" if key[10] != "a" else "b") + key[11:]
    assert not app_keys.well_formed(typo)
    assert not app_keys.well_formed("")
    assert not app_keys.well_formed(key + "x")


async def _check(client: RpcClient, key: str) -> dict[str, object]:
    return rpc_result(await client.call("serve.key.check", {"key": key}))


async def test_round_trip_revoke_and_only_the_digest_is_stored(short_home: Path) -> None:
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        made = rpc_result(await client.call("serve.key.create", {"name": "newmonday"}))
        key = str(made["key"])
        info = made["info"]
        assert isinstance(info, dict)
        assert await _check(client, key) == {"valid": True, "id": info["id"], "kind": "app"}
        assert (await _check(client, _swap_last(key)))["valid"] is False
        assert (await _check(client, app_keys.new_key()))["valid"] is False
        listed = rpc_result(await client.call("serve.key.list"))
        keys = listed["keys"]
        assert isinstance(keys, list)
        assert keys[0]["last_used_at"] is not None
        # the database holds the digest and not the key
        rows = sqlite3.connect(app.paths.database_file).execute("SELECT * FROM app_keys").fetchall()
        assert len(rows) == 1
        assert app_keys.digest(key) in rows[0]
        assert key not in repr(rows)
        # a second key of the same name is refused; revoke by name
        assert "error" in await client.call("serve.key.create", {"name": "newmonday"})
        revoked = rpc_result(await client.call("serve.key.revoke", {"key": "newmonday"}))
        assert revoked["revoked"] is True
        assert (await _check(client, key))["valid"] is False
        again = rpc_result(await client.call("serve.key.revoke", {"key": f"{info['id']}"}))
        assert again["revoked"] is False
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_golem_app_key_is_a_valid_key(
    short_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GOLEM_APP_KEY", "from-the-compose-file-0123456789abcdef")
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        good = await _check(client, "from-the-compose-file-0123456789abcdef")
        assert good == {"valid": True, "id": "key_env", "kind": "app"}
        assert (await _check(client, "from-the-compose-file-0123456789abcdeX"))["valid"] is False
    finally:
        await client.close()
        await stop_daemon(app, task)


async def _app_client(app: DaemonApp, owner: RpcClient, name: str) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = made["info"]
    assert isinstance(info, dict)
    peer = await RpcClient.connect(app.paths.socket_path)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    return peer


def _code(reply: dict[str, object]) -> object:
    error = reply.get("error")
    assert isinstance(error, dict)
    return cast(dict[str, object], error)["code"]


async def test_an_app_identity_is_held_to_the_list_on_the_socket(short_home: Path) -> None:
    app, task = await start_daemon(serve_home(short_home))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app_client(app, owner, "a")
        try:
            assert "error" not in await peer.call("hello", HELLO)
            assert "error" not in await peer.call("agents.list")
            for method in (
                "serve.key.create",
                "serve.key.list",
                "session.create",
                "session.list",
                "chat.prompt",
                "connection.identify_app",
                "config.get",
            ):
                assert _code(await peer.call(method, {})) == REFUSED_FOR_APP, method
        finally:
            await peer.close()
        stranger = await RpcClient.connect(app.paths.socket_path)
        try:
            assert "error" in await stranger.call("connection.identify_app", {"key_id": "key_x"})
        finally:
            await stranger.close()
        # revoking cuts a connection that is already open
        peer2 = await _app_client(app, owner, "b")
        try:
            await peer2.call("hello", HELLO)
            await owner.call("serve.key.revoke", {"key": "b"})
            assert _code(await peer2.call("agents.list")) == REFUSED_FOR_APP
        finally:
            await peer2.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
