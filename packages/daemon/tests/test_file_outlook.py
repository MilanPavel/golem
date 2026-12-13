"""`file.outlook` (#2501): what the model of the next turn gets of the draft's files.

It runs the same route as a send, binds nothing and calls no model. Facts and the reader come
from stubs; no network, no real model.
"""

from __future__ import annotations

# pyright: reportPrivateUsage=false
import base64
from pathlib import Path
from typing import Any, cast

from test_route_pictures import (
    BIG,
    LOCAL,
    SEEING,
    _called,
    _ended,
    _facts,
    _of,
    _router,
    _start,
)
from test_server import rpc_result, stop_daemon

from golem.config import RoleSettings
from golem.models.discovery import ListedModel
from golem.models.roles import reader_for
from golem.models.tiers import Tier

TIERS: dict[str, Tier] = {LOCAL: "local", SEEING: "local", BIG: "frontier"}


def _listed(ref: str, *, vision: bool) -> ListedModel:
    return ListedModel(
        ref=ref,
        label=ref,
        provider=ref.split("/")[0],
        source="installed",
        status="ready",
        size_gb=4.0,
        categories=("vision",) if vision else (),
    )


class _Reader:
    """The real ``reader_for`` over a fixed listing."""

    def __init__(self, *listed: ListedModel) -> None:
        self.listed = list(listed)

    def model_for(self, *, local_only: bool = False) -> str | None:
        return reader_for(RoleSettings(), self.listed, TIERS.get, local_only=local_only)


def _wire(app: Any, *listed: ListedModel) -> None:
    """The vision fact and the reader of the daemon's chat runtime, from ``listed``."""
    runtime = app.state.sessions._runtime
    sees = {m.ref for m in listed if "vision" in m.categories}

    def vision_of(profile: str) -> bool:
        return profile in sees

    runtime.vision_of = vision_of
    runtime.reader = _Reader(*listed)
    runtime.recognizer = None


async def _outlook(client: Any, sid: str, info: dict[str, Any], **extra: object) -> dict[str, Any]:
    reply = await client.call("file.outlook", {"session_id": sid, "files": [info["id"]], **extra})
    return cast(dict[str, Any], rpc_result(reply))


async def _pin(client: Any, sid: str) -> None:
    rpc_result(await client.call("session.set_route", {"session_id": sid, "mode": "pinned"}))


