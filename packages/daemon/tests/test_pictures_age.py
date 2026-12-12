"""Old pictures age into text when the window is tight (#2503).

No network and no real model: a fake model records what it is sent, a fake reader and recogniser
give the words.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import Field
from test_files import png

from golem.config import ContextSettings
from golem.graphs.adapter import message_text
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
from golem.graphs.summarise import Summariser
from golem.models.router import ModelRouter
from golem.models.window import ContextWindow
from golem.sessions.usage import Usage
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
    model: ToolCallingChatModel,
    store: FileStore,
    reader: _Reader | None,
    window: int = 8192,
    database: Database | None = None,
) -> ChatRuntime:
    router = ModelRouter(model=model)
    runtime = open_chat(
        router,
        InMemorySaver(),
        tools=ToolRegistry([]),
        window_of=lambda _profile, _overrides: ContextWindow(window=window),
        context=ContextSettings(reply_reserve=1000, keep_turns=1),
        summariser=None if database is None else Summariser(router, usage=Usage(database)),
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


# Aging and the summary in one call.


def _no_asks() -> list[str]:
    return []


class _Measured(ToolCallingChatModel):
    """A model that answers summaries, and reports the input tokens a provider would: the text
    by a quarter of its characters, each picture by its own size."""

    asked: list[str] = Field(default_factory=_no_asks)

    def with_structured_output(self, schema: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        systems = [message_text(m) for m in messages if isinstance(m, SystemMessage)]
        if any("Reply with one JSON object" in text for text in systems):
            self.asked.append("\n".join(message_text(m) for m in messages[:-1]))
            body = {
                "request": f"SUMMARY-{len(self.asked)}",
                "done": ["did things"],
                "files": [],
                "facts": [],
                "open": [],
            }
            reply = AIMessage(
                content=json.dumps(body),
                usage_metadata={"input_tokens": 30, "output_tokens": 10, "total_tokens": 40},
            )
            return ChatResult(generations=[ChatGeneration(message=reply)])
        images = sum(
            1
            for m in messages
            if isinstance(m.content, list)
            for b in m.content
            if isinstance(b, dict) and cast(dict[str, Any], b).get("type") == "image"
        )
        tokens = sum(len(message_text(m)) for m in messages) // 4 + images * FULL
        self.usage = {"input_tokens": tokens, "output_tokens": 1, "total_tokens": tokens + 1}
        return super()._generate(messages, stop, run_manager, **kwargs)


def _changed(items: list[dict[str, Any]], action: str) -> list[dict[str, Any]]:
    return [i for i in items if i["golem"] == "context.changed" and i["action"] == action]


async def _pictured_turns(
    store: FileStore, database: Database, turns: int, filler: int = 0, window: int = 8192
) -> tuple[_Measured, ChatRuntime, list[FileInfo], list[list[dict[str, Any]]]]:
    model = _Measured(replies=[f"answer {n} " + "v" * filler for n in range(turns)])
    runtime = _runtime(model, store, _Reader("A sofa"), window, database)
    infos: list[FileInfo] = []
    done: list[list[dict[str, Any]]] = []
    for n in range(turns):
        infos.append(await _kept(store, f"p{n}.png"))
        done.append(await _turn(runtime, n, infos[n]))
    return model, runtime, infos, done


async def test_aging_alone_that_gets_under_the_line_makes_no_summary(
    store: FileStore, database: Database
) -> None:
    model, runtime, infos, done = await _pictured_turns(store, database, 3)

    # Turn 3 is over the line with every picture in full, and one aged picture is enough.
    assert _forms(done[2])[infos[0].id] == "description"
    for items in done:
        assert not _changed(items, "summarised") and not _changed(items, "cleared")
    assert model.asked == []
    # The checkpoint still holds the file ids of the aged message, and not its words.
    values = await runtime.values(SESSION)
    stored = [
        m for m in cast("list[BaseMessage]", values["messages"]) if isinstance(m, HumanMessage)
    ]
    assert stored[0].additional_kwargs["files"] == [infos[0].id]
    assert "aged_files" not in stored[0].additional_kwargs
    assert "A sofa" not in message_text(stored[0])


async def test_the_next_call_keeps_the_same_pictures_aged_and_still_no_summary(
    store: FileStore, database: Database
) -> None:
    model, _, infos, done = await _pictured_turns(store, database, 4)

    # The last reply of turn 4 was measured on the aged prompt of turn 3.
    assert _forms(done[3])[infos[0].id] == "description"
    assert _forms(done[3])[infos[3].id] == "picture"
    assert all(not _changed(items, "summarised") for items in done)
    assert model.asked == []


async def test_when_aging_is_not_enough_the_summary_runs_after_it(
    store: FileStore, database: Database
) -> None:
    # Long answers: the text alone passes the line once the old pictures are words.
    model, _, infos, done = await _pictured_turns(store, database, 8, filler=2600)

    summed = [i for i, items in enumerate(done) if _changed(items, "summarised")]
    assert summed and model.asked
    aged = [
        i for i, items in enumerate(done) if any(f != "picture" for f in _forms(items).values())
    ]
    assert aged and aged[0] <= summed[0]
    # The newest picture is still a picture in the call that summarised.
    assert _forms(done[summed[0]])[infos[summed[0]].id] == "picture"


# "Look again" (#2503): one picture in full for the next turn, then aged again.


def _aged_flags(items: list[dict[str, Any]]) -> dict[str, bool]:
    (request,) = [i for i in items if i["golem"] == "model.request"]
    return {i["file"]: i.get("aged", False) for i in request.get("inputs", [])}


async def test_the_order_of_cuts_leaves_a_kept_picture_for_last() -> None:
    history = _history(1, 2, 3, newest=4)
    # Room for two pictures: the oldest two would age, but f1 is kept, so f2 and f3 go.
    aged = await _age(history, int(FULL * 2.5), _Words("sofa"), keep=["f1"])
    assert list(aged) == ["u2", "u3"]
    # Still too tight: the kept picture stays in full and everything else is cut.
    tight = await _age(history, 10, _Words("sofa"), keep=["f1"])
    assert list(tight) == ["u2", "u3"]
    # A kept id that is not in the history changes nothing.
    assert list(await _age(history, 10, _Words("sofa"), keep=["f_nope"])) == ["u1", "u2", "u3"]


async def test_look_again_sends_the_picture_in_full_once_and_the_next_call_ages_it_again(
    store: FileStore,
) -> None:
    model = ToolCallingChatModel(replies=["a", "b", "c", "d"])
    runtime = _runtime(model, store, _Reader("A sofa"))
    infos = [await _kept(store, f"p{n}.png") for n in range(4)]

    for n in range(2):
        await _turn(runtime, n, infos[n])
    runtime.look_again(SESSION, infos[0].id)
    third = await _turn(runtime, 2, infos[2])
    # Without the look, turn 3 ages the first picture (see the tests above).
    assert _forms(third)[infos[0].id] == "picture"
    assert _aged_flags(third)[infos[0].id] is False
    assert runtime.looking(SESSION) == frozenset({infos[0].id})

    fourth = await _turn(runtime, 3, infos[3])
    assert runtime.looking(SESSION) == frozenset()
    assert _forms(fourth)[infos[0].id] == "description"
    assert _aged_flags(fourth)[infos[0].id] is True
    assert _aged_flags(fourth)[infos[3].id] is False
    assert any("A sofa of p0.png" in str(m.content) for m in model.seen[3])


async def test_look_again_keeps_the_picture_and_cuts_others_when_the_room_is_short(
    store: FileStore,
) -> None:
    model = ToolCallingChatModel(replies=["a", "b", "c", "d"])
    runtime = _runtime(model, store, _Reader("A sofa"))
    infos = [await _kept(store, f"p{n}.png") for n in range(4)]
    for n in range(3):
        await _turn(runtime, n, infos[n])
    runtime.look_again(SESSION, infos[0].id)
    last = await _turn(runtime, 3, infos[3])
    forms = _forms(last)
    # The kept picture stays in full; the others are cut instead, and the newest is never cut.
    assert forms[infos[0].id] == "picture"
    assert forms[infos[1].id] == "description" and forms[infos[2].id] == "description"
    assert forms[infos[3].id] == "picture"
