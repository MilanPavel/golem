import type { WorkflowOutlineStep, WorkflowRunInfo, WorkflowStepInfo } from "../../../store/workflows.ts";
import { outlineStepOf } from "../last-run.tsx";

/** A run the page follows: the run and its steps as `workflow.status` sent them, and the time to count from. */
export type FollowedRun = { run: WorkflowRunInfo; steps: readonly WorkflowStepInfo[]; now: number };

/** True while the run goes on (it waits for you, it has not started, or it works). */
export function isLive(run: Pick<WorkflowRunInfo, "status">): boolean {
  return run.status === "running" || run.status === "waiting" || run.status === "pending";
}

/** The steps of a run for each step of the outline (by its id), in the order they ran. Steps that match none are left out. */
export function matchSteps(outline: readonly WorkflowOutlineStep[], steps: readonly WorkflowStepInfo[]): Map<string, WorkflowStepInfo[]> {
  const matches = new Map<string, WorkflowStepInfo[]>();
  for (const given of steps) {
    const found = outlineStepOf(outline, given);
    if (found === null) continue;
    matches.set(found.id, [...(matches.get(found.id) ?? []), given]);
  }
  return matches;
}

/** True for a step that is part of a try: it sits in a loop, or the code renames it on a later try. */
export function triesAreShown(step: WorkflowOutlineStep): boolean {
  return (step.loop !== undefined && step.loop !== null) || (step.key_later ?? []).length > 0;
}

/** How many tries a loop allows, read from its title ("Up to 3 tries"); null when the title does not say. */
export function triesAllowed(title: string): number | null {
  const found = /(\d+)\s+tries/i.exec(title);
  return found === null ? null : Number(found[1]);
}

/** The try a loop is on: the most runs of any step in it. 0 before any step of it has run. */
export function tryOf(outline: readonly WorkflowOutlineStep[], matches: ReadonlyMap<string, readonly WorkflowStepInfo[]>, loopId: string): number {
  return outline.filter((step) => step.loop?.id === loopId).reduce((most, step) => Math.max(most, matches.get(step.id)?.length ?? 0), 0);
}

/** What happens now, in words: the running step's name and, in a loop that says how many tries it has, "try 2 of 3". */
export function nowWords(outline: readonly WorkflowOutlineStep[], steps: readonly WorkflowStepInfo[]): string {
  const matches = matchSteps(outline, steps);
  const running = steps.filter((given) => given.status === "running" || given.status === "waiting");
  if (running.length === 0) return "";
  const names = running.map((given) => {
    const own = outlineStepOf(outline, given);
    const base = given.item ? `${given.title} · ${given.item}` : given.title;
    if (own?.loop === undefined || own.loop === null) return base;
    const total = triesAllowed(own.loop.title);
    const at = tryOf(outline, matches, own.loop.id);
    return `${base} · try ${at}${total === null ? "" : ` of ${total}`}`;
  });
  return [...new Set(names)].join(", ");
}

/** The cost of the steps so far in dollars, or null when no step said one. */
export function costOf(steps: readonly Pick<WorkflowStepInfo, "cost_usd">[]): number | null {
  const costs = steps.map((one) => one.cost_usd).filter((cost): cost is number => cost !== null && cost !== undefined);
  return costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
}

/** The first line of a text. */
export function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}
