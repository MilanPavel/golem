import type { ReactNode } from "react";
import type { WorkflowOutlineStep } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { Code } from "../../../ui/code.tsx";
import { Fact, SavedRow, StepFields } from "../step-fields.tsx";
import { stepRange, stepUses } from "../text.ts";
import { CodePeek } from "./code-peek.tsx";
import { TRYABLE, TryStep, type TryRun } from "./try-step.tsx";

type StepDetailsProps = {
  step: WorkflowOutlineStep;
  /** The outline, to name the steps this one reads. */
  steps: readonly WorkflowOutlineStep[];
  /** The text of the code, to read the lines the outline points to. */
  text: string;
  /** Sets one argument of the step. Without it, the facts are only shown. */
  onEdit?: (name: string, value: string | null) => Promise<void>;
  agents?: readonly string[];
  models?: readonly string[];
  onOpenAgent?: (name: string) => void;
  /** Puts the caret on a line of the code. */
  onJump?: (line: number) => void;
  /** Opens another step of the outline, from the steps this one needs. */
  onPick?: (step: WorkflowOutlineStep) => void;
  /** Puts the cursor in the ask box. Without it, no button. */
  onAsk?: () => void;
  refused?: { name: string; message: string } | null;
  /** What the step gave in the last run, when there was one. */
  last?: ReactNode;
  /** The run a try of this step takes its earlier steps from, and what to do on a click. Without it, no "Try this step". */
  tryRun?: TryRun;
  /** Ends the open step with its lines of code, read only, and what its "Edit" does. Without it, no peek (the code pane shows the lines). */
  peek?: { onEdit: () => void };
};

/** The call a code step runs: its first line that is not a decorator. */
function callOf(step: WorkflowOutlineStep, text: string): string | null {
  const range = stepRange(step);
  if (range === null) return null;
  const lines = text.split("\n").slice(range[0] - 1, range[1]);
  const line = lines.find((one) => one.trim() !== "" && !one.trim().startsWith("@"));
  return line === undefined ? null : line.trim();
}

/**
 * What an open step shows under its row: short facts, and no row that has nothing to say. It ends with its lines of
 * code when `peek` is given (the Flow view); beside the code pane the pane shows them and there is no peek.
 */
export function StepDetails({ step, steps, text, onEdit, agents, models, onOpenAgent, onJump, onPick, onAsk, refused, last, tryRun, peek }: StepDetailsProps) {
  const range = stepRange(step);
  const editable = onEdit !== undefined && step.kind !== "code";
  const brief = step.brief_line === null || step.brief_line === undefined ? null : (text.split("\n")[step.brief_line - 1]?.trim() ?? null);
  const uses = stepUses(steps, step);
  const call = step.kind === "code" && step.small !== true ? callOf(step, text) : null;
  // A small step whose line is its own name: the line says the code once, so no peek repeats it.
  const ownCode = step.small === true && !step.does;
  const later = (step.title_later ?? []).filter((title) => title !== "");
  const sends = step.kind === "agent" && editable ? null : brief;
  return (
    <div role="group" aria-label="Selected step" className="flex flex-col gap-2 pt-1 pr-3 pb-3 pl-13 text-meta">
      <dl aria-label="About the step" className="m-0 grid grid-cols-4 gap-x-3 gap-y-2.5 border-t border-line pt-3">
        {step.kind === "code" ? (
          <Fact label="Runs">
            <span>
              {call === null ? null : <Code tone="muted">{call}</Code>} <span className="text-muted">{call === null ? "Plain Python, no model, free" : "· plain Python, no model, free"}</span>
            </span>
          </Fact>
        ) : null}
        {step.maybe !== true ? null : (
          <Fact label="Runs only when">{step.condition ? <Code tone="muted">{step.condition}</Code> : <span>The code decides. It may be skipped.</span>}</Fact>
        )}
        {later.length === 0 ? null : (
          <Fact label="On a later try">
            <span>The step is then called {later.map((title, at) => `${at === 0 ? "" : ", then "}“${title}”`).join("")}.</span>
          </Fact>
        )}
        {editable ? <StepFields step={step} onEdit={onEdit} agents={agents} models={models} onOpenAgent={onOpenAgent} onJump={onJump} refused={refused} /> : null}
        {editable || !step.agent ? null : <Fact label="Agent">{step.agent}</Fact>}
        {editable || !step.budget ? null : <Fact label="Budget">{step.budget}</Fact>}
        {sends === null ? null : (
          <Fact label="Sends">
            <Code tone="muted">{sends}</Code>
          </Fact>
        )}
        {step.gets ? <Fact label="Gets back">{step.gets}</Fact> : null}
        {uses.length === 0 ? null : (
          <Fact label="Needs">
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              {uses.map((use) => {
                const used = steps[use.number - 1];
                return onPick === undefined || used === undefined ? (
                  <span key={use.number}>{use.title}</span>
                ) : (
                  <button key={use.number} type="button" onClick={() => onPick(used)} className="text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                    {use.title}
                  </button>
                );
              })}
            </span>
          </Fact>
        )}
        {step.kind === "code" ? null : <SavedRow step={step} onEdit={editable ? onEdit : undefined} onJump={onJump} refused={refused} />}
      </dl>
      {last}
      {peek === undefined || range === null ? null : ownCode ? (
        <p className="m-0 flex items-center gap-1 text-xs text-faint tabular-nums">
          <span>{range[0] === range[1] ? `Line ${range[0]}` : `Lines ${range[0]}–${range[1]}`} ·</span>
          <button type="button" aria-label={`Edit ${range[0] === range[1] ? "line" : "lines"} ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`} in the code`} onClick={peek.onEdit} className="rounded-sm px-1.5 py-px text-xs text-muted outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2">
            Edit ↗
          </button>
        </p>
      ) : (
        <CodePeek text={text} first={range[0]} last={range[1]} onEdit={peek.onEdit} />
      )}
      {onEdit === undefined && step.kind !== "code" ? <p className="m-0 text-xs text-faint">Read only. Each fact is read from the code. Change the code to change a step.</p> : null}
      {onAsk === undefined && (tryRun === undefined || !TRYABLE.includes(step.kind)) ? null : (
        <div className="flex flex-wrap items-start gap-2">
          {tryRun === undefined || !TRYABLE.includes(step.kind) ? null : <TryStep key={step.id} step={step} outline={steps} run={tryRun} />}
          {onAsk === undefined ? null : (
            <Button size="sm" onClick={onAsk}>
              Ask golem
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
