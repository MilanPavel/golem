import type { WorkflowOutlineStep, WorkflowProblem } from "../../../store/workflows.ts";
import { Code } from "../../../ui/code.tsx";
import { cn } from "../../../ui/cn.ts";
import { groupWords, repeatWords, stepKindWords, type StepChange } from "../text.ts";

export function ProblemMark({ problem }: { problem: WorkflowProblem }) {
  return <span aria-hidden="true">{problem.severity === "error" ? "✕" : "!"}</span>;
}

export function KindTag({ kind }: { kind: string }) {
  return <span className="shrink-0 rounded-md border border-line bg-bg px-1.5 py-0.5 text-meta font-normal text-muted">{stepKindWords(kind)}</span>;
}

export function NumberDot({ number, selected }: { number: number; selected: boolean }) {
  return <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full text-meta font-medium", selected ? "bg-clay text-on-clay" : "bg-bg text-muted ring-1 ring-line")}>{number}</span>;
}

function StepCard({ step, number, selected, problems, change, lastLine = "", onSelect }: { step: WorkflowOutlineStep; number: number; selected: boolean; problems: readonly WorkflowProblem[]; change?: StepChange; lastLine?: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-current={selected ? "step" : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg border bg-surface px-2.5 py-2 text-left outline-offset-2 outline-clay focus-visible:outline-2",
        selected ? "border-clay bg-clay-soft" : change === "new" ? "border-dashed border-allow bg-allow-soft" : change === "changed" ? "border-clay" : "border-line hover:border-line-strong",
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        <NumberDot number={number} selected={selected} />
        <span className="min-w-0 flex-1 wrap-anywhere">
          {step.title}
          {step.item ? (
            <span className="ml-2 font-normal">
              <Code tone="muted">{step.item}</Code>
            </span>
          ) : null}
        </span>
        <KindTag kind={step.kind} />
        {change === undefined ? null : <span className={cn("shrink-0 text-meta", change === "new" ? "text-allow" : "text-clay-ink")}>{change}</span>}
      </span>
      {step.for_each ? <span className="pl-7 text-meta text-muted wrap-anywhere">↻ {repeatWords(step.for_each)}</span> : null}
      {step.condition ? (
        <span className="pl-7 text-meta text-muted wrap-anywhere">
          if <Code tone="muted">{step.condition}</Code>
        </span>
      ) : null}
      {lastLine === "" ? null : (
        <span className="pl-7 text-meta text-muted wrap-anywhere">
          <span className="text-faint">Last run:</span> {lastLine}
        </span>
      )}
      {problems.map((problem, at) => (
        <span key={at} className={cn("pl-7 text-meta wrap-anywhere", problem.severity === "error" ? "text-deny" : "text-wait")}>
          <ProblemMark problem={problem} /> {problem.message}
        </span>
      ))}
    </button>
  );
}

/** The steps in order. Steps that run at the same time sit in one dashed box: the first of them carries its title and count, and the box is drawn around them by their borders. */
export function Outline({ steps, selected, problemsOf, changes, lastLineOf, onSelect }: { steps: readonly WorkflowOutlineStep[]; selected: string | null; problemsOf: (step: WorkflowOutlineStep) => WorkflowProblem[]; changes?: ReadonlyMap<string, StepChange>; lastLineOf?: (step: WorkflowOutlineStep) => string; onSelect: (step: WorkflowOutlineStep) => void }) {
  if (steps.length === 0) return <p className="text-sm text-muted">No steps found in the code.</p>;
  return (
    <ol aria-label="Outline" className="flex flex-col">
      {steps.map((step, at) => {
        const group = step.group ?? null;
        const before = at === 0 ? null : (steps[at - 1]?.group ?? null);
        const after = steps[at + 1]?.group ?? null;
        const first = group !== null && group !== before;
        const last = group !== null && group !== after;
        const size = first ? steps.slice(at).findIndex((other) => (other.group ?? null) !== group) : 0;
        const count = first ? (size < 0 ? steps.length - at : size) : 0;
        return (
          <li key={step.id} className="flex flex-col">
            {at === 0 || (group !== null && !first) ? null : <span aria-hidden="true" className="mx-auto h-3 w-px bg-line-strong" />}
            <div className={cn(group !== null && "flex flex-col gap-1.5 border-x border-dashed border-line-strong px-2 pb-1.5", first && "rounded-t-lg border-t pt-2", last && "rounded-b-lg border-b")}>
              {first ? (
                <span className="flex flex-wrap items-center gap-x-2 px-1 text-meta text-muted">
                  <span className="font-medium text-ink">{groupWords(step)}</span>
                  <span className="text-faint">· these {count} run at the same time</span>
                </span>
              ) : null}
              <StepCard step={step} number={at + 1} selected={selected === step.id} problems={problemsOf(step)} change={changes?.get(step.id)} lastLine={lastLineOf?.(step)} onSelect={() => onSelect(step)} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
