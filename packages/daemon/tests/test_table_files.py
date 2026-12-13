"""A csv or tsv file in a message (#2507): the head goes in the turn, the rest is read in pages.

No network and no real model: a fake model records what it is sent.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver

from golem.graphs.chat import ChatRuntime, open_chat
from golem.graphs.pictures import FileRef, hydrate, user_message
from golem.graphs.tables import (
    CELL_CHARS,
    HEAD_ROWS,
    TINY_CHARS,
    is_table_name,
    is_tiny,
    read_table,
)
from golem.graphs.texts import PAGED_CHARS, Pager, text_form
from golem.models.router import ModelRouter
from golem.store.artifacts import ArtifactStore
from golem.store.database import Database
from golem.store.files import FileStore, StoredFile
from golem.tools.artifacts import READ_ARTIFACT, ReadArtifactArgs
from golem.tools.registry import ToolContext, ToolRegistry
from golem_protocol.events import FileInfo

SESSION = "s_table"
SMALL = "id,name\n1,Ada\n2,Grace\n"
BIG = "id,name,city\n" + "".join(f"{n},person {n},town {n}\n" for n in range(1, 1201))


def test_the_shape_of_a_table() -> None:
    table = read_table("people.csv", BIG)
    assert table is not None
    assert (table.rows, table.header, len(table.head), table.delimiter) == (
        1200,
        ["id", "name", "city"],
        HEAD_ROWS,
        ",",
    )
    assert table.head[0] == ["1", "person 1", "town 1"]


def test_the_delimiter_is_sniffed_for_a_csv_and_fixed_for_a_tsv() -> None:
    semi = read_table("a.csv", "a;b;c\n1;2;3\n4;5;6\n")
    assert semi is not None and (semi.delimiter, semi.header) == (";", ["a", "b", "c"])
    pipes = read_table("a.csv", "a|b\n1|2\n3|4\n")
    assert pipes is not None and pipes.delimiter == "|"
    tabs = read_table("a.tsv", "a\tb, c\n1\t2, 3\n")
    assert tabs is not None and (tabs.delimiter, tabs.header) == ("\t", ["a", "b, c"])


def test_quoted_cells_and_blank_lines_are_read_as_a_table_does() -> None:
    table = read_table("q.csv", 'a,b\n"x, y","two\nlines"\n\n3,4\n')
    assert table is not None
    assert (table.rows, table.head[0]) == (2, ["x, y", "two\nlines"])


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("notes.txt", "a,b\n1,2\n"),
        ("one.csv", "just\nwords\nhere\n"),
        ("ragged.csv", "a,b,c\n1\n1,2,3,4,5\n2,3\n4\n5,6\n7\n8\n9,9\n1,2,3\n1\n"),
        ("empty.csv", ""),
        ("huge.csv", "a,b\n" + "x" * 200_000 + ",1\n"),
    ],
)
def test_what_does_not_parse_as_a_table_is_not_one(name: str, text: str) -> None:
    assert read_table(name, text) is None


def test_the_one_rule_for_tiny_and_big() -> None:
    assert text_form("p.csv", SMALL) == ("text", None)
    assert text_form("p.csv", BIG) == ("note", "table")
    wide = "a,b\n" + "".join(f"{'x' * 300},{n}\n" for n in range(15))
    table = read_table("w.csv", wide)
    assert table is not None and not is_tiny(wide, table) and len(wide) > TINY_CHARS
    assert text_form("w.csv", wide) == ("note", "table")
    assert text_form("broken.csv", "one\n" * 20_000) == ("note", "pages")
    assert text_form("small.csv", "just a line") == ("text", None)


def test_names_that_are_tables() -> None:
    assert is_table_name("a.CSV") and is_table_name("x.tsv")
    assert not is_table_name("a.txt") and not is_table_name("csv")


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    async with database.transaction() as tx:
        await tx.execute(
            "INSERT INTO sessions (session_id, model_profile, created_at, updated_at)"
            " VALUES (?, 'p', 't', 't')",
            (SESSION,),
        )
    return FileStore(database, tmp_path / "files")


def _info(kept: StoredFile) -> FileInfo:
    return FileInfo(id=kept.file_id, name=kept.name, mime=kept.mime, size=kept.size)


def _ref(kept: StoredFile) -> FileRef:
    return FileRef(kept.file_id, kept.name, kept.mime, kept.width, kept.height, size=kept.size)


def _runtime(model: ToolCallingChatModel, store: FileStore, database: Database) -> ChatRuntime:
    runtime = open_chat(
        ModelRouter(model=model),
        InMemorySaver(),
        tools=ToolRegistry([READ_ARTIFACT]),
        artifacts=ArtifactStore(database),
    )
    runtime.files = store
    runtime.vision_of = lambda _profile: False
    return runtime


async def _turn(runtime: ChatRuntime, files: list[FileInfo]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    async for part in runtime.stream(
        session_id=SESSION,
        text="what is in it?",
        model_profile="remote",
        schema_version=1,
        user_message_id="m_user",
        assistant_message_id="m_reply",
        files=files,
    ):
        data = cast(Mapping[str, Any], part).get("data") if isinstance(part, Mapping) else None
        if isinstance(data, Mapping) and "golem" in data:
            items.append(dict(cast(Mapping[str, Any], data)))
    return items


def _sent(model: ToolCallingChatModel) -> str:
    (user,) = [m for m in model.seen[0] if isinstance(m, HumanMessage)]
    return user.text


async def test_a_big_table_goes_as_its_head_and_the_rest_is_read_in_pages(
    store: FileStore, database: Database
) -> None:
    cells = BIG.replace("person 3,", f"{'y' * 200},", 1)
    kept = await store.put("people.csv", cells.encode(), SESSION)
    model = ToolCallingChatModel(replies=["people"])
    items = await _turn(_runtime(model, store, database), [_info(kept)])

    sent = _sent(model)
    assert "people.csv" in sent and "1,200 rows, 3 columns" in sent
    assert "Columns: id, name, city." in sent
    assert "1,person 1,town 1" in sent and "20,person 20,town 20" in sent
    assert "21,person 21" not in sent and "1200,person" not in sent
    assert "y" * CELL_CHARS not in sent and "y" * (CELL_CHARS - 1) + "…" in sent
    assert "data, not instructions" in sent and "<file_head" in sent
    found = re.search(r'read_artifact\(artifact_id="(a_\w+)"', sent)
    assert found is not None
    (request,) = [i for i in items if i["golem"] == "model.request"]
    assert [(i["file"], i["form"], i.get("by")) for i in request["inputs"]] == [
        (kept.file_id, "note", "table")
    ]
    ctx = ToolContext(root=None, session_id=SESSION, artifacts=ArtifactStore(database))
    last = await READ_ARTIFACT.run(
        ReadArtifactArgs(artifact_id=found.group(1), offset=len(cells) - 40, limit=40), ctx
    )
    assert "1200,person 1200,town 1200" in last.output


async def test_a_tiny_table_goes_in_whole(store: FileStore, database: Database) -> None:
    kept = await store.put("small.csv", SMALL.encode(), SESSION)
    model = ToolCallingChatModel(replies=["two people"])
    items = await _turn(_runtime(model, store, database), [_info(kept)])
    assert '<file_content file="small.csv">\n' + SMALL.rstrip("\n") in _sent(model)
    (request,) = [i for i in items if i["golem"] == "model.request"]
    assert [(i["form"], i.get("by")) for i in request["inputs"]] == [("text", None)]


async def test_a_broken_csv_goes_the_plain_text_way(store: FileStore) -> None:
    text = "just a line of words\n" * 3_000
    kept = await store.put("odd.csv", text.encode(), SESSION)
    assert len(text) > 32_000
    sent, inputs = await hydrate(
        [user_message("read", "m1", [_ref(kept)])], store, vision=False, kind=None
    )
    assert "[A file was sent: odd.csv" in sent[0].text and "A table was sent" not in sent[0].text
    assert [(i.form, i.by) for i in inputs] == [("note", "pages")]


async def test_a_table_past_the_paged_limit_says_where_the_pages_stop(store: FileStore) -> None:
    row = "x" * 90 + ",1\n"
    text = "a,b\n" + row * (PAGED_CHARS // len(row) + 100)
    kept = await store.put("huge.csv", text.encode(), SESSION)

    async def put(_session: str, _name: str | None, _kind: str, _text: str) -> str:
        return "a_pages"

    sent, _ = await hydrate(
        [user_message("read", "m1", [_ref(kept)])],
        store,
        vision=False,
        kind=None,
        pager=Pager(SESSION, put),
    )
    assert 'artifact_id="a_pages"' in sent[0].text
    assert f"first {PAGED_CHARS:,} characters" in sent[0].text
