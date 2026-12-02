import { workflowRunTook } from "@golem/view";
import type { ReactNode } from "react";
import type { WorkflowOutlineStep, WorkflowRunInfo, WorkflowStatsResult, WorkflowStepInfo } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { money } from "../../runs/workflow-run-view.tsx";
import { spanWords } from "../last-run.tsx";
import { costOf, isLive } from "./run-follow.ts";
import { endWord, stripLine, whenRan } from "./run-path.ts";

const LINK = "rounded-sm text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2";

/** How long a run took, in words ("21 min"), from its start to its end. Empty when it has no end. */
export function tookWords(run: Pick<WorkflowRunInfo, "started_at" | "finished_at">): string {
  const start = Date.parse(run.started_at ?? "");
  const end = Date.parse(run.finished_at ?? "");
  return Number.isNaN(start) || Number.isNaN(end) ? "" : spanWords(Math.max(0, end - start));
}

export type PathLineProps = {
  /** The run the page follows (it goes on, or it just ended), or null. */
  followed: { run: WorkflowRunInfo; steps: readonly WorkflowStepInfo[] } | null;
  /** The earlier run drawn on the path when nothing is followed: the last one, or the one a bar picked. Null when none is drawn. */
  past: { run: WorkflowRunInfo; picked: boolean } | null;
  /** The workflow has a run, but the plain flow is shown. */
  plain: boolean;
  /** `workflow.stats` says the workflow has never run. */
  never: boolean;
  outline: readonly WorkflowOutlineStep[];
  stats?: WorkflowStatsResult | null;
  now: number;
  /** The golem's card is beside the flow, and has the way to the run for a run that goes on. */
  withCard: boolean;
  onOpenRun?: (runId: string) => void;
  /** Lets go of a followed run that is over. */
  onClear?: () => void;
  /** Takes the earlier run off the path (true) or puts it back (false). */
  onPlain: (plain: boolean) => void;
};

function OpenLink({ runId, label, onOpenRun }: { runId: string; label: string; onOpenRun?: (runId: string) => void }): ReactNode {
  return onOpenRun === undefined ? null : (
    <button type="button" onClick={() => onOpenRun(runId)} className={LINK}>
      {label}
    </button>
  );
}

/**
 * One line above the flow that says which run is drawn on the path: a run that goes on ("A run is on. 0:14 · about 7 min as a
 * rule"), a run that just ended, the last run or the one a bar picked ("On the path: the last run, today 05:46 · failed after
 * 21 min", with a way to the plain flow), or that nothing has run. This is where the page's old strip went: the state, the time and
 * the cost, the way to the run, and Clear.
 */
export function PathLine({ followed, past, plain, never, outline, stats, now, withCard, onOpenRun, onClear, onPlain }: PathLineProps) {
  const frame = "flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted";
  if (followed !== null) {
    const { run, steps } = followed;
    if (isLive(run)) {
      const rule = stats?.usual?.duration_ms;
      return (
        <p role="group" aria-label="The run on the path" className={frame}>
          <b className="font-semibold text-ink">A run is on.</b>
          <span className="tabular-nums">
            {workflowRunTook(run, now) || "0:00"}
            {rule === null || rule === undefined ? "" : ` · about ${spanWords(rule)} as a rule`}
          </span>
          {withCard ? null : <OpenLink runId={run.workflow_run_id} label="Open the run ↗" onOpenRun={onOpenRun} />}
        </p>
      );
    }
    const cost = costOf(steps);
    const facts = [endWord(run.status), workflowRunTook(run, now), cost === null ? "" : money(cost)].filter((part) => part !== "");
    return (
      <p role="status" aria-label="The run on the path" className={frame}>
        <b className={cn("font-semibold", run.status === "failed" ? "text-deny" : "text-ink")}>This run</b>
        <span className="tabular-nums">{facts.join(" · ")}</span>
        <span className={cn("min-w-0 wrap-anywhere", run.status === "failed" && "text-deny")}>{stripLine({ run, steps, now }, outline)}</span>
        <OpenLink runId={run.workflow_run_id} label="Open the run ↗" onOpenRun={onOpenRun} />
        {onClear === undefined ? null : (
          <Button size="sm" kind="ghost" onClick={onClear}>
            Clear
          </Button>
        )}
      </p>
    );
  }
  if (past !== null && !plain) {
    const { run, picked } = past;
    const took = tookWords(run);
    const when = whenRan(run.started_at, now);
    const how = run.status === "done" ? "finished" : endWord(run.status);
    return (
      <p role="status" aria-label="The run on the path" className={frame}>
        <span>
          On the path: <b className="font-semibold text-ink">{picked ? "the run" : "the last run"}</b>
          {when === "" ? "" : `, ${when}`}
          {` · ${how}`}
          {took === "" ? "" : run.status === "done" ? ` in ${took}` : ` after ${took}`}
        </span>
        <button type="button" onClick={() => onPlain(true)} className={LINK}>
          Show the plain flow
        </button>
        <OpenLink runId={run.workflow_run_id} label="Open that run ↗" onOpenRun={onOpenRun} />
      </p>
    );
  }
  if (past !== null || plain) {
    return (
      <p role="status" aria-label="The plain flow" className={frame}>
        <span>The plain flow, as the code says it will run.</span>
        <button type="button" onClick={() => onPlain(false)} className={LINK}>
          Show the last run on the path
        </button>
      </p>
    );
  }
  return never ? (
    <p role="status" aria-label="Nothing has run" className={frame}>
      Nothing has run yet. This is what the code says it will do.
    </p>
  ) : null;
}

