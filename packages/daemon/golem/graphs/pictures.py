"""A user's picture in the model call: stored as an id, built into the call at the edge.

The stored message (the checkpoint, summaries, the trace) is the user's text plus ``files`` (the
ids) and ``file_info`` (a name and a size for each, enough to name them). It never holds bytes.
:func:`hydrate` runs on the list a call sends and nowhere else: for a model that can see, each
file becomes a langchain-core standard image block; for one that cannot, each becomes a note.
The bytes are read from the file store for the call and dropped with the list.

The block is always ``{"type": "image", "base64": ..., "mime_type": ...}``, never a ``url``
block, which Ollama refuses (``tests/test_picture_shapes.py`` pins what each adapter does).
"""

from __future__ import annotations

import base64
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from math import ceil
from typing import Literal, cast

from langchain_core.messages import BaseMessage, HumanMessage, ToolMessage

from golem.graphs.texts import (
    Pager,
    is_picture,
    sent_chars,
    summary_line,
    text_input,
)
from golem.store.files import FileError, FileStore
from golem.tools.untrusted import (
    READING_NOTE,
    TEXT_NOTE,
    TOOL_READING_NOTE,
    TOOL_TEXT_NOTE,
    wrap,
)

log = logging.getLogger("golem.pictures")

FILES_KEY = "files"
"""``additional_kwargs`` key of a user message: the ids of the files it came with."""
INFO_KEY = "file_info"
"""``additional_kwargs`` key of a user message: a name, type and size for each of those files."""

Form = Literal["picture", "description", "text", "note"]

CHARS_PER_TOKEN = 4
"""The rule the prompt estimate uses to turn characters into tokens before a call teaches it."""


@dataclass(frozen=True, slots=True)
class FileRef:
    """A file a user message came with, as the stored message names it."""

    id: str
    name: str
    mime: str = ""
    width: int | None = None
    height: int | None = None
    tool: bool = False
    """True for a picture a tool result carried (``read_file``), not one the user sent."""
    size: int = 0

    @property
    def picture(self) -> bool:
        """False for a text or code file, which is read as text and never needs a reader."""
        return is_picture(self.mime)


@dataclass(frozen=True, slots=True)
class Input:
    """What one file became in a call. ``tokens`` is an estimate."""

    file: str
    form: Form
    tokens: int
    by: str | None = None
    aged: bool = False
    """True for a picture the model could see that was sent as words because it is old."""


@dataclass(frozen=True, slots=True)
class Reading:
    """What a reader wrote about a picture: the text, the ref of the model, the token estimate."""

    text: str
    model: str
    tokens: int


Describe = Callable[[FileRef], Awaitable[Reading | None]]
"""Gives the description of a picture, or None when there is no reader: the note stays."""


def description_line(name: str, text: str, *, tool: bool = False) -> str:
    """A description as the model gets it: untrusted text, marked as one."""
    note = TOOL_READING_NOTE if tool else READING_NOTE
    return wrap(text, tag="picture_description", note=note, file=name)


def text_line(name: str, text: str, *, tool: bool = False) -> str:
    """The words a text recogniser found in a picture, untrusted, and said to be only the words."""
    return wrap(text, tag="picture_text", note=TOOL_TEXT_NOTE if tool else TEXT_NOTE, file=name)


def note_line(name: str) -> str:
    """The line a model that cannot see gets in place of a picture."""
    return f"[A picture was sent: {name}. You cannot see pictures.]"


def tool_note_line(name: str) -> str:
    """The line a model that cannot see gets in place of a picture a tool read."""
    return f"[A tool returned a picture: {name}. You cannot see pictures.]"


def tool_gone_line(name: str) -> str:
    """The line when the bytes of a picture a tool read cannot be read at the call."""
    return f"[A tool returned a picture: {name}. It is no longer available.]"


def tool_aged_line(name: str) -> str:
    """The line for an older picture a tool read that is no longer sent in full."""
    return f"[A tool returned a picture: {name}. It is an older picture, no longer sent in full.]"


def gone_line(name: str) -> str:
    """The line when the bytes of a picture cannot be read at the call."""
    return f"[A picture was sent: {name}. It is no longer available.]"


def aged_line(name: str) -> str:
    """The line for an older picture that is no longer sent in full and has no words to stand in
    for it. Not the "cannot see" line: the model may well see."""
    return f"[A picture was sent: {name}. It is an older picture, no longer sent in full.]"


AGED_KEY = "aged_files"
"""``additional_kwargs`` key of a user message the call aged: what each aged file became."""


