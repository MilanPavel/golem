import type { ReactNode } from "react";
import type { WorkflowOutlineStep } from "../../../store/workflows.ts";
import { Code } from "../../../ui/code.tsx";
import { StepFields } from "../step-fields.tsx";
import { repeatWords, stepRange, stepUses } from "../text.ts";
import { KindTag, NumberDot } from "./flow-pane.tsx";

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 text-sm">
      <dt className="w-16 shrink-0 text-meta text-faint">{name}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

type StepPaneProps = {
  step: WorkflowOutlineStep | null;
  number: number;
  /** The outline, to name the steps this one uses. */
  steps: readonly WorkflowOutlineStep[];
  lines: readonly string[];
  text: string;
  /** Sets one argument of the step. Without it, the fields are only shown. */
  onEdit?: (name: string, value: string | null) => Promise<void>;
  agents?: readonly string[];
  models?: readonly string[];
  onOpenAgent?: (name: string) => void;
  onJump?: (line: number) => void;
  /** Switches to Steps and code and shows the step's lines. Without it, no link. */
  onShow?: () => void;
  refused?: { name: string; message: string } | null;
  /** What the step gave in the last run, when there was one. */
  last?: ReactNode;
};

export function StepPane({ step, number, steps, lines, text, onEdit, agents, models, onOpenAgent, onJump, onShow, refused, last }: StepPaneProps) {
  if (step === null) return <p className="text-sm text-muted">Pick a step in the outline, or put the cursor in its lines.</p>;
  const range = stepRange(step);
  const brief = step.brief_line === null || step.brief_line === undefined ? null : (text.split("\n")[step.brief_line - 1]?.trim() ?? null);
  const editable = onEdit !== undefined && step.kind !== "code";
  const where = range === null ? null : range[0] === range[1] ? `${range[0]}` : `${range[0]}–${range[1]}`;
  const uses = stepUses(steps, step);
  return (
    <div className="flex flex-col gap-4">
      <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
        <NumberDot number={number} selected />
        <span className="min-w-0 wrap-anywhere">
          {step.title}
          {step.item ? (
            <span className="ml-2 text-sm font-normal">
              <Code tone="muted">{step.item}</Code>
            </span>
          ) : null}
        </span>
        <KindTag kind={step.kind} />
      </h3>
      {step.does ? <p className="max-w-prose text-sm text-pretty text-ink-soft">{step.does}</p> : null}
      <dl aria-label="About the step" className="flex flex-col gap-1.5">
        {step.for_each ? <Field name="Repeats">{repeatWords(step.for_each)}</Field> : null}
        {step.condition ? (
          <Field name="Only if">
            <Code tone="muted">{step.condition}</Code>
          </Field>
        ) : null}
        <Field name="Uses">
          {uses.length === 0 ? (
            <span className="text-faint">nothing</span>
          ) : (
            <span className="flex flex-wrap gap-1.5">
              {uses.map((use) => (
                <span key={use.number} className="rounded-md border border-line bg-bg px-1.5 py-0.5 text-meta">
                  {use.title} · step {use.number}
                </span>
              ))}
            </span>
          )}
        </Field>
        {editable || !step.agent ? null : <Field name="Agent">{step.agent}</Field>}
        {editable || brief === null ? null : (
          <Field name="Brief">
            <Code tone="muted">{brief}</Code>
          </Field>
        )}
        {step.gets ? <Field name="Gets">{step.gets}</Field> : null}
        {editable || !step.key ? null : (
          <Field name="Only once">
            <Code tone="muted">key={step.key}</Code>
          </Field>
        )}
        {editable || !step.budget ? null : <Field name="Budget">{step.budget}</Field>}
      </dl>
      {editable ? <StepFields step={step} onEdit={onEdit} agents={agents} models={models} onOpenAgent={onOpenAgent} onJump={onJump} refused={refused} /> : null}
      {last}
      {lines.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2">
            <h4 className="text-meta font-medium text-faint">Code</h4>
            {where === null ? null : <span className="text-meta text-faint">{range !== null && range[0] !== range[1] ? `lines ${where}` : `line ${where}`}</span>}
            <span className="min-w-0 flex-1" />
            {onShow === undefined ? null : (
              <button type="button" onClick={onShow} className="text-meta text-clay-ink underline underline-offset-2 outline-offset-2 outline-clay focus-visible:outline-2">
                Show in the file
              </button>
            )}
          </div>
          <pre aria-label="Lines of the step" className="rounded-md border border-line bg-surface p-2 font-mono text-code whitespace-pre-wrap text-ink wrap-anywhere">{lines.join("\n")}</pre>
        </div>
      )}
      <p className="text-meta text-faint">
        {step.kind === "code"
          ? "A code step has no fields to edit here. Its function opens in the code pane."
          : editable
            ? `Each field writes one argument${where === null ? "" : ` on line${range !== null && range[0] !== range[1] ? "s" : ""} ${where}`}. A value the code computes is shown "set in code", never edited here.`
            : "Read only. Each field is read from the code. Change the code to change a step."}
      </p>
    </div>
  );
}
