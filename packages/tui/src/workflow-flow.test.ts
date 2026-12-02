import assert from "node:assert/strict";
import { test } from "node:test";

import type { RunInfo, WorkflowEntryInfo, WorkflowOutlineStep } from "@golem/client";

import { flowLines } from "./workflow-flow.ts";
import type { WorkflowStepInfo } from "./workflow-run-manager.ts";
import {
  layoutWorkflowsManager,
  openWorkflowsManager,
  pressWorkflowsManager,
  workflowsManagerKeyOf,
  type WorkflowDetailData,
  type WorkflowsManagerState,
} from "./workflows-manager.ts";

const LOOP = { id: "loop-1", title: "Up to 2 tries", lines: [130, 146] };

/** `draft_stories` as the daemon's outline reads it (newmonday, golem/workflows/draft_stories.py). */
const DRAFT_STORIES = [
  { id: "code-1", kind: "code", title: "Take the inputs", lines: [128, 128], key: null, does: null, title_later: [], end: null, loop: null, next: [] },
  { id: "stories", kind: "llm", title: "Draft the stories", lines: [130, 138], key: "stories", does: null, title_later: ["Draft the stories again"], end: null, loop: LOOP, next: [{ when: "error", to: "next_try" }] },
  { id: "code-2", kind: "code", title: "Problems", lines: [143, 143], key: null, does: null, title_later: [], end: null, loop: LOOP, next: [{ when: "not wrong", to: "finish" }, { when: "else", to: "next_try" }] },
  { id: "end:finish", kind: "end", title: "Finish", lines: [145, 145], key: null, does: null, title_later: [], end: "finish", loop: null, next: [] },
  { id: "end:give-up", kind: "end", title: "Give up", lines: [147, 147], key: null, does: "the stories do not fit the schema: {last}", title_later: [], end: "fail", loop: null, next: [] },
] as unknown as WorkflowOutlineStep[];

const NOW = Date.parse("2026-12-02T10:00:30Z");
const text = (lines: ReturnType<typeof flowLines>) => lines.map((line) => `${line.prefix ?? ""}${line.mark ? `${line.mark.text} ` : ""}${line.text}`.trimEnd());

test("draft_stories reads as the web flow: names, kind at the right, a loop as one frame, two ends", () => {
  assert.deepEqual(text(flowLines(DRAFT_STORIES, null, 60, NOW)), [
    "  ○ Take the inputs                                     Code",
    "  ╭ Up to 2 tries",
    "  │ ○ Draft the stories                                Model",
    "  │   → If it goes wrong, try again",
    "  │ ○ Problems                                          Code",
    "  │   → If not wrong, finish",
    "  │   → Otherwise, try again",
    "  ╰",
    "  ○ Finish                                               End",
    "    The workflow ends here",
    "  ○ Give up                                              End",
    "    The workflow stops: the stories do not fit the schema: {last}",
  ]);
});

test("a sentence from the code stands dim under the name", () => {
  const steps = [{ id: "a", kind: "step", title: "Read the folder", does: "Lists the files that changed", lines: [1, 1], loop: null, next: [] }] as unknown as WorkflowOutlineStep[];
  const lines = flowLines(steps, null, 60, NOW);
  assert.equal(lines[1]?.text, "Lists the files that changed");
  assert.equal(lines[1]?.dim, true);
});

const RUN = [
  { key: "code-1", kind: "step", title: "Take the inputs", status: "done", started_at: "2026-12-02T10:00:00Z", finished_at: "2026-12-02T10:00:01Z", line: "3 inputs" },
  { key: "stories", kind: "llm", title: "Draft the stories", status: "running", started_at: "2026-12-02T10:00:01Z", progress: "Drafting story 1\nStory 2: the migration at the bank" },
] as unknown as WorkflowStepInfo[];

test("a running workflow lights the running step with the model's last line and the time; a finished step keeps one line", () => {
  const lines = flowLines(DRAFT_STORIES, RUN, 60, NOW);
  const shown = text(lines);
  assert.equal(shown[0], "  ✔ Take the inputs                                 Code  1s");
  assert.equal(shown[1], "    3 inputs");
  const running = lines.find((line) => line.text.startsWith("Draft the stories"));
  assert.equal(running?.mark?.text, "▶");
  assert.equal(running?.bold, true);
  assert.ok(running?.text.endsWith("Model  29s"));
  assert.ok(shown.includes("  │   Story 2: the migration at the bank"));
  assert.ok(shown.some((line) => line.includes("○ Problems")));
});

test("a failed step shows the last line of its error", () => {
  const failed = [{ key: "stories", kind: "llm", title: "Draft the stories", status: "failed", error: "Traceback\nValueError: no stories" }] as unknown as WorkflowStepInfo[];
  const shown = text(flowLines(DRAFT_STORIES, failed, 60, NOW));
  assert.ok(shown.some((line) => line.includes("✘ Draft the stories")));
  assert.ok(shown.includes("  │   ✘ ValueError: no stories"));});

