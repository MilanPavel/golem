"""Pictures from MCP tools reach the model (#2515): kept in the file store, ids in history.

A fake call stands in for the server: no process, no network, no model.
"""

from __future__ import annotations

import base64
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from test_files import png

from golem.config import FileSettings
from golem.graphs.context_view import stub
from golem.graphs.pictures import FileRef, file_kwargs, hydrate, refs_of
from golem.mcp.client import CallResult, McpTool
from golem.mcp.tools import MAX_PICTURES, mcp_tools
from golem.store.database import Database
from golem.store.files import FileStore
from golem.tools.registry import ToolContext, ToolError, ToolRegistry, ToolResult

SESSION = "s_mcp"
NAME = "mcp__shots__snap"


@pytest.fixture
async def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def image(data: bytes, mime: str = "image/png") -> dict[str, object]:
    return {"type": "image", "data": b64(data), "mimeType": mime}


def text(value: str) -> dict[str, object]:
    return {"type": "text", "text": value}


async def run(
    store: FileStore | None, *content: Mapping[str, object], is_error: bool = False
) -> ToolResult:
    async def call(name: str, arguments: Mapping[str, object]) -> CallResult:
        del name, arguments
        return CallResult(content=list(content), is_error=is_error)

    tool = McpTool("snap", "Take a picture.", {"type": "object"})
    registry = ToolRegistry(mcp_tools("shots", [tool], call))
    ctx = ToolContext(root=Path("."), session_id=SESSION, files=store)
    return await registry.call(NAME, {}, ctx)


def message(result: ToolResult) -> ToolMessage:
    refs = [FileRef(f.file_id, f.name, f.mime, f.width, f.height) for f in result.files]
    return ToolMessage(
        content=result.output,
        tool_call_id="call_1",
        name=NAME,
        id="t_call_1",
        additional_kwargs=file_kwargs(refs),
    )


CALL = AIMessage(content="", tool_calls=[{"name": NAME, "args": {}, "id": "call_1"}])


async def test_an_image_is_kept_and_its_id_is_on_the_message(store: FileStore) -> None:
    result = await run(store, text("before"), image(png(40, 30)), text("after"))
    assert len(result.files) == 1
    stored = result.files[0]
    assert (stored.mime, stored.width, stored.height) == ("image/png", 40, 30)
    assert await store.list(SESSION) == [stored]
    lines = result.output.splitlines()
    first = next(i for i, line in enumerate(lines) if "before" in line)
    assert "[picture" in lines[first + 1] and stored.file_id in lines[first + 1]
    assert "after" in lines[first + 2]
    assert [r.id for r in refs_of(message(result))] == [stored.file_id]
    assert "mcp_output" in result.output  # still framed as outside content


async def test_the_same_picture_twice_keeps_the_bytes_once(store: FileStore) -> None:
    result = await run(store, image(png(40, 30)), image(png(40, 30)))
    assert len(result.files) == 2
    assert result.files[0].sha256 == result.files[1].sha256


async def test_an_embedded_resource_image_is_kept(store: FileStore) -> None:
    blob = {
        "type": "resource",
        "resource": {"uri": "shot://1", "mimeType": "image/png", "blob": b64(png(8, 8))},
    }
    result = await run(store, blob)
    assert len(result.files) == 1


async def test_a_resource_blob_that_is_not_an_image_is_a_note(store: FileStore) -> None:
    blob = {
        "type": "resource",
        "resource": {"uri": "doc://1", "mimeType": "application/pdf", "blob": b64(b"x" * 30)},
    }
    result = await run(store, blob)
    assert result.files == () and "doc://1, 30 bytes, not shown" in result.output


async def test_audio_is_a_note_with_its_size(store: FileStore) -> None:
    result = await run(store, {"type": "audio", "data": b64(b"x" * 300), "mimeType": "audio/wav"})
    assert result.files == () and "audio audio/wav, 300 bytes" in result.output


async def test_data_that_is_not_a_picture_is_a_note(store: FileStore) -> None:
    result = await run(store, image(b"not a picture at all"), text("still here"))
    assert result.files == () and not result.failed
    assert "not kept" in result.output and "still here" in result.output
    assert await store.list(SESSION) == []


async def test_base64_that_is_broken_is_a_note(store: FileStore) -> None:
    result = await run(
        store, {"type": "image", "data": "!!!not base64!!!", "mimeType": "image/png"}
    )
    assert result.files == () and "not valid base64" in result.output


async def test_a_picture_over_the_size_cap_is_a_note(database: Database, tmp_path: Path) -> None:
    small = FileStore(database, tmp_path / "small", lambda: FileSettings(max_file_mb=0.0001))
    result = await run(small, image(png(40, 30, extra=b"x" * 5000)))
    assert result.files == () and not result.failed and "not kept" in result.output


async def test_pictures_over_the_count_cap_are_named_in_a_note(store: FileStore) -> None:
    shots = [image(png(10 + i, 10)) for i in range(MAX_PICTURES + 2)]
    result = await run(store, *shots)
    assert len(result.files) == MAX_PICTURES
    assert result.output.count("not kept: only") == 2


async def test_without_a_store_a_picture_is_a_note() -> None:
    result = await run(None, image(png(40, 30)))
    assert (
        result.files == () and "image image/png" in result.output and "not shown" in result.output
    )


async def test_an_error_result_stays_an_error(store: FileStore) -> None:
    with pytest.raises(ToolError, match="boom"):
        await run(store, text("boom"), image(png(4, 4)), is_error=True)
    assert await store.list(SESSION) == []


async def _history(store: FileStore) -> list[BaseMessage]:
    result = await run(store, text("ok"), image(png(40, 30)))
    return [HumanMessage(content="look"), CALL, message(result)]


async def test_history_holds_ids_and_no_bytes(store: FileStore) -> None:
    history = await _history(store)
    dumped = json.dumps([m.model_dump() for m in history])
    assert "base64" not in dumped and b64(png(40, 30)) not in dumped


async def test_anthropic_gets_the_picture_inside_the_result(store: FileStore) -> None:
    body, inputs = await hydrate(await _history(store), store, vision=True, kind="anthropic")
    assert [type(m) for m in body] == [HumanMessage, AIMessage, ToolMessage]
    blocks = cast("list[dict[str, Any]]", body[-1].content)
    assert [b["type"] for b in blocks] == ["text", "image"]
    assert [i.form for i in inputs] == ["picture"]


async def test_other_providers_get_text_then_a_user_message(store: FileStore) -> None:
    body, _ = await hydrate(await _history(store), store, vision=True, kind="openai")
    assert [type(m) for m in body] == [HumanMessage, AIMessage, ToolMessage, HumanMessage]
    assert isinstance(body[2].content, str)
    blocks = cast("list[dict[str, Any]]", body[3].content)
    assert blocks[0]["type"] == "text" and blocks[1]["type"] == "image"


async def test_a_model_that_cannot_see_gets_a_note_naming_a_tool(store: FileStore) -> None:
    body, inputs = await hydrate(await _history(store), store, vision=False, kind="openai")
    assert "A tool returned a picture" in body[-1].text and "You cannot see" in body[-1].text
    assert [i.form for i in inputs] == ["note"]


async def test_a_cleared_result_drops_its_pictures(store: FileStore) -> None:
    history = await _history(store)
    cleared = stub(cast(ToolMessage, history[-1]))
    assert refs_of(cleared) == []
    body, inputs = await hydrate([*history[:-1], cleared], store, vision=True, kind="openai")
    assert inputs == [] and len(body) == 3
