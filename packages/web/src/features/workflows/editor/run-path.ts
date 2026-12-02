import { stepOutputLine } from "@golem/view";
import type { WorkflowOutlineStep, WorkflowRunInfo, WorkflowStatsResult, WorkflowStepInfo } from "../../../store/workflows.ts";
import { runOutputs } from "../../runs/run-result.tsx";
import { outlineStepOf, spanWords } from "../last-run.tsx";
import { firstLine, isLive, nowWords, type FollowedRun } from "./run-follow.ts";

/** What the run says after its first word: what happens now, the result in one line, or why it failed. */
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

/** How a step stands in a run drawn on the path: it finished, it failed, it works now, or the run has not done anything with it. */
export type PathState = "done" | "failed" | "working" | "none";

/** The state of one outline step from the run steps that match it. */
export function pathState(given: readonly Pick<WorkflowStepInfo, "status">[]): PathState {
  if (given.length === 0) return "none";
  if (given.some((one) => one.status === "failed" || one.status === "in_doubt")) return "failed";
  if (given.some((one) => one.status === "running" || one.status === "waiting")) return "working";
  return given.every((one) => one.status === "skipped" || one.status === "pending") ? "none" : "done";
}

/** How far the run got on the path: the index of the step that failed, else of the last outline step it did something with, or -1. The rail is coloured up to there. */
export function frontier(outline: readonly WorkflowOutlineStep[], matches: ReadonlyMap<string, readonly WorkflowStepInfo[]>): number {
  let at = -1;
  let failed = -1;
  outline.forEach((step, index) => {
    const state = pathState(matches.get(step.id) ?? []);
    if (state !== "none") at = index;
    if (state === "failed") failed = index;
  });
  // A run that failed got as far as the step that failed, even when an earlier try went on past it.
  return failed >= 0 ? failed : at;
}

/** Whether the rail below the step at `index` is travelled: the run got past it, or it is the last it got to and it finished. */
export function travelled(outline: readonly WorkflowOutlineStep[], matches: ReadonlyMap<string, readonly WorkflowStepInfo[]>, index: number): boolean {
  const last = frontier(outline, matches);
  if (index < last) return true;
  const step = outline[index];
  return index === last && step !== undefined && pathState(matches.get(step.id) ?? []) === "done";
}

/** How long each outline step usually takes in ms (by its id), from `workflow.stats`, matched the way the steps of a run are. */
export function usualByStep(outline: readonly WorkflowOutlineStep[], stats: WorkflowStatsResult | null | undefined): Map<string, number> {
  const usual = new Map<string, number>();
  for (const one of stats?.steps ?? []) {
    if (one.usual_ms === null || one.usual_ms === undefined) continue;
    const found = outlineStepOf(outline, one);
    if (found !== null && !usual.has(found.id)) usual.set(found.id, one.usual_ms);
  }
  return usual;
}

/** "usually 3 min". */
export function usuallyWords(ms: number): string {
  return `usually ${spanWords(ms)}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** When a run began, in the reader's time: "today 05:46", "yesterday 18:02", or "3 Dec 18:02". Empty when the time is not known. */
export function whenRan(iso: string | null | undefined, now: number): string {
  const at = iso === null || iso === undefined ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const date = new Date(at);
  const today = new Date(now);
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((day(today) - day(date)) / 86_400_000);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 0) return `today ${clock}`;
  if (days === 1) return `yesterday ${clock}`;
  return `${date.getDate()} ${date.toLocaleString("en-GB", { month: "short" })} ${clock}`;
}

const END_WORD: Record<WorkflowRunInfo["status"], string> = { pending: "starting", running: "running", waiting: "waiting for you", done: "finished", failed: "failed", cancelled: "stopped" };

/** The one word for how a run is or ended, in lower case. */
export function endWord(status: WorkflowRunInfo["status"]): string {
  return END_WORD[status];
}
