import { foldSteps, repeatCount, stepOutputLine, stepTook, type RunStepRow } from "@golem/view";
import type { ReactNode } from "react";
import type { WorkflowOutlineStep, WorkflowReadOutputResult, WorkflowRunInfo, WorkflowStepInfo } from "../../../store/workflows.ts";
import { Button } from "../../../ui/button.tsx";
import { cn } from "../../../ui/cn.ts";
import { RunResult } from "../../runs/run-result.tsx";
import { money } from "../../runs/workflow-run-view.tsx";
import { firstLine, triesAreShown } from "./run-follow.ts";

/** A thin bar: filled to `done` of `total`, or, with no total, a short piece that pulses (nothing says how far it is). */
export function ThinBar({ label, done, total, tone = "clay", valueText }: { label: string; done?: number; total?: number; tone?: "clay" | "allow" | "deny"; valueText?: string }) {
  const known = done !== undefined && total !== undefined && total > 0;
  const fill = tone === "deny" ? "bg-deny" : tone === "allow" ? "bg-allow" : "bg-clay";
  return known ? (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={valueText} className="h-1 overflow-hidden bg-line">
      <div className={cn("h-full rounded-full", fill)} style={{ width: `${Math.min(100, Math.round((done / total) * 100))}%` }} />
    </div>
  ) : (
    <div role="progressbar" aria-label={label} aria-valuetext={valueText ?? "Working"} className="h-1 overflow-hidden bg-line">
      <div className={cn("h-full w-1/3 animate-pulse rounded-full motion-reduce:animate-none", fill)} />
    </div>
  );
}

const MODEL_KINDS: readonly string[] = ["llm", "agent", "skill"];

/** The last lines of a text, as many as `count`. */
function lastLines(text: string, count: number): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(-count);
}

/** The small box of a model step that runs: which try, which model, the time, a bar, and the end of the text so far. */
function LiveBox({ given, tryWord, now }: { given: WorkflowStepInfo; tryWord: string | null; now: number }) {
  const lines = lastLines(given.progress ?? "", 4);
  const who = given.model === null || given.model === undefined || given.model === "" ? "The model" : given.model;
  const label = `${tryWord === null ? "" : `${tryWord} · `}${who} is writing`;
  return (
    <div role="group" aria-label={label} className="flex flex-col overflow-hidden rounded-lg border border-clay bg-bg text-meta">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <span aria-hidden="true" className="size-3 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-clay motion-reduce:animate-none" />
        <span className="min-w-0 flex-1">
          {tryWord === null ? null : <b className="font-semibold">{tryWord} · </b>}
          <span className="wrap-anywhere">{who} is writing</span>
        </span>
        <span className="shrink-0 text-muted tabular-nums">{stepTook(given, now)}</span>
      </div>
      <ThinBar label={`${given.title}, working`} />
      <div aria-live="polite" aria-label="The text so far" className="flex flex-col gap-px px-2.5 py-1.5 pl-7 text-muted">
        {lines.map((line, at) => (
          <span key={`${at}:${line}`} className="wrap-anywhere">
            <span aria-hidden="true" className="text-faint">+ </span>
            {line}
          </span>
        ))}
      </div>
    </div>
  );
}

type Tone = "ok" | "warn" | "bad" | "plain";

const MARK: Record<Tone, string> = { ok: "text-allow", warn: "text-wait", bad: "text-deny", plain: "text-faint" };

/** One quiet line: a mark, then its parts joined by dots. */
function Line({ tone, glyph, parts, spinning = false }: { tone: Tone; glyph: string; parts: readonly (string | null | undefined)[]; spinning?: boolean }) {
  const shown = parts.filter((part): part is string => part !== null && part !== undefined && part !== "");
  const [head, ...rest] = shown;
  return (
    <li className="flex items-baseline gap-1.5 text-meta text-muted">
      {spinning ? (
        <span aria-hidden="true" className="size-3 shrink-0 translate-y-0.5 animate-spin rounded-full border-2 border-line-strong border-t-clay motion-reduce:animate-none" />
      ) : (
        <span aria-hidden="true" className={cn("w-3 shrink-0 text-center font-semibold", MARK[tone])}>
          {glyph}
        </span>
      )}
      <span className="min-w-0 wrap-anywhere">
        {head === undefined ? null : <em className={cn("not-italic", tone === "bad" ? "text-deny" : "text-ink-soft")}>{head}</em>}
        {rest.map((part, at) => (
          <span key={at}>
            {" · "}
            {part}
          </span>
        ))}
      </span>
    </li>
  );
}

