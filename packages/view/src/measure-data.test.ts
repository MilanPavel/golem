import assert from "node:assert/strict";
import { test } from "node:test";

import type { EvalDataMeasurement, EvalDataSummary } from "@golem/client";

import { dataList, dataResult, dataStoppedView, foldDataEval, lastDataLine, questionLines } from "./measure-data.ts";

const NOW = new Date("2026-11-29T16:00:00");
const ARM = [{ name: "local-32k", model: "qwen3:14b" }];
const M: EvalDataMeasurement = {
  id: "d1",
  arms: ARM,
  who: "both",
  state: "done",
  started_at: "2026-11-28T14:20:00",
  ended_at: "2026-11-28T14:31:40",
  golem_version: "0.42",
  questions: [
    { name: "a", category: "filter", text: "Q a", source: "shop", kind: "number", expected: ["1"] },
    { name: "b", category: "ratios", text: "Q b", source: "shop", kind: "refusal" },
  ],
  runs: [
    { arm: "local-32k", way: "chat", question: "a", end: "completed", right: true, said: "1" },
    { arm: "local-32k", way: "chat", question: "b", end: "completed", right: false, said: "5", note: "guessed" },
    { arm: "local-32k", way: "analyst", question: "a", end: "completed", right: true, said: "1" },
    { arm: "local-32k", way: "analyst", question: "b", end: "completed", right: true, said: "none" },
  ],
  scores: [
    { arm: "local-32k", way: "chat", right: 1, total: 2, queries_per_answer: 1.26, fixed: 2, median_seconds: 75 },
    { arm: "local-32k", way: "analyst", right: 2, total: 2 },
  ],
  changes: [
    { arm: "local-32k", way: "chat", against: "x", against_at: "2026-11-27T10:00:00", before_right: 2, before_total: 2, worse: ["b"], better: [] },
    { arm: "local-32k", way: "analyst", against: "x", against_at: "2026-11-27T10:00:00", before_right: 1, before_total: 2, better: ["b"], pinned: true },
  ],
};

test("a result has tiles, a comparison per way, categories and rows with two answer cells", () => {
  const panel = dataResult(M, NOW).panels[0];
  assert.ok(panel);
  const chat = panel.ways[0];
  assert.deepEqual(chat?.tiles.map((t) => t.value), ["1 / 2", "1.3", "2", "1 min 15 s"]);
  assert.equal(chat?.compare?.tone, "bad");
  assert.match(chat?.compare?.title ?? "", /^1 fewer right than 27 Nov$/);
  assert.match(chat?.compare?.detail ?? "", /Worse: ratios · b\. Better: none\./);
  const analyst = panel.ways[1];
  assert.equal(analyst?.compare?.tone, "ok");
  assert.match(analyst?.compare?.title ?? "", /1 more right than the baseline of 27 Nov/);
  assert.deepEqual(chat?.categories.map((c) => `${c.name} ${c.right}/${c.total}`), ["filter 1/1", "ratios 0/1"]);
  assert.equal(panel.rows[1]?.cells.length, 2);
  assert.equal(panel.rows[1]?.cells[0]?.said, "5 (guessed)");
  assert.equal(panel.rows[1]?.wrong, true);
  assert.equal(panel.rows[1]?.expected, "says it cannot see the rows");
});

test("the list says the score, and the last line names the newest finished one", () => {
  const items: EvalDataSummary[] = [{ id: "d1", arms: ARM, who: "chat", state: "done", started_at: "2026-11-27T10:00:00", runs_played: 30, runs_total: 30, scores: [{ arm: "local-32k", way: "chat", right: 26, total: 30 }], pinned: true }];
  assert.match(dataList(items, NOW)[0]?.note ?? "", /26 of 30 right · baseline/);
  assert.equal(lastDataLine(items, NOW), "Last: 27 Nov · qwen3:14b · 26 of 30 right");
  assert.equal(lastDataLine([], NOW), null);
});

test("questions are read as category, text, kind and why", () => {
  assert.equal(questionLines(M.questions)[1]?.expects, "no number: it says it cannot see the rows");
});

test("progress folds into a data measurement, and the end clears what did not play", () => {
  const started = foldDataEval(null, { kind: "started", started: { id: "d2", arms: ARM, started_at: "2026-11-29T10:00:00", total: 2 } });
  assert.equal(started?.state, "running");
  const progressed = foldDataEval(started, { kind: "progress", progress: { id: "d2", arm: "local-32k", ask: "a", mode: "on", index: 1, total: 2, elapsed: 3, state: "running" } });
  assert.deepEqual(progressed?.runs[0], { arm: "local-32k", way: "analyst", question: "a", end: "running" });
  const ended = foldDataEval(progressed, { kind: "ended", ended: { id: "d2", state: "stopped", stop_reason: "stopped by you" } });
  assert.equal(ended?.runs[0]?.end, "not_run");
  assert.match(dataStoppedView(ended as EvalDataMeasurement).title, /Stopped after 0 of 1 answers/);
});
