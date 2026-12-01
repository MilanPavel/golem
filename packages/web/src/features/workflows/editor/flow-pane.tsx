import { useEffect, useRef, type ReactNode } from "react";
import type { WorkflowOutlineStep, WorkflowProblem } from "../../../store/workflows.ts";
import { Code } from "../../../ui/code.tsx";
import { cn } from "../../../ui/cn.ts";
import { groupWords, repeatWords, stepKindWords, stepRange, type StepChange } from "../text.ts";

export function ProblemMark({ problem }: { problem: WorkflowProblem }) {
  return <span aria-hidden="true">{problem.severity === "error" ? "✕" : "!"}</span>;
}

/** What a step is, in words: a model call reads "Model call", the rest as the shared words have it. */
export function kindWords(kind: string): string {
  return kind === "llm" ? "Model call" : stepKindWords(kind);
}

/** "12–14", or "12" for a step of one line. Null when the daemon sent no lines. */
export function linesText(step: WorkflowOutlineStep): string | null {
  const range = stepRange(step);
  if (range === null) return null;
  return range[0] === range[1] ? `${range[0]}` : `${range[0]}–${range[1]}`;
}

/** The round mark on the line: clay for a call to a model, a ring for the rest, red for a step with a problem. */
function Node({ step, problems, selected }: { step: WorkflowOutlineStep; problems: readonly WorkflowProblem[]; selected: boolean }) {
  const failing = problems.some((problem) => problem.severity === "error");
  const model = step.kind === "llm" || step.kind === "agent" || step.kind === "skill";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative z-10 mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border",
        failing ? "border-deny bg-deny-soft text-deny" : model ? "border-clay bg-clay-soft text-clay-ink" : "border-line-strong bg-surface text-muted",
        selected && !failing && "border-clay",
      )}
    >
      <span className="size-1.5 rounded-full bg-current" />
    </span>
  );
}

type RowProps = {
  step: WorkflowOutlineStep;
  open: boolean;
  last: boolean;
  problems: readonly WorkflowProblem[];
  change?: StepChange;
  lastLine?: string;
  /** What an open step shows. */
  details?: ReactNode;
  onToggle: () => void;
  /** Shows the step's lines in the code. */
  onLines: () => void;
};

/** One step on the line: the mark, the name, its kind and lines, then what it does. Click the row to open it. */
function StepRow({ step, open, last, problems, change, lastLine = "", details, onToggle, onLines }: RowProps) {
  const lines = linesText(step);
  const model = step.kind === "llm" || step.kind === "agent" || step.kind === "skill";
  return (
    <div className={cn("relative flex flex-col rounded-xl", open && "bg-surface ring-1 ring-line", change === "new" && !open && "border border-dashed border-allow bg-allow-soft", change === "changed" && !open && "border border-clay")}>
      {last || open ? null : <span aria-hidden="true" className="absolute top-8 -bottom-2 left-4 w-px bg-line-strong" />}
      <div className="relative">
        <button type="button" aria-expanded={open} aria-current={open ? "step" : undefined} onClick={onToggle} className="flex w-full gap-2.5 rounded-xl px-1.5 py-1.5 text-left outline-offset-2 outline-clay hover:bg-surface focus-visible:outline-2">
          <Node step={step} problems={problems} selected={open} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn("flex items-baseline gap-2", lines === null ? undefined : "pr-18")}>
              <span className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">
                {step.title}
                {step.item ? (
                  <span className="ml-2 font-normal">
                    <Code tone="muted">{step.item}</Code>
                  </span>
                ) : null}
              </span>
              {change === undefined ? null : <span className={cn("shrink-0 text-meta", change === "new" ? "text-allow" : "text-clay-ink")}>{change}</span>}
              <span className={cn("shrink-0 text-meta", model ? "text-clay-ink" : "text-faint")}>{kindWords(step.kind)}</span>
            </span>
            {step.does ? <span className="text-sm text-muted wrap-anywhere">{step.does}</span> : null}
            {step.for_each ? <span className="text-meta text-muted wrap-anywhere">↻ {repeatWords(step.for_each)}</span> : null}
            {step.condition ? (
              <span className="text-meta text-muted wrap-anywhere">
                if <Code tone="muted">{step.condition}</Code>
              </span>
            ) : null}
            {lastLine === "" ? null : (
              <span className="text-meta text-muted wrap-anywhere">
                <span className="text-faint">Last run:</span> {lastLine}
              </span>
            )}
            {problems.map((problem, at) => (
              <span key={at} className={cn("text-meta wrap-anywhere", problem.severity === "error" ? "text-deny" : "text-wait")}>
                <ProblemMark problem={problem} /> {problem.message}
              </span>
            ))}
          </span>
        </button>
        {lines === null ? null : (
          <button
            type="button"
            aria-label={`Show ${lines.includes("–") ? "lines" : "line"} ${lines} in the code`}
            onClick={onLines}
            className="absolute top-1.5 right-1.5 rounded-sm px-1.5 py-px text-faint outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2"
          >
            <Code tone="inherit">{lines}</Code>
          </button>
        )}
      </div>
      {open ? details : null}
    </div>
  );
}

