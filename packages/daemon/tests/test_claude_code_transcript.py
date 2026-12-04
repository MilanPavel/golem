"""Reading a Claude Code transcript into golem events."""

from __future__ import annotations

from itertools import pairwise
from pathlib import Path
from typing import Any

from golem.claude_code import ReadState, TranscriptEvent, read_lines
from golem.config import ModelPrice

FIXTURES = Path(__file__).parent / "fixtures" / "claude_code"


def _lines(name: str) -> list[bytes]:
    return (FIXTURES / name).read_bytes().splitlines(keepends=True)


def _kinds(events: list[TranscriptEvent]) -> list[str]:
    return [e.kind for e in events]


def _data(events: list[TranscriptEvent], kind: str) -> list[Any]:
    return [e.data for e in events if e.kind == kind]


def test_coding_turn_maps_to_golem_events() -> None:
    events, offset, _ = read_lines(_lines("coding_turn.jsonl"))
    assert offset == (FIXTURES / "coding_turn.jsonl").stat().st_size
    assert _kinds(events) == [
        "message.completed",  # the prompt; the meta reminder and thinking are skipped
        "message.started",
        "message.delta",
        "message.completed",
        "model.call.completed",
        "tool.requested",  # Read
        "tool.started",
        "tool.completed",
        "tool.requested",  # TodoWrite
        "tool.started",
        "todos.updated",
        "model.call.completed",
        "tool.completed",
        "tool.requested",  # Edit
        "tool.started",
        "model.call.completed",
        "tool.completed",
        "file.changed",
        "tool.requested",  # Write
        "tool.started",
        "model.call.completed",
        "tool.completed",
        "file.changed",
        "tool.requested",  # Bash
        "tool.started",
        "model.call.completed",
        "tool.failed",
        "tool.requested",  # TodoWrite again
        "tool.started",
        "todos.updated",
        "model.call.completed",
        "tool.completed",
        "message.started",
        "message.delta",
        "message.completed",
        "model.call.completed",
    ]
    names = [d.name for d in _data(events, "tool.requested")]
    assert names == ["Read", "TodoWrite", "Edit", "Write", "Bash", "TodoWrite"]
    # The message that asked is the one the tool call names.
    asked = _data(events, "tool.requested")[0]
    assert asked.message_id == _data(events, "message.completed")[1].message_id == "msg_a01"
    assert _data(events, "message.completed")[0].role == "user"


def test_edit_and_write_carry_a_diff_and_file_changed() -> None:
    events, _, _ = read_lines(_lines("coding_turn.jsonl"))
    done = {d.call_id: d for d in _data(events, "tool.completed")}
    edit = done["toolu_a03"]
    assert edit.diff is not None
    assert "--- a/" in edit.diff and "+    quantity: int = 0" in edit.diff
    write = done["toolu_a04"]
    assert write.diff is not None and write.diff.startswith("--- /dev/null")
    changed = _data(events, "file.changed")
    assert [(c.path, c.status, c.added, c.removed, c.call_id) for c in changed] == [
        ("/Users/alex/code/shop/cart.py", "modified", 1, 0, "toolu_a03"),
        ("/Users/alex/code/shop/test_cart.py", "created", 2, 0, "toolu_a04"),
    ]
    assert all(c.source == "tool" for c in changed)


def test_todos_and_failed_tool() -> None:
    events, _, _ = read_lines(_lines("coding_turn.jsonl"))
    first, second = _data(events, "todos.updated")
    assert [(t.id, t.text, t.status) for t in first.todos] == [
        ("1", "Add quantity to Cart", "in_progress"),
        ("2", "Write a test", "pending"),
    ]
    assert second.todos[0].status == "done"
    (failed,) = _data(events, "tool.failed")
    assert failed.call_id == "toolu_a05"
    assert "FAILED test_cart.py" in failed.message
    read = next(d for d in _data(events, "tool.completed") if d.call_id == "toolu_a01")
    assert read.preview.startswith("class Cart") and read.diff is None and read.summary == "3 lines"


def test_meta_and_usage() -> None:
    prices = {"claude-opus-5-5": ModelPrice(input=10.0, output=50.0, cached_input=1.0)}
    events, _, meta = read_lines(_lines("coding_turn.jsonl"), price_for=prices.get)
    assert meta.session_id == "5d1c0a52-7e4b-4c1a-9a0e-0b1f2c3d4e5f"
    assert meta.title == "Add a quantity field to the cart and write a test for it, please."
    assert meta.cwd == "/Users/alex/code/shop"
    assert meta.git_branch == "feature/cart"
    assert meta.model == "claude-opus-5-5"
    assert meta.first_ts == "2026-12-01T09:00:01.000Z"
    assert meta.last_ts is not None and meta.last_ts > meta.first_ts
    calls = _data(events, "model.call.completed")
    assert len(calls) == 7  # one per message, though a message spans several lines
    assert calls[0].usage.input == 1103 and calls[0].usage.cache_read == 1000
    assert meta.input_tokens == 7 * 1103 and meta.output_tokens == 20 + 30 + 40 + 45 + 25 + 10 + 60
    assert meta.cost_usd is not None and meta.cost_usd > 0
    assert calls[0].cost_usd == round((3 * 10 + 1000 * 1.0 + 100 * 10 + 20 * 50) / 1_000_000, 6)