const BAR: Record<WorkflowRunInfo["status"], string> = { done: "bg-allow", failed: "bg-deny", cancelled: "bg-faint", pending: "bg-clay", running: "bg-clay", waiting: "bg-clay" };

const STATE: Record<WorkflowRunInfo["status"], string> = { done: "Finished", failed: "Failed", cancelled: "Stopped", pending: "Starting", running: "Running", waiting: "Waiting for you" };

/** What a bar says, for its tooltip and its name: the state, when, and how long. */
export function barWords(run: { status: WorkflowRunInfo["status"]; started_at?: string | null; duration_ms?: number | null }, now: number): string {
  const when = whenRan(run.started_at, now);
  const took = run.duration_ms === null || run.duration_ms === undefined ? "" : spanWords(run.duration_ms);
  return [STATE[run.status], when, took].filter((part) => part !== "").join(" · ");
}

/**
 * The last runs as a small chart in the title row: up to 12 upright bars, oldest at the left, green for finished, red for
 * failed, grey for stopped. A bar is a button that draws its run on the path; the one drawn has a ring. A run that goes on,
 * or that the page follows and `workflow.stats` does not list yet, adds one bar at the right.
 */
export function RunBars({ stats, followed, onPath, now, onPick }: { stats?: WorkflowStatsResult | null; followed: { run: WorkflowRunInfo } | null; onPath: string | null; now: number; onPick?: (runId: string) => void }) {
  const followedId = followed?.run.workflow_run_id ?? null;
  const runs = (stats?.runs ?? []).filter((run) => run.workflow_run_id !== followedId).slice(-12);
  if (runs.length === 0 && followed === null) return null;
  const longest = Math.max(1, ...runs.map((run) => run.duration_ms ?? 0));
  const height = (ms: number | null | undefined) => `${ms === null || ms === undefined ? 100 : Math.max(30, Math.round((ms / longest) * 100))}%`;
  const ms = followed === null || isLive(followed.run) ? Number.NaN : Date.parse(followed.run.finished_at ?? "") - Date.parse(followed.run.started_at ?? "");
  const ownWords = followed === null ? "" : barWords({ status: followed.run.status, started_at: followed.run.started_at, duration_ms: Number.isNaN(ms) ? null : ms }, now);
  return (
    <div role="group" aria-label="The last runs" className="flex items-center gap-2 text-meta text-muted">
      <span>{runs.length === 1 ? "Last run" : `Last ${runs.length} runs`}</span>
      <span className="flex h-5 items-end gap-0.5">
        {runs.map((run) => {
          const words = barWords(run, now);
          const picked = run.workflow_run_id === onPath;
          return (
            <button
              key={run.workflow_run_id}
              type="button"
              title={words}
              aria-label={words}
              aria-pressed={picked}
              onClick={() => onPick?.(run.workflow_run_id)}
              disabled={onPick === undefined}
              className={cn("flex h-5 w-2.5 cursor-pointer items-end justify-center rounded-xs outline-offset-2 outline-clay focus-visible:outline-2 disabled:cursor-default", picked && "ring-2 ring-clay ring-offset-1 ring-offset-bg")}
            >
              <i aria-hidden="true" className={cn("block w-1.5 rounded-xs", BAR[run.status])} style={{ height: height(run.duration_ms) }} />
            </button>
          );
        })}
        {followed === null ? null : (
          <span role="img" title={ownWords} aria-label={`This run: ${ownWords}`} className="flex h-5 w-2.5 items-end justify-center">
            <i aria-hidden="true" className={cn("block h-full w-1.5 rounded-xs", BAR[followed.run.status])} />
          </span>
        )}
      </span>
    </div>
  );
}
