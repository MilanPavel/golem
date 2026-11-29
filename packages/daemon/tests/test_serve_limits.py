"""Step 21.12: what one app user and one app key may use (``[serve.limits]``).

The counts of runs at once, the money of a user and of a key per UTC day, ``serve.usage``, and a
budget crossed in the middle of a run. The gateway's own limits (requests per minute, open streams)
are tested in TypeScript; ``test_serve_limits_http.py`` runs the whole path.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import asyncio
import textwrap
from collections.abc import Iterator, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ScriptedChatModel, ToolCallingChatModel
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from langchain_core.messages.ai import UsageMetadata
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from test_modes import serve_home
from test_server import RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.config import BudgetSettings, GolemSettings, ModelPrice, ServeLimits
from golem.models.budget import Budget
from golem.models.errors import BudgetExceeded
from golem.models.router import ModelRouter
from golem.serve_limits import LimitRefused
from golem.serve_limits import ServeLimits as Limits
from golem.server.dispatcher import INVALID_PARAMS
from golem.sessions.usage import Usage
from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns
from golem.workflows.engine import WorkflowEngine
from golem.workflows.llm import WorkflowLlm
from golem_protocol.events import TokenUsage

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}
NOON = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


async def _session(db: Database, session_id: str, principal: str, origin: str | None) -> None:
    async with db.transaction() as tx:
        await tx.execute(
            "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
            " principal, origin) VALUES (?, 'm', '2026-12-01', '2026-12-01', ?, ?)",
            (session_id, principal, origin),
        )


async def _spend(
    usage: Usage, session_id: str | None, cost: float, run_id: str | None = None
) -> None:
    await usage.record_role_call(
        session_id=session_id,
        role="titles",
        provider="deepseek",
        model="m",
        tier="budget",
        usage=TokenUsage(input=1, output=1),
        cost_usd=cost,
        run_id=run_id,
    )


def _limits(**kw: Any) -> ServeLimits:
    return ServeLimits(**kw)


# The counts


async def test_runs_at_once_are_counted_per_user_and_in_total(database: Database) -> None:
    limits = Limits(lambda: _limits(runs_at_once=2, runs_at_once_total=3), Usage(database))
    a1, a2 = limits.reserve("u1"), limits.reserve("u1")
    with pytest.raises(LimitRefused) as refused:
        limits.reserve("u1")
    assert (refused.value.code, refused.value.limit) == ("rate_limited", "runs_at_once")
    assert refused.value.retry_after >= 1
    # one user at the limit does not touch another
    b1 = limits.reserve("u2")
    with pytest.raises(LimitRefused) as total:
        limits.reserve("u3")
    assert total.value.limit == "runs_at_once_total"
    assert limits.running() == 3 and limits.running("u1") == 2
    a1.release()
    a1.release()  # giving a slot back twice is harmless
    assert limits.running() == 2
    limits.reserve("u3").release()
    for slot in (a2, b1):
        slot.release()
    assert limits.running() == 0


async def test_a_run_that_goes_on_is_counted_and_never_refused(database: Database) -> None:
    limits = Limits(lambda: _limits(runs_at_once=1, runs_at_once_total=1), Usage(database))
    first = limits.reserve("u1")
    again = limits.enter("u1")  # after a review or a restart
    assert limits.running("u1") == 2
    with pytest.raises(LimitRefused):
        limits.reserve("u1")
    first.release()
    again.release()


# The money


async def test_money_is_counted_per_user_and_per_key_per_utc_day(database: Database) -> None:
    now = [NOON]
    usage = Usage(database, clock=lambda: now[0])
    await _session(database, "s_a", "u1", "app:k1")
    await _session(database, "s_b", "u2", "app:k1")
    await _session(database, "s_c", "u1", "app:k2")
    await _session(database, "s_own", "", None)
    await _spend(usage, "s_a", 1.0)
    await _spend(usage, "s_b", 2.0)
    await _spend(usage, "s_c", 4.0)
    await _spend(usage, "s_own", 8.0)  # yours, not an app user's
    day = "2026-12-01"
    assert await usage.spent_serve(day, principal="u1") == 5.0
    assert await usage.spent_serve(day, principal="u2") == 2.0
    assert await usage.spent_serve(day, key_id="k1") == 3.0
    assert await usage.spent_serve(day, key_id="k2") == 4.0
    # the next UTC day starts empty
    now[0] = datetime(2026, 12, 2, 0, 0, 1, tzinfo=UTC)
    assert await usage.spent_serve("2026-12-02", principal="u1") == 0.0
    # a call just before midnight UTC belongs to the day it was made on
    now[0] = datetime(2026, 12, 1, 23, 59, 59, tzinfo=UTC)
    await _spend(usage, "s_a", 0.5)
    assert await usage.spent_serve("2026-12-01", principal="u1") == 5.5
    assert await usage.spent_serve("2026-12-02", principal="u1") == 0.0


async def test_a_helper_and_a_run_llm_step_count_under_their_user_and_key(
    database: Database,
) -> None:
    usage = Usage(database, clock=lambda: NOON)
    await _session(database, "s_lead", "u1", "app:k1")
    async with database.transaction() as tx:
        await tx.execute(
            "INSERT INTO sessions (session_id, model_profile, created_at, updated_at, principal,"
            " origin, root_session_id) VALUES ('s_help', 'm', '2026-12-01', '2026-12-01', 'u1',"
            " NULL, 's_lead')"
        )
    runs = WorkflowRuns(database)
    run_id = await runs.create_run(
        "wf", "flow", "/x", NOON.isoformat(), principal="u1", app_key_id="k1"
    )
    await _spend(usage, "s_help", 1.0)
    await _spend(usage, None, 2.0, run_id=run_id)  # a run.llm step has no session of its own
    assert await usage.spent_serve("2026-12-01", principal="u1") == 3.0
    assert await usage.spent_serve("2026-12-01", key_id="k1") == 3.0
    assert await usage.spent_serve("2026-12-01", principal="u2") == 0.0
    assert await usage.owner_of("s_help", None) == ("u1", "k1")
    assert await usage.owner_of(None, run_id) == ("u1", "k1")
    assert await usage.owner_of("s_nonesuch", None) is None


async def test_a_start_is_refused_over_a_money_limit_with_the_seconds_to_midnight(
    database: Database,
) -> None:
    clock = [datetime(2026, 12, 1, 23, 0, 0, tzinfo=UTC)]
    usage = Usage(database, clock=lambda: clock[0])
    limits = Limits(
        lambda: _limits(user_usd_per_day=5.0, key_usd_per_day=10.0), usage, clock=lambda: clock[0]
    )
    await _session(database, "s_a", "u1", "app:k1")
    await _session(database, "s_b", "u2", "app:k1")
    await _session(database, "s_c", "u3", "app:k1")
    await limits.check_start("u1", "k1")  # nothing spent yet
    await _spend(usage, "s_a", 5.0)
    with pytest.raises(LimitRefused) as refused:
        await limits.check_start("u1", "k1")
    assert (refused.value.code, refused.value.limit) == ("budget_exceeded", "user_usd_per_day")
    assert refused.value.retry_after == 3601  # an hour to midnight, and the second after it
    await limits.check_start("u2", "k1")  # another user is not touched
    # the key's own limit holds for every user of the key
    await _spend(usage, "s_b", 4.5)
    await limits.check_start("u2", "k1")
    await _spend(usage, "s_c", 0.5)
    with pytest.raises(LimitRefused) as key:
        await limits.check_start("u2", "k1")
    assert key.value.limit == "key_usd_per_day"
    await limits.check_start("u2", "k_other")
    # after midnight UTC everyone starts again
    clock[0] = datetime(2026, 12, 2, 0, 0, 5, tzinfo=UTC)
    await limits.check_start("u1", "k1")


async def test_unset_money_limits_check_nothing(database: Database) -> None:
    usage = Usage(database, clock=lambda: NOON)
    limits = Limits(lambda: _limits(), usage, clock=lambda: NOON)
    await _session(database, "s_a", "u1", "app:k1")
    await _spend(usage, "s_a", 1000.0)
    await limits.check_start("u1", "k1")
    await limits.check_call("s_a")


async def test_usage_of_a_user_and_of_the_key(database: Database) -> None:
    usage = Usage(database, clock=lambda: NOON)
    limits = Limits(
        lambda: _limits(user_usd_per_day=2.0, key_usd_per_day=10.0), usage, clock=lambda: NOON
    )
    await _session(database, "s_a", "u1", "app:k1")
    await _session(database, "s_b", "u2", "app:k1")
    await _spend(usage, "s_a", 1.5)
    await _spend(usage, "s_b", 3.0)
    day, cost, shown, remaining = await limits.usage_of("u1", "k1")
    assert (day, cost, remaining) == ("2026-12-01", 1.5, 0.5)
    assert shown["user_usd_per_day"] == 2.0 and shown["runs_at_once"] == 4
    day, cost, shown, remaining = await limits.usage_of(None, "k1")
    assert (cost, remaining) == (4.5, 5.5)
    assert shown["key_usd_per_day"] == 10.0 and shown["requests_per_minute"] == 600
    # no money limit: no remaining
    open_ = Limits(lambda: _limits(), usage, clock=lambda: NOON)
    assert (await open_.usage_of("u1", "k1"))[3] is None


# A budget crossed in the middle of a run


class _Model(ScriptedChatModel):
    """Every answer reports a million input tokens, which the test prices at 2 dollars."""

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        del stop, run_manager, kwargs
        message = AIMessage(
            content=self._take(messages),
            usage_metadata={
                "input_tokens": 1_000_000,
                "output_tokens": 0,
                "total_tokens": 1_000_000,
            },
        )
        return ChatResult(generations=[ChatGeneration(message=message)])

    def _stream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> Iterator[ChatGenerationChunk]:
        """The answer in two pieces; the last one reports the tokens, as providers do."""
        del stop, run_manager, kwargs
        text = self._take(messages)
        half = len(text) // 2
        yield ChatGenerationChunk(message=AIMessageChunk(content=text[:half]))
        usage = UsageMetadata(input_tokens=1_000_000, output_tokens=0, total_tokens=1_000_000)
        yield ChatGenerationChunk(message=AIMessageChunk(content=text[half:], usage_metadata=usage))


class _Router(ModelRouter):
    def __init__(self) -> None:
        super().__init__(GolemSettings(default_model="anthropic/big"))
        self.model = _Model(replies=["one", "two", "three"])

    @property
    def profile_name(self) -> str:
        return "anthropic/big"

    def chat_model(
        self,
        profile: str,
        overrides: Mapping[str, float | str] | None = None,
        *,
        local_only: bool = False,
    ) -> BaseChatModel:
        del profile, overrides, local_only
        return self.model


THREE_CALLS = """
from golem.workflow import workflow, Run