def test_cost_is_blank_without_a_price() -> None:
    events, _, meta = read_lines(_lines("coding_turn.jsonl"))
    assert meta.cost_usd is None
    assert all(c.cost_usd is None for c in _data(events, "model.call.completed"))


def test_sub_agent_lines_fold_under_the_task_call() -> None:
    events, _, meta = read_lines(_lines("sub_agent.jsonl"))
    assert _kinds(events) == [
        "message.completed",
        "tool.requested",
        "tool.started",
        "model.call.completed",
        "tool.output",  # Grep, from the sub-agent
        "tool.output",  # its answer
        "tool.completed",
        "message.started",
        "message.delta",
        "message.completed",
        "model.call.completed",
    ]
    outputs = _data(events, "tool.output")
    assert [(o.call_id, o.text) for o in outputs] == [
        ("toolu_b01", "Grep def tax"),
        ("toolu_b01", "It lives in pricing.py."),
    ]
    (task,) = _data(events, "tool.completed")
    assert task.call_id == "toolu_b01" and task.preview.startswith("Tax is computed")
    assert meta.title == "Find the tax code"
    assert meta.model == "claude-sonnet-5-5"
    assert meta.output_tokens == 35 + 20  # sub-agent tokens are not the session's turns


def test_half_written_last_line_waits() -> None:
    lines = _lines("cut_mid_line.jsonl")
    assert len(lines) == 3 and not lines[-1].endswith(b"\n")
    events, offset, meta = read_lines(lines)
    assert [d.text for d in _data(events, "message.completed")] == [
        "Rename the helper to total_price.",
        "Renaming it now.",
    ]
    assert offset == len(lines[0]) + len(lines[1])
    assert meta.title == "Rename the helper to total_price."
    # Reading the same tail again gives nothing and does not move the offset.
    again, again_offset, _ = read_lines([lines[2]], offset)
    assert again == [] and again_offset == offset


def test_chunks_give_the_same_events_as_the_whole_file() -> None:
    for name in ("coding_turn.jsonl", "sub_agent.jsonl"):
        lines = _lines(name)
        whole, whole_offset, whole_meta = read_lines(lines)
        state = ReadState()
        parts: list[TranscriptEvent] = []
        offset = 0
        cuts = [0, len(lines) // 3, 2 * len(lines) // 3, len(lines)]
        meta = whole_meta
        for a, b in pairwise(cuts):
            got, offset, meta = read_lines(lines[a:b], offset, state=state)
            parts += got
        assert parts == whole
        assert offset == whole_offset
        assert meta == whole_meta


def test_growing_file_resumes_at_the_offset_after_a_cut_line() -> None:
    data = (FIXTURES / "coding_turn.jsonl").read_bytes()
    first_cut = data.index(b"toolu_a03") + 10  # inside the Edit line
    head = data[:first_cut]
    state = ReadState()
    one, offset, _ = read_lines(head.splitlines(keepends=True), state=state)
    two, end, _ = read_lines(data[offset:].splitlines(keepends=True), offset, state=state)
    whole, whole_end, _ = read_lines(data.splitlines(keepends=True))
    assert one + two == whole
    assert end == whole_end == len(data)


def test_unknown_and_bad_lines_are_skipped() -> None:
    lines: list[bytes | str] = [
        b'{"type": "api-request-shape", "x": 1}\n',
        b'{"type": "file-history-delta"}\n',
        b'{"type": "something-new", "sessionId": "s"}\n',
        b"not json at all\n",
        b"[1, 2]\n",
        b"\n",
        '{"type": "user", "uuid": "u1", "message": {"role": "user", "content": "hi"}}\n',
    ]
    events, offset, _ = read_lines(lines)
    assert _kinds(events) == ["message.completed"]
    assert offset == sum(len(x if isinstance(x, bytes) else x.encode()) for x in lines)


def test_a_result_without_its_call_is_skipped() -> None:
    line = (
        b'{"type": "user", "uuid": "u2", "message": {"role": "user", "content":'
        b' [{"type": "tool_result", "tool_use_id": "nope", "content": "x"}]}}\n'
    )
    events, _, _ = read_lines([line])
    assert events == []