/** The time, then the cost, of a step that has them. Tokens are not in what the daemon sends of a step. */
function usedParts(given: WorkflowStepInfo, now: number): string[] {
  const took = stepTook(given, now);
  return [took, given.cost_usd === null || given.cost_usd === undefined ? "" : money(given.cost_usd)].filter((part) => part !== "");
}

/** What one step of the run says on one line, by its state. */
function oneLine(given: WorkflowStepInfo, tryWord: string | null, now: number): ReactNode {
  const key = given.key;
  if (given.status === "failed" || given.status === "in_doubt") {
    return <Line key={key} tone="bad" glyph="✕" parts={[tryWord, given.error === null || given.error === undefined || given.error === "" ? (given.status === "failed" ? "It failed" : "It is in doubt") : firstLine(given.error)]} />;
  }
  if (given.status === "waiting") return <Line key={key} tone="warn" glyph="!" parts={[tryWord, "Waits for you"]} />;
  if (given.status === "skipped") return <Line key={key} tone="plain" glyph="–" parts={[tryWord, "Skipped"]} />;
  if (given.status === "running") return <Line key={key} tone="plain" glyph="" spinning parts={[tryWord, given.item, "Working", stepTook(given, now)]} />;
  const output = stepOutputLine(given);
  return <Line key={key} tone="ok" glyph="✓" parts={[tryWord, given.item, output === "" ? "Done" : output, ...usedParts(given, now)]} />;
}

/**
 * What a run says under a step of the flow. A model step that runs shows a small box with its text so far; a step that is
 * over keeps one line (the try, its result, the time and the cost); a step that ran again keeps one line for each try; the
 * items of a repeating step are one line that counts them, with a line for each that works or failed.
 */
export function StepRunLines({ step, given, now }: { step: WorkflowOutlineStep; given: readonly WorkflowStepInfo[]; now: number }) {
  if (given.length === 0) return null;
  const rows = foldSteps(given);
  const numbered = triesAreShown(step) || given.length > 1;
  const tryOf = (one: WorkflowStepInfo) => (numbered && !one.item ? `Try ${given.indexOf(one) + 1}` : null);
  const boxes = rows.flatMap((row) => (row.kind === "step" ? [row.step] : []).filter((one) => one.status === "running" && MODEL_KINDS.includes(one.kind)));
  const lines = rows.flatMap((row: RunStepRow<WorkflowStepInfo>) => {
    if (row.kind === "step") return row.step.status === "running" && MODEL_KINDS.includes(row.step.kind) ? [] : [oneLine(row.step, tryOf(row.step), now)];
    const open = row.items.filter((one) => one.status === "running" || one.status === "waiting" || one.status === "failed" || one.status === "in_doubt");
    return [<Line key={`count:${row.title}`} tone={row.state === "failed" ? "bad" : row.state === "done" ? "ok" : "plain"} glyph={row.state === "failed" ? "✕" : row.state === "done" ? "✓" : "…"} parts={[repeatCount(row), `${row.items.length} ${row.items.length === 1 ? "item" : "items"} so far`]} />, ...open.map((one) => oneLine(one, null, now))];
  });
  return (
    <div className="mt-1 flex flex-col gap-1.5 pl-10" data-run-of={step.id}>
      {boxes.map((one) => (
        <LiveBox key={one.key} given={one} tryWord={tryOf(one)} now={now} />
      ))}
      {lines.length === 0 ? null : (
        <ul aria-label={`What the run did in ${step.title}`} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {lines}
        </ul>
      )}
    </div>
  );
}

/** The result of a run that is done, under the flow: by its kind, with the way to the run and to run it again. */
export function RunResultBox({ run, steps, onOpenRun, onRunAgain, onReadOutput }: { run: WorkflowRunInfo; steps: readonly WorkflowStepInfo[]; onOpenRun?: () => void; onRunAgain?: () => void; onReadOutput?: (index: number) => Promise<WorkflowReadOutputResult> }) {
  if (run.status !== "done") return null;
  const summary = run.summary ?? null;
  return (
    <section aria-label="Result of the run" className="mt-3 flex flex-col gap-2 rounded-xl border border-allow bg-surface p-3.5">
      <h3 className="m-0 text-sm font-semibold">Result</h3>
      {summary === null || summary === "" ? null : <p className="m-0 text-sm text-muted">{summary}</p>}
      <RunResult run={run} steps={steps} onReadOutput={onReadOutput ?? (() => Promise.reject(new Error("The file cannot be read here.")))} />
      <div className="flex flex-wrap items-center gap-2">
        {onOpenRun === undefined ? null : (
          <Button size="sm" onClick={onOpenRun}>
            Open the run ↗
          </Button>
        )}
        {onRunAgain === undefined ? null : (
          <Button size="sm" kind="ghost" onClick={onRunAgain}>
            Run again
          </Button>
        )}
      </div>
    </section>
  );
}
