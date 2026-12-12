"""Old pictures age into text when the window is tight (#2503).

No network and no real model: a fake model records what it is sent, a fake reader and recogniser
give the words.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import BaseMessage, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from test_files import png

from golem.config import ContextSettings
from golem.graphs.aging import age_pictures, newest_user_message
from golem.graphs.chat import ChatRuntime, open_chat
from golem.graphs.estimate import TokenRatios
from golem.graphs.pictures import (
    FileRef,
    Reading,
    aged_line,
    picture_tokens,
    user_message,
)
from golem.models.router import ModelRouter
from golem.models.window import ContextWindow
from golem.store.database import Database
from golem.store.files import FileStore
from golem.tools.registry import ToolRegistry
from golem_protocol.events import FileInfo

SESSION = "s_age"
PROFILE = "remote"
W, H = 1568, 1176
FULL = picture_tokens(None, W, H)


def _ref(n: int) -> FileRef:
    return FileRef(f"f{n}", f"p{n}.png", "image/png", W, H)


def _history(*pictured: int, newest: int | None = None) -> list[BaseMessage]:
    """One user message per number: ``p{n}.png`` attached, unless the number is negative."""
    messages: list[BaseMessage] = []
    for n in pictured:
        messages.append(user_message(f"ask {n}", f"u{n}", [_ref(n)]))
    if newest is not None:
        messages.append(user_message("now", "unow", [_ref(newest)]))
    return messages


class _Words:
    def __init__(self, text: str | None, model: str = "reader") -> None:
        self.text, self.model = text, model
        self.seen: list[str] = []

    async def __call__(self, ref: FileRef) -> Reading | None:
        self.seen.append(ref.id)
        return None if self.text is None else Reading(f"{self.text} {ref.id}", self.model, 10)


async def _age(
    history: Sequence[BaseMessage],
    limit: int,
    describe: _Words | None = None,
    recognize: _Words | None = None,
    keep: Sequence[str] = (),
) -> dict[str, BaseMessage]:
    aged = await age_pictures(
        history,
        ratios=TokenRatios(),
        model=PROFILE,
        kind=None,
        fixed_chars=0,
        limit=limit,
        describe=describe,
        recognize=recognize,
        keep=keep,
    )
    return aged.messages


async def test_the_oldest_pictures_age_first_one_by_one_until_it_fits() -> None:
    history = _history(1, 2, 3, newest=4)
    # Four pictures; room for three and a half. One aged picture is enough.
    one = await _age(history, int(FULL * 3.5), _Words("sofa"))
    assert list(one) == ["u1"]
    two = await _age(history, int(FULL * 2.5), _Words("sofa"))
    assert list(two) == ["u1", "u2"]
    # Not even the newest message's picture is ever aged, whatever the limit.
    every = await _age(history, 10, _Words("sofa"))
    assert list(every) == ["u1", "u2", "u3"]


async def test_nothing_ages_when_the_prompt_is_under_the_line() -> None:
    assert await _age(_history(1, 2, newest=3), FULL * 10, _Words("sofa")) == {}


async def test_the_pictures_of_the_newest_user_message_are_never_aged() -> None:
    history = _history(newest=1)
    assert await _age(history, 10, _Words("sofa")) == {}
    # A note from golem after it is not the newest user message.
    from golem.graphs.notes import note

    assert newest_user_message([*history, note("wrap up")]) is history[0]


async def test_an_aged_message_has_the_description_in_place_of_the_picture() -> None:
    history = _history(1, newest=2)
    (message,) = (await _age(history, 10, _Words("A cat."))).values()
    assert isinstance(message.content, str)
    assert "ask 1" in message.content and "A cat. f1" in message.content
    assert message.additional_kwargs["files"] == []
    assert message.additional_kwargs["aged_files"] == [
        {
            "id": "f1",
            "form": "description",
            "tokens": message.additional_kwargs["aged_files"][0]["tokens"],
            "by": "reader",
        }
    ]
    # The stored message is untouched.
    assert history[0].additional_kwargs["files"] == ["f1"]


async def test_the_fallback_is_description_then_words_then_a_note() -> None:
    history = _history(1, newest=2)

    def form(aged: dict[str, BaseMessage]) -> tuple[str, str | None]:
        row = aged["u1"].additional_kwargs["aged_files"][0]
        return row["form"], row["by"]

    both = await _age(history, 10, _Words("desc"), _Words("words", "macos-vision"))
    assert form(both) == ("description", "reader")
    reader_down = await _age(history, 10, _Words(None), _Words("words", "macos-vision"))
    assert form(reader_down) == ("text", "macos-vision")
    nothing = await _age(history, 10, _Words(None), _Words(None))
    assert form(nothing) == ("note", None)
    assert aged_line("p1.png") in cast(str, nothing["u1"].content)
    assert "cannot see" not in cast(str, nothing["u1"].content)
    bare = await _age(history, 10)
    assert form(bare) == ("note", None)


async def test_a_picture_whose_words_cost_more_stays_a_picture() -> None:
    history = _history(1, newest=2)
    long = _Words("w" * (FULL * 8))
    assert await _age(history, 10, long) == {}


async def test_a_kept_id_stays_in_full() -> None:
    history = _history(1, 2, newest=3)
    aged = await _age(history, 10, _Words("sofa"), keep=["f1"])
    assert list(aged) == ["u2"]


async def test_the_same_history_ages_the_same_pictures_and_a_longer_one_ages_more() -> None:
    history = _history(1, 2, 3, newest=4)
    limit = int(FULL * 3.5)
    first = await _age(history, limit, _Words("sofa"))
    again = await _age(history, limit, _Words("sofa"))
    assert list(first) == list(again)
    assert {k: v.content for k, v in first.items()} == {k: v.content for k, v in again.items()}
    longer = await _age(_history(1, 2, 3, 4, newest=5), limit, _Words("sofa"))
    assert list(longer) == ["u1", "u2"]
    assert list(first) == list(longer)[: len(first)]


# The whole call: ModelRouter(model=...) has no provider kind, so a picture counts 2,352 tokens.


class _Reader:
    def __init__(self, text: str | None) -> None:
        self.text = text
        self.calls: list[str] = []

    async def describe(
        self, ref: FileRef, *, session_id: str | None = None, local_only: bool = False
    ) -> Reading | None:
        self.calls.append(ref.id)
        return None if self.text is None else Reading(f"{self.text} of {ref.name}", "gemma", 12)


SEES = [True]


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files")


def _runtime(
    model: ToolCallingChatModel, store: FileStore, reader: _Reader | None, window: int = 8192
) -> ChatRuntime:
    runtime = open_chat(
        ModelRouter(model=model),
        InMemorySaver(),
        tools=ToolRegistry([]),
        window_of=lambda _profile, _overrides: ContextWindow(window=window),
        context=ContextSettings(reply_reserve=1000),
    )
    runtime.files = store
    runtime.vision_of = lambda _profile: SEES[0]
    runtime.reader = cast(Any, reader)
    return runtime


async def _kept(store: FileStore, name: str) -> FileInfo:
    kept = await store.put(name, png(40, 30), SESSION)
    return FileInfo(id=kept.file_id, name=name, mime=kept.mime, size=kept.size, width=W, height=H)


async def _turn(
    runtime: ChatRuntime, n: int, info: FileInfo, sees: bool = True
) -> list[dict[str, Any]]:
    SEES[0] = sees
    items: list[dict[str, Any]] = []
    async for part in runtime.stream(
        session_id=SESSION,
        text=f"look at {info.name}",
        model_profile=PROFILE,
        schema_version=1,
        user_message_id=f"m_user{n}",
        assistant_message_id=f"m_reply{n}",
        files=[info],
    ):
        data = cast(Mapping[str, Any], part).get("data") if isinstance(part, Mapping) else None
        if isinstance(data, Mapping) and "golem" in data:
            items.append(dict(cast(Mapping[str, Any], data)))
    return items


def _forms(items: list[dict[str, Any]]) -> dict[str, str]:
    (request,) = [i for i in items if i["golem"] == "model.request"]
    return {i["file"]: i["form"] for i in request.get("inputs", [])}


def _images(call: Sequence[BaseMessage]) -> int:
    return sum(
        1
        for m in call
        if isinstance(m, HumanMessage) and isinstance(m.content, list)
        for b in m.content
        if isinstance(b, dict) and cast(dict[str, Any], b).get("type") == "image"
    )


async def test_a_long_chat_sends_old_pictures_as_text_and_reports_each_form(
    store: FileStore,
) -> None:
    model = ToolCallingChatModel(replies=["a", "b", "c", "d"])
    reader = _Reader("A sofa")
    runtime = _runtime(model, store, reader)
    infos = [await _kept(store, f"p{n}.png") for n in range(4)]

    forms: list[dict[str, str]] = []
    for n, info in enumerate(infos):
        forms.append(_forms(await _turn(runtime, n, info)))

    # Two pictures and their text fit; the third turn does not, so the oldest ages.
    assert set(forms[0].values()) == {"picture"}
    assert forms[2][infos[0].id] == "description"
    assert forms[2][infos[2].id] == "picture"
    assert forms[3][infos[0].id] == "description"
    for n, form in enumerate(forms):
        assert form[infos[n].id] == "picture"
    # The call itself got the words, and fewer pictures than the history has.
    third = model.seen[2]
    assert _images(third) < 3
    assert any("A sofa of p0.png" in str(m.content) for m in third)


async def test_two_calls_in_a_row_age_the_same_pictures(store: FileStore) -> None:
    model = ToolCallingChatModel(replies=["a", "b", "c", "d"])
    runtime = _runtime(model, store, _Reader(None))
    infos = [await _kept(store, f"p{n}.png") for n in range(4)]
    seen: list[dict[str, str]] = []
    for n, info in enumerate(infos):
        seen.append(_forms(await _turn(runtime, n, info)))
    # No reader and no recogniser: a note, the same for the same picture on each later call.
    assert seen[2][infos[0].id] == "note"
    assert seen[3][infos[0].id] == "note"
    assert seen[3][infos[1].id] in ("note", "picture")
    assert seen[3][infos[3].id] == "picture"


async def test_a_model_that_cannot_see_is_not_aged(store: FileStore) -> None:
    model = ToolCallingChatModel(replies=["a", "b", "c"])
    reader = _Reader("A sofa")
    runtime = _runtime(model, store, reader, window=32768)
    for n in range(3):
        forms = _forms(await _turn(runtime, n, await _kept(store, f"p{n}.png"), sees=False))
        assert set(forms.values()) == {"description"}
    assert len(set(reader.calls)) == 3
