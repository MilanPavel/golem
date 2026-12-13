"""A csv or tsv file in the model call: its shape and first rows, not the whole table (#2507).

:func:`read_table` parses the text with Python's ``csv`` module. A file that does not parse as a
table (one column, rows of different widths, a cell too long for the reader) gives None and goes
the plain text way.

One rule: a *tiny* table (``TINY_ROWS`` rows or fewer and ``TINY_CHARS`` characters or fewer) goes
in whole, as text. Any other table goes as its name, size, row and column counts, column names and
the first ``HEAD_ROWS`` rows, and the model reads the rest in pages with ``read_artifact``.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass
from pathlib import PurePath

from golem.tools.untrusted import FILE_NOTE, wrap

TABLE_EXTENSIONS = {".csv": ",", ".tsv": "\t"}
"""The names that are read as a table, and the delimiter each is expected to have."""

HEAD_ROWS = 20
"""Rows of a table, after the column names, the note shows."""

CELL_CHARS = 60
"""The most characters of one cell the note shows."""

NAME_CHARS = 40
"""The most characters of one column name the note lists."""

NAMES_SHOWN = 60
"""The most column names the note lists."""

TINY_ROWS = HEAD_ROWS
TINY_CHARS = 4_000

SNIFFED = ",;\t|"
SAMPLE_CHARS = 8_192
CHECKED_ROWS = 200
"""Rows whose width is compared with the header's."""

AGREE = 0.9
"""The share of the checked rows that must have as many cells as the header."""

TABLE = "table"
"""``by`` of the input of a table that went as its head."""


@dataclass(frozen=True, slots=True)
class Table:
    """What a parse found: ``header`` and the first rows, and how many rows there are in all."""

    delimiter: str
    header: list[str]
    head: list[list[str]]
    rows: int


def is_table_name(name: str) -> bool:
    """Whether ``name`` ends in ``.csv`` or ``.tsv``."""
    return PurePath(name.lower()).suffix in TABLE_EXTENSIONS


def read_table(name: str, text: str) -> Table | None:
    """The shape of the table in ``text``, or None when ``name`` is not a csv or tsv or the text
    does not parse as one."""
    suffix = PurePath(name.lower()).suffix
    if suffix not in TABLE_EXTENSIONS:
        return None
    delimiter = _delimiter(text, TABLE_EXTENSIONS[suffix], strict=suffix == ".tsv")
    try:
        return _parse(text, delimiter)
    except csv.Error:
        return None


def _delimiter(text: str, expected: str, *, strict: bool) -> str:
    """A tsv has tabs. A csv is sniffed on its first characters (``;`` and ``|`` are common), and
    keeps ``,`` when the sniff cannot tell."""
    if strict:
        return expected
    try:
        return csv.Sniffer().sniff(text[:SAMPLE_CHARS], delimiters=SNIFFED).delimiter
    except csv.Error:
        return expected


def _parse(text: str, delimiter: str) -> Table | None:
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    header: list[str] | None = None
    head: list[list[str]] = []
    rows = checked = agreeing = 0
    for row in reader:
        if not row or all(not cell.strip() for cell in row):
            continue
        if header is None:
            header = row
            continue
        rows += 1
        if len(head) < HEAD_ROWS:
            head.append(row)
        if checked < CHECKED_ROWS:
            checked += 1
            agreeing += len(row) == len(header)
    if header is None or len(header) < 2 or agreeing < AGREE * checked:
        return None
    return Table(delimiter, header, head, rows)


def is_tiny(text: str, table: Table) -> bool:
    """Whether the whole table goes in the message."""
    return table.rows <= TINY_ROWS and len(text) <= TINY_CHARS


def _cut(cell: str, width: int) -> str:
    one = " ".join(cell.split())
    return one if len(one) <= width else one[: width - 1] + "…"


def head_text(table: Table) -> str:
    """The column names and the first rows, in the file's own delimiter, cells cut."""
    out = io.StringIO()
    writer = csv.writer(out, delimiter=table.delimiter, lineterminator="\n")
    writer.writerow([_cut(cell, CELL_CHARS) for cell in table.header])
    for row in table.head:
        writer.writerow([_cut(cell, CELL_CHARS) for cell in row])
    return out.getvalue().rstrip("\n")


def table_line(
    name: str, size: int, table: Table, artifact_id: str | None, cut: int | None = None
) -> str:
    """The note that stands for a table: its shape, its column names, its first rows, and how to
    read the rest."""
    names = [_cut(cell, NAME_CHARS) for cell in table.header[:NAMES_SHOWN]]
    more = len(table.header) - len(names)
    listed = ", ".join(names) + (f", and {more:,} more" if more > 0 else "")
    shown = wrap(head_text(table), tag="file_head", note=FILE_NOTE, file=name)
    how = (
        f'Read the rest in pages with read_artifact(artifact_id="{artifact_id}", offset, limit).'
        if artifact_id
        else "It cannot be paged here."
    )
    if artifact_id and cut is not None:
        how += f" The pages stop after the first {cut:,} characters; the rest of the file is cut."
    shape = f"{table.rows:,} {'row' if table.rows == 1 else 'rows'}, {len(table.header):,} columns"
    first = min(table.rows, HEAD_ROWS)
    return (
        f"[A table was sent: {name}, {size:,} bytes, {shape}. Columns: {listed}. It is too long "
        f"to put in this message. {how} Its column names and first {first:,} "
        f"{'row' if first == 1 else 'rows'}, cells cut at {CELL_CHARS} characters:]\n{shown}"
    )