/**
 * The steps in order, on one line with a round mark each. Steps that run at the same time sit in one dashed frame:
 * the first of them carries its title and count, and the frame is drawn around them by their borders.
 */
export function Outline({
  steps,
  selected,
  problemsOf,
  changes,
  lastLineOf,
  detailsOf,
  onToggle,
  onLines,
  reveal,
}: {
  steps: readonly WorkflowOutlineStep[];
  selected: string | null;
  problemsOf: (step: WorkflowOutlineStep) => WorkflowProblem[];
  changes?: ReadonlyMap<string, StepChange>;
  lastLineOf?: (step: WorkflowOutlineStep) => string;
  /** What an open step shows under its row. */
  detailsOf?: (step: WorkflowOutlineStep) => ReactNode;
  onToggle: (step: WorkflowOutlineStep) => void;
  onLines: (step: WorkflowOutlineStep) => void;
  /** Scrolls this step's row into view whenever `nonce` changes. */
  reveal?: { id: string; nonce: number };
}) {
  const list = useRef<HTMLOListElement>(null);
  const nonce = reveal?.nonce;
  const revealId = reveal?.id;
  useEffect(() => {
    if (nonce === undefined || revealId === undefined) return;
    const row = [...(list.current?.querySelectorAll("li[data-step]") ?? [])].find((item) => item.getAttribute("data-step") === revealId);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [nonce, revealId]);
  if (steps.length === 0) return <p className="text-sm text-muted">No steps found in the code.</p>;
  return (
    <ol ref={list} aria-label="Outline" className="flex flex-col gap-2">
      {steps.map((step, at) => {
        const group = step.group ?? null;
        const before = at === 0 ? null : (steps[at - 1]?.group ?? null);
        const after = steps[at + 1]?.group ?? null;
        const first = group !== null && group !== before;
        const last = group !== null && group !== after;
        const size = first ? steps.slice(at).findIndex((other) => (other.group ?? null) !== group) : 0;
        const count = first ? (size < 0 ? steps.length - at : size) : 0;
        return (
          <li key={step.id} data-step={step.id} className="flex flex-col">
            <div className={cn(group !== null && "flex flex-col gap-1.5 border-x border-dashed border-line-strong px-2 pb-1.5", first && "rounded-t-lg border-t pt-2", last && "rounded-b-lg border-b")}>
              {first ? (
                <span className="flex flex-wrap items-center gap-x-2 px-1 text-meta text-muted">
                  <span className="font-medium text-ink">{groupWords(step)}</span>
                  <span className="text-faint">· these {count} run at the same time</span>
                </span>
              ) : null}
              <StepRow
                step={step}
                open={selected === step.id}
                last={at === steps.length - 1}
                problems={problemsOf(step)}
                change={changes?.get(step.id)}
                lastLine={lastLineOf?.(step)}
                details={detailsOf?.(step)}
                onToggle={() => onToggle(step)}
                onLines={() => onLines(step)}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
