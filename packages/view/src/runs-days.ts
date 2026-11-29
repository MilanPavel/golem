/**
 * The Runs page's day headings and its two chips ("Started by" and "State"), in words. Pure and UI-neutral: the page
 * reads the choice from the address, and this file says which runs it keeps and what each option is called.
 */

import { runWhenText } from "./routines.ts";
import { runNeedsYou, runsOfWorkflow, type RunLike } from "./runs.ts";

function startOf(run: RunLike): number {
  const time = Date.parse(run.started_at ?? "");
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/** One day on the Runs page: its key (`2026-11-17`, or `unknown` for an unreadable start), its words, and its runs, newest first. */
export interface RunDayGroup<T> {
  key: string;
  /** `Today`, `Yesterday`, then the date as the rest of the app says it (`Tue 10 Nov`); `Earlier` for a run with no readable start. */
  label: string;
  items: T[];
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
const dayKey = (time: Date): string => `${time.getFullYear()}-${pad2(time.getMonth() + 1)}-${pad2(time.getDate())}`;
const midnight = (time: Date): number => new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();

function dayOf(run: RunLike, now: number): { key: string; label: string } {
  const start = startOf(run);
  if (start === Number.NEGATIVE_INFINITY) return { key: "unknown", label: "Earlier" };
  const today = new Date(now);
  const at = new Date(start);
  // A start in the future counts as today.
  if (start > now || dayKey(at) === dayKey(today)) return { key: dayKey(today), label: "Today" };
  const days = Math.round((midnight(today) - midnight(at)) / 86_400_000);
  return { key: dayKey(at), label: days === 1 ? "Yesterday" : runWhenText(at.toISOString(), now) };
}

/**
 * The runs by the local day they started, newest day first and newest start first inside a day, with a day that has no
 * runs left out. A run with no readable start is last, under `Earlier`. The items are not copied or changed.
 */
export function runDayGroups<T extends RunLike>(runs: readonly T[], now: number): RunDayGroup<T>[] {
  const days = new Map<string, RunDayGroup<T>>();
  // Array.prototype.sort is stable. Compare instead of subtracting: two bad dates are both -Infinity.
  const newest = [...runs].sort((a, b) => (startOf(a) === startOf(b) ? 0 : startOf(b) > startOf(a) ? 1 : -1));
  for (const run of newest) {
    const { key, label } = dayOf(run, now);
    const day = days.get(key) ?? { key, label, items: [] };
    day.items.push(run);
    days.set(key, day);
  }
  // Keys are `YYYY-MM-DD`, so the text order is the date order; `unknown` goes last.
  return [...days.values()].sort((a, b) => (a.key === b.key ? 0 : a.key === "unknown" ? 1 : b.key === "unknown" ? -1 : a.key < b.key ? 1 : -1));
}

/**
 * The groups of the Runs page, in the order it shows them: `Needs you` (waiting for an answer), `Running` (queued or
 * running), then the rest by the day they started, as {@link runDayGroups}. A group with no runs is left out.
 */
export function runPageGroups<T extends RunLike>(runs: readonly T[], now: number): RunDayGroup<T>[] {
  const needs: T[] = [];
  const running: T[] = [];
  const rest: T[] = [];
  for (const run of runs) {
    if (runNeedsYou(run)) needs.push(run);
    else if (run.status === "running" || run.status === "queued") running.push(run);
    else rest.push(run);
  }
  const newest = (list: T[]): T[] => [...list].sort((a, b) => (startOf(a) === startOf(b) ? 0 : startOf(b) > startOf(a) ? 1 : -1));
  const top: RunDayGroup<T>[] = [
    { key: "needs-you", label: "Needs you", items: newest(needs) },
    { key: "running", label: "Running", items: newest(running) },
  ];
  return [...top.filter((group) => group.items.length > 0), ...runDayGroups(rest, now)];
}

/** A day's heading with its count: `Today (3)`. */
export function runDayHeading(group: Pick<RunDayGroup<unknown>, "label" | "items">): string {
  return `${group.label} (${group.items.length})`;
}

/** Who started a run, as far as a row can tell: you (Run now, a trial run), a routine (schedule, new file, hook), golem (from a chat), or the CLI (`golem ask --detach`). */
export type RunBy = "you" | "routine" | "golem" | "cli";

/** The choices of the "Started by" chip. A workflow run whose trigger is unknown (an older daemon) is under none of them. */
export const RUN_BY_OPTIONS: readonly { value: RunBy; label: string }[] = [
  { value: "you", label: "You" },
  { value: "routine", label: "A routine" },
  { value: "golem", label: "golem" },
  { value: "cli", label: "The CLI" },
];

/**
 * Who started the run, or null when the row does not say. A routine firing's trigger wins; else a workflow run's stored
 * trigger: `manual` and `try` are you, `chat` is golem, `routine:<name>` (and the unused `schedule`/`file`) a routine.
 */
export function runStartedBy(run: RunLike): RunBy | null {
  switch (run.trigger) {
    case "manual":
      return "you";
    case "schedule":
    case "watch":
    case "hook":
      return "routine";
    default:
      return run.kind === "ask" ? "cli" : workflowStartedBy(run.workflow_trigger);
  }
}

function workflowStartedBy(trigger: string | null | undefined): RunBy | null {
  if (trigger === "manual" || trigger === "try") return "you";
  if (trigger === "chat") return "golem";
  if (trigger === "schedule" || trigger === "file" || trigger?.startsWith("routine:")) return "routine";
  return null;
}

/** The state a run is filtered by: the words its status gets in the rows, with queued and running as one. */
export type RunState = "running" | "waiting" | "finished" | "failed" | "stopped" | "skipped";

/** The choices of the "State" chip, in the words the rows use (`runStatusWords`). */
export const RUN_STATE_OPTIONS: readonly { value: RunState; label: string }[] = [
  { value: "running", label: "Running" },
  { value: "waiting", label: "Waiting for you" },
  { value: "finished", label: "Finished" },
  { value: "failed", label: "Failed" },
  { value: "stopped", label: "Stopped" },
  { value: "skipped", label: "Skipped" },
];

const STATE_OF: Record<RunLike["status"], RunState> = {
  queued: "running",
  running: "running",
  waiting: "waiting",
  succeeded: "finished",
  failed: "failed",
  cancelled: "stopped",
  skipped: "skipped",
};

/** The filter state a run is in. */
export function runStateOf(run: RunLike): RunState {
  return STATE_OF[run.status];
}

/** The `Started by` option an address names, or null for none or for a value that is not an option. */
export function parseRunBy(value: string | null | undefined): RunBy | null {
  return RUN_BY_OPTIONS.find((option) => option.value === value)?.value ?? null;
}

/** The `State` option an address names, or null for none or for a value that is not an option. */
export function parseRunState(value: string | null | undefined): RunState | null {
  return RUN_STATE_OPTIONS.find((option) => option.value === value)?.value ?? null;
}

/** The words of the first chip: `Started by: anyone`, `Started by: A routine`. */
export function runByChipText(by: RunBy | null): string {
  return `Started by: ${by === null ? "anyone" : (RUN_BY_OPTIONS.find((option) => option.value === by)?.label ?? by)}`;
}

/** The words of the second chip: `State: any`, `State: Failed`. */
export function runStateChipText(state: RunState | null): string {
  return `State: ${state === null ? "any" : (RUN_STATE_OPTIONS.find((option) => option.value === state)?.label ?? state)}`;
}

export type RunFilters = { workflow?: string | null; by?: RunBy | null; state?: RunState | null };

/** The runs that pass every filter given; null or missing means no filter of that kind. Order is kept. */
export function filterRuns<T extends RunLike>(runs: readonly T[], filters: RunFilters): T[] {
  const { workflow = null, by = null, state = null } = filters;
  const ofWorkflow = workflow === null ? runs : runsOfWorkflow(runs, workflow);
  return ofWorkflow.filter((run) => (by === null || runStartedBy(run) === by) && (state === null || runStateOf(run) === state));
}

/** Whether any of the three filters is set. */
export function hasRunFilters(filters: RunFilters): boolean {
  return (filters.workflow ?? null) !== null || (filters.by ?? null) !== null || (filters.state ?? null) !== null;
}
