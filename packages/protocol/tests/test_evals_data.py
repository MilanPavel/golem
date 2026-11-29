"""``evals.data.*``: the data questions kind of the measurement."""

from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from golem_protocol.commands import (
    EvalArmUsed,
    EvalDataChange,
    EvalDataMeasurement,
    EvalDataQuery,
    EvalDataQuestion,
    EvalDataRun,
    EvalDataScore,
    EvalDataSummary,
    EvalsDataGetParams,
    EvalsDataGetResult,
    EvalsDataListResult,
    EvalsDataPinParams,
    EvalsDataPinResult,
    EvalsDataPlanParams,
    EvalsDataPlanResult,
    EvalsDataStartParams,
)
from golem_protocol.methods import METHOD_ACCESS


def _round_trips(model: BaseModel) -> None:
    assert type(model).model_validate_json(model.model_dump_json()) == model


def _question(**more: Any) -> EvalDataQuestion:
    fields: dict[str, Any] = {
        "name": "orders-2025",
        "category": "count and sum",
        "text": "How many orders were placed in 2025?",
        "source": "shop",
        "kind": "number",
        "check_sql": "select count(*) from orders",
        "expected": ["2888"],
    }
    return EvalDataQuestion.model_validate({**fields, **more})


def _measurement(**more: Any) -> EvalDataMeasurement:
    fields: dict[str, Any] = {
        "id": "7f3a",
        "started_at": "2026-11-29T14:20:00Z",
        "ended_at": "2026-11-29T14:31:40Z",
        "state": "done",
        "arms": [EvalArmUsed(name="local-32k", model="ollama/qwen3:14b")],
        "who": "both",
        "questions": [_question()],
        "runs": [
            EvalDataRun(
                arm="local-32k",
                way="chat",
                question="orders-2025",
                end="completed",
                right=True,
                said="2 888",
                answer="2 888 orders.",
                seconds=19.0,
                queries=[
                    EvalDataQuery(sql="select x", error="no column x"),
                    EvalDataQuery(sql="select 1", rows=1),
                ],
                fixed=1,
            ),
            EvalDataRun(arm="local-32k", way="analyst", question="orders-2025", end="pending"),
        ],
        "scores": [
            EvalDataScore(arm="local-32k", way="chat", right=1, total=1, queries_per_answer=2)
        ],
        "changes": [
            EvalDataChange(
                arm="local-32k",
                way="chat",
                against="6c1b",
                against_at="2026-11-27T10:00:00Z",
                before_right=26,
                before_total=30,
                worse=["average-order-2025"],
            )
        ],
    }
    return EvalDataMeasurement.model_validate({**fields, **more})


def test_the_five_methods_are_for_the_browser_and_the_old_ones_are_still_there() -> None:
    for name in ("plan", "start", "list", "get", "pin"):
        assert METHOD_ACCESS[f"evals.data.{name}"] == "browser"
    for name in ("plan", "start", "stop", "resume", "list", "get", "apply", "delete"):
        assert METHOD_ACCESS[f"evals.{name}"] == "browser"


def test_params_and_results_round_trip_with_the_defaults() -> None:
    assert EvalsDataPlanParams().who == "chat"
    start = EvalsDataStartParams(arms=["local-32k"], who="analyst", own_risk=True)
    assert (start.allow_tight, start.who) == (False, "analyst")
    for model in (
        start,
        EvalsDataGetParams(id="7f3a"),
        EvalsDataPinParams(id="7f3a"),
        EvalsDataPinResult(pinned=True),
        EvalsDataPlanResult(arms=[], questions=[_question()]),
        EvalsDataListResult(),
        EvalsDataGetResult(measurement=_measurement()),
    ):
        _round_trips(model)
    assert EvalsDataPinParams(id="a").pinned is True


@pytest.mark.parametrize(
    "bad",
    [
        {"arms": []},
        {"arms": ["a", "a"]},
        {"arms": ["a"], "who": "everyone"},
        {"arms": ["a"], "extra": 1},
    ],
)
def test_start_refuses_a_wrong_shape(bad: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        EvalsDataStartParams.model_validate(bad)


def test_a_measurement_keeps_its_runs_scores_and_changes() -> None:
    got = _measurement()
    _round_trips(got)
    assert got.runs[0].queries[0].rows is None and got.runs[0].queries[1].error is None
    assert (got.changes[0].worse, got.changes[0].better) == (["average-order-2025"], [])
    assert got.runs[1].right is None


def test_a_measurement_refuses_a_state_that_does_not_fit_its_dates() -> None:
    with pytest.raises(ValidationError):
        _measurement(state="running")
    with pytest.raises(ValidationError):
        _measurement(ended_at=None)
    with pytest.raises(ValidationError):
        _measurement(stop_reason="You stopped it.")
    stopped = _measurement(state="stopped", stop_reason="You stopped it.")
    assert stopped.stop_reason == "You stopped it."


def test_a_summary_is_one_line_with_its_scores() -> None:
    line = EvalDataSummary(
        id="7f3a",
        started_at="2026-11-29T14:20:00Z",
        ended_at="2026-11-29T14:31:40Z",
        state="done",
        arms=[EvalArmUsed(name="local-32k", model="ollama/qwen3:14b")],
        who="chat",
        runs_played=30,
        runs_total=30,
        scores=[EvalDataScore(arm="local-32k", way="chat", right=24, total=30)],
        pinned=True,
    )
    _round_trips(line)
    with pytest.raises(ValidationError):
        line.model_copy().__class__.model_validate({**line.model_dump(), "runs_played": 31})


def test_a_question_and_a_run_refuse_what_the_wire_does_not_hold() -> None:
    with pytest.raises(ValidationError):
        _question(kind="essay")
    with pytest.raises(ValidationError):
        _question(privacy="secret")
    with pytest.raises(ValidationError):
        EvalDataRun(arm="a", way="both", question="q", end="completed")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        EvalDataQuery(sql="select 1", rows=-1)