def aged_inputs(message: BaseMessage) -> list[Input]:
    """The files of ``message`` that were aged into text for this call, as :class:`Input`."""
    raw = message.additional_kwargs.get(AGED_KEY)
    if not isinstance(raw, list):
        return []
    found: list[Input] = []
    for item in cast("list[object]", raw):
        if not isinstance(item, dict):
            continue
        row = cast("Mapping[str, object]", item)
        file_id, form, tokens, by = row.get("id"), row.get("form"), row.get("tokens"), row.get("by")
        if isinstance(file_id, str) and form in ("description", "text", "note"):
            found.append(
                Input(
                    file_id,
                    cast(Form, form),
                    tokens if isinstance(tokens, int) else 0,
                    by if isinstance(by, str) else None,
                    aged=True,
                )
            )
    return found


def refs_of(message: BaseMessage) -> list[FileRef]:
    """The files a user message came with. Empty for any other message."""
    if not isinstance(message, HumanMessage | ToolMessage):
        return []
    ids = message.additional_kwargs.get(FILES_KEY)
    if not isinstance(ids, list) or not ids:
        return []
    info: dict[str, Mapping[str, object]] = {}
    raw = message.additional_kwargs.get(INFO_KEY)
    if isinstance(raw, list):
        for item in cast("list[object]", raw):
            if isinstance(item, dict):
                row = cast("Mapping[str, object]", item)
                key = row.get("id")
                if isinstance(key, str):
                    info[key] = row
    refs: list[FileRef] = []
    for file_id in cast("list[object]", ids):
        if not isinstance(file_id, str):
            continue
        row = info.get(file_id, {})
        name, mime = row.get("name"), row.get("mime")
        width, height = row.get("width"), row.get("height")
        size = row.get("size")
        refs.append(
            FileRef(
                file_id,
                name if isinstance(name, str) else file_id,
                mime if isinstance(mime, str) else "",
                width if isinstance(width, int) else None,
                height if isinstance(height, int) else None,
                isinstance(message, ToolMessage),
                size if isinstance(size, int) else 0,
            )
        )
    return refs


def file_kwargs(files: Sequence[FileRef]) -> dict[str, object]:
    """The ``additional_kwargs`` that name ``files`` on a stored message: ids, names, sizes."""
    if not files:
        return {}
    return {
        FILES_KEY: [f.id for f in files],
        INFO_KEY: [
            {
                "id": f.id,
                "name": f.name,
                "mime": f.mime,
                "width": f.width,
                "height": f.height,
                "size": f.size,
            }
            for f in files
        ],
    }


def user_message(text: str, message_id: str, files: Sequence[FileRef]) -> HumanMessage:
    """The stored user message: the text, and ids and names for the files. No bytes."""
    if not files:
        return HumanMessage(content=text, id=message_id)
    return HumanMessage(content=text, id=message_id, additional_kwargs=file_kwargs(files))


def ids_line(refs: Sequence[FileRef]) -> str:
    """The line that gives the model the id of each file of a user message, so it can name them
    to a helper (``delegate``)."""
    return "[Files with this message: " + ", ".join(f"{r.name} (file {r.id})" for r in refs) + "]"


def picture_tokens(kind: str | None, width: int | None, height: int | None) -> int:
    """Tokens one picture adds to a prompt, by provider ``kind``. Over-counts when unsure.

    One place for the rule, so a measured one can replace it (ticket 27.8). OpenAI's is read from
    ``langchain-openai``; the rest are the providers' public rules from memory, unverified (see
    the spike, #2489). A picture of unknown size counts as 1,568 x 1,176, the size a client sends.
    """
    w, h = max(1, width or 1568), max(1, height or 1176)
    if kind == "anthropic":
        # About w*h/750, the long side shrunk to 1568 px.
        scale = min(1.0, 1568 / max(w, h))
        return ceil(w * scale * h * scale / 750) + 4
    if kind in ("openai", "xai"):
        if max(w, h) > 2048:
            s = 2048 / max(w, h)
            w, h = int(w * s), int(h * s)
        if min(w, h) > 768:
            s = 768 / min(w, h)
            w, h = int(w * s), int(h * s)
        return 170 * ceil(w / 512) * ceil(h / 512) + 85
    if kind == "google":
        if max(w, h) <= 384:
            return 258
        return 258 * ceil(w / 768) * ceil(h / 768)
    # Ollama, oMLX, other OpenAI-compatible: one token per 28 x 28 pixels, 256 to 4096.
    return max(256, min(4096, ceil(w / 28) * ceil(h / 28)))


