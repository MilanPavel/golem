import { useState } from "react";
import { actionErrorText } from "../../../store/errors.ts";
import type { WorkflowOutlineStep, WorkflowStepInfo } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { stepsOfOutline } from "../last-run.tsx";

/** What a step needs to be tried: the steps of the workflow's latest finished run, and what to do on a click. */
export type TryRun = {
  /** The steps of the latest finished run, as `workflow.status` sent them. Null when the workflow has no finished run. */
  steps: readonly WorkflowStepInfo[] | null;
  /** Starts the try of the step with this key in that run. Rejects with the daemon's reason. */
  onTry: (key: string) => Promise<void>;
  /** Opens the Run form. Without it, the explanation has no Run button. */
  onRun?: () => void;
};

/** The kinds of step that can be tried: those that call a model, an agent or a tool. */
export const TRYABLE = ["llm", "agent", "tool"];

export const NO_RUN_WORDS = "Run the workflow once first; a try needs the inputs and the steps before this one.";
export const NOT_RUN_WORDS = "This step did not run last time. Run the workflow again so that it does; a try needs the steps before this one.";
export const CHANGED_WORDS = "The code above this step changed since that run. The try uses the earlier steps' saved results from before the change.";
export const OUTSIDE_WORDS = "This step does something outside golem. Do it again?";

type Asking = "none" | "no-run" | "not-run" | "outside";

/**
 * "Try this step" on an open model, agent or tool step: does this one step again, with the inputs and the earlier steps
 * of the latest finished run, and stops after it. It is always offered. With no run to take from it says why and offers
 * Run; a step with a `key=` (it does something outside golem) is asked first.
 */
export function TryStep({ step, outline, run }: { step: WorkflowOutlineStep; outline: readonly WorkflowOutlineStep[]; run: TryRun }) {
  const [asking, setAsking] = useState<Asking>("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = run.steps === null ? null : (stepsOfOutline(outline, step, run.steps)[0]?.key ?? null);
  // A `key=` on a tool step is the key of an action outside golem; on a model or agent step it only names the step.
  const outside = step.kind === "tool" && step.key !== null && step.key !== undefined && step.key !== "";

  async function start(taken: string): Promise<void> {
    setBusy(true);
    setError(null);
    setAsking("none");
    try {
      await run.onTry(taken);
    } catch (caught) {
      setError(actionErrorText(caught, "The try did not start."));
    } finally {
      setBusy(false);
    }
  }
  function click(): void {
    setError(null);
    if (run.steps === null) setAsking("no-run");
    else if (key === null) setAsking("not-run");
    else if (outside) setAsking("outside");
    else void start(key);
  }
  const runButton =
    run.onRun === undefined ? null : (
      <Button
        size="sm"
        kind="primary"
        onClick={() => {
          setAsking("none");
          run.onRun?.();
        }}
      >
        Run
      </Button>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={click}>
          {busy ? "Starting…" : "Try this step"}
        </Button>
      </div>
      {asking === "no-run" || asking === "not-run" ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span className="min-w-0 wrap-anywhere">{asking === "no-run" ? NO_RUN_WORDS : NOT_RUN_WORDS}</span>
          {runButton}
        </div>
      ) : null}
      {asking === "outside" && key !== null ? (
        <div role="alertdialog" aria-label="Try this step" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 wrap-anywhere">{OUTSIDE_WORDS}</span>
          <Button size="sm" kind="primary" onClick={() => void start(key)}>
            Do it again
          </Button>
          <Button size="sm" kind="ghost" onClick={() => setAsking("none")}>
            Cancel
          </Button>
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="m-0 text-sm text-deny wrap-anywhere">
          {error}
        </p>
      )}
    </div>
  );
}
