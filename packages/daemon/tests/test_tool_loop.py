"""The tool loop: graph, events, cancel, recovery, and provider formats."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import StreamingToolChatModel, ToolCallingChatModel
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_ollama import ChatOllama
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import BaseModel

from golem.config import GolemSettings, ModelPrice
from golem.graphs.adapter import ModelRequested
from golem.graphs.chat import MAX_MODEL_CALLS, STOP_LINE, ChatRuntime, open_chat
from golem.graphs.tools_node import CANCELLED_RESULT
from golem.models.router import ModelIdentity, ModelRouter
from golem.permissions.policy import Policy
from golem.sessions.bus import EventBus
from golem.sessions.log import SessionLog
from golem.sessions.manager import SessionManager
from golem.sessions.recovery import STOPPED_MESSAGE, open_turn, recover_runs
from golem.sessions.runner import (
    CANCELLED_TOOL,
    _apply,  # pyright: ignore[reportPrivateUsage]
    _Progress,  # pyright: ignore[reportPrivateUsage]
)
from golem.store.database import Database
from golem.store.events import EventLog
from golem.store.records import RunRecords, SessionRecords
from golem.tools import default_registry
from golem.tools.fs import READ_ONLY_TOOLS
from golem.tools.registry import Tool, ToolContext, ToolError, ToolRegistry, ToolResult
from golem_protocol.events import (
    ChatEvent,
    EventType,
    MessageCompletedEvent,
    MessageStartedEvent,
    ModelCallCompletedEvent,
    ModelCallStartedData,
    ModelCallStartedEvent,
    RunFailedEvent,
    SessionCreatedEvent,
    ToolCompletedEvent,
    ToolFailedEvent,
    ToolRequestedEvent,
    ToolWritingEvent,
)


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    (root / "notes.txt").write_text("the answer is 42\n", encoding="utf-8")
    return root


class _Chat:
    def __init__(self, database: Database, runtime: ChatRuntime) -> None:
        self.runtime = runtime
        self.events = EventLog(database)
        self.runs = RunRecords(database)
        self.records = SessionRecords(database)
        self.log = SessionLog(self.events, EventBus(), self.records)
        self.manager = SessionManager(runtime, self.log, self.records, self.runs)

    async def finished(self, run_id: str) -> list[ChatEvent]:
        async def done() -> bool:
            run = await self.runs.get(run_id)
            return run is not None and run.status != "running"

        await _until(done)
        return await self.events.for_run(run_id)


async def _until(check: Callable[[], Awaitable[bool]], timeout: float = 3) -> None:
    async with asyncio.timeout(timeout):
        while not await check():
            await asyncio.sleep(0.01)


def _chat(
    database: Database, model: ToolCallingChatModel, tools: ToolRegistry | None = None
) -> _Chat:
    return _Chat(database, open_chat(ModelRouter(model=model), InMemorySaver(), tools))


def _priced_chat(
    database: Database, model: ToolCallingChatModel, price: ModelPrice | None
) -> _Chat:
    return _Chat(
        database,
        open_chat(ModelRouter(model=model), InMemorySaver(), price_of=lambda _profile: price),
    )


def _messages(values: Mapping[str, object]) -> list[BaseMessage]:
    raw = values["messages"]
    assert isinstance(raw, list)
    return [item for item in cast(list[object], raw) if isinstance(item, BaseMessage)]


async def test_the_model_reads_a_file_then_answers(database: Database, project: Path) -> None:
    model = ToolCallingChatModel(replies=[[("read_file", {"path": "notes.txt"})], "It says 42."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    run_id = await chat.manager.send(session_id, "what is in notes?")
    events = await chat.finished(run_id)

    assert [event.type for event in events] == [
        "message.completed",
        "run.started",
        "message.started",
        "model.call.started",
        "message.completed",
        "model.call.completed",
        "tool.requested",
        "tool.started",
        "tool.completed",
        "message.started",
        "model.call.started",
        "message.completed",
        "model.call.completed",
        "run.completed",
    ]
    requested = events[6]
    assert isinstance(requested, ToolRequestedEvent)
    assert (requested.data.name, requested.data.args) == ("read_file", {"path": "notes.txt"})
    assert requested.data.message_id == events[4].data.message_id  # type: ignore[union-attr]
    completed = events[8]
    assert isinstance(completed, ToolCompletedEvent)
    assert completed.data.summary == "1 line"
    assert "the answer is 42" in completed.data.preview
    first, second = events[2], events[9]
    assert isinstance(first, MessageStartedEvent) and isinstance(second, MessageStartedEvent)
    assert first.data.message_id != second.data.message_id
    final = events[11]
    assert isinstance(final, MessageCompletedEvent)
    assert (final.data.message_id, final.data.text) == (second.data.message_id, "It says 42.")

    assert model.bound == [
        "read_file",
        "list_dir",
        "glob",
        "grep",
        "write_file",
        "edit_file",
        "shell",
        "shell_unsandboxed",
        "git_status",
        "git_diff",
        "git_log",
        "web_fetch",
        "web_search",
        "read_artifact",
        "delegate",
        "todo_write",
        "load_skill",
        "data_sources",
        "data_describe",
        "data_query",
        "data_export",
    ]
    tool_result = model.seen[1][-1]
    assert isinstance(tool_result, ToolMessage)
    assert "the answer is 42" in tool_result.text
    stored = _messages(await chat.runtime.values(session_id))
    assert [message.id for message in stored] == [
        events[0].data.message_id,  # type: ignore[union-attr]
        first.data.message_id,
        "t_call_1",
        second.data.message_id,
    ]


async def test_a_call_written_as_text_runs_as_a_tool_call(
    database: Database, project: Path
) -> None:
    leaked = (
        "Let me read it.\n\n<function=read_file>\n<parameter=path>\nnotes.txt\n"
        "</parameter>\n</function>\n</tool_call>"
    )
    model = ToolCallingChatModel(replies=[leaked, "It says 42."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    completed = [event for event in events if isinstance(event, ToolCompletedEvent)]
    assert len(completed) == 1
    assert events[-1].type == "run.completed"
    stored = _messages(await chat.runtime.values(session_id))
    assistant = [m for m in stored if isinstance(m, AIMessage)]
    assert assistant[0].text == "Let me read it."
    assert [(c["name"], c["args"]) for c in assistant[0].tool_calls] == [
        ("read_file", {"path": "notes.txt"})
    ]
    assert all("<function=" not in m.text for m in assistant)
    result = model.seen[1][-1]
    assert isinstance(result, ToolMessage)
    assert "the answer is 42" in result.text
    marks = [e.data.text_tool_calls for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert marks == ["recovered", None]


async def test_a_call_written_as_text_that_cannot_be_read_is_marked_unread(
    database: Database, project: Path
) -> None:
    leaked = "Let me look.\n\n<function=format_disk>\n</function>\n</tool_call>"
    chat = _chat(database, ToolCallingChatModel(replies=[leaked]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    assert not [event for event in events if isinstance(event, ToolCompletedEvent)]
    assert events[-1].type == "run.completed"
    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.text_tool_calls == "unread"
    stored = _messages(await chat.runtime.values(session_id))
    assert [m.text for m in stored if isinstance(m, AIMessage)] == [leaked]


async def test_a_call_written_as_json_runs_as_a_tool_call(
    database: Database, project: Path
) -> None:
    leaked = '{"type":"function","function":{"name":"read_file","parameters":{"path":"notes.txt"}}}'
    model = ToolCallingChatModel(replies=[leaked, "It says 42."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    assert len([e for e in events if isinstance(e, ToolCompletedEvent)]) == 1
    assert events[-1].type == "run.completed"
    stored = _messages(await chat.runtime.values(session_id))
    assistant = [m for m in stored if isinstance(m, AIMessage)]
    assert assistant[0].text == ""
    assert [(c["name"], c["args"]) for c in assistant[0].tool_calls] == [
        ("read_file", {"path": "notes.txt"})
    ]
    marks = [e.data.text_tool_calls for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert marks == ["recovered", None]


async def test_a_call_written_as_json_that_cannot_be_read_is_marked_unread(
    database: Database, project: Path
) -> None:
    leaked = '{"name": "format_disk", "parameters": {}}'
    chat = _chat(database, ToolCallingChatModel(replies=[leaked]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    assert not [event for event in events if isinstance(event, ToolCompletedEvent)]
    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.text_tool_calls == "unread"


async def test_json_that_is_not_a_call_stays_an_answer(database: Database, project: Path) -> None:
    chat = _chat(database, ToolCallingChatModel(replies=['{"answer": 42}']))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "give me json"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.text_tool_calls is None


async def test_a_path_outside_the_folder_fails_and_the_model_hears_why(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=[[("read_file", {"path": "/etc/hosts"})], "I can't."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "read hosts"))

    failed = [event for event in events if isinstance(event, ToolFailedEvent)]
    assert len(failed) == 1
    assert "outside the project folder" in failed[0].data.message
    result = model.seen[1][-1]
    assert isinstance(result, ToolMessage)
    assert result.status == "error"
    assert result.text.startswith("error: /etc/hosts is outside")
    assert result.additional_kwargs == {"golem_error": "tool_error"}
    assert events[-1].type == "run.completed"


_FAILURE_KINDS: list[tuple[str, dict[str, object], str | None]] = [
    ("read_file", {}, "invalid_args"),
    ("no_such_tool", {}, "unknown_tool"),
    ("read_file", {"path": "missing.txt"}, "tool_error"),
    ("read_file", {"path": "notes.txt"}, None),
]


@pytest.mark.parametrize(("name", "args", "kind"), _FAILURE_KINDS)
async def test_a_tool_result_says_why_it_failed(
    database: Database, project: Path, name: str, args: dict[str, object], kind: str | None
) -> None:
    call = (name, args)
    model = ToolCallingChatModel(replies=[[call], "done"])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    await chat.finished(await chat.manager.send(session_id, "go"))

    result = model.seen[1][-1]
    assert isinstance(result, ToolMessage)
    assert result.additional_kwargs == ({} if kind is None else {"golem_error": kind})
    assert result.status == ("success" if kind is None else "error")


async def test_a_session_without_a_folder_says_so(database: Database) -> None:
    model = ToolCallingChatModel(replies=[[("list_dir", {})], "No folder."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None)
    events = await chat.finished(await chat.manager.send(session_id, "ls"))
    failed = [event for event in events if isinstance(event, ToolFailedEvent)]
    assert "no project folder" in failed[0].data.message


async def test_a_model_that_never_stops_calling_tools_ends_at_the_limit_with_a_stop_line(
    database: Database, project: Path
) -> None:
    calls: list[str | list[tuple[str, dict[str, Any]]]] = [
        [("list_dir", {})] for _ in range(MAX_MODEL_CALLS + 5)
    ]
    chat = _chat(database, ToolCallingChatModel(replies=calls))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "loop"))
    assert not any(isinstance(e, RunFailedEvent) for e in events)
    completed = [e for e in events if isinstance(e, MessageCompletedEvent)]
    assert completed[-1].data.text == STOP_LINE.format(limit=MAX_MODEL_CALLS)


class _SlowArgs(BaseModel):
    pass


def _gated_registry() -> tuple[ToolRegistry, asyncio.Event, asyncio.Event]:
    started = asyncio.Event()
    release = asyncio.Event()

    async def run(args: _SlowArgs, ctx: ToolContext) -> ToolResult:
        del args, ctx
        started.set()
        await release.wait()
        return ToolResult(output="slow done", summary="done")

    slow = Tool(name="slow", description="waits", args=_SlowArgs, run=run, read_only=True)
    return ToolRegistry([*READ_ONLY_TOOLS, slow]), started, release


async def test_cancel_during_a_tool_leaves_a_history_the_next_turn_accepts(
    database: Database, project: Path
) -> None:
    registry, started, _ = _gated_registry()
    model = ToolCallingChatModel(replies=[[("slow", {})], "fresh answer"])
    chat = _chat(database, model, registry)
    session_id = await chat.manager.create(None, cwd=str(project))
    run_id = await chat.manager.send(session_id, "be slow")
    async with asyncio.timeout(2):
        await started.wait()

    assert await chat.manager.cancel(run_id) is True
    events = await chat.events.for_run(run_id)
    assert [event.type for event in events[-2:]] == ["tool.failed", "run.cancelled"]
    failed = events[-2]
    assert isinstance(failed, ToolFailedEvent)
    assert failed.data.message == CANCELLED_TOOL

    next_events = await chat.finished(await chat.manager.send(session_id, "again"))
    assert next_events[-1].type == "run.completed"
    history = model.seen[-1]
    cancelled = [message for message in history if isinstance(message, ToolMessage)]
    assert [message.text for message in cancelled] == [CANCELLED_RESULT]
    assert cancelled[0].additional_kwargs == {"golem_error": "cancelled"}


async def test_recovery_fails_open_tool_calls(database: Database, project: Path) -> None:
    registry, started, _ = _gated_registry()
    model = ToolCallingChatModel(replies=[[("slow", {})], "after restart"])
    chat = _chat(database, model, registry)
    session_id = await chat.manager.create(None, cwd=str(project))
    run_id = await chat.manager.send(session_id, "be slow")
    async with asyncio.timeout(2):
        await started.wait()
    turn = open_turn(await chat.events.for_run(run_id))
    assert turn.open_calls == ["call_1"]
    assert turn.assistant_message_id is None

    closed = await recover_runs(chat.runs, chat.events, chat.log, chat.runtime)
    assert closed == [run_id]
    events = await chat.events.for_run(run_id)
    assert [event.type for event in events[-2:]] == ["tool.failed", "run.failed"]
    failed = events[-2]
    assert isinstance(failed, ToolFailedEvent)
    assert failed.data.message == STOPPED_MESSAGE


async def test_a_model_that_refuses_tools_is_asked_without_them(database: Database) -> None:
    class Refuses:
        async def ainvoke(self, messages: object) -> object:
            del messages
            raise RuntimeError("gemma3 does not support tools (status code: 400)")

    class NoTools(ToolCallingChatModel):
        def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
            del tools, kwargs
            return Refuses()

    model = NoTools(replies=["plain answer", "second"])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None)
    events = await chat.finished(await chat.manager.send(session_id, "hi"))
    final = events[-3]
    assert isinstance(final, MessageCompletedEvent)
    assert final.data.text == "plain answer"
    assert events[-1].type == "run.completed"


def _tool_history() -> list[BaseMessage]:
    return [
        HumanMessage(content="what is in notes?", id="m_u"),
        AIMessage(
            content="",
            id="m_a",
            tool_calls=[{"name": "read_file", "args": {"path": "notes.txt"}, "id": "call_1"}],
        ),
        ToolMessage(content="     1|42", tool_call_id="call_1", name="read_file", id="t_call_1"),
        AIMessage(content="It says 42.", id="m_b"),
        HumanMessage(content="thanks", id="m_u2"),
    ]


def test_a_tool_history_converts_for_every_provider() -> None:
    history = _tool_history()
    schemas = default_registry().schemas()

    anthropic = ChatAnthropic(model_name="claude-test", api_key="k", timeout=None, stop=None)  # pyright: ignore[reportArgumentType]
    body = cast(dict[str, Any], anthropic._get_request_payload(history, tools=schemas))  # pyright: ignore[reportPrivateUsage, reportUnknownMemberType]
    blocks = [block for message in body["messages"] for block in _blocks(message)]
    assert {"tool_use", "tool_result"} <= {block.get("type") for block in blocks}

    openai = ChatOpenAI(model="gpt-test", api_key="k")  # pyright: ignore[reportArgumentType]
    sent = cast(dict[str, Any], openai._get_request_payload(history))  # pyright: ignore[reportPrivateUsage, reportUnknownMemberType]
    roles = [message["role"] for message in sent["messages"]]
    assert roles == ["user", "assistant", "tool", "assistant", "user"]
    assert sent["messages"][2]["tool_call_id"] == "call_1"

    ollama = ChatOllama(model="qwen3:8b")
    converted = ollama._convert_messages_to_ollama_messages(history)  # pyright: ignore[reportPrivateUsage]
    assert [message["role"] for message in converted] == [
        "user",
        "assistant",
        "tool",
        "assistant",
        "user",
    ]


def _blocks(message: dict[str, Any]) -> list[dict[str, Any]]:
    content = message.get("content")
    if not isinstance(content, list):
        return []
    return [
        cast(dict[str, Any], block)
        for block in cast(list[object], content)
        if isinstance(block, dict)
    ]


async def test_the_folder_is_stored_and_a_fork_keeps_it(database: Database, project: Path) -> None:
    model = ToolCallingChatModel(replies=["hello"])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hi"))
    reply = events[-3]
    assert isinstance(reply, MessageCompletedEvent)

    record = await chat.records.get(session_id)
    assert record is not None and record.cwd == str(project)
    fork_id = await chat.manager.fork(session_id, reply.data.message_id)
    created = (await chat.events.after(fork_id))[0]
    assert isinstance(created, SessionCreatedEvent)
    assert created.data.cwd == str(project)


async def test_a_session_without_a_folder_takes_the_senders(
    database: Database, project: Path, tmp_path: Path
) -> None:
    model = ToolCallingChatModel(replies=[[("list_dir", {"path": ""})], "one file", "again"])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None)
    events = await chat.finished(
        await chat.manager.send(session_id, "list files", cwd=str(project))
    )
    assert [event.type for event in events if event.type.startswith("tool.")] == [
        "tool.requested",
        "tool.started",
        "tool.completed",
    ]
    updated = [e for e in await chat.events.after(session_id) if e.type == "session.updated"]
    # The other update is the provisional title.
    assert [e.data.cwd for e in updated if e.data.cwd is not None] == [str(project)]  # type: ignore[union-attr]
    record = await chat.records.get(session_id)
    assert record is not None and record.cwd == str(project)

    await chat.finished(await chat.manager.send(session_id, "again", cwd=str(tmp_path)))
    record = await chat.records.get(session_id)
    assert record is not None and record.cwd == str(project)


async def test_a_denied_call_never_runs_and_the_model_hears_why(
    database: Database, project: Path, tmp_path: Path
) -> None:
    (project / ".golem").mkdir()
    (project / ".golem" / "policy.toml").write_text(
        '[[rule]]\ntool = "read_file"\npath = "notes.txt"\naction = "deny"\n', encoding="utf-8"
    )
    model = ToolCallingChatModel(replies=[[("read_file", {"path": "notes.txt"})], "Denied."])
    runtime = open_chat(
        ModelRouter(model=model), InMemorySaver(), policy=Policy(None, home=tmp_path)
    )
    chat = _Chat(database, runtime)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "read notes"))
    tool_events = [event for event in events if event.type.startswith("tool.")]
    assert [event.type for event in tool_events] == ["tool.requested", "tool.failed"]
    failed = tool_events[1]
    assert isinstance(failed, ToolFailedEvent)
    assert failed.data.message == "read_file is denied by ~/project/.golem/policy.toml rule 1"
    assert failed.data.duration_ms is None
    result = model.seen[1][-1]
    assert isinstance(result, ToolMessage)
    assert result.text == f"error: {failed.data.message}"
    assert result.additional_kwargs == {"golem_error": "denied"}


async def test_tool_output_streams_and_leaves_the_log_when_the_call_ends(
    database: Database, project: Path
) -> None:
    seen: list[ChatEvent] = []

    async def run(args: _SlowArgs, ctx: ToolContext) -> ToolResult:
        del args
        assert ctx.output is not None
        ctx.output("step 1\n")
        ctx.output("step 2\n")
        return ToolResult(output="step 1\nstep 2\n", summary="2 steps")

    noisy = Tool(name="noisy", description="prints", args=_SlowArgs, run=run, read_only=True)
    model = ToolCallingChatModel(replies=[[("noisy", {})], "done"])
    chat = _chat(database, model, ToolRegistry([*READ_ONLY_TOOLS, noisy]))
    session_id = await chat.manager.create(None, cwd=str(project))

    class _Target:
        def deliver(self, event: ChatEvent) -> None:
            seen.append(event)

    await chat.manager.attach(session_id, 0, _Target())  # type: ignore[arg-type]
    events = await chat.finished(await chat.manager.send(session_id, "go"))

    live = [event.data.text for event in seen if event.type == "tool.output"]  # type: ignore[union-attr]
    assert live == ["step 1\n", "step 2\n"]
    assert "tool.output" not in [event.type for event in events]
    assert events[-1].type == "run.completed"


class _WriteArgs(BaseModel):
    path: str
    content: str


class _Collect:
    def __init__(self) -> None:
        self.seen: list[ChatEvent] = []

    def deliver(self, event: ChatEvent) -> None:
        self.seen.append(event)


async def test_a_file_call_that_streams_reports_its_progress_and_leaves_the_log(
    database: Database, project: Path
) -> None:
    async def run(args: _WriteArgs, ctx: ToolContext) -> ToolResult:
        del ctx
        return ToolResult(output="ok", summary=f"{len(args.content)} chars")

    writer = Tool(name="write_file", description="writes", args=_WriteArgs, run=run, read_only=True)
    content = "one\ntwo\nthree\n" * 20
    model = StreamingToolChatModel(
        replies=[[("write_file", {"path": "out/notes.txt", "content": content})], "done"]
    )
    chat = _chat(database, model, ToolRegistry([*READ_ONLY_TOOLS, writer]))
    session_id = await chat.manager.create(None, cwd=str(project))
    target = _Collect()
    await chat.manager.attach(session_id, 0, target)  # type: ignore[arg-type]
    events = await chat.finished(await chat.manager.send(session_id, "write it"))

    writing = [event for event in target.seen if isinstance(event, ToolWritingEvent)]
    assert writing
    assert (writing[0].data.name, writing[0].data.index) == ("write_file", 0)
    started = [event for event in target.seen if isinstance(event, MessageStartedEvent)]
    assert writing[0].data.message_id == started[0].data.message_id
    assert "tool.writing" not in [event.type for event in events]
    assert events[-1].type == "run.completed"


async def test_a_call_that_is_not_a_file_write_reports_no_progress(
    database: Database, project: Path
) -> None:
    model = StreamingToolChatModel(replies=[[("read_file", {"path": "notes.txt"})], "ok"])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    target = _Collect()
    await chat.manager.attach(session_id, 0, target)  # type: ignore[arg-type]
    await chat.finished(await chat.manager.send(session_id, "read it"))
    types = [event.type for event in target.seen]
    assert "tool.requested" in types
    assert "tool.writing" not in types


async def test_a_call_that_ran_but_failed_is_marked_and_the_model_still_gets_the_output(
    database: Database, project: Path
) -> None:
    async def run(args: _SlowArgs, ctx: ToolContext) -> ToolResult:
        del args, ctx
        return ToolResult(output="boom\n[exit code 1]", summary="exit 1", failed=True)

    failing = Tool(name="failing", description="fails", args=_SlowArgs, run=run, read_only=True)
    model = ToolCallingChatModel(replies=[[("failing", {})], "it failed"])
    chat = _chat(database, model, ToolRegistry([*READ_ONLY_TOOLS, failing]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "go"))

    completed = [event for event in events if isinstance(event, ToolCompletedEvent)]
    assert [(event.data.summary, event.data.failed) for event in completed] == [("exit 1", True)]
    assert "tool.failed" not in [event.type for event in events]
    result = model.seen[1][-1]
    assert isinstance(result, ToolMessage) and result.text == "boom\n[exit code 1]"


async def test_a_tool_records_how_long_it_ran(database: Database, project: Path) -> None:
    async def nap(args: _SlowArgs, ctx: ToolContext) -> ToolResult:
        del args, ctx
        await asyncio.sleep(0.05)
        return ToolResult(output="rested", summary="rested")

    async def refuse(args: _SlowArgs, ctx: ToolContext) -> ToolResult:
        del args, ctx
        await asyncio.sleep(0.05)
        raise ToolError("no")

    tools = [
        Tool(name="nap", description="sleeps", args=_SlowArgs, run=nap, read_only=True),
        Tool(name="refuse", description="raises", args=_SlowArgs, run=refuse, read_only=True),
    ]
    model = ToolCallingChatModel(replies=[[("nap", {}), ("refuse", {})], "done"])
    chat = _chat(database, model, ToolRegistry([*READ_ONLY_TOOLS, *tools]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "go"))

    (completed,) = [e for e in events if isinstance(e, ToolCompletedEvent)]
    (failed,) = [e for e in events if isinstance(e, ToolFailedEvent)]
    # Windows timers tick every 16 ms: a 50 ms sleep can measure 47.
    assert completed.data.duration_ms is not None and completed.data.duration_ms >= 40
    assert failed.data.duration_ms is not None and failed.data.duration_ms >= 40


async def test_each_model_call_records_its_usage_and_stop_reason(
    database: Database, project: Path
) -> None:
    usage = {
        "input_tokens": 120,
        "output_tokens": 30,
        "total_tokens": 150,
        "input_token_details": {"cache_read": 100, "cache_creation": 20},
    }
    model = ToolCallingChatModel(
        replies=[[("read_file", {"path": "notes.txt"})], "It says 42."],
        usage=usage,
        response_metadata={"stop_reason": "end_turn"},
    )
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    kinds = [event.type for event in events]
    assert kinds[2:7] == [
        "message.started",
        "model.call.started",
        "message.completed",
        "model.call.completed",
        "tool.requested",
    ]
    started = [e for e in events if isinstance(e, ModelCallStartedEvent)]
    done = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert [e.data.index for e in started] == [1, 2]
    assert [e.data.message_id for e in done] == [e.data.message_id for e in started]
    assert started[0].data.profile == ModelRouter(model=model).profile_name
    assert (started[0].data.provider, started[0].data.model) == (None, None)
    first = done[0].data
    assert first.usage is not None
    assert (first.usage.input, first.usage.output) == (120, 30)
    assert (first.usage.cache_read, first.usage.cache_write) == (100, 20)
    assert first.stop_reason == "end_turn"
    assert not first.failed
    assert first.latency_ms >= 0


async def test_a_reply_cut_by_the_length_limit_records_it(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=["partial"], response_metadata={"done_reason": "length"})
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "write a lot"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.stop_reason == "length"


_OLLAMA_TIMES = {
    "total_duration": 9_000_000_000,
    "load_duration": 8_200_400_000,
    "prompt_eval_count": 35_000,
    "prompt_eval_duration": 192_000_000_000,
    "eval_count": 210,
    "eval_duration": 1_800_600_000,
}


async def test_an_ollama_reply_records_its_server_timings(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=["hi"], response_metadata=_OLLAMA_TIMES)
    chat = _chat(database, model)
    noted: list[tuple[str, dict[str, int]]] = []

    def note(profile: str, timings: Mapping[str, int]) -> None:
        noted.append((profile, dict(timings)))

    chat.runtime.note_speed = note
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hello"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert (done.data.load_ms, done.data.prompt_ms, done.data.reply_ms) == (8200, 192000, 1801)
    ((_, timings),) = noted
    assert (timings["prompt_tokens"], timings["reply_tokens"]) == (35_000, 210)


async def test_a_hosted_style_reply_has_no_server_timings(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=["hi"], response_metadata={"stop_reason": "end_turn"})
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hello"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert (done.data.load_ms, done.data.prompt_ms, done.data.reply_ms) == (None, None, None)


async def test_a_model_without_usage_records_none_not_zeros(
    database: Database, project: Path
) -> None:
    chat = _chat(database, ToolCallingChatModel(replies=["hi"]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hello"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.usage is None
    assert done.data.stop_reason is None


async def test_a_model_call_that_raises_is_recorded_as_failed(
    database: Database, project: Path
) -> None:
    chat = _chat(database, ToolCallingChatModel(replies=[]))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hello"))

    kinds = [event.type for event in events]
    assert kinds[-2:] == ["model.call.completed", "run.failed"]
    done = events[-2]
    assert isinstance(done, ModelCallCompletedEvent)
    assert done.data.failed
    assert done.data.usage is None
    assert isinstance(events[-1], RunFailedEvent)


async def test_a_finished_call_records_its_cost_and_the_price_it_used(
    database: Database, project: Path
) -> None:
    usage = {
        "input_tokens": 1_000_000,
        "output_tokens": 100_000,
        "total_tokens": 1_100_000,
        "input_token_details": {"cache_read": 400_000},
    }
    model = ToolCallingChatModel(replies=["done"], usage=usage)
    price = ModelPrice(input=3.0, output=15.0, cached_input=0.3)
    chat = _priced_chat(database, model, price)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hi"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.cost_usd == pytest.approx(1.8 + 0.12 + 1.5)
    assert done.data.price is not None
    assert (done.data.price.input, done.data.price.output) == (3.0, 15.0)
    assert done.data.price.cached_input == 0.3


async def test_a_free_price_costs_zero_and_no_price_costs_nothing_known(
    database: Database, project: Path
) -> None:
    usage = {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
    free = _priced_chat(
        database, ToolCallingChatModel(replies=["a"], usage=usage), ModelPrice(input=0, output=0)
    )
    session_id = await free.manager.create(None, cwd=str(project))
    events = await free.finished(await free.manager.send(session_id, "hi"))
    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.cost_usd == 0.0
    assert done.data.price is not None

    unknown = _priced_chat(database, ToolCallingChatModel(replies=["a"], usage=usage), None)
    session_id = await unknown.manager.create(None, cwd=str(project))
    events = await unknown.finished(await unknown.manager.send(session_id, "hi"))
    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert (done.data.cost_usd, done.data.price) == (None, None)


async def test_a_failed_call_has_no_cost(database: Database, project: Path) -> None:
    usage = {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
    model = ToolCallingChatModel(replies=[], usage=usage)
    chat = _priced_chat(database, model, ModelPrice(input=3.0, output=15.0))
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hi"))

    (done,) = [e for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert done.data.failed
    assert (done.data.cost_usd, done.data.price) == (None, None)


async def test_each_call_names_the_model_it_used_not_the_runs_first() -> None:
    router = ModelRouter(GolemSettings(model_provider="openai_compat", model_name="a"))
    seen: list[ModelIdentity | None] = []

    async def emit(kind: EventType, data: BaseModel) -> None:
        if isinstance(data, ModelCallStartedData):
            seen.append(ModelIdentity(data.profile, data.provider, data.model))

    progress = _Progress(model=router.identity("anthropic/first"), identify=router.identity)
    for number, profile in enumerate(["anthropic/first", "openai/second"]):
        await _apply(ModelRequested(f"m{number}", profile=profile), progress, emit)
    assert seen == [
        ModelIdentity("anthropic/first", "anthropic", "first"),
        ModelIdentity("openai/second", "openai", "second"),
    ]
    # A call that names no profile keeps the run's model.
    await _apply(ModelRequested("m9"), progress, emit)
    assert seen[-1] == ModelIdentity("anthropic/first", "anthropic", "first")


async def test_a_run_stops_before_a_paid_call_when_the_cap_is_spent(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=[[("read_file", {"path": "notes.txt"})], "It says 42."])
    answers = [True, False]
    asked: list[str | None] = []

    async def paid_ok(session_id: str | None) -> bool:
        asked.append(session_id)
        return answers.pop(0)

    chat = _Chat(
        database,
        open_chat(
            ModelRouter(model=model),
            InMemorySaver(),
            tier_of=lambda _profile: "frontier",
            paid_ok=paid_ok,
        ),
    )
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    failed = events[-1]
    assert isinstance(failed, RunFailedEvent)
    assert failed.data.code == "budget_spent"
    assert failed.data.hint is not None and "Settings" in failed.data.hint
    assert asked == [session_id, session_id]
    assert len(model.seen) == 1
    stored = _messages(await chat.runtime.values(session_id))
    calls = {c["id"] for m in stored if isinstance(m, AIMessage) for c in m.tool_calls}
    answered = {m.tool_call_id for m in stored if isinstance(m, ToolMessage)}
    assert calls and calls == answered


async def test_a_local_model_is_never_asked_about_the_cap(
    database: Database, project: Path
) -> None:
    model = ToolCallingChatModel(replies=["hello"])

    async def paid_ok(session_id: str | None) -> bool:
        raise AssertionError("a local model needs no yes")

    chat = _Chat(
        database,
        open_chat(
            ModelRouter(model=model),
            InMemorySaver(),
            tier_of=lambda _profile: "local",
            paid_ok=paid_ok,
        ),
    )
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "hi"))
    assert events[-1].type == "run.completed"


async def test_a_call_written_after_a_sentence_runs_and_the_sentence_stays(
    database: Database, project: Path
) -> None:
    leaked = 'I will use the "read_file" function.\n\n'
    leaked += '{"name": "read_file", "parameters": {"path": "notes.txt"}}'
    model = ToolCallingChatModel(replies=[leaked, "It says 42."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    assert len([e for e in events if isinstance(e, ToolCompletedEvent)]) == 1
    stored = _messages(await chat.runtime.values(session_id))
    assistant = [m for m in stored if isinstance(m, AIMessage)]
    assert assistant[0].text == 'I will use the "read_file" function.'
    marks = [e.data.text_tool_calls for e in events if isinstance(e, ModelCallCompletedEvent)]
    assert marks == ["recovered", None]


async def test_a_real_call_whose_arguments_are_a_whole_call_is_unwrapped(
    database: Database, project: Path
) -> None:
    wrapped = {"type": "function", "function": "read_file", "parameters": {"path": "notes.txt"}}
    model = ToolCallingChatModel(replies=[[("read_file", wrapped)], "It says 42."])
    chat = _chat(database, model)
    session_id = await chat.manager.create(None, cwd=str(project))
    events = await chat.finished(await chat.manager.send(session_id, "what is in notes?"))

    assert len([e for e in events if isinstance(e, ToolCompletedEvent)]) == 1
    assert events[-1].type == "run.completed"