def picture_chars(message: BaseMessage) -> int:
    """The characters a message's pictures count for in a size estimate.

    A prompt estimate counts characters. A provider-neutral picture size, in the same unit, keeps
    the context meter and the fit check from reading a picture as zero. A model that cannot see
    gets a short note instead, so this over-counts for it, which is the safe side."""
    return sum(_file_chars(ref) for ref in refs_of(message))


def _file_chars(ref: FileRef) -> int:
    """A picture counts by its size in pixels; a text file by its text, at most what goes in the
    turn (a big one is a short note)."""
    if ref.picture:
        return picture_tokens(None, ref.width, ref.height) * CHARS_PER_TOKEN
    return sent_chars(ref.size)


def text_with_notes(message: BaseMessage, text: str) -> str:
    """``text`` of a user message followed by one note per picture. For summaries and helpers,
    which never get the picture."""
    refs = refs_of(message)
    if not refs:
        return text
    lines = [note_line(ref.name) if ref.picture else summary_line(ref.name) for ref in refs]
    return "\n".join([text, *lines] if text else lines)


async def hydrate(
    messages: Sequence[BaseMessage],
    store: FileStore | None,
    *,
    vision: bool,
    kind: str | None,
    describe: Describe | None = None,
    recognize: Describe | None = None,
    pager: Pager | None = None,
) -> tuple[list[BaseMessage], list[Input]]:
    """``messages`` as the model takes them, and what each file became.

    A user message with files is copied with its content rebuilt: for a model that sees, the text
    block and a picture block per file, else the text and one note per picture. A message with no
    files, and the stored list, are untouched. A picture whose bytes cannot be read becomes a
    note that says so.

    A model that cannot see gets the description ``describe`` gives (form ``description``, by the
    reader), else the words ``recognize`` finds in it (form ``text``), else the note.

    A text or code file goes in as text for every model (:mod:`golem.graphs.texts`): its words
    when small (form ``text``), else a note and an artifact to page (``pager`` makes it, form
    ``note``).
    """
    sent: list[BaseMessage] = []
    inputs: list[Input] = []
    later: list[HumanMessage] = []
    # Pictures of tool results that go in a user message after the run of results.
    for message in messages:
        if later and not isinstance(message, ToolMessage):
            sent.extend(later)
            later.clear()
        inputs.extend(aged_inputs(message))
        refs = refs_of(message)
        if not refs:
            sent.append(message)
            continue
        if isinstance(message, ToolMessage):
            sent.append(
                await _tool_result(
                    message, refs, store, inputs, later, vision, kind, describe, recognize, pager
                )
            )
            continue
        text = message.text
        blocks: list[dict[str, object]] = [{"type": "text", "text": text}] if text else []
        lines: list[str] = [text] if text else []
        for ref in refs:
            if not ref.picture:
                line, form, tokens, why = await text_input(store, ref.id, ref.name, pager)
                blocks.append({"type": "text", "text": line})
                lines.append(line)
                inputs.append(Input(ref.id, cast(Form, form), tokens, why))
                continue
            data = await _bytes(store, ref) if vision else None
            if data is not None:
                blocks.append(
                    {
                        "type": "image",
                        "base64": base64.b64encode(data).decode("ascii"),
                        "mime_type": ref.mime or "image/png",
                    }
                )
                inputs.append(Input(ref.id, "picture", picture_tokens(kind, ref.width, ref.height)))
                continue
            if vision:
                line, made = await text_form(ref, None, None, gone_line)
            else:
                line, made = await text_form(ref, describe, recognize, note_line)
            blocks.append({"type": "text", "text": line})
            lines.append(line)
            inputs.append(made)
        named = ids_line(refs)
        blocks.append({"type": "text", "text": named})
        lines.append(named)
        if any(block["type"] == "image" for block in blocks):
            content: str | list[str | dict[str, object]] = [*blocks]
        else:
            content = "\n".join(lines)
        sent.append(message.model_copy(update={"content": content}))
    sent.extend(later)
    return sent, inputs


TOOL_RESULT_PICTURES = frozenset({"anthropic"})
"""The provider kinds whose API takes a picture inside a tool result. Anthropic does. OpenAI
chat completions, Ollama and the other compatible APIs take text only in a tool message, and
nothing says Google's adapter does, so for those the result stays text and the picture follows
in a user message (``tests/test_read_picture.py`` pins both shapes)."""


