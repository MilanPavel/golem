import { foldSteps, stepOutputLine, stepsProgress, workflowRunTook } from "@golem/view";
import type { WorkflowOutlineStep } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { runOutputs } from "../../runs/run-result.tsx";
import { money } from "../../runs/workflow-run-view.tsx";
import { costOf, firstLine, isLive, nowWords, type FollowedRun } from "./run-follow.ts";
import { ThinBar } from "./run-lines.tsx";

const WORD: Record<FollowedRun["run"]["status"], string> = {
  pending: "Running",
  running: "Running",
  waiting: "Waiting for you",
  done: "Finished",
  failed: "Failed",
  cancelled: "Stopped",
};

/** What the strip says after its first word: what happens now, the result in one line, or why it failed. */
export function stripLine(followed: FollowedRun, outline: readonly WorkflowOutlineStep[]): string {
  const { run, steps } = followed;
  if (isLive(run)) {
    const now = nowWords(outline, steps);
    return now !== "" ? now : run.status === "waiting" ? "A step waits for you" : "Starting";
  }
  if (run.status === "failed") {
    const failed = steps.find((one) => one.status === "failed" || one.status === "in_doubt");
    const reason = run.error ?? failed?.error ?? null;
    return reason === null || reason.trim() === "" ? "The run failed" : firstLine(reason);
  }
  if (run.status === "cancelled") return "The run was stopped";
  const first = runOutputs(run)[0];
  if (run.summary !== null && run.summary !== undefined && run.summary !== "") return run.summary;
  if (first === undefined) return "The run is done";
  return first.summary ?? stepOutputLine({ kind: "step", result: first.value });
}

/**
 * One strip under the header for a run the page follows: a spinner, what happens now in words, the time and the cost so
 * far, the way to the run, and one thin bar. When the run is over it says Finished with the result in one line, or Failed
 * with the first line of the error; Clear puts the page back to rest.
 */
export function RunStrip({ followed, outline, onOpenRun, onClear }: { followed: FollowedRun; outline: readonly WorkflowOutlineStep[]; onOpenRun?: () => void; onClear: () => void }) {
  const { run, steps, now } = followed;
  const live = isLive(run);
  const rows = foldSteps(steps);
  const progress = stepsProgress(rows, { live, expected: run.steps_expected ?? null });
  const cost = costOf(steps);
  const took = workflowRunTook(run, now);
  const tone = run.status === "done" ? "border-allow bg-allow-soft" : run.status === "failed" ? "border-deny bg-deny-soft" : "border-line bg-surface";
  const glyph = run.status === "done" ? "✓" : run.status === "failed" ? "✕" : run.status === "cancelled" ? "–" : "!";
  return (
    <div role="group" aria-label="The run" className={cn("flex shrink-0 flex-col overflow-hidden rounded-xl border", tone)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
        {live && run.status !== "waiting" ? (
          <span aria-hidden="true" className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-clay motion-reduce:animate-none" />
        ) : (
          <span aria-hidden="true" className={cn("w-3.5 shrink-0 text-center font-semibold", run.status === "done" ? "text-allow" : run.status === "failed" ? "text-deny" : "text-wait")}>
            {glyph}
          </span>
        )}
        <span role="status" className="flex min-w-0 flex-1 basis-48 items-baseline gap-2">
          <b className="shrink-0 font-semibold">{WORD[run.status]}</b>
          <span className={cn("min-w-0 wrap-anywhere", run.status === "failed" ? "text-deny" : "text-muted")}>{stripLine(followed, outline)}</span>
        </span>
        <span className="shrink-0 text-meta text-muted tabular-nums">{[took, cost === null ? "" : money(cost)].filter((part) => part !== "").join(" · ")}</span>
        <div className="flex shrink-0 items-center gap-1">
          {onOpenRun === undefined ? null : (
            <Button size="sm" kind="ghost" onClick={onOpenRun}>
              Open the run ↗
            </Button>
          )}
          {live ? null : (
            <Button size="sm" kind="ghost" onClick={onClear}>
              Clear
            </Button>
          )}
        </div>
      </div>
      {live ? <ThinBar label="Steps done" done={progress.known ? progress.done : undefined} total={progress.known ? progress.total : undefined} valueText={progress.words} /> : null}
    </div>
  );
}
