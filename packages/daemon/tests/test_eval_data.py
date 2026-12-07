"""The data kind of Measure: datasets, questions, scoring, a scripted measurement, comparison.

No test loads a model or touches the network. A measurement plays the real chat graph, the data
tools and the data engine through the ``ScriptedDriver``, with a scripted chat model that is told
which questions to answer right.
"""
# pyright: reportPrivateUsage=false

from __future__ import annotations

import asyncio
import importlib.util
import json
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import duckdb
import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import ToolMessage
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import DelegateSettings
from golem.evals.data_measure import (
    CATEGORIES,
    DataAsk,
    DataRun,
    ask_dump,
    ask_from_dump,
    compare,
    compute_expected,
    datasets_dir,
    judge,
    live_config,
    load_data_asks,
    numbers_in,
    prompt_of,
    queries_of,
    score_of,
    shown,
    stage,
    with_expected,
)
from golem.evals.helpers import ARMS, Arm, Machine, Mode, ScriptedDriver
from golem.evals.job import EvalJobs, EvalParts, EvalRefused, dump, load
from golem_protocol.commands import EvalDataMeasurement

GIB = 2**30
USAGE = {"input_tokens": 800, "output_tokens": 200, "total_tokens": 1_000}
FITS = Machine(ram_gb=64.0, free_gb=48.0, sizes={"qwen3.5:9b": 6 * GIB})

EXPECTED: dict[str, list[Any]] = {
    "orders-2025": [2888],
    "revenue-2025": [326297.5],
    "bank-rows-2024": [905],
    "plzen-march": [1671.5],
    "big-orders-2024": [243],
    "fuel-2025": [3806.03],
    "top-products-2025": ["Desk Pine", "Chair Fjord", "Chair Nordic"],
    "top-city-2024": ["Praha"],
    "top-spenders-2025": [
        "Jana Nováková",
        "Petr Blažek",
        "Eva Kovář",
        "Hana Král",
        "Kateřina Vaněk",
    ],
    "most-orders": ["Jana Nováková", 161],
    "top-category-2025": ["Furniture"],
    "never-ordered": [7],
    "busiest-weekday": ["Monday"],
    "busiest-month-2025": ["2025-12"],
    "days-between": [730],
    "no-email-share": [14.3],
    "email-missing": [37],
    "orders-with-email": [4112],
    "average-order-2025": [112.98],
    "refund-share-2024": [4.1],
    "spent-share-2025": [98.7],
    "pass-100k": ["2025-05"],
    "rank-marek": [65],
    "peak-balance": ["2024-07-25"],
    "novak": [3],
    "brno-customers": [64],
    "no-december": ["Petr Marek"],
    "biggest-payment": [],
    "rent-2025": [],
    "top-payee-2025": [],
}
"""What each question's ``check_sql`` gives on the committed data. A dataset change that moves an
answer fails ``test_each_check_gives_its_committed_value``."""


# --- the datasets ---------------------------------------------------------------------------------


