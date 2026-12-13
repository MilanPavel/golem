"""A text or code file in the model call: its text when small, a note and pages when big.

Every model reads text, so a text file needs no reader and no vision. :func:`text_input` runs at
the edge with the rest of :func:`golem.graphs.pictures.hydrate`:

- Small (``INLINE_TOKENS`` or fewer by the characters rule): the text, in a ``<file_content>``
  frame that names the file and says it is data, not instructions. Form ``text``.
- Big: not in the turn. A note with the name, the size, the line count and the first lines, and
  the id of an artifact the model reads in pages with ``read_artifact``, as it reads any long tool
  result. Form ``note``.
- A csv or tsv (see :mod:`golem.graphs.tables`) that is not tiny: a note with its size, rows,
  columns, column names and first rows, and the same pages. Form ``note``, ``by`` ``table``.
- Not valid text although it said so, or its bytes are gone: a note that says it could not be
  read as text. Form ``note``.

The artifact is made the first time a call needs it, for the session, and is the same one for
every later call (a reading of kind ``artifact:<session>`` remembers its id).
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from math import ceil

from golem.graphs.tables import TABLE, is_tiny, read_table, table_line
from golem.store.files import FileError, FileStore, decode_text, sound_mime
from golem.tools.untrusted import FILE_NOTE, wrap

log = logging.getLogger("golem.files")

INLINE_TOKENS = 8_000
"""The most tokens of a text file that go into the turn itself. A bigger file is read in pages."""

CHARS_PER_TOKEN = 4
INLINE_CHARS = INLINE_TOKENS * CHARS_PER_TOKEN

HEAD_LINES = 20
"""Lines of a big file the note shows."""

HEAD_CHARS = 2_000
"""The most characters of those lines."""

PAGED_CHARS = 2_000_000
"""The most characters of a big file kept as an artifact to read in pages. The rest is cut, and the
note says so."""

PAGES, NOT_TEXT, GONE = "pages", "not-text", "gone"
"""Why a text file went as a note, in ``by`` of its input: it is read in pages, it is not text, or
its bytes are gone."""

NOTE_CHARS = 1_000
"""About what the note for a big file weighs, in characters."""

PAGE_KIND = "file"
"""The artifact kind ``read_artifact`` frames as the content of a file the user sent."""


@dataclass(frozen=True, slots=True)
class Pager:
    """Keeps the text of a big file as an artifact of ``session_id`` and gives its id."""

    session_id: str
    put: Callable[[str, str | None, str, str], Awaitable[str]]


def is_picture(mime: str) -> bool:
    """Whether a kept file is a picture. A file with no mime (an old message) is one."""
    return mime == "" or mime.startswith("image/")


def sent_chars(size: int) -> int:
    """The characters a text file of ``size`` bytes adds to a call: its text when small, else the
    short note that stands for it."""
    return size if size <= INLINE_CHARS else NOTE_CHARS


def inline_line(name: str, text: str) -> str:
    """A small file as the model gets it: its text, framed as outside data."""
    return wrap(text, tag="file_content", note=FILE_NOTE, file=name)


def big_line(
    name: str, size: int, lines: int, head: str, artifact_id: str | None, cut: int | None = None
) -> str:
    """The note that stands for a big file: what it is, its first lines, how to read the rest.
    ``cut`` is how many characters the pages hold when the file is longer than that."""
    shown = wrap(head, tag="file_head", note=FILE_NOTE, file=name)
    how = (
        f'Read it in pages with read_artifact(artifact_id="{artifact_id}", offset, limit).'
        if artifact_id
        else "It cannot be paged here."
    )
    if artifact_id and cut is not None:
        how += f" The pages stop after the first {cut:,} characters; the rest of the file is cut."
    return (
        f"[A file was sent: {name}, {size:,} bytes, {lines:,} lines. It is too long to put in "
        f"this message. {how} Its first lines:]\n{shown}"
    )


def unreadable_line(name: str) -> str:
    """The note for a file that said it was text and is not."""
    return f"[A file was sent: {name}. It could not be read as text.]"


def gone_line(name: str) -> str:
    """The note when the bytes of a file cannot be read at the call."""
    return f"[A file was sent: {name}. It is no longer available.]"


def summary_line(name: str) -> str:
    """The line for a summary or a helper, which never get the file."""
    return f"[A file was sent: {name}.]"


def head_of(text: str) -> str:
    """The first lines of ``text``, cut at ``HEAD_CHARS``."""
    return "\n".join(text.splitlines()[:HEAD_LINES])[:HEAD_CHARS]


async def text_input(
    store: FileStore | None, file_id: str, name: str, pager: Pager | None
) -> tuple[str, str, int, str | None]:
    """``(line, form, tokens, by)`` for the text file ``file_id``: see the module doc. ``by`` is
    the reason of a note (``PAGES``, ``NOT_TEXT`` or ``GONE``) and None for a file sent as text."""
    if sound_mime(name) is not None:
        from golem.graphs.sounds import sound_input  # a sound file is read by golem.graphs.sounds

        return await sound_input(store, file_id, name, pager)
    data = None
    if store is not None:
        try:
            data = await store.open(file_id)
        except FileError:
            log.warning("the bytes of file %s are gone; the model gets a note", file_id)
    if data is None:
        return _made(gone_line(name), "note", GONE)
    text = decode_text(data)
    if text is None:
        return _made(unreadable_line(name), "note", NOT_TEXT)
    form, by = text_form(name, text)
    if form == "text":
        return _made(inline_line(name, text), "text", None)
    artifact_id = await artifact_for(store, file_id, text[:PAGED_CHARS], pager)
    cut = PAGED_CHARS if len(text) > PAGED_CHARS else None
    table = read_table(name, text) if by == TABLE else None
    if table is not None:
        return _made(table_line(name, len(data), table, artifact_id, cut), "note", TABLE)
    lines = len(text.splitlines())
    return _made(big_line(name, len(data), lines, head_of(text), artifact_id, cut), "note", PAGES)


def text_form(name: str, text: str) -> tuple[str, str | None]:
    """``(form, by)`` that :func:`text_input` gives the file ``name`` whose text is ``text``."""
    table = read_table(name, text)
    if table is not None:
        return ("text", None) if is_tiny(text, table) else ("note", TABLE)
    return ("note", PAGES) if len(text) > INLINE_CHARS else ("text", None)


def _made(line: str, form: str, by: str | None) -> tuple[str, str, int, str | None]:
    return line, form, ceil(len(line) / CHARS_PER_TOKEN), by


async def artifact_for(
    store: FileStore | None, file_id: str, text: str, pager: Pager | None
) -> str | None:
    if store is None or pager is None:
        return None
    kind = f"artifact:{pager.session_id}"
    kept = await store.reading(file_id, kind)
    if kept is not None:
        return kept.text
    artifact_id = await pager.put(pager.session_id, None, PAGE_KIND, text)
    await store.put_reading(file_id, kind, "", artifact_id, 0)
    return artifact_id


__all__ = [
    "GONE",
    "HEAD_LINES",
    "INLINE_CHARS",
    "INLINE_TOKENS",
    "NOT_TEXT",
    "PAGED_CHARS",
    "PAGES",
    "Pager",
    "artifact_for",
    "big_line",
    "head_of",
    "inline_line",
    "is_picture",
    "sent_chars",
    "text_form",
    "text_input",
]
