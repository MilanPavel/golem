"""An MCP server's tools as golem tools, so they run through the ``tools`` node.

Each one is named ``mcp__<server>__<tool>``. Providers allow only letters,
digits, ``_``, and ``-`` in a tool name, at most 64 of them, so the server's
own name is cleaned to fit, and the call goes out under its original name.

A server's tool is never ``read_only`` in the registry: what it does is the
server's word, so the default rules ask before every call. A server the user
set to ``approval = "read-only"`` is the exception, and the policy, not the
tool, reads its ``readOnlyHint`` (see :meth:`Policy.rules`). Its output is outside content,
so the model reads it marked as data.
"""

from __future__ import annotations

import base64
import binascii
import io
import json
import re
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any, cast

from pydantic import BaseModel, ConfigDict

from golem.mcp.client import CallResult, McpTool
from golem.store.files import FileError, StoredFile, sniff
from golem.tools.registry import Tool, ToolContext, ToolError, ToolResult
from golem.tools.untrusted import MCP_NOTE, wrap

PREFIX = "mcp__"
MAX_NAME = 64
SUMMARY_CHARS = 80

MAX_PICTURES = 8
"""Pictures kept from one result. The rest are named in a note."""

CallTool = Callable[[str, Mapping[str, object]], Awaitable[CallResult]]
"""Runs the server's tool, by its own name, with these arguments."""


class McpArguments(BaseModel):
    """Any JSON object. The server checks it against the tool's schema."""

    model_config = ConfigDict(extra="allow")


def tool_name(server: str, tool: str) -> str:
    """``mcp__<server>__<tool>``, with the tool's name cleaned and cut to fit."""
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", tool)
    return f"{PREFIX}{server}__{cleaned}"[:MAX_NAME]


def server_of(name: str) -> str | None:
    """The MCP server a tool name belongs to, or None for a built-in tool.

    A server name never has ``_`` in it, so the first ``__`` after the prefix
    ends it.
    """
    if not name.startswith(PREFIX):
        return None
    server, found, _ = name[len(PREFIX) :].partition("__")
    return server if found and server else None


def mcp_tools(server: str, listed: list[McpTool], call: CallTool) -> list[Tool[Any]]:
    """golem tools for ``listed``. A tool whose cleaned name is taken is left out."""
    tools: dict[str, Tool[Any]] = {}
    for item in listed:
        name = tool_name(server, item.name)
        if name not in tools:
            tools[name] = _tool(server, name, item, call)
    return list(tools.values())


def result_text(result: CallResult) -> str:
    """The content items as text. Binary items are named, not inlined."""
    parts = [_item_text(item) for item in result.content]
    text = "\n".join(part for part in parts if part)
    if not text and result.structured is not None:
        text = json.dumps(result.structured, ensure_ascii=False, indent=2)
    return text


async def _with_pictures(
    result: CallResult, tool: str, ctx: ToolContext
) -> tuple[str, tuple[StoredFile, ...]]:
    """The result text in order, each picture kept in the file store and named where it came.

    A picture the store will not take, or that is not one, is a plain note: never an error."""
    parts: list[str] = []
    kept: list[StoredFile] = []
    seen = 0
    label = re.sub(r"[^A-Za-z0-9_-]", "_", tool)
    for item in result.content:
        picture = _picture_item(item) if ctx.files is not None else None
        if picture is None:
            parts.append(_item_text(item))
            continue
        mime, data = picture
        seen += 1
        if seen > MAX_PICTURES:
            parts.append(f"[picture {seen} {mime} not kept: only {MAX_PICTURES} pictures a result]")
        else:
            parts.append(await _keep(ctx, f"{label}-{seen}", mime, data, kept))
    text = "\n".join(part for part in parts if part)
    if not text and result.structured is not None:
        text = json.dumps(result.structured, ensure_ascii=False, indent=2)
    return text, tuple(kept)


