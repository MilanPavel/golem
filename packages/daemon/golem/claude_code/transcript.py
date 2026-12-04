"""Read the lines of a Claude Code transcript (``~/.claude*/projects/**.jsonl``) as golem events.

:func:`read_lines` is pure: lines in, events out. It does no file I/O, so a caller can feed it
the file from a byte offset as it grows. A last line that is still being written is left for
the next read. A line of a type it does not know, or one that is not valid JSON, is skipped.

Events come as :class:`TranscriptEvent`: the kind and payload a store emit takes, and the time
of the line. The store gives them ``seq``, ``session_id`` and ``run_id``.

Mapping:

=====================================  ==========================================================
Claude Code line                       golem events
=====================================  ==========================================================
``user`` text                          ``message.completed`` (role user)
``assistant`` text block               ``message.started``, ``message.delta``, ``message.completed``
``assistant`` ``tool_use``             ``tool.requested``, ``tool.started``
``tool_result``                        ``tool.completed``, or ``tool.failed`` on an error
Edit / Write / MultiEdit result        ``tool.completed`` with a diff, then ``file.changed``
TodoWrite ``tool_use``                 ``todos.updated``
``assistant`` ``message.usage``        ``model.call.completed`` (once per message)
sidechain line (sub-agent)             ``tool.output`` of the Task/Agent call that started it
thinking blocks, other line types      skipped
=====================================  ==========================================================

Tool names stay Claude Code's own: Bash, Edit, Write, Read, Grep, and so on.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

from pydantic import BaseModel

from golem.config import ModelPrice
from golem.models.cost import cost_usd
from golem.tools.write import diff_counts, diff_text
from golem_protocol.events import (
    EventType,
    FileChangedData,
    MessageCompletedData,
    MessageDeltaData,
    MessageStartedData,
    ModelCallCompletedData,
    Todo,
    TodosUpdatedData,
    TokenUsage,
    ToolCompletedData,
    ToolFailedData,
    ToolOutputData,
    ToolRequestedData,
    ToolStartedData,
)

PREVIEW_CHARS = 4000
TITLE_CHARS = 80
SIDE_CHARS = 400
SUB_AGENT_TOOLS = frozenset({"Task", "Agent"})
FILE_TOOLS = frozenset({"Edit", "Write", "MultiEdit"})
_TODO_STATUS = {"pending": "pending", "in_progress": "in_progress", "completed": "done"}

PriceFor = Callable[[str], ModelPrice | None]
"""Price of a model name as Claude Code writes it (``claude-opus-5-5``), None when unknown."""

Obj = dict[str, Any]


@dataclass(frozen=True)
class TranscriptEvent:
    """One golem event read from a line: what ``emit(kind, data)`` takes, and when it happened."""

    kind: EventType
    data: BaseModel
    ts: str | None = None
    end: int = 0
    """The byte after the line this event came from, as :func:`read_lines` counts it."""


@dataclass
class ClaudeMeta:
    """What a transcript says about its session. Tokens add up over the turns read so far.

    ``title`` is the last ``custom-title``, else the first prompt cut short. ``cost_usd`` is
    None until a call with a known price was read.
    """

    session_id: str | None = None
    title: str | None = None
    cwd: str | None = None
    git_branch: str | None = None
    model: str | None = None
    first_ts: str | None = None
    last_ts: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_usd: float | None = None


@dataclass
class _Call:
    name: str
    args: Obj
    started: str | None


@dataclass
class ReadState:
    """What :func:`read_lines` remembers between reads: open tool calls, ids seen, the meta.

    Pass the same state to each read of one file. A new state starts a new file.
    """

    meta: ClaudeMeta = field(default_factory=ClaudeMeta)
    calls: dict[str, _Call] = field(default_factory=dict[str, _Call])
    open_agents: list[str] = field(default_factory=list[str])
    messages: set[str] = field(default_factory=set[str])
    costed: set[str] = field(default_factory=set[str])
    custom_title: bool = False


def read_lines(
    lines: Iterable[bytes | str],
    start_offset: int = 0,
    *,
    state: ReadState | None = None,
    price_for: PriceFor | None = None,
) -> tuple[list[TranscriptEvent], int, ClaudeMeta]:
    """Turn transcript lines into golem events.

    ``lines`` are the lines of the file from byte ``start_offset``, each with its ``\\n``.
    Returns the events, the offset to read from next, and a copy of the meta so far. A last
    line without its ``\\n`` that is not yet valid JSON is not consumed: the offset stays
    before it. Give each call the same ``state`` for one file, or the events of a tool
    result lose their call. ``price_for`` prices a model's tokens for ``cost_usd``.
    """
    st = state if state is not None else ReadState()
    events: list[TranscriptEvent] = []
    offset = start_offset
    for raw in lines:
        data = raw if isinstance(raw, bytes) else raw.encode()
        text = data.decode("utf-8", errors="replace").strip()
        obj = _parse(text)
        if not data.endswith(b"\n") and text != "" and obj is None:
            break  # half written: wait for the rest
        offset += len(data)
        if obj is not None:
            before = len(events)
            _line(obj, st, events, price_for)
            for index in range(before, len(events)):
                events[index] = replace(events[index], end=offset)
    return events, offset, replace(st.meta)


def _parse(text: str) -> Obj | None:
    try:
        obj: object = json.loads(text)
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None  # type: ignore[reportUnknownVariableType]


def _ts(obj: Mapping[str, Any]) -> str | None:
    value = obj.get("timestamp")
    return value if isinstance(value, str) else None


def _line(obj: Obj, st: ReadState, out: list[TranscriptEvent], price_for: PriceFor | None) -> None:
    kind = obj.get("type")
    meta = st.meta
    if kind == "custom-title":
        title = obj.get("customTitle")
        if isinstance(title, str) and title.strip():
            meta.title = title.strip()
            st.custom_title = True
        return
    if kind not in ("user", "assistant"):
        return
    ts = _ts(obj)
    session = obj.get("sessionId")
    if isinstance(session, str) and session and meta.session_id is None:
        meta.session_id = session
    for key, attr in (("cwd", "cwd"), ("gitBranch", "git_branch")):
        value = obj.get(key)
        if isinstance(value, str) and value:
            setattr(meta, attr, value)
    if ts is not None:
        meta.first_ts = meta.first_ts or ts
        meta.last_ts = ts
    if obj.get("isSidechain") is True:
        _sidechain(obj, st, out)
    elif kind == "user":
        _user(obj, st, out, ts)
    else:
        _assistant(obj, st, out, ts, price_for)


def _blocks(obj: Mapping[str, Any]) -> list[Obj]:
    message: object = obj.get("message")
    content: object = message.get("content") if isinstance(message, dict) else None  # type: ignore[reportUnknownMemberType]
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    if isinstance(content, list):
        return [b for b in content if isinstance(b, dict)]  # type: ignore[reportUnknownVariableType]
    return []


def _user(obj: Obj, st: ReadState, out: list[TranscriptEvent], ts: str | None) -> None:
    texts: list[str] = []
    for block in _blocks(obj):
        if block.get("type") == "tool_result":
            _result(block, obj, st, out, ts)
        elif block.get("type") == "text" and isinstance(block.get("text"), str):
            texts.append(block["text"])
    text = "\n".join(t for t in texts if t.strip()).strip()
    if text == "" or obj.get("isMeta") is True or text.startswith("<local-command-"):
        return
    if not st.custom_title and st.meta.title is None:
        st.meta.title = _cut(text, TITLE_CHARS)
    message_id = str(obj.get("uuid") or f"user-{len(st.messages) + 1}")
    st.messages.add(message_id)
    out.append(
        TranscriptEvent(
            "message.completed",
            MessageCompletedData(message_id=message_id, role="user", text=text),
            ts,
        )
    )


def _assistant(
    obj: Obj,
    st: ReadState,
    out: list[TranscriptEvent],
    ts: str | None,
    price_for: PriceFor | None,
) -> None:
    message: object = obj.get("message")
    if not isinstance(message, dict):
        return
    msg: Obj = message  # type: ignore[reportUnknownVariableType]
    message_id = str(msg.get("id") or obj.get("uuid") or "")
    if message_id == "":
        return
    model = msg.get("model")
    if isinstance(model, str) and model and model != "<synthetic>":
        st.meta.model = model
    for block in _blocks(obj):
        btype = block.get("type")
        text = block.get("text")
        if btype == "text" and isinstance(text, str) and text.strip():
            mid = (
                message_id if message_id not in st.messages else f"{message_id}:{len(st.messages)}"
            )
            st.messages.add(mid)
            started = MessageStartedData(message_id=mid, role="assistant")
            out.append(TranscriptEvent("message.started", started, ts))
            out.append(
                TranscriptEvent("message.delta", MessageDeltaData(message_id=mid, text=text), ts)
            )
            done = MessageCompletedData(message_id=mid, role="assistant", text=text)
            out.append(TranscriptEvent("message.completed", done, ts))
        elif btype == "tool_use":
            _tool_use(block, message_id, st, out, ts)
    shown = any(b.get("type") in ("text", "tool_use") for b in _blocks(obj))
    if shown and msg.get("stop_reason") and message_id not in st.costed:
        st.costed.add(message_id)
        _usage(msg, message_id, st, out, ts, price_for)


def _usage(
    msg: Obj,
    message_id: str,
    st: ReadState,
    out: list[TranscriptEvent],
    ts: str | None,
    price_for: PriceFor | None,
) -> None:
    raw: object = msg.get("usage")
    if not isinstance(raw, dict):
        return
    use: Obj = raw  # type: ignore[reportUnknownVariableType]
    read = _int(use.get("cache_read_input_tokens"))
    write = _int(use.get("cache_creation_input_tokens"))
    output = _int(use.get("output_tokens"))
    # golem's ``input`` is the whole input, cached tokens included.
    whole = (_int(use.get("input_tokens")) or 0) + (read or 0) + (write or 0)
    usage = TokenUsage(input=whole, output=output, cache_read=read, cache_write=write)
    meta = st.meta
    meta.input_tokens += whole
    meta.output_tokens += output or 0
    meta.cache_read_tokens += read or 0
    meta.cache_write_tokens += write or 0
    model = msg.get("model")
    price = price_for(model) if price_for is not None and isinstance(model, str) else None
    counts = {"input": whole, "output": output, "cache_read": read, "cache_write": write}
    cost = cost_usd(counts, price)
    if cost is not None:
        meta.cost_usd = round((meta.cost_usd or 0.0) + cost, 6)
    data = ModelCallCompletedData(
        message_id=message_id,
        usage=usage,
        stop_reason=str(msg["stop_reason"]),
        latency_ms=0,
        cost_usd=cost,
    )
    out.append(TranscriptEvent("model.call.completed", data, ts))


def _tool_use(
    block: Obj, message_id: str, st: ReadState, out: list[TranscriptEvent], ts: str | None
) -> None:
    call_id, name, args = block.get("id"), block.get("name"), block.get("input")
    if not (isinstance(call_id, str) and call_id and isinstance(name, str) and name):
        return
    arguments: Obj = args if isinstance(args, dict) else {}  # type: ignore[reportUnknownVariableType]
    st.calls[call_id] = _Call(name, arguments, ts)
    if name in SUB_AGENT_TOOLS:
        st.open_agents.append(call_id)
    requested = ToolRequestedData(call_id=call_id, message_id=message_id, name=name, args=arguments)
    out.append(TranscriptEvent("tool.requested", requested, ts))
    out.append(TranscriptEvent("tool.started", ToolStartedData(call_id=call_id), ts))
    if name == "TodoWrite":
        todos = _todos(arguments.get("todos"))
        if todos is not None:
            out.append(
                TranscriptEvent("todos.updated", TodosUpdatedData(call_id=call_id, todos=todos), ts)
            )


def _todos(raw: object) -> list[Todo] | None:
    if not isinstance(raw, list):
        return None
    todos: list[Todo] = []
    for i, item in enumerate(raw, 1):  # type: ignore[reportUnknownVariableType, reportUnknownArgumentType]
        if not isinstance(item, dict):
            continue
        entry: Obj = item  # type: ignore[reportUnknownVariableType]
        text = str(entry.get("content") or "").strip()
        if text == "":
            continue
        status = _TODO_STATUS.get(str(entry.get("status")), "pending")
        todos.append(Todo(id=str(i), text=text[:300], status=status))  # type: ignore[arg-type]
    return todos


def _result(
    block: Obj, obj: Obj, st: ReadState, out: list[TranscriptEvent], ts: str | None
) -> None:
    call_id = block.get("tool_use_id")
    if not isinstance(call_id, str):
        return
    call = st.calls.pop(call_id, None)
    if call is None:
        return
    if call_id in st.open_agents:
        st.open_agents.remove(call_id)
    text = _result_text(block.get("content"))
    took = _ms(call.started, ts)
    if block.get("is_error") is True:
        failed = ToolFailedData(
            call_id=call_id, message=text.strip() or "The tool failed.", duration_ms=took
        )
        out.append(TranscriptEvent("tool.failed", failed, ts))
        return
    change = _change(call, obj.get("toolUseResult")) if call.name in FILE_TOOLS else None
    lines = text.count("\n") + 1 if text else 0
    done = ToolCompletedData(
        call_id=call_id,
        summary=f"{lines} lines" if lines else "no output",
        preview=text[:PREVIEW_CHARS],
        truncated=len(text) > PREVIEW_CHARS,
        duration_ms=took,
        diff=change[1] if change else None,
    )
    out.append(TranscriptEvent("tool.completed", done, ts))
    if change is not None:
        status, diff, path = change
        added, removed = diff_counts(diff)
        changed = FileChangedData(
            change_id=f"claude-{call_id}",
            call_id=call_id,
            path=path,
            status=status,  # type: ignore[arg-type]
            added=added,
            removed=removed,
            source="tool",
        )
        out.append(TranscriptEvent("file.changed", changed, ts))


def _change(call: _Call, result: object) -> tuple[str, str, str] | None:
    """The status, unified diff and path of what an Edit, Write or MultiEdit call changed."""
    args = call.args
    path = args.get("file_path")
    if not isinstance(path, str) or path == "":
        return None
    if call.name == "Write":
        new = args.get("content")
        if not isinstance(new, str):
            return None
        info: Obj = result if isinstance(result, dict) else {}  # type: ignore[reportUnknownVariableType]
        before = info.get("originalFile")
        if info.get("type") == "create" or not isinstance(before, str):
            return "created", diff_text(path, None, new), path
        return "modified", diff_text(path, before, new), path
    edits: object = args.get("edits") if call.name == "MultiEdit" else [args]
    if not isinstance(edits, list):
        return None
    olds: list[str] = []
    news: list[str] = []
    for edit in edits:  # type: ignore[reportUnknownVariableType]
        if isinstance(edit, dict) and isinstance(edit.get("old_string"), str):  # type: ignore[reportUnknownMemberType]
            olds.append(edit["old_string"])  # type: ignore[reportUnknownVariableType]
            news.append(str(edit.get("new_string", "")))  # type: ignore[reportUnknownMemberType]
    if not olds:
        return None
    return "modified", diff_text(path, _join(olds), _join(news)), path


def _join(parts: list[str]) -> str:
    return "".join(p if p.endswith("\n") else f"{p}\n" for p in parts)


def _sidechain(obj: Obj, st: ReadState, out: list[TranscriptEvent]) -> None:
    """Fold a sub-agent line under the Task/Agent call it belongs to, as ``tool.output``."""
    parent = obj.get("parentToolUseID")
    call_id = parent if isinstance(parent, str) and parent in st.calls else None
    if call_id is None and st.open_agents:
        call_id = st.open_agents[-1]
    if call_id is None:
        return
    for block in _blocks(obj):
        text = ""
        if block.get("type") == "text" and obj.get("type") == "assistant":
            text = str(block.get("text") or "")
        elif block.get("type") == "tool_use":
            args: object = block.get("input")
            hint = ""
            if isinstance(args, dict):
                for key in ("command", "file_path", "pattern", "path"):
                    value: object = args.get(key)  # type: ignore[reportUnknownMemberType]
                    if isinstance(value, str):
                        hint = value
                        break
            text = f"{block.get('name')} {hint}".strip()
        text = _cut(text, SIDE_CHARS)
        if text:
            out.append(
                TranscriptEvent("tool.output", ToolOutputData(call_id=call_id, text=text), _ts(obj))
            )


def _result_text(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            str(b.get("text", ""))  # type: ignore[reportUnknownMemberType]
            for b in content  # type: ignore[reportUnknownVariableType]
            if isinstance(b, dict) and b.get("type") == "text"  # type: ignore[reportUnknownMemberType]
        ]
        return "\n".join(parts)
    return ""


def _cut(text: str, limit: int) -> str:
    one = " ".join(text.split())
    return one if len(one) <= limit else one[: limit - 1].rstrip() + "…"


def _int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _ms(start: str | None, end: str | None) -> int | None:
    if start is None or end is None:
        return None
    try:
        a = datetime.fromisoformat(start.replace("Z", "+00:00"))
        b = datetime.fromisoformat(end.replace("Z", "+00:00"))
    except ValueError:
        return None
    return max(int((b - a).total_seconds() * 1000), 0)
