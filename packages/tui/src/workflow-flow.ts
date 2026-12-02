import type { WorkflowOutlineStep } from "@golem/client";
import { endWords, loopWords, nextWords, stepKindWords, stepOutputLine, stepTook, stepWords } from "@golem/view";

import type { McpManagerLine } from "./mcp-manager.ts";
import type { WorkflowStepInfo } from "./workflow-run-manager.ts";

/**
 * The flow of a workflow in the terminal (3.15.8): what the web page shows on the left, "How it runs". One step is its
 * mark, its name and, at the right, its kind; under it what it does, dim. A loop is one frame around its steps, and
 * the two ends (Finish, Give up) stand as the code has them. What happens after a step is a dim line with an arrow.
 * With a run, the running step is lit and shows the model's last line and the time; a step that finished keeps one line.
 * Pure: the words come from `@golem/view`, the outline from `workflow.get`.
 */

type Mark = NonNullable<McpManagerLine["mark"]>;

const NOT_RUN: Mark = { text: "○", tone: "off" };

/** How a step of the last run is marked. */
function markOf(status: string | null): Mark {
  if (status === "running") return { text: "▶", tone: "wait" };
  if (status === "waiting" || status === "in_doubt") return { text: "!", tone: "wait" };
  if (status === "done") return { text: "✔", tone: "ok" };
  if (status === "failed") return { text: "✘", tone: "bad" };
  return NOT_RUN;
}

/** The run's rows that belong to an outline step: by key when the code gives one, else by title (or the other titles it may give). */
function ranOf(step: WorkflowOutlineStep, run: readonly WorkflowStepInfo[]): WorkflowStepInfo[] {
  const titles = new Set([step.title, ...(step.title_later ?? [])]);
  const key = step.key;
  return run.filter((row) => (key !== null && key !== undefined ? row.key === key || row.key.startsWith(`${key}:`) : titles.has(row.title)));
}

/** The row to show for a step: the one going now, else one that failed, else the newest that is done. */
function pickRan(rows: readonly WorkflowStepInfo[]): WorkflowStepInfo | null {
  for (const status of ["running", "waiting", "in_doubt", "failed"]) {
    const found = rows.find((row) => row.status === status);
    if (found !== undefined) return found;
  }
  return [...rows].reverse().find((row) => row.status === "done") ?? rows.at(-1) ?? null;
}

function lastLineOf(text: string | null | undefined): string {
  const lines = (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.at(-1) ?? "";
}

function fit(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** `title` at the left and `right` at the right of `width` columns. */
function spread(title: string, right: string, width: number): string {
  const room = Math.max(1, width);
  if (right === "") return fit(title, room);
  const gap = 2;
  const left = fit(title, Math.max(1, room - right.length - gap));
  return `${left}${" ".repeat(Math.max(gap, room - left.length - right.length))}${right}`;
}

/** The lines of one step: its name with kind (and time), what it does, what the run says, what comes next. */
function stepLines(step: WorkflowOutlineStep, run: readonly WorkflowStepInfo[] | null, indent: string, columns: number, now: number): McpManagerLine[] {
  const ran = run === null ? null : pickRan(ranOf(step, run));
  const kind = step.kind === "end" ? "End" : stepKindWords(step.kind);
  const took = ran === null ? "" : stepTook(ran, now);
  // The mark takes two columns after the indent.
  const width = Math.max(10, columns - indent.length - 2);
  const lines: McpManagerLine[] = [
    { prefix: indent, mark: markOf(ran?.status ?? null), text: spread(step.title, [kind, took].filter((part) => part !== "").join("  "), width), bold: ran?.status === "running" },
  ];
  const under = `${indent}  `;
  const says = step.kind === "end" ? endWords(step) : step.does;
  if (says) lines.push({ prefix: under, text: says, dim: true });
  if (ran !== null) {
    if (ran.status === "running" || ran.status === "waiting") {
      const text = lastLineOf(ran.progress);
      lines.push({ prefix: under, text: text === "" ? stepWords(ran.status) : text });
    } else if (ran.status === "failed") {
      lines.push({ prefix: under, text: lastLineOf(ran.error) || stepWords("failed"), mark: { text: "✘", tone: "bad" } });
    } else if (ran.status === "done") {
      const out = stepOutputLine(ran);
      if (out !== "") lines.push({ prefix: under, text: out });
    }
  }
  for (const next of nextWords(step.next)) lines.push({ prefix: under, text: `→ ${next}`, dim: true });
  return lines;
}

/** The lines of the flow, without a title: the steps in file order, each loop as one frame under its words. */
export function flowLines(steps: readonly WorkflowOutlineStep[], run: readonly WorkflowStepInfo[] | null, columns: number, now: number): McpManagerLine[] {
  const lines: McpManagerLine[] = [];
  let at = 0;
  while (at < steps.length) {
    const step = steps[at];
    if (step === undefined) break;
    const frame = loopWords(step.loop);
    if (frame === null) {
      lines.push(...stepLines(step, run, "  ", columns, now));
      at += 1;
      continue;
    }
    const loopId = step.loop?.id;
    lines.push({ prefix: "  ╭ ", text: frame, bold: true });
    while (at < steps.length && steps[at]?.loop?.id === loopId) {
      const member = steps[at];
      if (member !== undefined) lines.push(...stepLines(member, run, "  │ ", columns, now));
      at += 1;
    }
    lines.push({ prefix: "  ╰", text: "" });
  }
  return lines;
}
