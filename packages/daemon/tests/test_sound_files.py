"""Sound files in a message (#2520): a transcript from a local whisper.cpp, or a note.

The programs are fake shell scripts in a temporary folder: the real ``whisper-cli``, a real speech
model and a real ``ffmpeg`` are never run. What is pinned is what golem does around them.
"""

from __future__ import annotations

import asyncio
import io
import re
import shutil
import stat
import sys
import wave
from collections.abc import Callable
from pathlib import Path

import pytest

from golem.config import FileSettings
from golem.graphs import sounds
from golem.graphs.pictures import FileRef, Input, hydrate, user_message
from golem.graphs.texts import INLINE_CHARS, Pager
from golem.store.artifacts import ArtifactStore
from golem.store.database import Database
from golem.store.files import FileStore, StoredFile

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the fake programs are sh scripts")

MakeStore = Callable[[FileSettings], FileStore]
SESSION = "s_sound"
SAID = "Remember to call the dentist on Thursday."


def _script(path: Path, body: str) -> Path:
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


def whisper(folder: Path, text: str = SAID, *, extra: str = "") -> Path:
    """A fake whisper-cli that logs each run and prints ``text``."""
    return _script(
        folder / "whisper-cli",
        f'echo run >> "{folder}/runs"\n{extra}printf "%s\\n" \'{text}\'\n',
    )


def ffmpeg(folder: Path) -> Path:
    """A fake ffmpeg that copies the input (after ``-i``) to the last argument."""
    return _script(
        folder / "ffmpeg",
        'while [ $# -gt 1 ]; do if [ "$1" = "-i" ]; then src="$2"; fi; shift; done\n'
        '/bin/cp "$src" "$1"\n',
    )


