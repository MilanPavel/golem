"""`file.begin` to `file.fetch` over the socket: chunked uploads, sends with files, replay."""

from __future__ import annotations

import base64
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fakes import ScriptedChatModel
from langchain_core.language_models import BaseChatModel
from test_files import png
from test_modes import serve_home
from test_server import HELLO, RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.models.router import ModelRouter
from golem.modes import FILE_METHODS, REFUSED_IN_SERVE
from golem.server.dispatcher import INVALID_PARAMS, NOT_LOCAL, RequestContext, RpcCallError
from golem.server.file_rpc import file_add_path
from golem.server.uploads import UploadBook, UploadError
from golem_protocol.commands import FileAddPathParams


def _ok(reply: dict[str, object]) -> dict[str, Any]:
    return cast(dict[str, Any], rpc_result(reply))


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


async def _start(home: Path, model: BaseChatModel | None = None) -> tuple[Any, Any, RpcClient]:
    router = ModelRouter(model=model or ScriptedChatModel(replies=["ok"] * 8))
    app, task = await start_daemon(home, router=router)
    client = await RpcClient.connect(app.paths.socket_path)
    await client.call("hello", HELLO)
    return app, task, client


async def _session(client: RpcClient) -> str:
    created = _ok(await client.call("session.create", {}))
    session_id = cast(str, created["session_id"])
    await client.call("session.attach", {"session_id": session_id, "after_seq": 0})
    return session_id


