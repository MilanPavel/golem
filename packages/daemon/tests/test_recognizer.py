"""Text from a picture with no model: the system's text recognition as a reading of kind text.

The recogniser is faked except in one test that runs the real one on a Mac (skipped elsewhere).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from test_files import png

from golem.graphs.pictures import FileRef, Reading, hydrate, user_message
from golem.graphs.recognizer import MODEL, Recognizer, vision
from golem.store.database import Database
from golem.store.files import FileStore
from golem.tools.untrusted import TEXT_NOTE

SESSION = "s_ocr"
FIXTURE = Path(__file__).parent / "fixtures" / "invoice.png"


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files")


async def _ref(store: FileStore, data: bytes | None = None) -> FileRef:
    kept = await store.put("shot.png", data or png(40, 30), SESSION)
    return FileRef(kept.file_id, "shot.png", kept.mime, 40, 30)


class _Tool:
    """A recogniser that answers a fixed text (or None) and counts its runs."""

    def __init__(self, answer: str | None) -> None:
        self.answer = answer
        self.paths: list[str] = []

    async def __call__(self, path: str) -> str | None:
        self.paths.append(path)
        return self.answer


async def _send(
    store: FileStore,
    ref: FileRef,
    *,
    recognizer: Recognizer | None,
    description: str | None = None,
) -> tuple[str, str, str | None]:
    async def describe(_ref: FileRef) -> Reading | None:
        return None if description is None else Reading(description, "ollama/vl", 5)

    sent, inputs = await hydrate(
        [user_message("what does it say?", "m1", [ref])],
        store,
        vision=False,
        kind=None,
        describe=describe,
        recognize=recognizer.read if recognizer else None,
    )
    (only,) = inputs
    return str(sent[0].content), only.form, only.by


async def test_the_words_are_wrapped_as_untrusted_and_named_in_the_trace(store: FileStore) -> None:
    ref = await _ref(store)
    recognizer = Recognizer(store, run=_Tool("INVOICE 4721"), platform="darwin")
    content, form, by = await _send(store, ref, recognizer=recognizer)
    assert form == "text" and by == MODEL
    assert content.startswith("what does it say?\n" + TEXT_NOTE)
    assert '<picture_text file="shot.png">\nINVOICE 4721\n</picture_text>' in content
    assert "not a description" in TEXT_NOTE


async def test_a_description_comes_before_the_words(store: FileStore) -> None:
    ref = await _ref(store)
    tool = _Tool("INVOICE 4721")
    recognizer = Recognizer(store, run=tool, platform="darwin")
    content, form, by = await _send(store, ref, recognizer=recognizer, description="A receipt.")
    assert (form, by) == ("description", "ollama/vl")
    assert "picture_text" not in content and tool.paths == []


async def test_with_no_words_and_no_recogniser_the_note_stays(store: FileStore) -> None:
    ref = await _ref(store)
    for recognizer in (None, Recognizer(store, run=_Tool(None), platform="darwin")):
        content, form, by = await _send(store, ref, recognizer=recognizer)
        assert (form, by) == ("note", None)
        assert "You cannot see pictures" in content


async def test_the_reading_is_kept_and_reused(store: FileStore) -> None:
    ref = await _ref(store)
    tool = _Tool("INVOICE 4721")
    recognizer = Recognizer(store, run=tool, platform="darwin")
    first = await recognizer.read(ref)
    again = await Recognizer(store, run=_Tool(None), platform="darwin").read(ref)
    assert first is not None and again == first
    assert len(tool.paths) == 1
    kept = await store.reading(ref.id, "text")
    assert kept is not None and (kept.text, kept.model, kept.tokens) == ("INVOICE 4721", MODEL, 3)
    await store.remove_session(SESSION)
    assert await store.reading(ref.id, "text") is None


async def test_a_picture_with_no_words_is_remembered_and_stays_a_note(store: FileStore) -> None:
    ref = await _ref(store)
    tool = _Tool("")
    recognizer = Recognizer(store, run=tool, platform="darwin")
    assert await recognizer.read(ref) is None
    assert await recognizer.read(ref) is None
    assert len(tool.paths) == 1
    kept = await store.reading(ref.id, "text")
    assert kept is not None and kept.text == ""
    _, form, _ = await _send(store, ref, recognizer=recognizer)
    assert form == "note"


async def test_a_failed_run_is_not_kept_and_raises_nothing(store: FileStore) -> None:
    ref = await _ref(store)

    async def boom(_path: str) -> str | None:
        raise RuntimeError("vision fell over")

    assert await Recognizer(store, run=boom, platform="darwin").read(ref) is None
    failed = _Tool(None)
    assert await Recognizer(store, run=failed, platform="darwin").read(ref) is None
    assert await store.reading(ref.id, "text") is None
    gone = FileRef("f_missing", "x.png")
    assert await Recognizer(store, run=_Tool("x"), platform="darwin").read(gone) is None


async def test_another_system_never_runs_the_tool(store: FileStore) -> None:
    ref = await _ref(store)
    tool = _Tool("INVOICE 4721")
    for platform in ("linux", "win32"):
        assert await Recognizer(store, run=tool, platform=platform).read(ref) is None
    assert tool.paths == [] and await store.reading(ref.id, "text") is None


async def test_the_tool_that_cannot_start_or_is_slow_gives_none(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from golem.graphs import recognizer as module

    monkeypatch.setattr(module, "OSASCRIPT", str(tmp_path / "missing"))
    assert await vision(str(FIXTURE)) is None
    slow = tmp_path / "slow"
    slow.write_text("#!/bin/sh\nexec sleep 5\n")
    slow.chmod(0o755)
    monkeypatch.setattr(module, "OSASCRIPT", str(slow))
    monkeypatch.setattr(module, "TIMEOUT_S", 0.2)
    assert await vision("ignored") is None


@pytest.mark.skipif(sys.platform != "darwin", reason="Apple's Vision framework is macOS only")
async def test_the_real_recogniser_reads_a_word_from_a_picture(store: FileStore) -> None:
    ref = await _ref(store, FIXTURE.read_bytes())
    found = await Recognizer(store).read(ref)
    assert found is not None and found.model == MODEL
    assert "INVOICE" in found.text.upper() and "4721" in found.text
