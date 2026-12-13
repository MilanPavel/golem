"""`file.look` (#2503): "Look again" keeps one picture in full for the session's next turn.

The protocol side. What the next call then sends is tested with the chat graph in
``test_pictures_age.py``.
"""

from __future__ import annotations

# pyright: reportPrivateUsage=false
from pathlib import Path
from typing import Any, cast

from test_file_outlook import _listed, _wire
from test_route_pictures import LOCAL, SEEING, _ended, _facts, _router, _send_picture, _start
from test_server import error_code, rpc_result, stop_daemon

from golem.server.dispatcher import INVALID_PARAMS


async def test_look_again_is_kept_for_the_next_turn_only(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(SEEING, vision=True))
        runtime = app.state.sessions._runtime
        await _send_picture(client, sid, info)
        await _ended(client)
        assert runtime.looking(sid) == frozenset()

        assert (
            rpc_result(await client.call("file.look", {"session_id": sid, "file_id": info["id"]}))
            == {}
        )
        # Asking changes nothing yet: it is for the turn that starts next.
        assert runtime.looking(sid) == frozenset()

        client.events.clear()
        await _send_picture(client, sid, info)
        await _ended(client)
        assert runtime.looking(sid) == frozenset({info["id"]})

        client.events.clear()
        await _send_picture(client, sid, info)
        await _ended(client)
        assert runtime.looking(sid) == frozenset()
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_look_again_needs_a_picture_the_session_holds(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        # The file is uploaded but no message has bound it to the session yet.
        unbound = await client.call("file.look", {"session_id": sid, "file_id": info["id"]})
        assert error_code(unbound) == INVALID_PARAMS
        unknown = await client.call("file.look", {"session_id": sid, "file_id": "f_nope"})
        assert error_code(unknown) == INVALID_PARAMS
        no_session = await client.call("file.look", {"session_id": "s_none", "file_id": info["id"]})
        assert "error" in cast(dict[str, Any], no_session)
    finally:
        await client.close()
        await stop_daemon(app, task)