async def _upload(
    client: RpcClient, data: bytes, name: str = "cat.png", *, session_id: str | None = None
) -> dict[str, Any]:
    params: dict[str, Any] = {"name": name, "size": len(data)}
    if session_id is not None:
        params["session_id"] = session_id
    begun = _ok(await client.call("file.begin", params))
    upload_id = begun["upload_id"]
    half = max(len(data) // 2, 1)
    for seq, piece in enumerate([data[:half], data[half:]]):
        if piece:
            await client.call(
                "file.chunk", {"upload_id": upload_id, "seq": seq, "data": b64(piece)}
            )
    done = _ok(await client.call("file.commit", {"upload_id": upload_id}))
    return cast(dict[str, Any], done["file"])


def _user_events(client: RpcClient) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for event in client.events:
        params = cast(dict[str, Any], event.get("params") or {})
        data: dict[str, Any] = params.get("data") or {}
        if params.get("type") == "message.completed" and data.get("role") == "user":
            found.append(data)
    return found


async def test_file_usage_says_the_bytes_and_files_kept(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        assert _ok(await client.call("file.usage", {})) == {"bytes": 0, "files": 0}
        data = png(7, 5, extra=b"x" * 1000)
        await _upload(client, data)
        await _upload(client, data)
        assert _ok(await client.call("file.usage", {})) == {"bytes": len(data), "files": 1}
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_full_upload_keeps_the_file_and_fetch_reads_it_back(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        data = png(7, 5, extra=b"x" * 1000)
        info = await _upload(client, data)
        assert info["name"] == "cat.png"
        assert info["mime"] == "image/png"
        assert (info["size"], info["width"], info["height"]) == (len(data), 7, 5)
        first = _ok(
            await client.call("file.fetch", {"file_id": info["id"], "offset": 0, "length": 100})
        )
        assert base64.b64decode(first["data"]) == data[:100]
        assert first["eof"] is False
        rest = _ok(
            await client.call("file.fetch", {"file_id": info["id"], "offset": 100, "length": 4096})
        )
        assert base64.b64decode(rest["data"]) == data[100:]
        assert rest["eof"] is True
        gone = await client.call("file.fetch", {"file_id": "f_none"})
        assert error_code(gone) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_chunk_out_of_order_is_refused_and_the_upload_goes_on(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        data = png()
        begun = _ok(await client.call("file.begin", {"name": "a.png", "size": len(data)}))
        upload_id = begun["upload_id"]
        late = await client.call(
            "file.chunk", {"upload_id": upload_id, "seq": 1, "data": b64(data)}
        )
        assert error_code(late) == INVALID_PARAMS
        assert late["error"]["data"] == {"reason": "upload", "code": "order"}  # type: ignore[index]
        ok = await client.call("file.chunk", {"upload_id": upload_id, "seq": 0, "data": b64(data)})
        assert _ok(ok)["received"] == len(data)
        again = await client.call(
            "file.chunk", {"upload_id": upload_id, "seq": 0, "data": b64(data)}
        )
        assert error_code(again) == INVALID_PARAMS
        done = _ok(await client.call("file.commit", {"upload_id": upload_id}))
        assert done["file"]["size"] == len(data)
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_size_that_does_not_match_fails_the_commit(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        data = png()
        begun = _ok(await client.call("file.begin", {"name": "a.png", "size": len(data) + 5}))
        upload_id = begun["upload_id"]
        await client.call("file.chunk", {"upload_id": upload_id, "seq": 0, "data": b64(data)})
        short = await client.call("file.commit", {"upload_id": upload_id})
        assert error_code(short) == INVALID_PARAMS
        assert short["error"]["data"]["code"] == "size"  # type: ignore[index]
        again = await client.call("file.commit", {"upload_id": upload_id})
        assert error_code(again) == INVALID_PARAMS
        assert again["error"]["data"]["code"] == "unknown"  # type: ignore[index]
        too_much = _ok(await client.call("file.begin", {"name": "b.png", "size": 3}))
        over = await client.call(
            "file.chunk", {"upload_id": too_much["upload_id"], "seq": 0, "data": b64(b"abcd")}
        )
        assert over["error"]["data"]["code"] == "size"  # type: ignore[index]
        not_base64 = await client.call(
            "file.chunk", {"upload_id": too_much["upload_id"], "seq": 0, "data": "***"}
        )
        assert not_base64["error"]["data"]["code"] == "data"  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_file_that_is_neither_a_picture_nor_text_is_refused_at_commit(
    short_home: Path,
) -> None:
    app, task, client = await _start(short_home)
    try:
        begun = _ok(await client.call("file.begin", {"name": "a.bin", "size": 5}))
        await client.call(
            "file.chunk",
            {"upload_id": begun["upload_id"], "seq": 0, "data": b64(b"\x00\x01\x02\x03\x04")},
        )
        refused = await client.call("file.commit", {"upload_id": begun["upload_id"]})
        assert error_code(refused) == INVALID_PARAMS
        assert refused["error"]["data"]["reason"] == "file"  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_abort_drops_the_upload(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        begun = _ok(await client.call("file.begin", {"name": "a.png", "size": 10}))
        upload_id = begun["upload_id"]
        assert _ok(await client.call("file.abort", {"upload_id": upload_id})) == {"aborted": True}
        assert _ok(await client.call("file.abort", {"upload_id": upload_id})) == {"aborted": False}
        gone = await client.call(
            "file.chunk", {"upload_id": upload_id, "seq": 0, "data": b64(b"x")}
        )
        assert error_code(gone) == INVALID_PARAMS
        assert len(app.state.uploads) == 0
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_an_upload_nobody_touches_for_ten_minutes_is_dropped(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    clock = Clock()
    app.state.uploads = UploadBook(clock=clock)
    try:
        data = png()
        begun = _ok(await client.call("file.begin", {"name": "a.png", "size": len(data)}))
        upload_id = begun["upload_id"]
        clock.now += 599
        ok = await client.call("file.chunk", {"upload_id": upload_id, "seq": 0, "data": b64(data)})
        assert _ok(ok)["received"] == len(data)
        clock.now += 601
        late = await client.call("file.commit", {"upload_id": upload_id})
        assert error_code(late) == INVALID_PARAMS
        assert late["error"]["data"]["code"] == "unknown"  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_the_book_caps_the_count_and_the_bytes_and_frees_room_when_one_ends() -> None:
    clock = Clock()
    book = UploadBook(clock=clock, max_uploads=2, max_bytes=100)
    first = book.begin("a.png", 60, None)
    with pytest.raises(UploadError) as big:
        book.begin("b.png", 50, None)
    assert big.value.code == "too_big"
    book.begin("c.png", 40, None)
    with pytest.raises(UploadError) as many:
        book.begin("d.png", 1, None)
    assert many.value.code == "too_many"
    assert book.abort(first)
    book.begin("e.png", 10, None)
    assert len(book) == 2
    clock.now += 600
    assert len(book) == 0


async def test_a_file_over_the_size_limit_is_refused_at_begin(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        refused = await client.call("file.begin", {"name": "a.png", "size": 30 * 1024 * 1024})
        assert error_code(refused) == INVALID_PARAMS
        assert refused["error"]["data"] == {"reason": "file", "limit": "max_file_mb"}  # type: ignore[index]
        count = await client.call("file.begin", {"name": "", "size": 5})
        assert error_code(count) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_the_upload_caps_answer_over_the_socket(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    app.state.uploads = UploadBook(max_uploads=1)
    try:
        _ok(await client.call("file.begin", {"name": "a.png", "size": 5}))
        full = await client.call("file.begin", {"name": "b.png", "size": 5})
        assert error_code(full) == INVALID_PARAMS
        assert full["error"]["data"]["code"] == "too_many"  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_add_path_works_on_this_machine_and_not_from_a_phone(
    short_home: Path, tmp_path: Path
) -> None:
    app, task, client = await _start(short_home)
    try:
        picture = tmp_path / "shot.png"
        picture.write_bytes(png(9, 8))
        added = _ok(await client.call("file.add_path", {"path": str(picture)}))
        assert added["file"]["name"] == "shot.png"
        assert (added["file"]["width"], added["file"]["height"]) == (9, 8)
        relative = await client.call("file.add_path", {"path": "shot.png"})
        assert error_code(relative) == INVALID_PARAMS
        missing = await client.call("file.add_path", {"path": str(tmp_path / "none.png")})
        assert error_code(missing) == INVALID_PARAMS

        phone = RequestContext(
            state=app.state,
            connection=cast(Any, SimpleNamespace(device="d_1", app=None)),
        )
        with pytest.raises(RpcCallError) as refused:
            await file_add_path(phone, FileAddPathParams(path=str(picture)))
        assert refused.value.code == NOT_LOCAL
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_send_with_files_shows_a_model_that_cannot_see_a_note_and_the_client_the_files(
    short_home: Path,
) -> None:
    model = ScriptedChatModel(replies=["I see"])
    app, task, client = await _start(short_home, model)
    try:
        session_id = await _session(client)
        info = await _upload(client, png(4, 3), "cat.png")
        sent = await client.call(
            "message.send",
            {"session_id": session_id, "text": "what is this?", "files": [info["id"]]},
        )
        _ok(sent)
        await client.wait_for_event("run.completed")
        (user,) = _user_events(client)
        assert user["text"] == "what is this?"
        assert user["files"] == [info]
        prompt = "\n".join(model.seen[-1])
        assert "what is this?\n[A picture was sent: cat.png. You cannot see pictures.]" in prompt

        inspected = _ok(await client.call("session.inspect", {"session_id": session_id}))
        users = [m for m in inspected["messages"] if m["role"] == "user"]
        assert users[0]["files"] == [info]
        assert users[0]["text"] == "what is this?"  # the stored message holds no note

        assert [f.file_id for f in await app.state.files.list(session_id)] == [info["id"]]

        traced = _ok(await client.call("trace.get", {"session_id": session_id}))
        (model_span,) = traced["runs"][0]["children"]
        (carried,) = model_span["inputs"]
        assert (carried["file"], carried["form"]) == (info["id"], "note")
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_send_with_only_files_and_no_text(short_home: Path) -> None:
    model = ScriptedChatModel(replies=["a picture"])
    app, task, client = await _start(short_home, model)
    try:
        session_id = await _session(client)
        one = await _upload(client, png(4, 3), "one.png")
        two = await _upload(client, png(5, 3), "two.png")
        _ok(
            await client.call(
                "message.send",
                {"session_id": session_id, "text": "", "files": [one["id"], two["id"]]},
            )
        )
        await client.wait_for_event("run.completed")
        (user,) = _user_events(client)
        assert user["text"] == ""
        assert [f["id"] for f in user["files"]] == [one["id"], two["id"]]
        assert (
            "[A picture was sent: one.png. You cannot see pictures.]\n"
            "[A picture was sent: two.png. You cannot see pictures.]"
        ) in "\n".join(model.seen[-1])
        nothing = await client.call("message.send", {"session_id": session_id, "text": ""})
        assert error_code(nothing) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_an_unknown_file_or_one_of_another_session_is_invalid_params(
    short_home: Path,
) -> None:
    app, task, client = await _start(short_home)
    try:
        mine = await _session(client)
        other = await _session(client)
        info = await _upload(client, png(), "cat.png", session_id=other)
        unknown = await client.call(
            "message.send", {"session_id": mine, "text": "hi", "files": ["f_nope"]}
        )
        assert error_code(unknown) == INVALID_PARAMS
        theirs = await client.call(
            "message.send", {"session_id": mine, "text": "hi", "files": [info["id"]]}
        )
        assert error_code(theirs) == INVALID_PARAMS
        assert [f.file_id for f in await app.state.files.list(mine)] == []
        many = await client.call(
            "message.send",
            {"session_id": mine, "text": "hi", "files": [f"f_{i}" for i in range(11)]},
        )
        assert error_code(many) == INVALID_PARAMS
        assert many["error"]["data"]["limit"] == "max_per_message"  # type: ignore[index]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_the_files_come_back_when_a_client_attaches_again(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        session_id = await _session(client)
        info = await _upload(client, png(4, 3), "cat.png")
        await client.call(
            "message.send", {"session_id": session_id, "text": "look", "files": [info["id"]]}
        )
        await client.wait_for_event("run.completed")
        second = await RpcClient.connect(app.paths.socket_path)
        try:
            await second.call("hello", HELLO)
            await second.call("session.attach", {"session_id": session_id, "after_seq": 0})
            await second.wait_for_event("run.completed")
            (user,) = _user_events(second)
            assert user["text"] == "look"
            assert user["files"] == [info]
        finally:
            await second.close()
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_serve_mode_refuses_the_file_commands(short_home: Path) -> None:
    app, task = await start_daemon(serve_home(short_home))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        for method in sorted(FILE_METHODS):
            reply = await client.call(method)
            assert error_code(reply) == REFUSED_IN_SERVE, method
    finally:
        await client.close()
        await stop_daemon(app, task)