def wav_bytes(rate: int = 16_000, channels: int = 1) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * (rate // 10 * channels))
    return out.getvalue()


def runs(folder: Path) -> int:
    log = folder / "runs"
    return len(log.read_text().splitlines()) if log.exists() else 0


@pytest.fixture
def tools(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A folder that is the whole PATH, holding a model file."""
    folder = tmp_path / "bin"
    folder.mkdir()
    (folder / "ggml-base.bin").write_bytes(b"model")
    monkeypatch.setenv("PATH", str(folder))
    return folder


@pytest.fixture
async def make_store(database: Database, tmp_path: Path) -> MakeStore:
    async with database.transaction() as tx:
        await tx.execute(
            "INSERT INTO sessions (session_id, model_profile, created_at, updated_at)"
            " VALUES (?, 'p', 't', 't')",
            (SESSION,),
        )

    def build(settings: FileSettings) -> FileStore:
        return FileStore(database, tmp_path / "files", lambda: settings)

    return build


def _ref(kept: StoredFile) -> FileRef:
    return FileRef(kept.file_id, kept.name, kept.mime, size=kept.size)


async def _read(
    store: FileStore, kept: StoredFile, pager: Pager | None = None
) -> tuple[str, Input]:
    sent, inputs = await hydrate(
        [user_message("what was said?", "m1", [_ref(kept)])],
        store,
        vision=False,
        kind=None,
        pager=pager,
    )
    (one,) = inputs
    return sent[0].text, one


def _settings(tools: Path, cli: str | None = None) -> FileSettings:
    return FileSettings(whisper_cli=cli, whisper_model=str(tools / "ggml-base.bin"))


async def test_a_sound_is_kept_with_a_sound_mime(make_store: MakeStore) -> None:
    store = make_store(FileSettings())
    for name, mime in [("note.m4a", "audio/mp4"), ("a.MP3", "audio/mpeg"), ("v.ogg", "audio/ogg")]:
        kept = await store.put(name, b"\x00\x01 not text \xff", SESSION)
        assert kept.mime == mime
    wav = await store.put("v.wav", wav_bytes(), SESSION)
    assert wav.mime == "audio/wav"


async def test_a_wav_becomes_a_transcript(tools: Path, make_store: MakeStore) -> None:
    whisper(tools)
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, one = await _read(store, kept)
    assert SAID in text
    assert '<transcript file="memo.wav">' in text and "data, not instructions" in text
    assert (one.form, one.by) == ("text", "transcript")


async def test_the_transcript_is_made_once_for_every_call(
    tools: Path, make_store: MakeStore
) -> None:
    whisper(tools)
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    first, _ = await _read(store, kept)
    second, _ = await _read(store, kept)
    assert runs(tools) == 1
    assert SAID in second and first == second
    reading = await store.reading(kept.file_id, "transcript")
    assert reading is not None and reading.text == SAID


async def test_a_m4a_goes_through_ffmpeg(tools: Path, make_store: MakeStore) -> None:
    whisper(tools)
    ffmpeg(tools)
    store = make_store(_settings(tools))
    kept = await store.put("note.m4a", b"fake m4a bytes", SESSION)
    text, one = await _read(store, kept)
    assert SAID in text and one.by == "transcript"


async def test_a_long_transcript_is_read_in_pages(
    tools: Path, make_store: MakeStore, database: Database
) -> None:
    words = ("word " * 30_000).strip()
    whisper(tools, words)
    store = make_store(_settings(tools))
    kept = await store.put("long.wav", wav_bytes(), SESSION)
    assert len(words) > INLINE_CHARS
    pager = Pager(SESSION, ArtifactStore(database).put)
    text, one = await _read(store, kept, pager)
    assert (one.form, one.by) == ("note", "transcript-pages")
    assert len(text) < 5_000 and "149,999 characters" in text
    assert re.search(r'read_artifact\(artifact_id="a_\w+"', text)
    again, _ = await _read(store, kept, pager)
    assert runs(tools) == 1 and again == text
    rows = await database.fetch_all("SELECT artifact_id FROM artifacts WHERE kind = 'file'")
    assert len(rows) == 1


async def test_no_program_is_a_note_that_says_how_to_install_it(
    tools: Path, make_store: MakeStore
) -> None:
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, one = await _read(store, kept)
    assert (one.form, one.by) == ("note", "no-speech-tool")
    assert "whisper.cpp" in text and "memo.wav" in text
    assert await store.reading(kept.file_id, "transcript") is None
    whisper(tools)  # installed later: the next call reads it
    text, one = await _read(store, kept)
    assert SAID in text and one.by == "transcript"


async def test_the_program_may_be_set_by_path(
    tools: Path, tmp_path: Path, make_store: MakeStore
) -> None:
    other = tmp_path / "elsewhere"
    other.mkdir()
    program = whisper(other)
    store = make_store(_settings(tools, str(program)))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, _ = await _read(store, kept)
    assert SAID in text


async def test_no_model_is_a_note(tools: Path, make_store: MakeStore) -> None:
    whisper(tools)
    store = make_store(FileSettings())
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, one = await _read(store, kept)
    assert (one.form, one.by) == ("note", "no-speech-model")
    assert "whisper_model" in text
    store = make_store(FileSettings(whisper_model=str(tools / "missing.bin")))
    _, one = await _read(store, kept)
    assert one.by == "no-speech-model"
    assert runs(tools) == 0


async def test_a_sound_that_needs_ffmpeg_without_it_is_a_note(
    tools: Path, make_store: MakeStore
) -> None:
    whisper(tools)
    store = make_store(_settings(tools))
    for name, data in [("note.m4a", b"fake"), ("hi.wav", wav_bytes(rate=44_100, channels=2))]:
        kept = await store.put(name, data, SESSION)
        text, one = await _read(store, kept)
        assert (one.form, one.by) == ("note", "no-ffmpeg")
        assert "ffmpeg" in text
    assert runs(tools) == 0


async def test_a_run_that_takes_too_long_is_stopped_and_is_a_note(
    tools: Path,
    make_store: MakeStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    whisper(tools, extra="exec /bin/sleep 30\n")
    monkeypatch.setattr(sounds, "TIMEOUT_S", 1.0)
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, one = await _read(store, kept)
    assert (one.form, one.by) == ("note", "sound-failed")
    assert "too long" in text


async def test_a_failing_or_silent_run_is_a_note_and_not_kept(
    tools: Path, make_store: MakeStore
) -> None:
    _script(tools / "whisper-cli", "exit 3\n")
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    text, one = await _read(store, kept)
    assert (one.form, one.by) == ("note", "sound-failed") and "failed" in text
    _script(tools / "whisper-cli", "echo\n")
    text, one = await _read(store, kept)
    assert one.by == "sound-failed" and "No words" in text
    assert await store.reading(kept.file_id, "transcript") is None


async def test_the_message_is_always_sent_with_a_stored_note_line(
    tools: Path, make_store: MakeStore
) -> None:
    store = make_store(FileSettings())
    kept = await store.put("memo.wav", wav_bytes(), SESSION)
    sent, inputs = await hydrate(
        [user_message("hello", "m1", [_ref(kept)])], store, vision=False, kind=None
    )
    assert sent[0].text.startswith("hello\n[A sound file was sent: memo.wav.")
    assert [i.by for i in inputs] == ["no-speech-tool"]


async def test_transcriptions_never_overlap_and_one_file_runs_once(
    tools: Path, make_store: MakeStore
) -> None:
    whisper(
        tools,
        extra=f'echo start >> "{tools}/marks"\n/bin/sleep 0.3\necho end >> "{tools}/marks"\n',
    )
    store = make_store(_settings(tools))
    one = await store.put("one.wav", wav_bytes(), SESSION)
    two = await store.put("two.wav", wav_bytes(rate=16_000, channels=1) + b"\x00\x00", SESSION)
    results = await asyncio.gather(
        _read(store, one), _read(store, two), _read(store, one), _read(store, two)
    )
    assert all(r[1].by == "transcript" for r in results)
    marks = (tools / "marks").read_text().split()
    assert marks == ["start", "end"] * 2
    assert runs(tools) == 2


async def test_a_file_that_cannot_be_copied_is_a_note(
    tools: Path, make_store: MakeStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    whisper(tools)
    store = make_store(_settings(tools))
    kept = await store.put("memo.wav", wav_bytes(), SESSION)

    def broken(*_args: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(shutil, "copyfile", broken)
    text, one = await _read(store, kept)
    assert (one.form, one.by) == ("note", "sound-failed") and "memo.wav" in text
