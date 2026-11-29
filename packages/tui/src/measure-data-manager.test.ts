import assert from "node:assert/strict";
import { test } from "node:test";

import type { EvalDataMeasurement, EvalDataSummary, EvalPlanArm } from "@golem/client";

import { measureKeyOf, openMeasure, pressMeasure, layoutMeasure, type MeasureData, type MeasureKey, type MeasureState } from "./measure-manager.ts";

const NOW = new Date("2026-11-29T16:00:00");
const ARMS: EvalPlanArm[] = [
  { name: "local-32k", label: "Local, 32K window", kind: "local", tier: "local", model: "ollama/qwen3:14b", window: 32768, asks: 5, minutes: 12, verdict: "fits", needed_gb: 10, ram_gb: 36, free_gb: 24 },
  { name: "budget", label: "Budget cloud", kind: "cloud", tier: "budget", model: "claude-haiku-5-5", window: 32768, asks: 5, minutes: 5, cost_usd: 0.2 },
];
const QUESTIONS: EvalDataMeasurement["questions"] = [
  { name: "orders-2025", category: "count and sum", text: "How many orders were placed in 2025?", source: "shop", kind: "number", expected: ["2 614"], why: "The plain case", check_sql: "select 1" },
  { name: "avg-order", category: "ratios", text: "Average order value in 2025?", source: "shop", kind: "number", expected: ["87.31"], why: "Refunds", check_sql: "select 2" },
];
const ARM = [{ name: "local-32k", model: "qwen3:14b" }];
const DONE: EvalDataMeasurement = {
  id: "d1",
  arms: ARM,
  who: "chat",
  state: "done",
  started_at: "2026-11-28T14:20:00",
  ended_at: "2026-11-28T14:31:00",
  questions: QUESTIONS,
  runs: [
    { arm: "local-32k", way: "chat", question: "orders-2025", end: "completed", right: true, said: "2 614", seconds: 9, queries: [{ sql: "select count(*)", rows: 1 }] },
    { arm: "local-32k", way: "chat", question: "avg-order", end: "completed", right: false, said: "84.02", seconds: 24, queries: [{ sql: "select avg(x)", error: "no column x" }] },
  ],
  scores: [{ arm: "local-32k", way: "chat", right: 1, total: 2, queries_per_answer: 1, fixed: 0, median_seconds: 16 }],
  changes: [{ arm: "local-32k", way: "chat", against: "d0", against_at: "2026-11-27T10:00:00", before_right: 2, before_total: 2, worse: ["avg-order"], better: [] }],
};
const HISTORY: EvalDataSummary[] = [{ id: "d1", arms: ARM, who: "chat", state: "done", started_at: "2026-11-28T14:20:00", runs_played: 2, runs_total: 2, scores: [{ arm: "local-32k", way: "chat", right: 1, total: 2 }] }];

const data = (over: Partial<MeasureData> = {}): MeasureData => ({ plan: { arms: ARMS, running: null }, list: [], measurement: null, live: null, error: null, busy: false, dataPlan: { arms: ARMS, questions: QUESTIONS, running: null }, dataList: HISTORY, dataMeasurement: null, ...over });

function press(state: MeasureState, d: MeasureData, ...keys: MeasureKey[]) {
  let current = state;
  let action: ReturnType<typeof pressMeasure>["action"] = { kind: "none" };
  for (const key of keys) {
    const next = pressMeasure(current, d, key, NOW);
    current = next.state;
    action = next.action;
  }
  return { state: current, action };
}

const lines = (state: MeasureState, d: MeasureData): string[] => layoutMeasure({ state, data: d, columns: 140, rows: 60, now: NOW }).map((line) => line.text);

test("m then d on an arm opens Data, and h goes back to the helper list", () => {
  assert.equal(measureKeyOf({ input: "d", name: null, ctrl: false, meta: false, shift: false } as never), "delete");
  const into = press(openMeasure(), data(), "delete");
  assert.ok(into.state.data !== undefined);
  assert.deepEqual(into.action, { kind: "data-refresh" });
  assert.ok(lines(into.state, data()).some((text) => text.includes("Who answers (w): [The chat]")));
  const back = press(into.state, data(), "helpers");
  assert.equal(back.state.data, undefined);
});

test("on an earlier helper measurement d still deletes", () => {
  const helperData = data({ list: [{ id: "h1", arms: ARM, runs_played: 1, runs_total: 1, started_at: "2026-11-21T09:00:00", state: "done" }] });
  const down = press(openMeasure(), helperData, "down", "down", "delete");
  assert.equal(down.state.data, undefined);
  assert.equal(down.state.list.confirm, "h1");
});

test("start sends the ticked arm and who answers", () => {
  const into = press(openMeasure(), data(), "delete").state;
  const started = press(into, data(), "space", "who", "who", "enter");
  assert.deepEqual(started.action, { kind: "data-start", arms: ["local-32k"], allowTight: false, ownRisk: false, who: "both" });
});

test("the questions list shows the category, the question and why", () => {
  const into = press(openMeasure(), data(), "delete", "asks").state;
  const text = lines(into, data()).join("\n");
  assert.ok(text.includes("count and sum"));
  assert.ok(text.includes("How many orders were placed in 2025?"));
  assert.ok(text.includes("The plain case"));
});

test("open a run: the summary names the comparison, and p pins it", () => {
  const into = press(openMeasure(), data(), "delete", "down", "down").state;
  const opened = press(into, data(), "enter");
  assert.deepEqual(opened.action, { kind: "data-open", id: "d1" });
  const d = data({ dataMeasurement: DONE });
  const text = lines(opened.state, d).join("\n");
  assert.ok(text.includes("1 / 2 right"), text);
  assert.ok(text.includes("1 fewer right than"), text);
  assert.ok(text.includes("ratios · avg order"), text);
  const pinned = press(opened.state, d, "pin");
  assert.deepEqual(pinned.action, { kind: "data-pin", id: "d1", pinned: true });
});

test("the table of questions opens a row with its queries", () => {
  const into = press(openMeasure(), data(), "delete", "down", "down", "enter").state;
  const d = data({ dataMeasurement: DONE });
  const table = press(into, d, "asks", "down", "open").state;
  const text = lines(table, d).join("\n");
  assert.ok(text.includes("✗ 84.02"), text);
  assert.ok(text.includes("Error: no column x"), text);
});

test("delete asks first, then sends the delete", () => {
  const into = press(openMeasure(), data(), "delete", "down", "down", "enter").state;
  const d = data({ dataMeasurement: DONE });
  const asked = press(into, d, "delete");
  assert.equal(asked.action.kind, "none");
  assert.deepEqual(press(asked.state, d, "yes").action, { kind: "data-delete", id: "d1" });
});
