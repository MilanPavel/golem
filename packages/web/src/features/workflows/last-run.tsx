import type { WorkflowOutlineStep, WorkflowStepInfo } from "../../store/workflows.ts";

/** The last run of a workflow as the editor needs it: when it ran, and its steps as `workflow.status` sent them. */
export type LastRun = { runId: string; when: string; steps: readonly WorkflowStepInfo[] };

/**
 * The steps of a run that a step of the outline gave: those whose key is its id (a literal `key=`), else, when
 * its title is the only one of its kind in the outline, those with that title (a loop gives one per item).
 */
export function stepsOfOutline(outline: readonly WorkflowOutlineStep[], step: WorkflowOutlineStep, run: readonly WorkflowStepInfo[]): WorkflowStepInfo[] {
  const byKey = run.filter((given) => given.key === step.id);
  if (byKey.length > 0) return byKey;
  const sameTitle = outline.filter((other) => other.title === step.title && other.kind === step.kind);
  return sameTitle.length === 1 ? run.filter((given) => given.title === step.title && given.kind === step.kind) : [];
}

/** A plain step of the code is `code` in the outline and `step` in a run. */
const sameKind = (outline: string, run: string): boolean => outline === run || (outline === "code" && run === "step");

/** The outline step a run's step stands for: the one `stepsOfOutline` would match to it, or null. */
export function outlineStepOf(outline: readonly WorkflowOutlineStep[], given: Pick<WorkflowStepInfo, "key" | "title" | "kind">): WorkflowOutlineStep | null {
  const byId = outline.find((step) => step.id === given.key);
  if (byId !== undefined) return byId;
  // A step the code renames on a later try (`key_later`, `title_later`) is the same step.
  const later = outline.find((step) => (step.key_later ?? []).includes(given.key));
  if (later !== undefined) return later;
  const sameTitle = outline.filter((step) => step.title === given.title && sameKind(step.kind, given.kind));
  if (sameTitle.length === 1) return sameTitle[0]!;
  const renamed = outline.filter((step) => sameKind(step.kind, given.kind) && (step.title_later ?? []).includes(given.title));
  return renamed.length === 1 ? renamed[0]! : null;
}

/** How long, in words: "4 s" under a minute, then "4 min". */
export function spanWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function firstLine(text: string): string {
  return text.trim().split("\n", 1)[0]?.trim() ?? "";
}

/**
 * What the last run did with a step, in words only: "done in 4 min", or the first line of why it failed. Several items (a loop) read as
 * one: failed if any failed, else the time from the first start to the last finish. Null with nothing to say.
 */
export function lastRunWords(given: readonly Pick<WorkflowStepInfo, "status" | "error" | "started_at" | "finished_at">[]): { text: string; failed: boolean } | null {
  if (given.length === 0) return null;
  const bad = given.find((one) => one.status === "failed" || one.status === "in_doubt");
  if (bad !== undefined) {
    const why = bad.error === null || bad.error === undefined ? "" : firstLine(bad.error);
    return { text: why === "" ? "it did not finish" : why, failed: true };
  }
  if (given.some((one) => one.status === "running" || one.status === "waiting")) return { text: "still working", failed: false };
  if (given.every((one) => one.status === "skipped")) return { text: "skipped", failed: false };
  const starts = given.map((one) => Date.parse(one.started_at ?? "")).filter((at) => !Number.isNaN(at));
  const ends = given.map((one) => Date.parse(one.finished_at ?? "")).filter((at) => !Number.isNaN(at));
  if (starts.length === 0 || ends.length === 0) return { text: "done", failed: false };
  const took = Math.max(...ends) - Math.min(...starts);
  return { text: took < 0 ? "done" : `done in ${spanWords(took)}`, failed: false };
}

/** "Last run", in the pane of a step: the same words as under its name, when it ran, and a link to that run. No result is dumped here; the run's page has it. */
export function LastRunBlock({ given, when, onOpen }: { given: readonly WorkflowStepInfo[]; when: string; onOpen?: () => void }) {
  const words = lastRunWords(given);
  if (words === null) return null;
  return (
    <section aria-label="Last run" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-meta">
      <span className={words.failed ? "text-deny" : "text-muted"}>{words.failed ? `Last run failed: ${words.text}` : `Last run: ${words.text}`}</span>
      <span className="text-xs text-faint">{when}</span>
      {onOpen === undefined ? null : (
        <button type="button" onClick={onOpen} className="text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
          Open that run
        </button>
      )}
    </section>
  );
}
