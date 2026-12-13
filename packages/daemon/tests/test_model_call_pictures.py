"""The model call carries a picture: built at the call from the file store, never stored (#2494).

No network and no real model: a fake model records what it is sent.
"""

from __future__ import annotations

import base64
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import BaseMessage, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from test_files import png

from golem.graphs.adapter import trace_messages
from golem.graphs.chat import ChatRuntime, open_chat
from golem.graphs.context_view import sent_chars
from golem.graphs.pictures import (
    FileRef,
    hydrate,
    picture_chars,
    picture_tokens,
    refuses_pictures,
    text_with_notes,
    user_message,
)
from golem.graphs.summarise import render
from golem.models.router import ModelRouter
from golem.store.database import Database
from golem.store.files import FileStore
from golem.tools.registry import ToolRegistry
from golem_protocol.events import FileInfo

SESSION = "s_pic"
PROFILE = "remote"
"""The one name a router with a fixed model answers to. ``SEEING`` and ``BLIND`` set its fact."""
SEEING, BLIND = True, False


SEES = [True]


def _runtime(model: ToolCallingChatModel, store: FileStore, saver: InMemorySaver) -> ChatRuntime:
    runtime = open_chat(ModelRouter(model=model), saver, tools=ToolRegistry([]))
    runtime.files = store
    runtime.vision_of = lambda _profile: SEES[0]
    return runtime


async def _turn(
    runtime: ChatRuntime,
    text: str,
    sees: bool,
    files: Sequence[FileInfo] = (),
    n: int = 0,
) -> list[dict[str, Any]]:
    SEES[0] = sees
    items: list[dict[str, Any]] = []
    async for part in runtime.stream(
        session_id=SESSION,
        text=text,
        model_profile=PROFILE,
        schema_version=1,
        user_message_id=f"m_user{n}",
        assistant_message_id=f"m_reply{n}",
        files=files,
    ):
        data = cast(Mapping[str, Any], part).get("data") if isinstance(part, Mapping) else None
        if isinstance(data, Mapping) and "golem" in data:
            items.append(dict(cast(Mapping[str, Any], data)))
    return items


async def _kept(store: FileStore, name: str = "cat.png") -> FileInfo:
    kept = await store.put(name, png(40, 30), SESSION)
    return FileInfo(id=kept.file_id, name=name, mime=kept.mime, size=kept.size, width=40, height=30)


def _user(call: Sequence[BaseMessage], index: int = 0) -> BaseMessage:
    return [m for m in call if isinstance(m, HumanMessage)][index]


def _blocks(message: BaseMessage) -> list[dict[str, Any]]:
    assert isinstance(message.content, list)
    return [cast(dict[str, Any], b) for b in message.content]


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files")


async def test_a_model_that_sees_gets_a_text_block_and_a_standard_picture_block(
    store: FileStore,
) -> None:
    info = await _kept(store)
    model = ToolCallingChatModel(replies=["a cat"])
    runtime = _runtime(model, store, InMemorySaver())
    items = await _turn(runtime, "what is this?", SEEING, [info])

    blocks = _blocks(_user(model.seen[0]))
    assert blocks[0] == {"type": "text", "text": "what is this?"}
    data = base64.b64encode(png(40, 30)).decode()
    assert blocks[1] == {"type": "image", "base64": data, "mime_type": "image/png"}
    assert all(b["type"] != "image_url" for b in blocks)
    (request,) = [i for i in items if i["golem"] == "model.request"]
    (only,) = request["inputs"]
    assert (only["file"], only["form"]) == (info.id, "picture")
    assert only["tokens"] > 0


async def test_a_model_that_cannot_see_gets_the_text_and_a_note(store: FileStore) -> None:
    info = await _kept(store)
    model = ToolCallingChatModel(replies=["I cannot see"])
    items = await _turn(_runtime(model, store, InMemorySaver()), "what is this?", BLIND, [info])

    sent = _user(model.seen[0])
    assert sent.content == (
        "what is this?\n[A picture was sent: cat.png. You cannot see pictures.]\n"
        f"[Files with this message: cat.png (file {info.id})]"
    )
    (request,) = [i for i in items if i["golem"] == "model.request"]
    assert [(i["file"], i["form"]) for i in request["inputs"]] == [(info.id, "note")]


async def test_the_checkpoint_keeps_ids_and_names_never_bytes(store: FileStore) -> None:
    info = await _kept(store)
    saver = InMemorySaver()
    runtime = _runtime(ToolCallingChatModel(replies=["ok"]), store, saver)
    await _turn(runtime, "look", SEEING, [info])

    values = await runtime.values(SESSION)
    kept = cast("list[BaseMessage]", values["messages"])
    (stored,) = [m for m in kept if isinstance(m, HumanMessage)]
    assert stored.content == "look"
    assert stored.additional_kwargs["files"] == [info.id]
    assert stored.additional_kwargs["file_info"][0]["name"] == "cat.png"
    assert "base64" not in repr(values)


async def test_a_session_that_changes_model_gets_each_model_its_own_form(
    store: FileStore,
) -> None:
    info = await _kept(store)
    model = ToolCallingChatModel(replies=["a cat", "still a cat", "no idea"])
    runtime = _runtime(model, store, InMemorySaver())
    await _turn(runtime, "what is this?", SEEING, [info], n=0)
    await _turn(runtime, "again", BLIND, n=1)
    await _turn(runtime, "and now", SEEING, n=2)

    assert [b["type"] for b in _blocks(_user(model.seen[0]))] == ["text", "image", "text"]
    old = _user(model.seen[1])
    assert old.content == (
        "what is this?\n[A picture was sent: cat.png. You cannot see pictures.]\n"
        f"[Files with this message: cat.png (file {info.id})]"
    )
    assert [b["type"] for b in _blocks(_user(model.seen[2]))] == ["text", "image", "text"]


