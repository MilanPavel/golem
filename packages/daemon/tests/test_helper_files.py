"""A brief and a result of a helper can carry files (#2516): ids only, no bytes copied.

No network, no real model: the fake model records what each call was sent. The lead and its
helpers share one scripted model, so ``seen`` holds the calls in the order they were made.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

import pytest
from langchain_core.messages import BaseMessage, ToolMessage
from test_files import png
from test_helper_restart import LIVE, Chat, Setup, make_chat

from golem.graphs.pictures import FILES_KEY
from golem.sessions import manager as manager_module
from golem.store.database import Database
from golem.store.files import FileStore
from golem.tools import delegate as delegate_module

ID = re.compile(r"f_[0-9a-f]{32}")
SETUP = Setup(False)


class _Script(list[Any]):
    """Replies where a callable is asked for its reply when its turn comes."""

    def pop(self, index: int = 0) -> Any:  # pyright: ignore[reportIncompatibleMethodOverride]
        item = super().pop(index)
        return item() if callable(item) else item


@pytest.fixture(autouse=True)
async def _settled(database: Database) -> AsyncIterator[None]:
    yield
    for chat in LIVE:
        await chat.manager.cancel_all()
    LIVE.clear()


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    (root / "cat.png").write_bytes(png(40, 30))
    return root


def _setup(
    database: Database, project: Path, tmp_path: Path, *, sees: bool = True
) -> tuple[Chat, FileStore]:
    chat = make_chat(database, [], SETUP, project, tmp_path)
    chat.model.replies = _Script()  # type: ignore[assignment]
    store = FileStore(database, tmp_path / "files")
    chat.runtime.files = store
    chat.runtime.vision_of = lambda _profile: sees
    return chat, store


def _replies(chat: Chat, replies: list[Any]) -> None:
    cast(list[Any], chat.model.replies).extend(replies)


def _brief(*ids: str, brief: str = "look at these") -> list[tuple[str, dict[str, Any]]]:
    return [("delegate", {"agent": "explorer", "brief": brief, "files": list(ids)})]


def _blocks(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for message in messages:
        if isinstance(message.content, list):
            out.extend(b for b in message.content if isinstance(b, dict))
    return out


def _images(messages: list[BaseMessage]) -> int:
    return sum(b.get("type") == "image" for b in _blocks(messages))


def _text(messages: list[BaseMessage]) -> str:
    parts = [str(m.text) for m in messages]
    parts.extend(str(b.get("text", "")) for b in _blocks(messages))
    return "\n".join(parts)


def _last_result(chat: Chat) -> str:
    return next(m.text for m in reversed(chat.model.seen[-1]) if isinstance(m, ToolMessage))


async def _run(chat: Chat, lead: str) -> list[str]:
    """Run one turn to its end. Gives the ids of the helper sessions it started."""
    await chat.manager.send(lead, "go")
    events = await chat.until(lead, "run.completed")
    return [e.data.helper_id for e in events if e.type == "helper.started"]


async def test_a_picture_in_the_brief_reaches_a_helper_that_sees(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    cat = await store.put("cat.png", png(40, 30), lead)
    _replies(chat, [_brief(cat.file_id), "a cat", "done"])
    (helper,) = await _run(chat, lead)

    helper_call = chat.model.seen[1]
    assert _images(helper_call) == 1
    assert cat.file_id in _text(helper_call)
    # The helper holds the file by a link of its own, and the lead keeps its link.
    assert [f.file_id for f in await store.list(helper)] == [cat.file_id]
    assert [f.file_id for f in await store.list(lead)] == [cat.file_id]


async def test_a_helper_that_cannot_see_gets_a_note_for_the_picture(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path, sees=False)
    lead = await chat.lead(project)
    cat = await store.put("cat.png", png(40, 30), lead)
    _replies(chat, [_brief(cat.file_id), "ok", "done"])
    await _run(chat, lead)

    helper_call = chat.model.seen[1]
    assert _images(helper_call) == 0
    assert "cat.png" in _text(helper_call) and "cannot see pictures" in _text(helper_call)


async def test_a_text_file_in_the_brief_goes_in_as_text(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path, sees=False)
    lead = await chat.lead(project)
    notes = await store.put("notes.txt", b"the secret word is plum\n", lead)
    _replies(chat, [_brief(notes.file_id), "plum", "done"])
    await _run(chat, lead)

    assert "the secret word is plum" in _text(chat.model.seen[1])


async def test_an_unknown_and_a_foreign_id_are_a_note_and_the_run_goes_on(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    other = await chat.lead(project)
    mine = await store.put("cat.png", png(40, 30), lead)
    theirs = await store.put("dog.png", png(10, 10), other)
    unknown = "f_" + "0" * 32
    _replies(chat, [_brief(unknown, theirs.file_id, mine.file_id), "ok", "done"])
    await _run(chat, lead)

    result = _last_result(chat)
    assert f"did not get {unknown}" in result and f"did not get {theirs.file_id}" in result
    assert f"did not get {mine.file_id}" not in result
    assert _images(chat.model.seen[1]) == 1
    # The other chat's file is still only the other chat's.
    assert [f.file_id for f in await store.list(other)] == [theirs.file_id]
    assert [f.file_id for f in await store.list(lead)] == [mine.file_id]


async def test_a_brief_carries_eight_files_and_the_rest_is_a_note(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    made = [await store.put(f"n{i}.txt", f"text {i}".encode(), lead) for i in range(10)]
    ids = [f.file_id for f in made]
    _replies(chat, [_brief(*ids), "ok", "done"])
    (helper,) = await _run(chat, lead)

    assert [f.file_id for f in await store.list(helper)] == ids[:8]
    assert "got the first 8 files; the other 2 were left out" in _last_result(chat)


async def test_a_file_the_helper_names_comes_back_to_the_lead(
    database: Database, project: Path, tmp_path: Path
) -> None:
    def reads() -> Any:
        return [("read_file", {"path": "cat.png"})]

    def names() -> str:
        return f"it is a cat, see file {ID.findall(_text(chat.model.seen[-1]))[-1]}"

    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    _replies(chat, [_brief(brief="read cat.png"), reads, names, "done"])
    (helper,) = await _run(chat, lead)

    (kept,) = await store.list(helper)
    assert [f.file_id for f in await store.list(lead)] == [kept.file_id]
    # The lead's next call has the picture in the provider's shape, and the id in the words.
    final = chat.model.seen[-1]
    assert _images(final) == 1
    assert f"cat.png (file {kept.file_id})" in _text(final)
    # The history holds ids, never bytes.
    values = await chat.runtime.values(lead)
    sent = cast(list[BaseMessage], values["messages"])
    result = next(m for m in sent if isinstance(m, ToolMessage))
    assert result.additional_kwargs[FILES_KEY] == [kept.file_id]
    assert "base64" not in repr(sent)


async def test_a_result_hands_back_at_most_the_cap_and_says_so(
    database: Database, project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(manager_module, "MAX_BACK", 2)
    monkeypatch.setattr(delegate_module, "MAX_BACK", 2)
    for n in range(3):
        (project / f"p{n}.png").write_bytes(png(10 + n, 10))

    def reads() -> Any:
        return [("read_file", {"path": f"p{n}.png"}) for n in range(3)]

    def names() -> str:
        return "all of " + " ".join(dict.fromkeys(ID.findall(_text(chat.model.seen[-1]))))

    chat, _store = _setup(database, project, tmp_path, sees=False)
    lead = await chat.lead(project)
    _replies(chat, [_brief(brief="read the p files"), reads, names, "done"])
    await _run(chat, lead)

    result = _last_result(chat)
    assert "1 more files named in the answer were not passed on" in result
    assert result.count("(file f_") == 2


async def test_a_lent_file_the_helper_names_is_not_handed_back(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    cat = await store.put("cat.png", png(40, 30), lead)
    _replies(chat, [_brief(cat.file_id), f"it is file {cat.file_id}", "done"])
    await _run(chat, lead)

    result = _last_result(chat)
    assert "Files from the helper" not in result
    assert _images(chat.model.seen[-1]) == 0
    values = await chat.runtime.values(lead)
    sent = cast(list[BaseMessage], values["messages"])
    tool = next(m for m in sent if isinstance(m, ToolMessage))
    assert FILES_KEY not in tool.additional_kwargs


async def test_a_lent_and_a_new_file_named_only_the_new_one_comes_back(
    database: Database, project: Path, tmp_path: Path
) -> None:
    def reads() -> Any:
        return [("read_file", {"path": "cat.png"})]

    def names() -> str:
        found = ID.findall(_text(chat.model.seen[-1]))
        return f"{lent.file_id} and {found[-1]}"

    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    lent = await store.put("lent.txt", b"lent words", lead)
    _replies(chat, [_brief(lent.file_id), reads, names, "done"])
    (helper,) = await _run(chat, lead)

    new = next(f for f in await store.list(helper) if f.file_id != lent.file_id)
    result = _last_result(chat)
    assert f"cat.png (file {new.file_id})" in result
    assert f"(file {lent.file_id})" not in result
    assert {f.file_id for f in await store.list(lead)} == {lent.file_id, new.file_id}


async def test_a_name_the_helper_does_not_hold_is_not_handed_back(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    other = await chat.lead(project)
    theirs = await store.put("dog.png", png(10, 10), other)
    _replies(chat, [_brief(), f"look at file {theirs.file_id}", "done"])
    await _run(chat, lead)

    assert await store.list(lead) == []
    assert "Files from the helper" not in _last_result(chat)


async def test_parallel_helpers_each_get_their_own_files(
    database: Database, project: Path, tmp_path: Path
) -> None:
    chat, store = _setup(database, project, tmp_path, sees=False)
    lead = await chat.lead(project)
    one = await store.put("one.txt", b"first words", lead)
    two = await store.put("two.txt", b"second words", lead)
    batch = [
        (
            "delegate",
            {
                "batch": [
                    {"agent": "explorer", "brief": "a", "files": [one.file_id]},
                    {"agent": "explorer", "brief": "b", "files": [two.file_id]},
                ]
            },
        )
    ]
    _replies(chat, [batch, "x", "y", "done"])
    first, second = await _run(chat, lead)

    assert [f.file_id for f in await store.list(first)] == [one.file_id]
    assert [f.file_id for f in await store.list(second)] == [two.file_id]
    seen = [_text(call) for call in chat.model.seen[1:3]]
    assert sorted(("first words" in t, "second words" in t) for t in seen) == [
        (False, True),
        (True, False),
    ]


async def test_a_file_one_helper_returned_goes_to_the_next_helper(
    database: Database, project: Path, tmp_path: Path
) -> None:
    def reads() -> Any:
        return [("read_file", {"path": "cat.png"})]

    def names() -> str:
        return f"file {ID.findall(_text(chat.model.seen[-1]))[-1]}"

    def second() -> Any:
        return _brief(ID.findall(_text(chat.model.seen[-1]))[-1], brief="what is in it")

    chat, store = _setup(database, project, tmp_path)
    lead = await chat.lead(project)
    _replies(chat, [_brief(brief="read cat.png"), reads, names, second, "a cat", "done"])
    first, again = await _run(chat, lead)

    (kept,) = await store.list(first)
    assert [f.file_id for f in await store.list(again)] == [kept.file_id]
    assert _images(chat.model.seen[4]) == 1
