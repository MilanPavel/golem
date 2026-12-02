import type { WorkflowOutlineStep } from "../../../store/workflows.ts";

/**
 * The runs of small steps to fold into one line: steps next to each other that are `small`, in no parallel group,
 * in the same loop (or none). Each is the first and last index in `steps`.
 */
export function smallRuns(steps: readonly WorkflowOutlineStep[]): [number, number][] {
  const runs: [number, number][] = [];
  const folds = (step: WorkflowOutlineStep | undefined): step is WorkflowOutlineStep => step !== undefined && step.small === true && step.kind !== "end" && !step.group;
  let at = 0;
  while (at < steps.length) {
    const first = steps[at];
    if (!folds(first)) {
      at += 1;
      continue;
    }
    let to = at;
    while (folds(steps[to + 1]) && (steps[to + 1]?.loop?.id ?? null) === (first.loop?.id ?? null)) to += 1;
    runs.push([at, to]);
    at = to + 1;
  }
  return runs;
}

/** The entries of `next` that end the workflow early. Those with `scope: "loop"` leave a loop, so the loop's frame says them. */
export function stops(step: WorkflowOutlineStep, scope: "step" | "loop"): NonNullable<WorkflowOutlineStep["next"]> {
  return (step.next ?? []).filter((one) => one.to === "fail" && (one.scope === "loop") === (scope === "loop"));
}