async def test_a_restart_between_turns_still_shows_the_picture(
    database: Database, tmp_path: Path
) -> None:
    saver = InMemorySaver()
    first = FileStore(database, tmp_path / "files")
    info = await _kept(first)
    model = ToolCallingChatModel(replies=["a cat", "yes"])
    await _turn(_runtime(model, first, saver), "what is this?", SEEING, [info], n=0)

    # A new runtime and a new store on the same disk: nothing but the checkpoint carries over.
    again = _runtime(model, FileStore(database, tmp_path / "files"), saver)
    await _turn(again, "same one?", SEEING, n=1)
    assert [b["type"] for b in _blocks(_user(model.seen[1]))] == ["text", "image", "text"]


async def test_a_refusal_retries_once_with_notes_and_records_them(
    store: FileStore, caplog: pytest.LogCaptureFixture
) -> None:
    class Refusing(ToolCallingChatModel):
        def _generate(self, messages: list[BaseMessage], *args: Any, **kwargs: Any) -> Any:
            if any(isinstance(m.content, list) for m in messages):
                raise ValueError("400: this model does not support image input")
            return super()._generate(messages, *args, **kwargs)

    info = await _kept(store)
    model = Refusing(replies=["words only"])
    with caplog.at_level("WARNING", logger="golem.chat"):
        items = await _turn(_runtime(model, store, InMemorySaver()), "what?", SEEING, [info])

    assert len(model.seen) == 1
    assert "You cannot see pictures" in str(_user(model.seen[0]).content)
    (response,) = [i for i in items if i["golem"] == "model.response"]
    assert [i["form"] for i in response["inputs"]] == ["note"]
    assert "retrying with notes" in caplog.text


async def test_an_error_that_is_not_about_pictures_is_not_retried(store: FileStore) -> None:
    class Failing(ToolCallingChatModel):
        def _generate(self, messages: list[BaseMessage], *args: Any, **kwargs: Any) -> Any:
            raise RuntimeError("the server fell over")

    info = await _kept(store)
    model = Failing(replies=[])
    with pytest.raises(RuntimeError):
        await _turn(_runtime(model, store, InMemorySaver()), "what?", SEEING, [info])


async def test_a_picture_whose_bytes_are_gone_becomes_a_note(store: FileStore) -> None:
    ref = FileRef("f_missing", "lost.png", "image/png", 4, 4)
    sent, inputs = await hydrate(
        [user_message("hi", "m1", [ref])], store, vision=True, kind="openai"
    )
    assert sent[0].content == (
        "hi\n[A picture was sent: lost.png. It is no longer available.]\n"
        "[Files with this message: lost.png (file f_missing)]"
    )
    assert [(i.file, i.form) for i in inputs] == [("f_missing", "note")]


async def test_a_message_without_files_and_the_stored_list_are_untouched(
    store: FileStore,
) -> None:
    plain = HumanMessage(content="hello", id="m0")
    stored = user_message("look", "m1", [FileRef("f_1", "a.png", "image/png", 1, 1)])
    sent, inputs = await hydrate([plain, stored], store, vision=False, kind=None)
    assert sent[0] is plain and inputs[0].form == "note"
    assert stored.content == "look"


def test_summaries_and_helpers_get_the_text_and_the_note_not_the_picture() -> None:
    message = user_message("what is this?", "m1", [FileRef("f_1", "cat.png", "image/png", 4, 3)])
    assert text_with_notes(message, "what is this?") == (
        "what is this?\n[A picture was sent: cat.png. You cannot see pictures.]"
    )
    (line,) = render([message])
    assert "[A picture was sent: cat.png." in line
    assert "base64" not in line


def test_sizes_count_the_picture_in_every_estimate() -> None:
    message = user_message("hi", "m1", [FileRef("f_1", "cat.png", "image/png", 1568, 1176)])
    assert picture_chars(message) == picture_tokens(None, 1568, 1176) * 4 > 0
    assert sent_chars(message) == 2 + picture_chars(message)
    (shown,) = trace_messages({"messages": [message]})
    assert shown.text == "hi" and shown.files == ["f_1"]
    assert shown.picture_chars == picture_chars(message)
    assert picture_chars(HumanMessage(content="hi")) == 0


def test_the_token_rule_per_provider_family() -> None:
    assert picture_tokens("openai", 1568, 1176) == 765
    assert picture_tokens("google", 1568, 1176) == 258 * 3 * 2
    assert 2400 < picture_tokens("anthropic", 1568, 1176) < 2600
    assert picture_tokens("ollama", 1568, 1176) == 56 * 42
    assert picture_tokens("ollama", 8, 8) == 256
    assert picture_tokens(None, None, None) == picture_tokens("ollama", 1568, 1176)


def test_which_errors_say_the_model_takes_no_pictures() -> None:
    assert refuses_pictures(ValueError("400 invalid_request_error: image input is not supported"))
    assert refuses_pictures(ValueError("this model does not support vision"))
    assert not refuses_pictures(ValueError("connection reset"))
    assert not refuses_pictures(cast(Any, type("E", (Exception,), {"status_code": 429}))("image"))