async def _keep(ctx: ToolContext, name: str, mime: str, data: str, kept: list[StoredFile]) -> str:
    assert ctx.files is not None
    try:
        ctx.files.ensure_size(_size(data))
        raw = base64.b64decode(data, validate=True)
        sniff(io.BytesIO(raw))  # the store also takes text; only a real picture is kept here
        stored = await ctx.files.put(name, raw, ctx.session_id)
    except FileError as exc:
        return f"[picture {mime}, {_size(data)} bytes, not kept: {exc.reason}]"
    except (binascii.Error, ValueError):
        return f"[picture {mime}, {_size(data)} bytes, not kept: the data is not valid base64]"
    kept.append(stored)
    shape = f"{stored.width}x{stored.height}" if stored.width and stored.height else stored.mime
    return (
        f"[picture {stored.name} ({stored.mime}, {shape}, {stored.size} bytes), "
        f"file {stored.file_id}]"
    )


def _picture_item(item: Mapping[str, object]) -> tuple[str, str] | None:
    """``(mime, base64)`` of an image block, or of an embedded resource with an image mime."""
    kind = item.get("type")
    data: object
    mime: object
    if kind == "image":
        data, mime = item.get("data"), item.get("mimeType")
    elif kind == "resource" and isinstance(resource := item.get("resource"), dict):
        fields = cast("dict[str, object]", resource)
        data, mime = fields.get("blob"), fields.get("mimeType")
    else:
        return None
    if (
        isinstance(data, str)
        and isinstance(mime, str)
        and (kind == "image" or mime.startswith("image/"))
    ):
        return mime, data
    return None


def _size(data: str) -> int:
    return len(data) * 3 // 4


def subject(args: Mapping[str, object], root: Path | None) -> str:
    """The arguments as one line of JSON, so "always allow" covers this exact call."""
    del root
    return json.dumps(dict(args), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _tool(server: str, name: str, item: McpTool, call: CallTool) -> Tool[Any]:
    async def run(args: McpArguments, ctx: ToolContext) -> ToolResult:
        result = await call(item.name, args.model_dump(mode="json"))
        if result.is_error:
            raise ToolError(result_text(result) or f"{item.name} failed")
        text, files = await _with_pictures(result, item.name, ctx)
        first = text.strip().splitlines()[0] if text.strip() else "done"
        summary = first if len(first) <= SUMMARY_CHARS else f"{first[: SUMMARY_CHARS - 1]}…"
        output = wrap(text, tag="mcp_output", note=MCP_NOTE, server=server, tool=item.name)
        return ToolResult(output=output, summary=summary, files=files)

    description = item.description.strip() or f"The {item.name} tool of the {server} MCP server."
    return Tool(
        name=name,
        description=description,
        args=McpArguments,
        run=run,
        untrusted=True,
        subject=subject,
        parameters=_parameters(item.input_schema),
    )


def _parameters(schema: Mapping[str, object]) -> dict[str, object]:
    """The tool's input schema as providers take it: an object, with no ``$schema``."""
    parameters = {key: value for key, value in schema.items() if key != "$schema"}
    parameters["type"] = "object"
    parameters.setdefault("properties", {})
    return parameters


def _item_text(item: Mapping[str, object]) -> str:
    kind = item.get("type")
    if kind == "text":
        text = item.get("text")
        return text if isinstance(text, str) else ""
    if kind in ("image", "audio"):
        data = item.get("data")
        size = len(data) * 3 // 4 if isinstance(data, str) else 0
        return f"[{kind} {item.get('mimeType', '')}, {size} bytes, not shown]"
    if kind == "resource":
        resource = item.get("resource")
        if isinstance(resource, dict):
            text = resource.get("text")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            if isinstance(text, str):
                return text
            blob = resource.get("blob")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            size = f", {_size(blob)} bytes" if isinstance(blob, str) else ""
            return f"[resource {resource.get('uri', '')}{size}, not shown]"  # pyright: ignore[reportUnknownMemberType]
        return ""
    if kind == "resource_link":
        return f"[resource link {item.get('name', '')}: {item.get('uri', '')}]"
    return ""


__all__ = [
    "PREFIX",
    "McpArguments",
    "mcp_tools",
    "result_text",
    "server_of",
    "subject",
    "tool_name",
]