@workflow()
async def flow(run: Run):
    a = await run.llm("first", key="a")
    b = await run.llm("second", key="b")
    c = await run.llm("third", key="c")
    return [a, b, c]
"""


async def test_a_run_over_its_users_money_fails_at_its_next_model_call(
    database: Database, tmp_path: Path
) -> None:
    usage = Usage(database)
    budget = Budget(usage, lambda: BudgetSettings())
    budget.serve = Limits(lambda: _limits(user_usd_per_day=3.0), usage)
    router = _Router()
    llm = WorkflowLlm(
        router,
        None,
        local_only=lambda folder: False,
        tier_of_profile=lambda profile: "frontier",
        price_of=lambda profile: ModelPrice(input=2.0, output=10.0),
        paid_ok=budget.paid_ok,
        usage=usage,
    )
    store = WorkflowRuns(database)
    engine = WorkflowEngine(store, llm=llm)
    path = tmp_path / "wf.py"
    path.write_text(textwrap.dedent(THREE_CALLS))
    now = datetime.now(UTC).isoformat()
    first = await store.create_run(
        "wf::flow", "flow", str(path), now, principal="u1", app_key_id="k1"
    )
    other = await store.create_run(
        "wf::flow", "flow", str(path), now, principal="u2", app_key_id="k1"
    )
    await engine.execute(first)
    run = await store.get_run(first)
    assert run is not None and run.status == "failed"
    # two calls were made ($4 against $3): the third was refused before it was made
    assert run.error is not None and "BudgetExceeded: " in run.error and "user" in run.error
    assert [s.status for s in await store.list_steps(first)] == ["done", "done", "failed"]
    assert len(router.model.seen) == 2
    # the same limit does not stop another user of the same key
    router.model.replies[:] = ["x", "y", "z"]
    await engine.execute(other)
    again = await store.get_run(other)
    assert again is not None and again.status == "failed"
    assert [s.status for s in await store.list_steps(other)] == ["done", "done", "failed"]
    # it was u2's own money that stopped it, not u1's
    day = usage.today()
    assert await usage.spent_serve(day, principal="u2") == 4.0


async def test_a_money_limit_raises_the_budget_error_with_its_limit(database: Database) -> None:
    usage = Usage(database, clock=lambda: NOON)
    await _session(database, "s_a", "u1", "app:k1")
    await _spend(usage, "s_a", 5.0)
    limits = Limits(lambda: _limits(key_usd_per_day=5.0), usage, clock=lambda: NOON)
    with pytest.raises(BudgetExceeded) as raised:
        await limits.check_call("s_a")
    assert raised.value.limit == "key_usd_per_day"
    assert (
        raised.value.code == "budget_spent"
    )  # what every caller of a spent budget already handles
    await limits.check_call("s_not_an_app_users")  # only an app user's call is checked


# The daemon: runs at once, start and replay, serve.usage


SLOW = """\
import asyncio
import os
from golem.workflow import workflow, Run


