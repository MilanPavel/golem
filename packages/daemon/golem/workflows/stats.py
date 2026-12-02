"""What past runs say about a workflow: the usual time and cost, and the usual time of each step.

Pure over the rows ``WorkflowRuns.recent_with_steps`` reads, so no model and no file is touched.
"""

from __future__ import annotations

import statistics
from datetime import datetime

from golem.store.workflow_runs import StatsRun
from golem_protocol.commands import (
    WorkflowStatsResult,
    WorkflowStatsRun,
    WorkflowStatsStep,
    WorkflowStatsUsual,
)

__all__ = ["STATS_RUNS", "stats_of"]

STATS_RUNS = 12
"""How many of the last runs of a workflow ``workflow.stats`` looks at."""


def _span_ms(start: str | None, end: str | None) -> int | None:
    if start is None or end is None:
        return None
    try:
        took = datetime.fromisoformat(end) - datetime.fromisoformat(start)
    except ValueError:
        return None
    return max(0, int(took.total_seconds() * 1000))


def _median(values: list[int]) -> int | None:
    return int(statistics.median(values)) if values else None


def stats_of(runs: list[StatsRun]) -> WorkflowStatsResult:
    """The runs, oldest first, as ``workflow.stats`` answers."""
    listed: list[WorkflowStatsRun] = []
    done_ms: list[int] = []
    done_cost: list[float] = []
    done = 0
    # key -> (title, kind, one total per finished run the step ran in)
    steps: dict[str, tuple[str, str, list[int]]] = {}
    for run in runs:
        duration = _span_ms(run.started_at, run.finished_at)
        cost = sum(s.cost_usd or 0.0 for s in run.steps)
        listed.append(
            WorkflowStatsRun(
                workflow_run_id=run.workflow_run_id,
                session_id=run.session_id,
                status=run.status,  # type: ignore[arg-type]
                started_at=run.started_at,
                duration_ms=duration,
                cost_usd=cost,
            )
        )
        if run.status != "done":
            continue
        done += 1
        done_cost.append(cost)
        if duration is not None:
            done_ms.append(duration)
        totals: dict[str, int] = {}
        for step in run.steps:
            took = _span_ms(step.started_at, step.finished_at)
            if took is None:
                continue
            # The steps of a loop ("name: item") are one entry; their times add up.
            key = (step.title or step.step_key) if step.item is not None else step.step_key
            if key not in steps:
                steps[key] = (step.title or key, step.kind, [])
            totals[key] = totals.get(key, 0) + took
        for key, total in totals.items():
            steps[key][2].append(total)
    usual = (
        WorkflowStatsUsual(
            duration_ms=_median(done_ms),
            cost_usd=float(statistics.median(done_cost)),
            of=done,
        )
        if done
        else None
    )
    return WorkflowStatsResult(
        runs=listed,
        usual=usual,
        steps=[
            WorkflowStatsStep(key=k, title=t, kind=kind, usual_ms=_median(v))  # type: ignore[arg-type]
            for k, (t, kind, v) in steps.items()
        ],
    )