async def test_a_model_that_sees_gets_the_picture(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(SEEING, vision=True))
        got = await _outlook(client, sid, info)
        assert got["model"] == SEEING  # the route takes a model that sees
        assert got["sees"] is True
        assert [(f["form"], f["by"]) for f in got["files"]] == [("picture", None)]
        assert got["vision"] is None
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_pinned_model_that_cannot_see_gets_a_description_and_a_vision_model_is_named(
    short_home: Path,
) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(SEEING, vision=True))
        await _pin(client, sid)
        got = await _outlook(client, sid, info)
        assert got["model"] == LOCAL
        assert got["sees"] is False
        assert got["reader"] == SEEING
        assert got["vision"] == SEEING
        assert [(f["form"], f["by"], f["name"]) for f in got["files"]] == [
            ("description", SEEING, "cat.png")
        ]
        assert got["local_only"] is False
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_nothing_that_can_read_a_picture_gives_a_note_and_no_names(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        _wire(app, _listed(LOCAL, vision=False))
        await _pin(client, sid)
        got = await _outlook(client, sid, info)
        assert got["sees"] is False
        assert got["reader"] is None and got["vision"] is None
        assert [f["form"] for f in got["files"]] == ["note"]
    finally:
        await client.close()
        await stop_daemon(app, task)


class _Recognizer:
    """A recogniser that is there or not, and never runs a tool."""

    def __init__(self, available: bool) -> None:
        self.available = available
        self.ran = 0

    async def read(self, ref: object) -> None:
        self.ran += 1


async def test_no_reader_but_a_recogniser_gives_text_and_never_runs_it(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        _wire(app, _listed(LOCAL, vision=False))
        recognizer = _Recognizer(True)
        app.state.sessions._runtime.recognizer = recognizer
        await _pin(client, sid)
        got = await _outlook(client, sid, info)
        assert [(f["form"], f["by"]) for f in got["files"]] == [("text", "macos-vision")]
        assert recognizer.ran == 0
        app.state.sessions._runtime.recognizer = _Recognizer(False)
        got = await _outlook(client, sid, info)
        assert [(f["form"], f["by"]) for f in got["files"]] == [("note", None)]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_reader_comes_before_the_recogniser(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(SEEING, vision=True))
        app.state.sessions._runtime.recognizer = _Recognizer(True)
        await _pin(client, sid)
        got = await _outlook(client, sid, info)
        assert [f["form"] for f in got["files"]] == ["description"]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_local_only_folder_is_never_offered_a_paid_model(short_home: Path) -> None:
    work = short_home / "work"
    work.mkdir()
    router = _router(work)
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(BIG, "frontier", 200000, vision=True, price=5.0),
        folder=work,
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(BIG, vision=True))
        got = await _outlook(client, sid, info)
        assert got["local_only"] is True
        assert got["folder"] == str(work)
        assert got["model"] == LOCAL
        assert got["vision"] is None and got["reader"] is None
        assert [f["form"] for f in got["files"]] == ["note"]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_local_only_folder_uses_a_local_reader(short_home: Path) -> None:
    work = short_home / "work"
    work.mkdir()
    router = _router(work)
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
        _facts(BIG, "frontier", 200000, vision=True, price=5.0),
        folder=work,
    )
    try:
        _wire(
            app,
            _listed(LOCAL, vision=False),
            _listed(SEEING, vision=True),
            _listed(BIG, vision=True),
        )
        await _pin(client, sid)
        got = await _outlook(client, sid, info)
        assert got["local_only"] is True
        assert got["reader"] == SEEING and got["vision"] == SEEING
        assert [f["form"] for f in got["files"]] == ["description"]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_asking_binds_nothing_and_calls_no_model(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        _wire(app, _listed(LOCAL, vision=False), _listed(SEEING, vision=True))
        await _outlook(client, sid, info)
        await _outlook(client, sid, info)
        assert await app.state.files.list(sid) == []
        assert _called(router) == []
        assert _of(client, "model.routed") == []
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_an_unknown_file_is_left_out_and_an_unknown_session_is_an_error(
    short_home: Path,
) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        got = rpc_result(
            await client.call("file.outlook", {"session_id": sid, "files": ["f_nope", info["id"]]})
        )
        assert [f["file_id"] for f in cast(list[dict[str, Any]], got["files"])] == [info["id"]]
        reply = await client.call("file.outlook", {"session_id": "s_none", "files": []})
        assert "error" in reply
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_send_with_a_model_runs_that_one_turn_there_and_a_hosted_one_is_refused(
    short_home: Path,
) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
        _facts(BIG, "frontier", 200000, vision=True, price=5.0),
    )
    try:
        await _pin(client, sid)
        refused = await client.call(
            "message.send", {"session_id": sid, "text": "hi", "files": [], "model": BIG}
        )
        assert "error" in refused
        assert _called(router) == []
        rpc_result(
            await client.call(
                "message.send",
                {"session_id": sid, "text": "look", "files": [info["id"]], "model": SEEING},
            )
        )
        await _ended(client)
        assert _called(router) == [SEEING]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def _upload(client: Any, name: str, data: bytes) -> dict[str, Any]:
    begun = rpc_result(await client.call("file.begin", {"name": name, "size": len(data)}))
    await client.call(
        "file.chunk",
        {"upload_id": begun["upload_id"], "seq": 0, "data": base64.b64encode(data).decode()},
    )
    done = rpc_result(await client.call("file.commit", {"upload_id": begun["upload_id"]}))
    return cast(dict[str, Any], done["file"])


async def test_text_files_are_text_for_a_model_that_cannot_see_and_notes_when_big_or_broken(
    short_home: Path,
) -> None:
    router = _router()
    app, task, client, sid, _ = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        _wire(app, _listed(LOCAL, vision=False))
        await _pin(client, sid)
        small = await _upload(client, "add.py", b"print(1)\n")
        big = await _upload(client, "big.log", b"x" * 40_000)
        broken = await _upload(client, "a.json", b"{\xc3\x28}")
        reply = await client.call(
            "file.outlook", {"session_id": sid, "files": [small["id"], big["id"], broken["id"]]}
        )
        got = cast(dict[str, Any], rpc_result(reply))
        assert got["sees"] is False and got["vision"] is None
        assert [(f["name"], f["form"], f["by"]) for f in got["files"]] == [
            ("add.py", "text", None),
            ("big.log", "note", "pages"),
            ("a.json", "note", "not-text"),
        ]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_table_is_whole_when_tiny_and_its_head_when_not(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, _ = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        _wire(app, _listed(LOCAL, vision=False))
        await _pin(client, sid)
        tiny = await _upload(client, "tiny.csv", b"id,name\n1,Ada\n")
        rows = "".join(f"{n}\tperson {n}\n" for n in range(500))
        long = await _upload(client, "long.tsv", ("id\tname\n" + rows).encode())
        odd = await _upload(client, "odd.csv", b"just words\n" * 5000)
        reply = await client.call(
            "file.outlook", {"session_id": sid, "files": [tiny["id"], long["id"], odd["id"]]}
        )
        got = cast(dict[str, Any], rpc_result(reply))
        assert [(f["name"], f["form"], f["by"]) for f in got["files"]] == [
            ("tiny.csv", "text", None),
            ("long.tsv", "note", "table"),
            ("odd.csv", "note", "pages"),
        ]
    finally:
        await client.close()
        await stop_daemon(app, task)