test("a narrow terminal cuts the name, not the kind", () => {
  const steps = [{ id: "a", kind: "llm", title: "A very long name for a step that goes on", lines: [1, 1], loop: null, next: [] }] as unknown as WorkflowOutlineStep[];
  const [line] = flowLines(steps, null, 30, NOW);
  assert.ok(line?.text.endsWith("  Model"));
  assert.ok((line?.prefix?.length ?? 0) + 2 + (line?.text.length ?? 0) <= 30);
});

const entry = { id: "/w/draft_stories.py::draft_stories", name: "draft_stories", path: "/w/draft_stories.py", state: "ok", project: "/repo", description: "Stories from a CV.", inputs: [], trigger: null } as unknown as WorkflowEntryInfo;
const broken = { ...entry, id: "/w/b.py::b", name: "b", state: "broken", error: "boom" } as WorkflowEntryInfo;
const untrusted = { ...entry, id: "/w/u.py::u", name: "u", state: "untrusted" } as WorkflowEntryInfo;
const LIST = { workflows: [entry, broken, untrusted], error: null };
const DETAIL = { id: entry.id, steps: DRAFT_STORIES, lastRun: null, error: null } as WorkflowDetailData;
const RUNS = [{ session_id: "s", status: "succeeded", kind: "workflow", origin: "workflow:draft_stories", workflow_run_id: "wr1", workflow_id: entry.id }] as unknown as RunInfo[];

function press(state: WorkflowsManagerState, key: Parameters<typeof pressWorkflowsManager>[2], rows = 40, runs = RUNS) {
  return pressWorkflowsManager(state, LIST.workflows, key, runs, { detail: DETAIL, rows, columns: 70 });
}
const screen = (state: WorkflowsManagerState, rows = 40, detail: WorkflowDetailData | null = DETAIL) =>
  layoutWorkflowsManager({ state, list: LIST, columns: 70, rows, detail, runs: RUNS, now: NOW }).map((line) => `${line.prefix ?? ""}${line.mark ? `${line.mark.text} ` : ""}${line.text}`.trimEnd());

test("f opens the flow of the picked workflow; the screen is the title, the sentence, How it runs and the steps", () => {
  assert.equal(workflowsManagerKeyOf({ name: null, input: "f", ctrl: false, meta: false } as never), "flow");
  const opened = press(openWorkflowsManager(), "flow");
  assert.deepEqual(opened.state.view, { kind: "flow", id: entry.id, name: "draft_stories", scroll: 0 });
  assert.deepEqual(screen(opened.state), [
    "draft_stories",
    "Stories from a CV.",
    "",
    "How it runs",
    "  ○ Take the inputs                                               Code",
    "  ╭ Up to 2 tries",
    "  │ ○ Draft the stories                                          Model",
    "  │   → If it goes wrong, try again",
    "  │ ○ Problems                                                    Code",
    "  │   → If not wrong, finish",
    "  │   → Otherwise, try again",
    "  ╰",
    "  ○ Finish                                                         End",
    "    The workflow ends here",
    "  ○ Give up                                                        End",
    "    The workflow stops: the stories do not fit the schema: {last}",
    "",
    "↑/↓ to scroll · e edit · Enter last run · Esc to go back",
  ]);
});

test("while the outline is read the flow says so; Esc goes back to the list on the same workflow", () => {
  const opened = press(openWorkflowsManager(), "flow").state;
  assert.ok(screen(opened, 10, null).includes("reading the file…"));
  const back = press(opened, "back");
  assert.deepEqual(back.state.view, { kind: "list", selected: 0 });
});

test("up and down scroll the flow and stop at the end; Enter opens the last run, e the file", () => {
  const opened = press(openWorkflowsManager(), "flow", 12).state;
  const down = press(press(opened, "down", 12).state, "down", 12).state;
  assert.equal(down.view.kind === "flow" ? down.view.scroll : -1, 2);
  let end = down;
  for (let i = 0; i < 40; i += 1) end = press(end, "down", 12).state;
  const last = end.view.kind === "flow" ? end.view.scroll : -1;
  assert.equal(screen(end, 12, DETAIL).at(-3), "    The workflow stops: the stories do not fit the schema: {last}");
  const up = press(end, "up", 12).state.view;
  assert.equal(up.kind === "flow" ? up.scroll : -1, last - 1);
  assert.deepEqual(press(opened, "enter").action, { kind: "open-run", workflowRunId: "wr1" });
  assert.deepEqual(press(opened, "enter", 40, []).action, { kind: "none" });
  assert.deepEqual(press(opened, "edit").action, { kind: "edit", path: "/w/draft_stories.py", name: "draft_stories" });
});

test("a broken or untrusted workflow has no flow, and the notice says why", () => {
  const onBroken = pressWorkflowsManager({ open: true, view: { kind: "list", selected: 1 } }, LIST.workflows, "flow", RUNS);
  assert.equal(onBroken.state.view.kind, "list");
  assert.match(String((onBroken.state.view as { notice?: string }).notice), /does not load, so there is no flow/);
  const onUntrusted = pressWorkflowsManager({ open: true, view: { kind: "list", selected: 2 } }, LIST.workflows, "flow", RUNS);
  assert.match(String((onUntrusted.state.view as { notice?: string }).notice), /Not trusted/);
});