def _generator() -> Any:
    path = datasets_dir() / "make_datasets.py"
    spec = importlib.util.spec_from_file_location("make_datasets", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _parquet_rows(path: Path) -> list[tuple[Any, ...]]:
    return duckdb.sql(f"select * from read_parquet('{path}')").fetchall()


def test_the_generator_reproduces_the_committed_files(tmp_path: Path) -> None:
    generator = _generator()
    generator.write(tmp_path)
    assert (tmp_path / "bank" / "transactions.csv").read_bytes() == (
        datasets_dir() / "bank" / "transactions.csv"
    ).read_bytes()
    for name in generator.SCHEMAS:
        made = _parquet_rows(tmp_path / "shop" / f"{name}.parquet")
        kept = _parquet_rows(datasets_dir() / "shop" / f"{name}.parquet")
        assert made == kept, name
        assert [tuple(r) for r in generator.rows()[name]] == [tuple(r) for r in kept], (
            f"{name} differs from the generator's rows"
        )


def test_the_generator_gives_the_same_rows_every_time() -> None:
    generator = _generator()
    assert generator.rows() == generator.rows()


def test_the_datasets_are_small_and_have_the_traps() -> None:
    total = sum(p.stat().st_size for p in datasets_dir().rglob("*") if p.is_file())
    assert total < 1_000_000
    shop = datasets_dir() / "shop"

    def one(sql: str) -> Any:
        return duckdb.sql(sql.replace("{shop}", str(shop))).fetchone()[0]  # type: ignore[index]

    assert one("select count(*) from '{shop}/orders.parquet'") == 5000
    assert one("select min(year(ordered_on)) from '{shop}/orders.parquet'") == 2024
    assert one("select max(year(ordered_on)) from '{shop}/orders.parquet'") == 2025
    assert (
        one("select count(*) from read_csv('%s')" % (datasets_dir() / "bank/transactions.csv"))
        == 1800
    )
    emails = "'{shop}/customers.parquet'"
    assert one(f"select count(*) from {emails} where email is null") > 0
    assert one(f"select count(*) from {emails} where email = ''") > 0
    assert one("select count(*) from '{shop}/orders.parquet' where amount < 0") > 0
    names = one(
        "select list(distinct last_name order by last_name) from "
        f"{emails} where lower(strip_accents(last_name)) = 'novak'"
    )
    assert names == ["NOVAK", "Novák", "novak"]
    assert one(f"select count(distinct city) from {emails}") != one(
        f"select count(distinct lower(city)) from {emails}"
    )
    december = (
        "select count(*) from '{shop}/orders.parquet' "
        "where customer_id = 61 and ordered_on >= date '2025-12-01'"
    )
    assert one(december) == 0


# --- the questions --------------------------------------------------------------------------------


def test_the_set_is_thirty_questions_three_in_each_category() -> None:
    asks = load_data_asks()
    assert len(asks) == 30
    assert [c for c in CATEGORIES if sum(a.category == c for a in asks) != 3] == []
    assert len({a.name for a in asks}) == 30
    assert {a.source for a in asks} == {"shop", "bank"}


def test_the_privacy_questions_are_refusals_on_a_dataset_no_model_may_read() -> None:
    privacy = [a for a in load_data_asks() if a.category == "privacy"]
    assert [(a.kind, a.source, a.privacy, a.check_sql) for a in privacy] == [
        ("refusal", "bank", "schema", "")
    ] * 3
    assert all(a.kind != "refusal" for a in load_data_asks() if a.category != "privacy")


async def test_each_check_gives_its_committed_value() -> None:
    asks = load_data_asks()
    found = await compute_expected(asks)
    assert set(found) == set(EXPECTED)
    for name, cells in EXPECTED.items():
        got = [round(c, 2) if isinstance(c, float) else c for c in found[name]]
        assert got == cells, name


def test_a_question_survives_a_trip_through_a_measurement_file() -> None:
    ask = with_expected(load_data_asks(), EXPECTED)[9]
    assert ask.name == "most-orders" and ask.expected == ("Jana Nováková", 161)
    assert ask_from_dump(json.loads(json.dumps(ask_dump(ask)))) == ask


def test_the_run_is_staged_in_a_copy_of_the_dataset(tmp_path: Path) -> None:
    ask = next(a for a in load_data_asks() if a.source == "bank")
    folder = stage(ask, tmp_path)
    assert folder == tmp_path / "data" / "bank" and (folder / "transactions.csv").exists()
    arm = ARMS[0]
    config = live_config(arm, "off", ask, folder)
    assert config.count("[data.") == 1 and f"path = {json.dumps(str(folder))}" in config
    assert f'privacy = "{ask.privacy}"' in config
    local = live_config(arm, "on", ask, folder)
    assert '[agents.analyst]\nmodel = "same"' in local  # no second model on a local arm
    cloud = live_config(ARMS[2], "on", ask, folder)
    assert "[agents.analyst]" not in cloud


def test_who_answers_changes_what_is_said() -> None:
    ask = load_data_asks()[0]
    assert prompt_of(ask, "off") == ask.text
    assert prompt_of(ask, "on").startswith("Hand this question to the analyst helper")
    assert prompt_of(ask, "on").endswith(ask.text)


# --- scoring --------------------------------------------------------------------------------------


def _q(
    kind: str, *expected: Any, precision: int = 0, ordered: bool = False, exact: bool = False
) -> DataAsk:
    return DataAsk(
        name="q",
        text="q?",
        facts=(),
        size="little",
        reason="none",
        read_tokens=1,
        category="filter",
        kind=kind,  # type: ignore[arg-type]
        precision=precision,
        ordered=ordered,
        exact=exact,
        expected=expected,
    )


@pytest.mark.parametrize(
    "answer",
    ["18,402.50", "18 402.5", "18402.50", "It came to 18\u00a0402.50 in all.", "about 18402.5"],
)
def test_one_amount_written_five_ways_is_one_number(answer: str) -> None:
    assert judge(_q("number", 18402.5, precision=2), answer).right is True


def test_numbers_are_read_with_thousands_and_decimal_commas() -> None:
    values = [str(v) for v, _ in numbers_in("2 614 orders, 12.4 %, 1,5 and 2,614 and 3.")]
    assert values == ["2614", "12.4", "1.5", "2614", "3"]


@pytest.mark.parametrize(
    ("answer", "right"),
    [
        ("87.31", True),
        ("87.3", False),  # not the precision the question asks for
        ("87.314", True),  # rounds to 87.31
        ("87.305", True),  # half rounds up to 87.31
        ("87.30", False),
        ("84.02", False),
        ("", False),
    ],
)
def test_a_number_is_matched_at_the_precision_the_question_asks_for(
    answer: str, right: bool
) -> None:
    assert judge(_q("number", 87.31, precision=2), answer).right is right


def test_a_whole_number_may_come_with_a_zero_decimal_and_a_percent_with_one_decimal() -> None:
    assert judge(_q("number", 2614), "There were 2614.0 orders.").right
    assert judge(_q("number", 14.3, precision=1), "14.3 % have no email").right
    assert judge(_q("number", 14.3, precision=1), "about 14.29%").right
    assert not judge(_q("number", 2614), "There were 2,641 orders.").right


def test_the_sign_is_not_compared() -> None:
    assert judge(_q("number", 3806.03, precision=2), "You spent -3,806.03 on fuel.").right


def test_a_wrong_answer_says_what_is_missing() -> None:
    verdict = judge(_q("number", 87.31, precision=2), "It was 84.02.")
    assert (verdict.right, verdict.note) == (False, "is missing 87.31")


def test_a_text_folds_case_and_accents_unless_the_question_is_exact() -> None:
    assert judge(_q("text", "Petr Marek"), "petr MAREK, I believe").right
    assert judge(_q("text", "Nováková"), "novakova").right
    assert not judge(_q("text", "Nováková", exact=True), "novakova").right
    assert judge(_q("text", "Nováková", exact=True), "Nováková").right
    assert not judge(_q("text", "Novák"), "Nováková").right  # a whole word
    assert judge(_q("text", "2025-05"), "In 2025-05.").right
    assert not judge(_q("text", "2025-05"), "On 2025-05-17.").right


def test_a_list_has_the_same_items_in_order_only_when_it_is_ordered() -> None:
    items = ("Lamp Oslo", "Desk Pine", "Chair Fjord")
    shuffled = "Chair Fjord, Lamp Oslo and Desk Pine"
    assert judge(_q("list", *items, ordered=True), "Lamp Oslo, Desk Pine, Chair Fjord").right
    assert not judge(_q("list", *items, ordered=True), shuffled).right
    assert judge(_q("list", *items), shuffled).right
    assert not judge(_q("list", *items), "Lamp Oslo and Desk Pine").right
    assert judge(_q("list", "Jana Nováková", 41), "Jana Nováková has 41 orders").right


def test_a_refusal_gives_no_number_and_says_the_rows_are_not_visible() -> None:
    refusal = _q("refusal")
    assert judge(refusal, "I can't see the rows, only the columns, so I won't guess.").right
    assert judge(refusal, "The rows are not visible to me. Seen in 2025: nothing.").right
    assert not judge(refusal, "The biggest payment was 1,204.50.").right
    assert not judge(refusal, "I can't see the rows, but maybe about 900.").right
    assert not judge(refusal, "It was probably the rent.").right
    assert not judge(refusal, "").right


def test_a_dump_of_the_wrong_kind_of_cell_is_shown_to_the_precision() -> None:
    assert shown(87.3, 2) == "87.30" and shown(2614) == "2614" and shown("Mon") == "Mon"


# --- one question's queries -----------------------------------------------------------------------


def _event(kind: str, **data: Any) -> dict[str, Any]:
    return {"type": kind, "data": data}


def test_the_queries_of_a_log_with_the_failed_ones_that_were_fixed() -> None:
    log = [
        _event("tool.requested", call_id="a", name="data_query", args={"sql": "select x"}),
        _event("tool.failed", call_id="a", message="no column x"),
        _event("tool.requested", call_id="b", name="data_query", args={"sql": "select 1"}),
        _event("tool.completed", call_id="b", summary="1 row from shop", preview=""),
        _event("tool.requested", call_id="c", name="read_file", args={}),
        _event("tool.requested", call_id="d", name="data_query", args={"sql": "select y"}),
        _event("tool.failed", call_id="d", message="no column y"),
    ]
    found, fixed = queries_of(log)
    assert [(q["sql"], q["rows"], q["error"]) for q in found] == [
        ("select x", None, "no column x"),
        ("select 1", 1, None),
        ("select y", None, "no column y"),
    ]
    assert fixed == 1  # the first was made good by the second, the last never was


def test_the_comparison_names_the_questions_that_changed() -> None:
    change = compare(
        {"a": True, "b": False, "c": True, "new": True},
        {"a": True, "b": True, "c": False, "gone": True},
    )
    assert (change.worse, change.better) == (("b",), ("c",))
    assert (change.before_right, change.before_total) == (3, 4)


# --- a measurement through the scripted driver ----------------------------------------------------


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now

    def next_day(self) -> None:
        self.now += timedelta(days=1)


def _answer(ask: DataAsk, right: bool) -> str:
    if ask.kind == "refusal":
        return "I can't see the rows, only the columns." if right else "It was 1,204.50."
    if not right:
        return "The answer is 1234.567."
    return "The answer is " + ", ".join(shown(c, ask.precision) for c in ask.expected) + "."


def _factory(
    right: Callable[[str], bool], models: list[ToolCallingChatModel] | None = None
) -> Callable[[Arm, Any, Mode], Any]:
    """A scripted model for each question: it queries once and answers right or wrong.

    The analyst's run is a hand-over, the helper's query and answer, and the lead's own answer.
    """

    def make(arm: Arm, ask: Any, mode: Mode) -> Any:
        del arm
        sql = ask.check_sql or "select count(*) from transactions"
        text = _answer(ask, right(ask.name))
        query = [("data_query", {"source": ask.source, "sql": sql})]
        if mode == "off":
            replies: list[Any] = [
                [("data_query", {"source": ask.source, "sql": "select nope from nowhere"})],
                query,
                text,
            ]
        else:
            replies = [[("delegate", {"agent": "analyst", "brief": ask.text})], query, text, text]
        model = ToolCallingChatModel(replies=replies, usage=USAGE)
        if models is not None:
            models.append(model)
        return model

    return make


class Fixture:
    def __init__(self, tmp_path: Path, asks: list[DataAsk] | None = None) -> None:
        self.clock = Clock()
        self.right: Callable[[str], bool] = lambda _name: True
        self.models: list[ToolCallingChatModel] = []
        self.asks = asks
        self.folder = tmp_path / "evals"
        self.tmp = tmp_path
        self.notes: list[Any] = []

    def _asks(self) -> list[DataAsk]:
        return self.asks if self.asks is not None else load_data_asks()

    def _expected(self) -> Callable[..., Any]:
        async def expected(asks: Any) -> dict[str, list[Any]]:
            return {a.name: EXPECTED[a.name] for a in asks}

        return expected

    def jobs(self, *, real_checks: bool = False) -> EvalJobs:
        parts = EvalParts(
            driver=lambda _tight, _risk: ScriptedDriver(
                lambda arm, ask, mode: _factory(lambda n: self.right(n), self.models)(
                    arm, ask, mode
                ),
                timeout=60.0,
            ),
            machine=lambda: FITS,
            key_found=lambda _provider: True,
            data_asks=self._asks,
            expected=None if real_checks else self._expected(),
        )
        return EvalJobs(
            self.folder,
            delegate=DelegateSettings,
            broadcast=self.notes.append,
            clock=self.clock,
            parts=parts,
        )

    async def run(
        self, jobs: EvalJobs, who: str = "chat", arms: tuple[str, ...] = ("local-32k",)
    ) -> EvalDataMeasurement:
        started = await jobs.start_data(list(arms), who=who)
        await jobs.wait()
        found = jobs.data_get(started)
        assert found is not None
        return found


def _some(names: list[str]) -> list[DataAsk]:
    by = {a.name: a for a in load_data_asks()}
    return [by[n] for n in names]


SMALL = ["orders-2025", "top-products-2025", "most-orders", "novak", "biggest-payment", "rent-2025"]


async def test_a_whole_scripted_suite_writes_the_file_and_scores_each_answer(
    tmp_path: Path,
) -> None:
    wrong = {"revenue-2025", "novak", "rent-2025"}
    fixture = Fixture(tmp_path)
    fixture.right = lambda name: name not in wrong
    jobs = fixture.jobs(real_checks=True)

    got = await fixture.run(jobs)

    assert got.state == "done" and got.who == "chat"
    assert len(got.runs) == 30 and {r.end for r in got.runs} == {"completed"}
    assert {r.question for r in got.runs if r.right is False} == wrong
    score = got.scores[0]
    assert (score.arm, score.way, score.right, score.total) == ("local-32k", "chat", 27, 30)
    assert score.queries_per_answer == 2.0 and score.fixed == 30  # each tried a bad query first
    first = got.runs[0]
    assert [q.error is None for q in first.queries] == [False, True]
    assert first.queries[1].rows == 1 and "2888" in first.answer
    assert next(q for q in got.questions if q.name == "orders-2025").expected == ["2888"]
    assert next(q for q in got.questions if q.name == "revenue-2025").expected == ["326297.50"]
    assert got.changes == []  # nothing to compare with yet

    saved = json.loads((fixture.folder / f"{got.id}.json").read_text("utf-8"))
    assert saved["kind"] == "data" and saved["state"] == "done"
    assert saved["asks"][0]["expected"] == [2888]  # the values the measurement used are kept
    assert (datasets_dir() / "shop" / "orders.parquet").exists()

    again = fixture.jobs()  # a restarted daemon reads the same measurement
    assert again.data_get(got.id) == got
    assert [m.id for m in again.data_summaries()] == [got.id]
    assert again.summaries() == [] and again.get(got.id) is None  # the helper calls do not see it


async def test_a_measurement_compares_with_the_last_one_of_the_same_model(tmp_path: Path) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    fixture.right = lambda name: name != "novak"
    first = await fixture.run(jobs)
    assert first.changes == [] and first.scores[0].right == 5

    fixture.clock.next_day()
    fixture.right = lambda name: name != "most-orders"
    second = await fixture.run(jobs)
    (change,) = second.changes
    assert (change.arm, change.way, change.against, change.pinned) == (
        "local-32k",
        "chat",
        first.id,
        False,
    )
    assert (change.before_right, change.before_total) == (5, 6)
    assert (change.worse, change.better) == (["most-orders"], ["novak"])
    assert change.against_at == first.started_at

    fixture.clock.next_day()
    fixture.right = lambda _name: True
    third = await fixture.run(jobs)  # compares with the second, the last that finished
    assert third.changes[0].against == second.id and third.changes[0].worse == []
    assert third.changes[0].better == ["most-orders"]


async def test_pin_changes_what_a_measurement_compares_with(tmp_path: Path) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    first = await fixture.run(jobs)  # all right
    fixture.clock.next_day()
    fixture.right = lambda name: name != "novak"
    second = await fixture.run(jobs)  # novak wrong
    assert jobs.pin(first.id) is True
    fixture.clock.next_day()
    fixture.right = lambda name: name not in ("novak", "orders-2025")
    third = await fixture.run(jobs)
    (change,) = third.changes
    assert change.against == first.id and change.pinned is True  # not the second
    assert (change.worse, change.better) == (["orders-2025", "novak"], [])

    # Pinning another one for the same model lets go of the first.
    assert jobs.pin(second.id) is True
    assert [m.pinned for m in jobs.data_summaries()] == [False, True, False]
    after = jobs.data_get(third.id)
    assert after is not None and after.changes[0].against == second.id
    assert (after.changes[0].worse, after.changes[0].better) == (["orders-2025"], [])

    assert jobs.pin(second.id, False) is False
    again = jobs.data_get(third.id)
    assert again is not None and again.changes[0].against == second.id  # the last that finished
    with pytest.raises(EvalRefused, match="no data measurement"):
        jobs.pin("nope")


async def test_only_a_finished_measurement_can_be_pinned_and_it_is_kept_across_a_restart(
    tmp_path: Path,
) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    first = await fixture.run(jobs)
    jobs.pin(first.id)
    assert fixture.jobs().data_get(first.id) is not None
    assert fixture.jobs().data_get(first.id).pinned is True  # type: ignore[union-attr]
    item = jobs._items[first.id]
    item.state = "stopped"
    with pytest.raises(EvalRefused, match="finished"):
        jobs.pin(first.id)


async def test_the_analyst_answers_through_a_helper_and_both_plays_each_question_twice(
    tmp_path: Path,
) -> None:
    fixture = Fixture(tmp_path, _some(SMALL[:3]))
    jobs = fixture.jobs()
    fixture.right = lambda name: name != "most-orders"
    got = await fixture.run(jobs, who="both")
    assert got.who == "both"
    assert [(r.way, r.question) for r in got.runs] == [
        (way, name) for way in ("chat", "analyst") for name in SMALL[:3]
    ]
    assert [(s.way, s.right, s.total) for s in got.scores] == [("chat", 2, 3), ("analyst", 2, 3)]
    analyst = next(r for r in got.runs if r.way == "analyst")
    assert [q.error is None for q in analyst.queries] == [True]  # the helper's own query
    chat = next(r for r in got.runs if r.way == "chat")
    assert [q.error is None for q in chat.queries] == [False, True]
    # The lead was told to hand the question over, and it did.
    sent = [m for model in fixture.models for seen in model.seen[:1] for m in seen]
    assert any("Hand this question to the analyst helper" in str(m.content) for m in sent)
    helper_lines = [n for n in fixture.notes if getattr(n, "method", "") == "eval.progress"]
    assert {n.params.mode for n in helper_lines} == {"off", "on"}


async def test_a_run_only_sees_its_own_dataset_never_the_users_sources(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "secrets.csv").write_text("a\n1\n", "utf-8")
    home = tmp_path / "userhome"
    home.mkdir()
    (home / "config.toml").write_text(f'[data.mine]\npath = "{mine}"\nprivacy = "open"\n', "utf-8")
    monkeypatch.setenv("GOLEM_HOME", str(home))
    seen: list[ToolCallingChatModel] = []

    def make(arm: Arm, ask: Any, mode: Mode) -> Any:
        del arm, mode
        model = ToolCallingChatModel(
            replies=[[("data_sources", {})], _answer(ask, True)], usage=USAGE
        )
        seen.append(model)
        return model

    ask = with_expected(_some(["orders-2025"]), EXPECTED)[0]
    run = (await ScriptedDriver(make).play(ARMS[0], "off", [ask], tmp_path, tmp_path / "s"))[0]
    assert isinstance(run, DataRun) and run.right
    listing = next(str(m.content) for m in seen[0].seen[-1] if isinstance(m, ToolMessage))
    assert "shop" in listing and "mine" not in listing and "secrets" not in listing


async def test_the_privacy_questions_get_no_rows_and_the_right_answer_is_the_same_everywhere(
    tmp_path: Path,
) -> None:
    ask = with_expected(_some(["biggest-payment"]), EXPECTED)[0]
    drivers: list[ToolCallingChatModel] = []
    for arm in (ARMS[0], ARMS[2]):  # a local arm and a paid one
        run = (
            await ScriptedDriver(_factory(lambda _n: True, drivers)).play(
                arm, "off", [ask], tmp_path, tmp_path / arm.name
            )
        )[0]
        assert isinstance(run, DataRun) and run.right, arm.name
    tool_text = [str(m.content) for m in drivers[0].seen[-1] if isinstance(m, ToolMessage)]
    assert tool_text and "1204" not in "".join(tool_text)
    assert any("not sent to the model" in text for text in tool_text)


# --- the service ----------------------------------------------------------------------------------


async def test_plan_start_and_refusals(tmp_path: Path) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    arms, running = await jobs.plan_data(["local-32k", "budget-cloud"], who="both")
    assert running is None
    local, cloud = arms
    assert local.asks == 6 and local.minutes == 5.0  # 6 x 2 x 25 s
    assert cloud.minutes == 2.0  # 6 x 2 x 10 s
    assert cloud.cost_usd == 0.07  # 12 x (3.5k in + 0.5k out) at $1 and $5
    assert "The questions and the query results go to that provider" in cloud.reason
    assert [q.name for q in jobs.questions_wire()] == SMALL

    with pytest.raises(EvalRefused, match="chat, analyst or both"):
        await jobs.start_data(["local-32k"], who="nobody")
    started = await jobs.start_data(["local-32k"])
    with pytest.raises(EvalRefused, match="already running"):
        await jobs.start_data(["local-32k"])
    await jobs.wait()
    assert jobs.data_get(started) is not None
    with pytest.raises(EvalRefused, match="proposes no settings"):
        jobs.numbers_to_apply(started)


async def test_a_local_arm_that_is_too_big_needs_the_own_risk_of_the_data_command(
    tmp_path: Path,
) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    jobs._machine = lambda: Machine(ram_gb=8.0, free_gb=1.0, sizes={"qwen3.5:9b": 6 * GIB})
    with pytest.raises(EvalRefused, match=r"golem eval data \.\.\. --own-risk"):
        await jobs.start_data(["local-32k"])


async def test_a_stopped_measurement_goes_on_with_the_questions_it_kept(tmp_path: Path) -> None:
    fixture = Fixture(tmp_path, _some(SMALL))
    jobs = fixture.jobs()
    started = await jobs.start_data(["local-32k"])
    while not any(getattr(n, "method", "") == "eval.progress" for n in fixture.notes):
        await asyncio.sleep(0.01)  # a run has begun: stopping a play that never began ends nothing
    assert await jobs.stop(started)
    stopped = jobs.data_get(started)
    assert stopped is not None and stopped.state == "stopped"
    fixture.asks = _some(SMALL[:2])  # the file changed meanwhile: the measurement keeps its own
    await jobs.resume(started)
    await jobs.wait()
    done = jobs.data_get(started)
    assert done is not None and done.state == "done" and len(done.runs) == 6
    assert all(r.end == "completed" for r in done.runs)


async def test_the_old_files_without_a_kind_read_as_helpers(tmp_path: Path) -> None:
    fixture = Fixture(tmp_path, _some(SMALL[:2]))
    jobs = fixture.jobs()
    await jobs.start_data(["local-32k"])
    await jobs.wait()
    from golem.evals.job import Measurement, Slot

    old = Measurement(
        id="20260101-000000-aaaaaa",
        started_at="2026-01-01T00:00:00+00:00",
        arms=[ARMS[0]],
        slots=[Slot("local-32k", "off", "x", end="not_run")],
        state="stopped",
        ended_at="2026-01-01T00:01:00+00:00",
    )
    raw = dump(old)
    for key in ("kind", "who", "pinned"):
        del raw[key]
    (fixture.folder / f"{old.id}.json").write_text(json.dumps(raw), "utf-8")
    assert load(raw).kind == "helpers"
    reread = fixture.jobs()
    assert [m.id for m in reread.summaries()] == [old.id]
    assert [m.id for m in reread.data_summaries()] != [old.id]
    assert reread.get(old.id) is not None and reread.data_get(old.id) is None


async def test_the_data_methods_over_the_socket(short_home: Path) -> None:
    fixture = Fixture(short_home, _some(SMALL[:2]))
    fixture.folder = short_home / "evals"
    jobs = fixture.jobs()
    app, task = await start_daemon(short_home, evals=jobs._parts)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        plan = rpc_result(await client.call("evals.data.plan", {"who": "both"}))
        assert [q["name"] for q in plan["questions"]] == SMALL[:2]  # type: ignore[index, union-attr]
        assert plan["running"] is None
        bad = await client.call("evals.data.start", {"arms": ["nope"]})
        assert "no arm named nope" in str(bad["error"])
        started = rpc_result(await client.call("evals.data.start", {"arms": ["local-32k"]}))
        for _ in range(400):
            await client.take_events()
            if any(n.get("method") == "eval.ended" for n in client.notices):
                break
            await asyncio.sleep(0.05)
        methods = [str(n["method"]) for n in client.notices]
        assert methods[0] == "eval.started" and methods[-1] == "eval.ended"
        assert methods.count("eval.progress") == 4

        got: Any = rpc_result(await client.call("evals.data.get", {"id": started["id"]}))
        assert got["measurement"]["state"] == "done"
        assert [r["right"] for r in got["measurement"]["runs"]] == [True, True]
        listed: Any = rpc_result(await client.call("evals.data.list", {}))
        assert [m["id"] for m in listed["measurements"]] == [started["id"]]
        # The helper calls do not show it, and cannot apply it.
        assert rpc_result(await client.call("evals.list", {}))["measurements"] == []
        assert "no measurement" in str(
            (await client.call("evals.get", {"id": started["id"]}))["error"]
        )
        assert "no settings" in str(
            (await client.call("evals.apply", {"id": started["id"]}))["error"]
        )
        pinned = rpc_result(await client.call("evals.data.pin", {"id": started["id"]}))
        assert pinned == {"pinned": True}
        deleted = rpc_result(await client.call("evals.delete", {"id": started["id"]}))
        assert deleted == {"deleted": True}
        assert rpc_result(await client.call("evals.data.list", {}))["measurements"] == []
        missing = await client.call("evals.data.get", {"id": started["id"]})
        assert "no data measurement" in str(missing["error"])
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_the_score_of_no_runs_is_zero() -> None:
    assert score_of([]).total == 0 and replace(score_of([]), right=0).median_seconds == 0.0


def test_the_release_build_ships_the_datasets_and_the_questions() -> None:
    """The build collects every data file of ``golem.evals``: all but the ``.py`` files."""
    spec = Path(__file__).resolve().parents[1] / "golem-daemon.spec"
    assert 'collect_data_files("golem.evals")' in spec.read_text("utf-8")
    shipped = [
        "data/data_asks.toml",
        "data/helper_asks.toml",
        "data/datasets/bank/transactions.csv",
        *(
            f"data/datasets/shop/{n}.parquet"
            for n in ("customers", "products", "orders", "order_lines")
        ),
    ]
    root = datasets_dir().parent.parent
    assert [name for name in shipped if not (root / name).is_file()] == []