async def gate():
    while not os.path.exists({gate!r}):
        await asyncio.sleep(0.02)
    return "open"


@workflow(description="Holds until a file appears.")
async def slow(run: Run):
    await run.step("gate", gate)
    return "done"


@workflow(description="Waits for a review.")
async def review(run: Run):
    answer = await run.review("draft", ask="Send it?", key="review:reply")
    return answer["verdict"]
"""


def _config(home: Path, limits: str) -> None:
    serve_home(home)
    with (home / "config.toml").open("a", encoding="utf-8") as f:
        f.write(f'\n[serve]\nask = "app"\n\n[serve.limits]\n{limits}\n')


async def _app_client(app: Any, owner: RpcClient, name: str) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app.paths.socket_path)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


def _data(reply: dict[str, object]) -> dict[str, Any]:
    error = cast(dict[str, Any], reply["error"])
    return cast(dict[str, Any], error["data"])


async def _run_status(peer: RpcClient, user: str, run_id: str) -> str:
    got = rpc_result(
        await peer.call("workflow.status", {"workflow_run_id": run_id, "principal": user})
    )
    return str(cast(dict[str, object], got["run"])["status"])


async def _until(peer: RpcClient, user: str, run_id: str, status: str) -> None:
    for _ in range(200):
        if await _run_status(peer, user, run_id) == status:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"run never became {status}")


async def _start(peer: RpcClient, user: str, name: str, **more: object) -> dict[str, object]:
    return await peer.call(
        "workflow.start", {"name": name, "principal": user, "inputs": {}, **more}
    )


async def test_runs_at_once_per_user_and_in_total_and_a_waiting_run_does_not_count(
    short_home: Path, tmp_path: Path
) -> None:
    gate = tmp_path / "gate"
    _config(short_home, "runs_at_once = 1\nruns_at_once_total = 2")
    (short_home / "workflows").mkdir(exist_ok=True)
    (short_home / "workflows" / "wf.py").write_text(SLOW.format(gate=str(gate)))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "newmonday")
        # u1 holds a run; a second one of u1 is refused with the limit's name
        first = rpc_result(
            await _start(peer, "u1", "slow", idempotency_key="k", request_digest="d")
        )
        run_id = str(first["workflow_run_id"])
        refused = await _start(peer, "u1", "slow")
        assert error_code(refused) == INVALID_PARAMS
        assert _data(refused)["code"] == "rate_limited"
        assert _data(refused)["limit"] == "runs_at_once"
        assert _data(refused)["retry_after"] >= 1
        # the same request again is a replay of the run, never a refusal
        replay = rpc_result(
            await _start(peer, "u1", "slow", idempotency_key="k", request_digest="d")
        )
        assert replay["replayed"] is True and replay["workflow_run_id"] == run_id
        # one user at the limit does not touch another
        rpc_result(await _start(peer, "u2", "slow"))
        # the whole deployment is at 2: a third user is refused for the total
        third = await _start(peer, "u3", "slow")
        assert _data(third)["limit"] == "runs_at_once_total"
        # usage of a user is the user's own
        gate.write_text("go")
        await _until(peer, "u1", run_id, "done")
        for _ in range(100):  # the slot is given back when the run's task ends
            if app.state.serve_limits is not None and app.state.serve_limits.running() == 0:
                break
            await asyncio.sleep(0.05)
        rpc_result(await _start(peer, "u1", "slow"))
        await peer.close()
    finally:
        gate.write_text("go")
        await owner.close()
        await stop_daemon(app, task)


async def test_a_run_that_waits_for_a_review_holds_no_place(
    short_home: Path, tmp_path: Path
) -> None:
    _config(short_home, "runs_at_once = 1")
    (short_home / "workflows").mkdir(exist_ok=True)
    (short_home / "workflows" / "wf.py").write_text(SLOW.format(gate=str(tmp_path / "never")))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "newmonday")
        waiting = rpc_result(await _start(peer, "u1", "review"))
        await _until(peer, "u1", str(waiting["workflow_run_id"]), "waiting")
        for _ in range(100):
            if app.state.serve_limits is not None and app.state.serve_limits.running("u1") == 0:
                break
            await asyncio.sleep(0.05)
        assert app.state.serve_limits is not None and app.state.serve_limits.running("u1") == 0
        # the user may start another run although the first is still open
        rpc_result(await _start(peer, "u1", "review"))
        # answering the review runs the first again, and then it counts
        run_id = str(waiting["workflow_run_id"])
        answered = await peer.call(
            "workflow.review.answer_all",
            {
                "workflow_run_id": run_id,
                "principal": "u1",
                "answers": [{"key": "review:reply", "verdict": "approve"}],
            },
        )
        assert "error" not in answered
        await _until(peer, "u1", run_id, "done")
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_start_over_the_money_limit_is_refused_before_it_starts(
    short_home: Path, tmp_path: Path
) -> None:
    _config(short_home, "user_usd_per_day = 1.0\nkey_usd_per_day = 5.0")
    (short_home / "workflows").mkdir(exist_ok=True)
    (short_home / "workflows" / "wf.py").write_text(SLOW.format(gate=str(tmp_path / "gate")))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _app_client(app, owner, "newmonday")
        usage = app.state.usage
        assert usage is not None
        async with usage._database.transaction() as tx:
            await tx.execute(
                "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
                " principal, origin) VALUES ('s_spent', 'm', '2026-12-01', '2026-12-01', 'u1',"
                " 'app:other')"
            )
        await usage.record_role_call(
            session_id="s_spent",
            role="titles",
            provider="p",
            model="m",
            tier="budget",
            usage=None,
            cost_usd=1.5,
        )
        refused = await _start(peer, "u1", "slow")
        data = _data(refused)
        assert (data["code"], data["limit"]) == ("budget_exceeded", "user_usd_per_day")
        assert 1 <= data["retry_after"] <= 86_401
        rpc_result(await _start(peer, "u2", "slow"))  # another user is not touched
        # serve.usage: each user sees their own figures, the key sees the sum of its own runs
        mine = rpc_result(await peer.call("serve.usage", {"principal": "u1"}))
        theirs = rpc_result(await peer.call("serve.usage", {"principal": "u2"}))
        assert (mine["user"], mine["cost_usd"], mine["remaining_usd"]) == ("u1", 1.5, 0.0)
        assert (theirs["user"], theirs["cost_usd"], theirs["remaining_usd"]) == ("u2", 0.0, 1.0)
        key = rpc_result(await peer.call("serve.usage", {}))
        assert key["user"] is None and key["cost_usd"] == 0.0 and key["remaining_usd"] == 5.0
        limits = cast(dict[str, float], key["limits"])
        assert limits["key_usd_per_day"] == 5.0 and limits["requests_per_minute"] == 600
        # the owner's own connection is not an app: it has no key to read
        assert error_code(await owner.call("serve.usage", {})) == INVALID_PARAMS
        await peer.close()
    finally:
        (tmp_path / "gate").write_text("go")
        await owner.close()
        await stop_daemon(app, task)


async def test_personal_mode_ignores_the_section_and_keeps_its_own_budget(
    short_home: Path,
) -> None:
    (short_home / "config.toml").write_text(
        "[serve.limits]\nruns_at_once = 1\nuser_usd_per_day = 0.01\n", encoding="utf-8"
    )
    app, task = await start_daemon(short_home)
    try:
        assert app.state.serve_limits is None
        assert app.state.workflows is not None and app.state.workflows.limits is None
    finally:
        await stop_daemon(app, task)


def test_the_defaults_and_the_shape_of_the_section() -> None:
    limits = ServeLimits()
    assert (limits.requests_per_minute, limits.runs_at_once) == (600, 4)
    assert (limits.runs_at_once_total, limits.streams_at_once) == (32, 64)
    assert limits.user_usd_per_day is None and limits.key_usd_per_day is None
    with pytest.raises(ValueError):
        ServeLimits(runs_at_once=0)
    with pytest.raises(ValueError):
        ServeLimits(user_usd_per_day=-1)


async def test_a_chat_turn_takes_a_place_and_is_refused_over_the_limits(short_home: Path) -> None:
    _config(short_home, "runs_at_once = 1\nuser_usd_per_day = 1.0")
    agents = short_home / "agents"
    agents.mkdir(parents=True, exist_ok=True)
    (agents / "coach.md").write_text(
        "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nCoach.\n",
        encoding="utf-8",
    )
    app, task = await start_daemon(
        short_home, router=ModelRouter(model=ToolCallingChatModel(replies=["one", "two"]))
    )
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        peer = await _app_client(app, owner, "newmonday")
        params = {"model": "coach", "messages": [{"role": "user", "text": "hi"}]}
        limits = app.state.serve_limits
        assert limits is not None
        held = limits.reserve("u1")  # a run of u1 is executing
        refused = await peer.call("serve.chat.run", {**params, "principal": "u1"}, timeout=10)
        assert (_data(refused)["code"], _data(refused)["limit"]) == ("rate_limited", "runs_at_once")
        # another user is not touched, and the turn gives its place back when it ends
        ran = rpc_result(
            await peer.call("serve.chat.run", {**params, "principal": "u2"}, timeout=10)
        )
        assert ran["text"] == "one" and limits.running("u2") == 0
        held.release()
        # money: u1 spent its day, so the turn is refused before it starts
        usage = app.state.usage
        assert usage is not None
        async with usage._database.transaction() as tx:
            await tx.execute(
                "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
                " principal, origin) VALUES ('s_spent', 'm', '2026-12-01', '2026-12-01', 'u1',"
                " 'app:x')"
            )
        await usage.record_role_call(
            session_id="s_spent",
            role="titles",
            provider="p",
            model="m",
            tier="budget",
            usage=None,
            cost_usd=2.0,
        )
        over = await peer.call("serve.chat.run", {**params, "principal": "u1"}, timeout=10)
        assert _data(over)["code"] == "budget_exceeded"
        assert limits.running("u1") == 0
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