def image_block(data: bytes, ref: FileRef) -> dict[str, object]:
    """The langchain-core standard image block for ``data``."""
    return {
        "type": "image",
        "base64": base64.b64encode(data).decode("ascii"),
        "mime_type": ref.mime or "image/png",
    }


async def _tool_result(
    message: ToolMessage,
    refs: Sequence[FileRef],
    store: FileStore | None,
    inputs: list[Input],
    later: list[HumanMessage],
    vision: bool,
    kind: str | None,
    describe: Describe | None,
    recognize: Describe | None,
    pager: Pager | None = None,
) -> ToolMessage:
    """A tool result that read pictures, as the model takes it.

    A model that sees gets the picture in the result (Anthropic), or text in the result and the
    picture in the user message that follows the run of results (every other provider: no
    message comes between a call and its result, so the call order stays valid). A model that
    cannot see gets the description, else the words, else a note, after the result text."""
    lines: list[str] = [message.text] if message.text else []
    seen: list[tuple[FileRef, bytes]] = []
    for ref in refs:
        if not ref.picture:
            line, form, tokens, why = await text_input(store, ref.id, ref.name, pager)
            lines.append(line)
            inputs.append(Input(ref.id, cast(Form, form), tokens, why))
            continue
        data = await _bytes(store, ref) if vision else None
        if data is not None:
            seen.append((ref, data))
            inputs.append(Input(ref.id, "picture", picture_tokens(kind, ref.width, ref.height)))
            continue
        if vision:
            line, made = await text_form(ref, None, None, gone_line)
        else:
            line, made = await text_form(ref, describe, recognize, note_line)
        lines.append(line)
        inputs.append(made)
    text = "\n".join(lines)
    if not seen:
        return message.model_copy(update={"content": text})
    if kind in TOOL_RESULT_PICTURES:
        blocks: list[dict[str, object]] = [{"type": "text", "text": text}]
        blocks.extend(image_block(data, ref) for ref, data in seen)
        return message.model_copy(update={"content": [*blocks]})
    names = ", ".join(ref.name for ref, _ in seen)
    follow: list[dict[str, object]] = [
        {"type": "text", "text": f"[The picture from the {message.name or 'tool'} result: {names}]"}
    ]
    follow.extend(image_block(data, ref) for ref, data in seen)
    later.append(HumanMessage(content=[*follow]))
    return message.model_copy(update={"content": text})


_TOOL_FALLBACKS: dict[Callable[[str], str], Callable[[str], str]] = {
    note_line: tool_note_line,
    gone_line: tool_gone_line,
    aged_line: tool_aged_line,
}
"""The wording for a picture a tool read, for each line that says a picture "was sent"."""


async def text_form(
    ref: FileRef,
    describe: Describe | None,
    recognize: Describe | None,
    fallback: Callable[[str], str],
) -> tuple[str, Input]:
    """What a picture is in words: the description the reader gives (form ``description``), else
    the words ``recognize`` finds (form ``text``), else ``fallback(name)`` (form ``note``)."""
    if ref.tool:
        fallback = _TOOL_FALLBACKS.get(fallback, fallback)
    if describe is not None:
        read = await describe(ref)
        if read is not None:
            line = description_line(ref.name, read.text, tool=ref.tool)
            return line, Input(ref.id, "description", ceil(len(line) / CHARS_PER_TOKEN), read.model)
    if recognize is not None:
        found = await recognize(ref)
        if found is not None:
            line = text_line(ref.name, found.text, tool=ref.tool)
            return line, Input(ref.id, "text", ceil(len(line) / CHARS_PER_TOKEN), found.model)
    line = fallback(ref.name)
    return line, Input(ref.id, "note", ceil(len(line) / CHARS_PER_TOKEN))


async def _bytes(store: FileStore | None, ref: FileRef) -> bytes | None:
    if store is None:
        return None
    try:
        return await store.open(ref.id)
    except FileError:
        log.warning("the bytes of file %s are gone; the model gets a note", ref.id)
        return None


_REFUSALS = ("image", "vision", "multimodal", "multi-modal", "image_url", "content type")


def refuses_pictures(error: BaseException) -> bool:
    """Whether a provider error says the model takes no pictures.

    Matches loosely on the words the spike found (#2489); the texts are unverified. This is a
    second guard: the ``vision`` fact decides the form first."""
    if getattr(error, "status_code", None) in (401, 403, 429):
        return False
    text = f"{type(error).__name__} {error}".lower()
    return any(word in text for word in _REFUSALS)
