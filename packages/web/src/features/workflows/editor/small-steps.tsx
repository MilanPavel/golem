import type { ReactNode } from "react";
import type { WorkflowOutlineStep } from "../../../store/workflows.ts";
import { cn } from "../../../ui/cn.ts";
import { Code } from "../../../ui/code.tsx";
import { smallWords } from "../text.ts";

/** A run of small steps of Python as one quiet line on the rail: a small dot and "2 small steps of Python ▾". A click opens it to one line for each step. */
export function SmallFold({ count, open, last, ran, onToggle, children }: { count: number; open: boolean; last: boolean; ran?: "live" | "quiet"; onToggle: () => void; children?: ReactNode }) {
  return (
    <div className="relative flex flex-col">
      {last ? null : <span aria-hidden="true" data-rail={ran} className={cn("absolute inset-y-0 left-5.25 w-0.5 rounded-xs transition-colors motion-reduce:transition-none", ran === "live" ? "bg-clay" : ran === "quiet" ? "bg-clay/50" : "bg-line")} />}
      <button type="button" data-flow-row="" aria-expanded={open} onClick={onToggle} className="relative flex min-h-8 w-full items-center gap-3.5 rounded-2xl py-0.5 pr-3 pl-1.5 text-left text-meta text-muted outline-offset-2 outline-clay hover:bg-surface/75 hover:text-ink focus-visible:outline-2">
        <span aria-hidden="true" className="relative z-10 flex size-8 shrink-0 items-center justify-center">
          <i className="size-2 rounded-full bg-line-strong" />
        </span>
        <span className="min-w-0 flex-1">
          {smallWords(count)}{" "}
          <span aria-hidden="true" data-caret="" className="inline-block w-3 text-meta">
            {open ? "▾" : "▸"}
          </span>
        </span>
      </button>
      {open ? (
        <ul aria-label={smallWords(count)} className="relative m-0 flex list-none flex-col gap-0.5 p-0">
          {children}
        </ul>
      ) : null}
    </div>
  );
}

/** One small step inside an open fold: what it does, or its line of code as a literal. A click opens it like a step. */
export function SmallLine({ step, open, details, runLines, onToggle }: { step: WorkflowOutlineStep; open: boolean; details?: ReactNode; runLines?: ReactNode; onToggle: () => void }) {
  return (
    <li data-step={step.id} className={cn("flex flex-col rounded-2xl", open && "bg-surface shadow-soft ring-1 ring-line")}>
      <button type="button" data-flow-row="" aria-expanded={open} aria-current={open ? "step" : undefined} onClick={onToggle} className="flex w-full min-w-0 items-baseline gap-2 rounded-2xl py-1 pr-3 pl-13 text-left text-meta text-muted outline-offset-2 outline-clay hover:text-ink focus-visible:outline-2">
        <span className="min-w-0 wrap-anywhere">{step.does ? step.does : <Code tone="muted">{step.title}</Code>}</span>
      </button>
      {runLines}
      {open ? details : null}
    </li>
  );
}
