"""``workflow.stats``: what past runs say about a workflow (step 3.15.10)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns
from golem.workflows.stats import STATS_RUNS, stats_of


@pytest.fixture
async def runs(tmp_path: Path) -> AsyncIterator[WorkflowRuns]:
    async with Database.open(tmp_path / "golem.db") as db:
        yield WorkflowRuns(db)


def _at(second: float) -> str:
    whole = int(second)
    return (
        f"2026-12-01T10:{whole // 60:02d}:{whole % 60:02d}.{int((second - whole) * 1000):03d}+00:00"
    )


async def _run(
    runs: WorkflowRuns,
    n: int,
    seconds: float,
    status: str = "done",
    steps: list[tuple[str, str | None, float, float | None]] | None = None,
    workflow_id: str = "w1",
    only_step: bool = False,
) -> str:
    """A run of ``seconds`` that started at second ``n``; steps are (key, item, took, cost)."""
    run_id = await runs.create_run(workflow_id, "Nightly", "/p/n.py", _at(n), only_step=only_step)
    await runs.set_run_status(run_id, "running", _at(n))
    clock = float(n)
    for key, item, took, cost in steps or []:
        name = key.split(":")[0]
        await runs.begin_step(run_id, key, "step", name, None, _at(clock), item=item)
        await runs.finish_step(run_id, key, "1", _at(clock + took), cost_usd=cost)
        clock += took
    await runs.set_run_status(run_id, status, _at(n + seconds))
    return run_id


async def test_a_workflow_with_no_runs_gives_empty_lists_and_no_usual(
    runs: WorkflowRuns,
) -> None:
    got = stats_of(await runs.recent_with_steps("nope", STATS_RUNS))
    assert (got.runs, got.usual, got.steps) == ([], None, [])


async def test_the_median_of_an_odd_number_of_done_runs(runs: WorkflowRuns) -> None:
    for n, seconds in enumerate([10, 2, 6], start=1):
        await _run(runs, n, seconds, steps=[("fetch", None, seconds / 2, 0.01 * seconds)])
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert got.usual is not None
    assert (got.usual.duration_ms, got.usual.of) == (6000, 3)
    assert round(got.usual.cost_usd, 6) == 0.06
    assert [(s.key, s.usual_ms) for s in got.steps] == [("fetch", 3000)]


async def test_the_median_of_an_even_number_of_done_runs(runs: WorkflowRuns) -> None:
    for n, seconds in enumerate([2, 4, 8, 20], start=1):
        await _run(runs, n, seconds)
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert got.usual is not None
    assert (got.usual.duration_ms, got.usual.of) == (6000, 4)


async def test_failed_and_stopped_runs_are_listed_and_not_in_usual(runs: WorkflowRuns) -> None:
    await _run(runs, 1, 4)
    failed = await _run(runs, 2, 100, status="failed")
    await _run(runs, 3, 200, status="cancelled")
    await _run(runs, 4, 8)
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert [r.status for r in got.runs] == ["done", "failed", "cancelled", "done"]
    assert got.runs[1].workflow_run_id == failed
    assert got.runs[1].duration_ms == 100_000
    assert got.usual is not None
    assert (got.usual.duration_ms, got.usual.of) == (6000, 2)


async def test_only_failed_runs_leave_usual_null(runs: WorkflowRuns) -> None:
    await _run(runs, 1, 4, status="failed")
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert len(got.runs) == 1
    assert got.usual is None


async def test_a_looping_step_counts_the_sum_per_run(runs: WorkflowRuns) -> None:
    for n, took in enumerate([1.0, 3.0], start=1):
        await _run(
            runs,
            n * 10,
            20,
            steps=[
                ("count: a", "a", took, None),
                ("count: b", "b", took, None),
                ("save", None, 1.0, 0.5),
            ],
        )
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert [(s.key, s.title, s.usual_ms) for s in got.steps] == [
        ("count", "count", 4000),
        ("save", "save", 1000),
    ]


async def test_the_last_twelve_runs_oldest_first_and_only_this_workflow(
    runs: WorkflowRuns,
) -> None:
    ids = [await _run(runs, n, 1) for n in range(15)]
    await _run(runs, 20, 1, workflow_id="other")
    got = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert [r.workflow_run_id for r in got.runs] == ids[3:]
    assert len(got.runs) == 12


async def test_a_try_of_one_step_is_not_counted_anywhere(runs: WorkflowRuns) -> None:
    for n, seconds in enumerate([2, 4, 8], start=1):
        await _run(runs, n, seconds, steps=[("fetch", None, 1.0, 0.1)])
    before = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    await _run(
        runs,
        10,
        500,
        steps=[("fetch", None, 400.0, 9.0), ("extra", None, 1.0, None)],
        only_step=True,
    )
    after = stats_of(await runs.recent_with_steps("w1", STATS_RUNS))
    assert after == before
    assert len(after.runs) == 3
