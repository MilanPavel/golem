"""Ask golem shows what it is doing: stages, the text as it comes, and Stop (3.15.5, #2182)."""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic import BaseModel
from timeouts import scaled

from golem.server.dispatcher import ASK_CANCELLED, RequestContext, RpcCallError
from golem.server.workflows import workflow_propose, workflow_propose_cancel
from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns
from golem.workflows.check import check
from golem.workflows.llm import LlmAnswer
from golem.workflows.propose import AskProgress, propose, readable
from golem.workflows.service import WorkflowService
from golem_protocol.commands import WorkflowProposeCancelParams, WorkflowProposeParams

HEAD = "from golem.workflow import workflow, Run\n\n\n"
OLD = HEAD + '@workflow()\nasync def flow(run: Run):\n    await run.notify("hi")\n'
NEW = OLD + '    await run.notify("again")\n'
ANSWER = json.dumps({"kind": "answer", "answer": "Step 1 says hi."})
CHANGE = json.dumps({"kind": "change", "code": NEW, "note": "I added a line."})


class Streaming:
    """A model that writes its answer in pieces, as WorkflowLlm does with a streaming model."""

    streams = True

    def __init__(self, text: str, pieces: int = 4) -> None:
        self.text = text
        self.pieces = pieces

    async def __call__(
        self,
        prompt: str,
        schema: dict[str, Any] | None,
        wish: str | None,
        folder: str | None,
        progress: Callable[[str], None] | None = None,
    ) -> LlmAnswer:
        step = max(1, len(self.text) // self.pieces)
        for end in range(step, len(self.text), step):
            if progress is not None:
                progress(self.text[:end])
            await asyncio.sleep(0)
        return LlmAnswer(self.text, "fake/model", None)


class Plain:
    """A model that answers in one piece and cannot stream."""

    def __init__(self, text: str) -> None:
        self.text = text

    async def __call__(
        self, prompt: str, schema: dict[str, Any] | None, wish: str | None, folder: str | None
    ) -> LlmAnswer:
        return LlmAnswer(self.text, "fake/model", None)


class Hanging:
    """A model call that never ends, and notes when it was cancelled."""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.cancelled = False

    async def __call__(
        self, prompt: str, schema: dict[str, Any] | None, wish: str | None, folder: str | None
    ) -> LlmAnswer:
        self.started.set()
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        raise AssertionError("not reached")


def _check(text: str) -> list[Any]:
    return check(text, "/p")


Sent = list[tuple[str, str, bool]]


def _say() -> tuple[AskProgress, Sent]:
    sent: Sent = []
    return AskProgress(lambda stage, text, done: sent.append((stage, text, done))), sent


def test_the_reply_of_a_half_written_answer_is_read_from_the_json() -> None:
    assert readable('{"kind": "answer", "ans') == ""
    assert readable('{"kind": "answer", "answer": "Step 1 sa') == "Step 1 sa"
    assert readable('{"kind":"answer","answer":"a \\"b\\"\\nc \\u00e9 \\u00') == 'a "b"\nc é '
    assert readable('{"kind": "answer", "answer": "done"}') == "done"
    assert readable('{"kind": "change", "code": "x = 1') == ""
    assert readable('{"kind": "change", "code": "x", "note": "Added') == "Added"


async def test_a_streaming_model_gives_the_stages_and_the_text_as_it_comes() -> None:
    say, sent = _say()
    made = await propose(
        llm=Streaming(ANSWER), folder=None, code=OLD, ask="what?", check=_check, say=say
    )
    say.finish()
    assert made.kind == "answer"
    stages = [stage for stage, _, _ in sent]
    assert stages[0] == "reading" and "thinking" in stages and "writing" in stages
    assert stages.index("reading") < stages.index("thinking") < stages.index("writing")
    assert sent[-1] == ("writing", "Step 1 says hi.", True)
    assert [d for _, _, d in sent].count(True) == 1
    # The text grows; it is the text so far, never a piece.
    texts = [t for s, t, _ in sent if s == "writing" and t]
    assert texts == sorted(texts, key=len)


async def test_a_change_is_checked_after_it_is_written() -> None:
    say, sent = _say()
    made = await propose(
        llm=Streaming(CHANGE), folder=None, code=OLD, ask="x", check=_check, say=say
    )
    say.finish()
    assert made.kind == "change"
    stages = [stage for stage, _, _ in sent]
    assert stages.index("writing") < stages.index("checking")
    assert sent[-1][0] == "checking" and sent[-1][2] is True


async def test_a_model_that_cannot_stream_still_gives_the_stages_with_no_text() -> None:
    say, sent = _say()
    await propose(llm=Plain(CHANGE), folder=None, code=OLD, ask="x", check=_check, say=say)
    say.finish()
    assert [s for s, _, _ in sent] == ["reading", "thinking", "writing", "checking", "checking"]
    assert all(text == "" for _, text, _ in sent)


async def test_the_text_goes_out_at_most_four_times_a_second() -> None:
    say, sent = _say()
    say.at("thinking")
    for end in range(1, 60):
        say.text('{"answer": "' + "x" * end)
    first = len(sent)
    assert first <= 3  # thinking, writing, the first text
    await asyncio.sleep(0.4)
    assert len(sent) == first + 1 and sent[-1][1] == "x" * 59
    say.finish()
    assert sent[-1] == ("writing", "x" * 59, True)


@pytest.fixture
async def store(tmp_path: Path) -> AsyncIterator[WorkflowRuns]:
    async with Database.open(tmp_path / "golem.db") as db:
        yield WorkflowRuns(db)


def _service(store: WorkflowRuns, tmp_path: Path, llm: Any) -> tuple[WorkflowService, list[Any]]:
    seen: list[Any] = []

    def broadcast(message: BaseModel) -> None:
        seen.append(message)

    service = WorkflowService(
        runs=store,
        user_dir=tmp_path / "user",
        user_file=tmp_path / "config.toml",
        trusted=lambda _p: True,
        broadcast=broadcast,
        llm=llm,
    )
    entry = SimpleNamespace(id="w1", name="flow", project=None, state="ready")

    async def refresh(_folders: list[Any]) -> list[Any]:
        return [entry]

    service.refresh = refresh  # type: ignore[method-assign]
    return service, seen


def _ctx(service: WorkflowService) -> RequestContext:
    return cast(RequestContext, SimpleNamespace(state=SimpleNamespace(workflows=service)))


async def test_an_ask_with_an_id_sends_progress_notifications(
    store: WorkflowRuns, tmp_path: Path
) -> None:
    service, seen = _service(store, tmp_path, Streaming(ANSWER))
    got = await workflow_propose(
        _ctx(service), WorkflowProposeParams(id="w1", code=OLD, ask="what?", ask_id="a1")
    )
    assert got.kind == "answer" and got.answer == "Step 1 says hi."
    assert {m.method for m in seen} == {"workflow.propose.progress"}
    params = [m.params for m in seen]
    assert {p.ask_id for p in params} == {"a1"}
    assert {"reading", "thinking", "writing"} <= {p.stage for p in params}
    assert params[-1].done is True and [p.done for p in params].count(True) == 1
    assert service._asks == {}


async def test_an_old_client_with_no_ask_id_gets_the_reply_and_no_notification(
    store: WorkflowRuns, tmp_path: Path
) -> None:
    service, seen = _service(store, tmp_path, Streaming(ANSWER))
    got = await workflow_propose(
        _ctx(service), WorkflowProposeParams(id="w1", code=OLD, ask="what?")
    )
    assert got.answer == "Step 1 says hi." and seen == []


async def test_stop_cancels_the_model_call_and_the_request_fails_as_cancelled(
    store: WorkflowRuns, tmp_path: Path
) -> None:
    llm = Hanging()
    service, seen = _service(store, tmp_path, llm)
    ctx = _ctx(service)
    asking = asyncio.ensure_future(
        workflow_propose(ctx, WorkflowProposeParams(id="w1", code=OLD, ask="x", ask_id="a2"))
    )
    await asyncio.wait_for(llm.started.wait(), scaled(2))
    stopped = await workflow_propose_cancel(ctx, WorkflowProposeCancelParams(ask_id="a2"))
    assert stopped.cancelled is True
    with pytest.raises(RpcCallError) as caught:
        await asking
    assert caught.value.code == ASK_CANCELLED and str(caught.value) == "cancelled"
    assert llm.cancelled is True
    assert seen[-1].params.done is True and service._asks == {}
    again = await workflow_propose_cancel(ctx, WorkflowProposeCancelParams(ask_id="a2"))
    assert again.cancelled is False


async def test_a_request_that_is_dropped_stops_the_model_call_too(
    store: WorkflowRuns, tmp_path: Path
) -> None:
    llm = Hanging()
    service, _ = _service(store, tmp_path, llm)
    entry = SimpleNamespace(id="w1", name="flow", project=None, state="ready")
    asking = asyncio.ensure_future(
        service.propose_with_progress(
            "a3", lambda say: service.propose_code(cast(Any, entry), OLD, "x", None, say)
        )
    )
    await asyncio.wait_for(llm.started.wait(), scaled(2))
    asking.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asking
    await asyncio.sleep(0)
    assert llm.cancelled is True and service._asks == {}
