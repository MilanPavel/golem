"""``omlx.settings.get`` and ``omlx.settings.set`` over the wire."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

CONFIG = '# mine\n[omlx]\nstart = "auto"\n'


def _result(response: dict[str, Any]) -> dict[str, Any]:
    return rpc_result(response)


async def test_each_field_round_trips_and_the_comment_stays(short_home: Path) -> None:
    config = short_home / "config.toml"
    config.write_text(CONFIG, "utf-8")
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        got = _result(await client.call("omlx.settings.get", {}))
        assert (got["start"], got["port"], got["idle_stop_minutes"]) == ("auto", 8000, 30)
        for patch in (
            {"start": "manual"},
            {"idle_stop_minutes": 5},
            {"port": 8123},
            {"api_key_env": "OMLX_KEY"},
        ):
            saved = _result(await client.call("omlx.settings.set", patch))
            assert saved["ok"] is True
            key = next(iter(patch))
            assert saved["values"][key] == patch[key]
        text = config.read_text("utf-8")
        assert "# mine" in text
        table = tomllib.loads(text)["omlx"]
        assert (table["start"], table["idle_stop_minutes"], table["port"]) == ("manual", 5, 8123)
        local = app.state.local_servers
        assert local is not None and local.omlx is not None
        assert local.omlx.settings.idle_stop_minutes == 5
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_wrong_values_are_refused_and_nothing_is_written(short_home: Path) -> None:
    config = short_home / "config.toml"
    config.write_text(CONFIG, "utf-8")
    app, task = await start_daemon(short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        for patch, path in (
            ({"port": 70000}, "omlx.port"),
            ({"idle_stop_minutes": -1}, "omlx.idle_stop_minutes"),
            ({"api_key_env": ""}, "omlx.api_key_env"),
        ):
            bad = _result(await client.call("omlx.settings.set", patch))
            assert bad["ok"] is False and bad["values"] is None
            assert next(error["path"] for error in bad["errors"]).startswith(path)
        assert config.read_text("utf-8") == CONFIG
    finally:
        await client.close()
        await stop_daemon(app, task)
