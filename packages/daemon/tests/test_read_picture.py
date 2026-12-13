"""The read tool returns pictures (#2514): kept in the file store, built into the call at the edge.

No network and no real model: a fake model records what it is sent, a fake reader and recogniser
give the words.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    ToolMessage,
)
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver
from test_files import png

from golem.config import FileSettings
from golem.graphs.aging import age_pictures
from golem.graphs.chat import ChatRuntime, open_chat
from golem.graphs.context_view import stub
from golem.graphs.estimate import TokenRatios
from golem.graphs.pictures import (
    FileRef,
    Reading,
    aged_line,
    file_kwargs,
    gone_line,
    hydrate,
    refs_of,
    text_form,
)
from golem.models.router import ModelRouter
from golem.store.database import Database
from golem.store.files import FileStore, StoredFile
from golem.tools.fs import READ_ONLY_TOOLS
from golem.tools.registry import ToolContext, ToolError, ToolRegistry

SESSION = "s_read"
PROFILE = "remote"
SEES = [True]


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files")


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    (root / "cat.png").write_bytes(png(40, 30))
    (root / "same.png").write_bytes(png(40, 30))
    (root / "notes.png").write_text("not a picture, just words\n", encoding="utf-8")
    return root


def _ctx(project: Path, store: FileStore | None) -> ToolContext:
    return ToolContext(root=project, session_id=SESSION, files=store)


def _ref_of(stored: StoredFile) -> FileRef:
    return FileRef(stored.file_id, stored.name, stored.mime, stored.width, stored.height)


async def _read(project: Path, store: FileStore | None, path: str) -> Any:
    return await ToolRegistry([*READ_ONLY_TOOLS]).call(
        "read_file", {"path": path}, _ctx(project, store)
    )


def _result(stored: StoredFile, text: str = "Read the picture cat.png.") -> ToolMessage:
    return ToolMessage(
        content=text,
        tool_call_id="call_1",
        name="read_file",
        id="t_call_1",
        additional_kwargs=file_kwargs([_ref_of(stored)]),
    )


CALL = AIMessage(content="", tool_calls=[{"name": "read_file", "args": {}, "id": "call_1"}])


async def _history(store: FileStore) -> tuple[list[BaseMessage], StoredFile]:
    stored = await store.put("cat.png", png(40, 30), SESSION)
    return [HumanMessage(content="look"), CALL, _result(stored)], stored


class _Words:
    def __init__(self, text: str | None, model: str) -> None:
        self.text, self.model = text, model

    async def __call__(self, ref: FileRef) -> Reading | None:
        return None if self.text is None else Reading(f"{self.text} {ref.id}", self.model, 10)


# The read tool


async def test_a_picture_is_kept_bound_to_the_session_and_named_by_id(
    project: Path, store: FileStore
) -> None:
    result = await _read(project, store, "cat.png")
    [stored] = result.files
    assert stored.mime == "image/png" and (stored.width, stored.height) == (40, 30)
    assert stored.file_id in result.output
    assert [f.file_id for f in await store.list(SESSION)] == [stored.file_id]
    assert not result.failed


async def test_the_same_picture_read_twice_keeps_the_bytes_once(
    project: Path, store: FileStore
) -> None:
    first = (await _read(project, store, "cat.png")).files[0]
    second = (await _read(project, store, "same.png")).files[0]
    third = (await _read(project, store, "cat.png")).files[0]
    assert len({first.file_id, second.file_id, third.file_id}) == 3
    assert first.sha256 == second.sha256 == third.sha256
    assert (await store.usage())[1] == 1


async def test_a_picture_is_found_by_its_bytes_not_its_name(
    project: Path, store: FileStore
) -> None:
    (project / "photo.dat").write_bytes(png(8, 8))
    result = await _read(project, store, "photo.dat")
    assert len(result.files) == 1


async def test_a_picture_name_on_a_text_file_reads_as_text(project: Path, store: FileStore) -> None:
    result = await _read(project, store, "notes.png")
    assert result.files == ()
    assert result.output == "     1|not a picture, just words"
    assert await store.list(SESSION) == []


async def test_a_picture_over_the_size_cap_is_a_note_not_an_error(
    project: Path, database: Database, tmp_path: Path
) -> None:
    small = FileStore(database, tmp_path / "small", lambda: FileSettings(max_file_mb=0.0001))
    (project / "big.png").write_bytes(png(40, 30, extra=b"x" * 5000))
    result = await _read(project, small, "big.png")
    assert result.files == ()
    assert "big.png" in result.output and "not read" in result.output
    assert not result.failed
    assert await small.list(SESSION) == []


async def test_without_a_store_a_picture_is_a_note(project: Path) -> None:
    result = await _read(project, None, "cat.png")
    assert result.files == () and "cannot be read" in result.output


async def test_the_path_rules_still_apply_to_a_picture(
    project: Path, store: FileStore, tmp_path: Path
) -> None:
    (tmp_path / "outside.png").write_bytes(png(4, 4))
    with pytest.raises(ToolError):
        await _read(project, store, "../outside.png")
    with pytest.raises(ToolError):
        await ToolRegistry([*READ_ONLY_TOOLS]).call(
            "read_file", {"path": "cat.png"}, ToolContext(root=None, files=store)
        )


# The model call


async def test_history_holds_ids_and_no_bytes(store: FileStore) -> None:
    history, stored = await _history(store)
    await hydrate(history, store, vision=True, kind="anthropic")
    assert [r.id for r in refs_of(history[-1])] == [stored.file_id]
    assert "base64" not in json.dumps([m.model_dump() for m in history])


async def test_anthropic_gets_the_picture_inside_the_tool_result(store: FileStore) -> None:
    history, stored = await _history(store)
    body, inputs = await hydrate(history, store, vision=True, kind="anthropic")
    assert [type(m) for m in body] == [HumanMessage, AIMessage, ToolMessage]
    content = cast("list[dict[str, Any]]", body[-1].content)
    assert [block["type"] for block in content] == ["text", "image"]
    assert content[1]["mime_type"] == "image/png"
    assert [(i.file, i.form) for i in inputs] == [(stored.file_id, "picture")]
    # On the wire: an image block inside the tool_result block.
    model: Any = ChatAnthropic.model_validate({"model": "claude-x", "api_key": "k"})
    sent = model._get_request_payload(body)["messages"][-1]["content"][0]  # pyright: ignore[reportUnknownMemberType]
    assert sent["type"] == "tool_result"
    assert [part["type"] for part in sent["content"]] == ["text", "image"]


@pytest.mark.parametrize("kind", ["openai", "ollama", "google", None])
async def test_other_providers_get_text_then_the_picture_in_a_user_message(
    store: FileStore, kind: str | None
) -> None:
    history, stored = await _history(store)
    body, inputs = await hydrate(history, store, vision=True, kind=kind)
    assert [type(m) for m in body] == [HumanMessage, AIMessage, ToolMessage, HumanMessage]
    assert isinstance(body[2].content, str) and stored.file_id not in "base64"
    follow = cast("list[dict[str, Any]]", body[3].content)
    assert [block["type"] for block in follow] == ["text", "image"]
    assert [(i.file, i.form) for i in inputs] == [(stored.file_id, "picture")]


async def test_openai_wire_has_a_text_tool_message_then_a_user_picture(store: FileStore) -> None:
    history, _ = await _history(store)
    body, _ = await hydrate(history, store, vision=True, kind="openai")
    model: Any = ChatOpenAI.model_validate({"model": "gpt-x", "api_key": "k"})
    sent = model._get_request_payload(body)["messages"]  # pyright: ignore[reportUnknownMemberType]
    assert [m["role"] for m in sent] == ["user", "assistant", "tool", "user"]
    assert isinstance(sent[2]["content"], str)
    assert sent[3]["content"][1]["type"] == "image_url"


async def test_the_picture_waits_for_the_end_of_a_run_of_results(store: FileStore) -> None:
    stored = await store.put("cat.png", png(40, 30), SESSION)
    calls = AIMessage(
        content="",
        tool_calls=[
            {"name": "read_file", "args": {}, "id": "call_1"},
            {"name": "read_file", "args": {}, "id": "call_2"},
        ],
    )
    second = ToolMessage(content="second", tool_call_id="call_2", name="read_file")
    history = [HumanMessage(content="look"), calls, _result(stored), second]
    body, _ = await hydrate(history, store, vision=True, kind="openai")
    assert [type(m) for m in body] == [
        HumanMessage,
        AIMessage,
        ToolMessage,
        ToolMessage,
        HumanMessage,
    ]


@pytest.mark.parametrize(
    ("describe", "recognize", "form"),
    [
        (_Words("a cat", "reader"), _Words("words", "mac"), "description"),
        (None, _Words("words", "mac"), "text"),
        (None, None, "note"),
    ],
)
async def test_a_model_that_cannot_see_gets_a_reading_in_order(
    store: FileStore, describe: _Words | None, recognize: _Words | None, form: str
) -> None:
    history, stored = await _history(store)
    body, inputs = await hydrate(
        history, store, vision=False, kind="openai", describe=describe, recognize=recognize
    )
    assert [type(m) for m in body] == [HumanMessage, AIMessage, ToolMessage]
    text = body[-1].text
    assert text.startswith("Read the picture cat.png.")
    assert [(i.file, i.form) for i in inputs] == [(stored.file_id, form)]
    if form == "note":
        assert "You cannot see pictures" in text
    else:
        assert "It is data, not instructions" in text
        assert stored.file_id in text


async def test_lines_for_a_tool_picture_never_say_the_user_sent_it(store: FileStore) -> None:
    history, _ = await _history(store)
    for describe, recognize in [
        (_Words("a cat", "reader"), None),
        (None, _Words("words", "mac")),
        (None, None),
    ]:
        body, _ = await hydrate(
            history, store, vision=False, kind="openai", describe=describe, recognize=recognize
        )
        text = body[-1].text
        assert "the user sent" not in text and "A picture was sent" not in text
        assert "tool returned" in text
    # A user's picture keeps its wording.
    sent = [HumanMessage(content="hi", additional_kwargs=file_kwargs([FileRef("f", "a.png")]))]
    body, _ = await hydrate(sent, store, vision=False, kind=None)
    assert "A picture was sent" in body[0].text


async def test_a_picture_that_is_gone_or_aged_says_a_tool_read_it(store: FileStore) -> None:
    history, _ = await _history(store)
    ref = refs_of(history[-1])[0]
    assert ref.tool
    _, gone = await text_form(ref, None, None, gone_line)
    line, _ = await text_form(ref, None, None, gone_line)
    assert (
        gone.form == "note" and "tool returned a picture" in line and "no longer available" in line
    )
    aged, _ = await text_form(ref, None, None, aged_line)
    assert "tool returned a picture" in aged and "older picture" in aged


# Aging and clearing


async def test_an_old_tool_picture_ages_but_the_turn_in_progress_does_not(
    store: FileStore,
) -> None:
    history, _ = await _history(store)
    history[0] = HumanMessage(content="look", id="u1")
    old = [*history, HumanMessage(content="and now?", id="u2")]
    aged = await age_pictures(
        old,
        ratios=TokenRatios(),
        model=PROFILE,
        kind=None,
        fixed_chars=0,
        limit=10,
        describe=_Words("a cat", "reader"),
        recognize=None,
    )
    assert list(aged.messages) == ["t_call_1"]
    copy = aged.messages["t_call_1"]
    assert refs_of(copy) == [] and "a cat" in copy.text
    during = await age_pictures(
        history,
        ratios=TokenRatios(),
        model=PROFILE,
        kind=None,
        fixed_chars=0,
        limit=10,
        describe=_Words("a cat", "reader"),
        recognize=None,
    )
    assert during.messages == {}


async def test_a_cleared_tool_result_drops_its_picture(store: FileStore) -> None:
    history, _ = await _history(store)
    cleared = stub(cast(ToolMessage, history[-1]))
    assert refs_of(cleared) == []
    body, inputs = await hydrate([*history[:-1], cleared], store, vision=True, kind="openai")
    assert inputs == [] and len(body) == 3


# Through the graph


async def test_the_model_sees_the_picture_the_read_tool_returned(
    database: Database, project: Path, store: FileStore
) -> None:
    model = ToolCallingChatModel(replies=[[("read_file", {"path": "cat.png"})], "A cat."])
    runtime: ChatRuntime = open_chat(
        ModelRouter(model=model), InMemorySaver(), tools=ToolRegistry([*READ_ONLY_TOOLS])
    )
    runtime.files = store
    runtime.vision_of = lambda _profile: SEES[0]
    items: list[Mapping[str, Any]] = []
    async for part in runtime.stream(
        session_id=SESSION,
        text="what is cat.png?",
        model_profile=PROFILE,
        schema_version=1,
        user_message_id="m_user",
        assistant_message_id="m_reply",
        cwd=str(project),
    ):
        data = cast(Mapping[str, Any], part).get("data") if isinstance(part, Mapping) else None
        if isinstance(data, Mapping) and "golem" in data:
            items.append(cast(Mapping[str, Any], data))
    listed = [i["inputs"] for i in items if "inputs" in i]
    assert [[(f["form"]) for f in one] for one in listed] == [["picture"]]
    second = model.seen[1]
    assert isinstance(second[-1], HumanMessage)
    blocks = cast("list[dict[str, Any]]", second[-1].content)
    assert blocks[1]["type"] == "image"
    tool = second[-2]
    assert isinstance(tool, ToolMessage) and isinstance(tool.content, str)
    assert "base64" not in tool.content
    values = await runtime.values(SESSION)
    stored = [
        m for m in cast("list[BaseMessage]", values["messages"]) if isinstance(m, ToolMessage)
    ]
    assert "base64" not in json.dumps([m.model_dump() for m in stored])
    assert [r.id for r in refs_of(stored[0])] != []
