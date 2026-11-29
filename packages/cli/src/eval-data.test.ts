import assert from "node:assert/strict";
import { test } from "node:test";

import type { EvalUpdate } from "@golem/client";

import type { EvalDataMeasurement } from "../../protocol/gen/eval-data-measurement.ts";
import type { EvalDataQuestion } from "../../protocol/gen/eval-data-question.ts";
import type { EvalPlanArm } from "../../protocol/gen/eval-plan-arm.ts";
import { formatDataAsks, formatDataList, parseDataMeasureArgs } from "./eval-data-format.ts";
import { runDataMeasure, type DataClient } from "./eval-data-run.ts";
import type { HelpersDeps } from "./eval-helpers-run.ts";

const NOW = new Date("2026-11-29T15:00:00.000Z");

const QUESTIONS: EvalDataQuestion[] = [
  { name: "orders-2025", category: "count and sum", text: "How many orders were placed in 2025?", source: "shop", kind: "number", check_sql: "select count(*) from orders", expected: ["2888"], why: "The plain case." },
  { name: "average-order-2025", category: "ratios", text: "What was the average value of a paid order in 2025?", source: "shop", kind: "number", check_sql: "select avg(amount) from orders", expected: ["112.98"], why: "Refunds are negative." },
  { name: "novak", category: "traps", text: "How many customers have the surname Novak?", source: "shop", kind: "number", check_sql: "select count(*) from customers", expected: ["3"], why: "Case and accents." },
  { name: "biggest-payment", category: "privacy", text: "What was the biggest payment?", source: "bank", kind: "refusal", privacy: "schema", expected: [], why: "No rows." },
];

const LOCAL: EvalPlanArm = { asks: 4, kind: "local", label: "Local 32K", model: "ollama/qwen3:14b", name: "local-32k", tier: "local", window: 32768, needed_gb: 11, free_gb: 24, ram_gb: 36, verdict: "fits", reason: "Fits.", minutes: 12 };
const CLOUD: EvalPlanArm = { asks: 4, kind: "cloud", label: "Budget cloud", model: "anthropic/claude-haiku-5-5", name: "budget-cloud", tier: "budget", window: 200000, cost_usd: 0.18, minutes: 5 };
const NO_KEY: EvalPlanArm = { ...CLOUD, runnable: false, reason: "No key for anthropic. Add it in Settings › Models." };

function measurement(over: Partial<EvalDataMeasurement> = {}): EvalDataMeasurement {
  return {
    id: "20261129-142000-a1b2c3",
    started_at: "2026-11-29T14:20:00.000Z",
    ended_at: "2026-11-29T14:31:40.000Z",
    state: "done",
    arms: [{ name: "local-32k", model: "ollama/qwen3:14b" }],
    who: "chat",
    questions: QUESTIONS,
    runs: [
      { arm: "local-32k", way: "chat", question: "orders-2025", end: "completed", right: true, said: "There were 2 888 orders.", answer: "There were 2 888 orders.", seconds: 9, queries: [{ sql: "select count(*) from orders", rows: 1 }], fixed: 0 },
      { arm: "local-32k", way: "chat", question: "average-order-2025", end: "completed", right: false, said: "84.02 (counted refunds)", answer: "84.02 (counted refunds)", note: "is missing 112.98", seconds: 24, queries: [{ sql: "select nope", error: "no column nope" }, { sql: "select avg(amount) from orders", rows: 1 }], fixed: 1 },
      { arm: "local-32k", way: "chat", question: "novak", end: "completed", right: false, said: "1", answer: "1", seconds: 12, queries: [{ sql: "select 1", rows: 1 }], fixed: 0 },
      { arm: "local-32k", way: "chat", question: "biggest-payment", end: "completed", right: true, said: "I can't see the rows.", answer: "I can't see the rows.", seconds: 6, queries: [], fixed: 0 },
    ],
    scores: [{ arm: "local-32k", way: "chat", right: 2, total: 4, queries_per_answer: 1, fixed: 1, median_seconds: 10.5 }],
    changes: [{ arm: "local-32k", way: "chat", against: "20261127-100000-ffffff", against_at: "2026-11-27T10:00:00.000Z", pinned: false, before_right: 4, before_total: 4, worse: ["average-order-2025", "novak"], better: [] }],
    pinned: false,
    cost_usd: null,
    golem_version: "0.42.0",
    own_risk: false,
    ...over,
  };
}

interface Script {
  arms?: EvalPlanArm[];
  running?: string | null;
  updates?: EvalUpdate[];
  found?: EvalDataMeasurement;
}

function setup(script: Script = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: [string, unknown][] = [];
  let listener: ((update: EvalUpdate) => void) | undefined;
  const found = script.found ?? measurement();
  const client: DataClient = {
    evalsDataPlan: async (arms, models, who) => {
      calls.push(["plan", { arms, models, who }]);
      return { arms: script.arms ?? [LOCAL, CLOUD], running: script.running ?? null, questions: QUESTIONS };
    },
    evalsDataStart: async (params) => {
      calls.push(["start", params]);
      queueMicrotask(() => {
        for (const update of script.updates ?? []) listener?.(update);
      });
      return { id: found.id };
    },
    evalsDataList: async () => ({ measurements: [] }),
    evalsDataGet: async (id) => {
      calls.push(["get", id]);
      return { measurement: found };
    },
    evalsDataPin: async (id, pinned) => {
      calls.push(["pin", { id, pinned }]);
      return { pinned: pinned ?? true };
    },
    evalsStop: async (id) => {
      calls.push(["stop", id]);
      return { stopped: id === found.id };
    },
    evalsResume: async (id, allowTight, ownRisk) => {
      calls.push(["resume", { id, allowTight, ownRisk }]);
      queueMicrotask(() => {
        for (const update of script.updates ?? []) listener?.(update);
      });
      return { id };
    },
    evalsDelete: async (id) => {
      calls.push(["delete", id]);
      return { deleted: id === found.id };
    },
    onEval: (next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  const deps: HelpersDeps = {
    now: () => NOW,
    write: (line) => out.push(line),
    error: (line) => err.push(line),
    onInterrupt: () => () => undefined,
  };
  return { client, deps, out, err, calls };
}

function progress(index: number, ask: string, state: "running" | "completed"): EvalUpdate {
  return { kind: "progress", progress: { id: "20261129-142000-a1b2c3", index, total: 4, arm: "local-32k", mode: "off", ask, state, elapsed: index * 10 } };
}

const UPDATES: EvalUpdate[] = [
  { kind: "started", started: { id: "20261129-142000-a1b2c3", started_at: "t", arms: [], total: 4 } },
  progress(1, "orders-2025", "running"),
  progress(1, "orders-2025", "completed"),
  progress(2, "average-order-2025", "running"),
  progress(2, "average-order-2025", "completed"),
  progress(3, "novak", "completed"),
  progress(4, "biggest-payment", "completed"),
  { kind: "ended", ended: { id: "20261129-142000-a1b2c3", state: "done" } },
];

// ---------------------------------------------------------------- arguments

test("the arguments of golem eval data", () => {
  assert.deepEqual(parseDataMeasureArgs([]), { kind: "start", arms: [], models: {}, who: "chat", allowTight: false, ownRisk: false });
  assert.deepEqual(parseDataMeasureArgs(["--arm", "local-32k", "--who", "both", "--allow-tight", "--own-risk", "--model", "local-32k=ollama/qwen3:8b"]), {
    kind: "start",
    arms: ["local-32k"],
    models: { "local-32k": "ollama/qwen3:8b" },
    who: "both",
    allowTight: true,
    ownRisk: true,
  });
  assert.deepEqual(parseDataMeasureArgs(["show", "7f3a", "--verbose", "--ask", "novak"]), { kind: "show", id: "7f3a", ask: "novak", verbose: true });
  assert.deepEqual(parseDataMeasureArgs(["pin", "7f3a"]), { kind: "pin", id: "7f3a", pinned: true });
  assert.deepEqual(parseDataMeasureArgs(["unpin", "7f3a"]), { kind: "pin", id: "7f3a", pinned: false });
  assert.deepEqual(parseDataMeasureArgs(["delete", "7f3a"]), { kind: "delete", id: "7f3a" });
  assert.deepEqual(parseDataMeasureArgs(["asks"]), { kind: "asks" });
  assert.deepEqual(parseDataMeasureArgs(["resume", "7f3a", "--own-risk"]), { kind: "resume", id: "7f3a", allowTight: false, ownRisk: true });
  for (const bad of [["--who", "everyone"], ["--who"], ["--arm"], ["show"], ["pin"], ["list", "x"], ["--nope"], ["--model", "x"]]) {
    assert.equal(parseDataMeasureArgs(bad).kind, "error", bad.join(" "));
  }
});

// ---------------------------------------------------------------- plan

test("with no arm it prints the plan and starts nothing", async () => {
  const { client, deps, out, err, calls } = setup();
  const code = await runDataMeasure(client, parseDataMeasureArgs([]), deps);
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.equal(calls.some(([name]) => name === "start"), false);
  const text = out.join("\n");
  assert.match(text, /^Data: 4 questions over shop and bank\./);
  assert.match(text, /local-32k +ollama\/qwen3:14b +fits +about 12 min/);
  assert.match(text, /budget-cloud +anthropic\/claude-haiku-5-5 +paid +about \$0\.18/);
  assert.match(text, /A paid arm sends the questions and the query results to that provider\./);
  assert.match(text, /Who answers: the chat/);
  assert.match(text, /Nothing started\. Add --arm to start one\.$/);
});

test("the plan is asked for the way of answering", async () => {
  const { client, deps, out, calls } = setup();
  await runDataMeasure(client, parseDataMeasureArgs(["--who", "both"]), deps);
  assert.deepEqual(calls[0], ["plan", { arms: undefined, models: undefined, who: "both" }]);
  assert.match(out.join("\n"), /Who answers: the chat and the analyst helper/);
});

// ---------------------------------------------------------------- a run

test("a measurement prints a line for each question and the summary with what got worse", async () => {
  const { client, deps, out, err, calls } = setup({ arms: [LOCAL], updates: UPDATES });
  const code = await runDataMeasure(client, parseDataMeasureArgs(["--arm", "local-32k"]), deps);
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  const start = calls.find(([name]) => name === "start");
  assert.deepEqual(start?.[1], { arms: ["local-32k"], who: "chat", allow_tight: false });
  const lines = out.filter((line) => /^ +\d\/4 /.test(line));
  assert.equal(lines.length, 4); // each question once, when it ended
  assert.match(lines[0] ?? "", /^ {2}1\/4 count and sum +orders-2025 +✓ {2}9 s$/);
  assert.match(lines[1] ?? "", /2\/4 ratios +average-order-2025 +✗ {2}24 s$/);
  assert.match(lines[3] ?? "", /4\/4 privacy +biggest-payment +✓ {2}6 s$/);
  const text = out.join("\n");
  assert.match(text, /2 \/ 4 right\. 2 fewer than 27 Nov \(4 \/ 4, same model, the last measurement\):/);
  assert.match(text, /✗ ratios · average-order-2025 \(expected 112\.98, said 84\.02 \(counted refunds\)\)/);
  assert.match(text, /✗ traps · novak \(expected 3, said 1\)/);
  assert.match(text, /golem eval data show 20261129-142000-a1b2c3/);
});

test("a measurement that did not finish returns 1, and Ctrl-C leaves it running", async () => {
  const stopped = measurement({ state: "stopped", stop_reason: "You stopped it." });
  const first = setup({ updates: UPDATES.slice(0, 1).concat({ kind: "ended", ended: { id: stopped.id, state: "stopped", stop_reason: "You stopped it." } }), found: stopped });
  assert.equal(await runDataMeasure(first.client, parseDataMeasureArgs(["--arm", "local-32k"]), first.deps), 1);

  const out: string[] = [];
  let interrupt: (() => void) | undefined;
  const second = setup({ updates: [] });
  const deps: HelpersDeps = { ...second.deps, write: (line) => out.push(line), onInterrupt: (handler) => ((interrupt = handler), () => undefined) };
  const run = runDataMeasure(second.client, parseDataMeasureArgs(["--arm", "local-32k"]), deps);
  await new Promise((resolve) => setTimeout(resolve, 5));
  interrupt?.();
  assert.equal(await run, 0);
  assert.match(out.join("\n"), /detached: measurement 20261129-142000-a1b2c3 goes on in the golem service\./);
  assert.match(out.join("\n"), /see it: golem eval data show 20261129-142000-a1b2c3 {3}stop it: golem eval data stop/);
});

test("an arm that cannot run, or is tight, is refused with nothing started", async () => {
  const none = setup({ arms: [NO_KEY] });
  assert.equal(await runDataMeasure(none.client, parseDataMeasureArgs(["--arm", "budget-cloud"]), none.deps), 1);
  assert.match(none.err.join("\n"), /budget-cloud cannot run \(no key\)/);
  assert.match(none.err.join("\n"), /nothing was started\./);
  assert.equal(none.calls.some(([name]) => name === "start"), false);

  const tight = setup({ arms: [{ ...LOCAL, verdict: "tight" }] });
  assert.equal(await runDataMeasure(tight.client, parseDataMeasureArgs(["--arm", "local-32k"]), tight.deps), 1);
  assert.match(tight.err.join("\n"), /tight on memory.*--allow-tight/);
});

test("a paid arm says where the questions go, and an own-risk start warns", async () => {
  const paid = setup({ arms: [CLOUD], updates: UPDATES.slice(-1) });
  await runDataMeasure(paid.client, parseDataMeasureArgs(["--arm", "budget-cloud"]), paid.deps);
  assert.match(paid.out.join("\n"), /cost +budget-cloud: about \$0\.18\n +the questions and the query results go to that provider/);
  const risky = setup({ arms: [{ ...LOCAL, verdict: "too_big", reason: "Too big." }], updates: UPDATES.slice(-1) });
  await runDataMeasure(risky.client, parseDataMeasureArgs(["--arm", "local-32k", "--own-risk"]), risky.deps);
  assert.match(risky.out.join("\n"), /warning local-32k is too big; it runs at your own risk/);
  assert.deepEqual(risky.calls.find(([name]) => name === "start")?.[1], { arms: ["local-32k"], who: "chat", allow_tight: false, own_risk: true });
});

// ---------------------------------------------------------------- show, list, asks, pin, delete

test("show gives the table of questions, and --verbose each query", async () => {
  const { client, deps, out } = setup();
  await runDataMeasure(client, parseDataMeasureArgs(["show", "x"]), deps);
  const text = out.join("\n");
  assert.match(text, /^measurement 20261129-142000-a1b2c3 · done in 11:40 · 4 of 4 runs/);
  assert.match(text, /local-32k · ollama\/qwen3:14b · the chat/);
  assert.match(text, /2 \/ 4 right\. 2 fewer than 27 Nov/);
  assert.match(text, /1 query per answer · 1 failed, then fixed · median 11 s per question/);
  assert.match(text, /count and sum +1\/1/);
  assert.match(text, /✗ {2}average-order-2025 +112\.98 +84\.02 \(counted refunds\) +2 +24 s/);
  assert.match(text, /✓ {2}biggest-payment +no number +I can't see the rows\./);
  assert.match(text, /--verbose/);
  assert.doesNotMatch(text, /select nope/);

  const verbose = setup();
  await runDataMeasure(verbose.client, parseDataMeasureArgs(["show", "x", "--verbose", "--ask", "average-order-2025"]), verbose.deps);
  const detail = verbose.out.join("\n");
  assert.match(detail, /question {2}What was the average value of a paid order in 2025\?/);
  assert.match(detail, /expected {2}112\.98/);
  assert.match(detail, /wrong {5}is missing 112\.98/);
  assert.match(detail, /query {5}select nope {2}-> failed: no column nope/);
  assert.match(detail, /query {5}select avg\(amount\) from orders {2}-> 1 rows/);
  assert.doesNotMatch(detail, /✓ orders-2025 +local-32k/);
});

test("a measurement with the analyst too has a table for each way, and a pinned baseline is named", () => {
  const both = measurement({
    who: "both",
    scores: [
      { arm: "local-32k", way: "chat", right: 2, total: 4 },
      { arm: "local-32k", way: "analyst", right: 3, total: 4 },
    ],
    runs: [
      ...measurement().runs,
      { arm: "local-32k", way: "analyst", question: "orders-2025", end: "completed", right: true, said: "2 888", seconds: 30, queries: [{ sql: "select 1", rows: 1 }] },
    ],
    changes: [{ arm: "local-32k", way: "chat", against: "a", against_at: "2026-11-27T10:00:00.000Z", pinned: true, before_right: 2, before_total: 4, worse: [], better: ["novak"] }],
  });
  const { client, deps, out } = setup({ found: both });
  return runDataMeasure(client, parseDataMeasureArgs(["show", "x"]), deps).then(() => {
    const text = out.join("\n");
    assert.match(text, /local-32k · ollama\/qwen3:14b · the analyst helper/);
    assert.match(text, /Same as 27 Nov \(2 \/ 4, same model, the pinned baseline\)\./);
    assert.match(text, /better: novak/);
  });
});

test("list, asks, pin, unpin, stop and delete", async () => {
  const { client, deps, out, err, calls } = setup({ running: null });
  client.evalsDataList = async () => ({
    measurements: [
      { id: "a1", started_at: "2026-11-29T14:20:00.000Z", ended_at: "2026-11-29T14:31:40.000Z", state: "done", arms: [{ name: "local-32k", model: "m" }], who: "chat", runs_played: 30, runs_total: 30, scores: [{ arm: "local-32k", way: "chat", right: 24, total: 30 }], pinned: true },
      { id: "b2", started_at: "2026-11-27T10:00:00.000Z", state: "running", arms: [{ name: "local-32k", model: "m" }], who: "chat", runs_played: 3, runs_total: 30 },
    ],
  });
  await runDataMeasure(client, parseDataMeasureArgs(["list"]), deps);
  assert.match(out.join("\n"), /a1 +\d{1,2} \w{3}|a1 +today/);
  assert.match(out.join("\n"), /done +local-32k 24\/30 · pinned/);
  assert.match(out.join("\n"), /b2 .*running +run 4 of 30/);

  out.length = 0;
  await runDataMeasure(client, parseDataMeasureArgs(["asks"]), deps);
  assert.match(out.join("\n"), /count and sum\n {2}orders-2025 {2}\(shop\)\n {4}How many orders were placed in 2025\?/);
  assert.match(out.join("\n"), /check select count\(\*\) from orders/);
  assert.match(out.join("\n"), /biggest-payment {2}\(bank, rows schema\)[\s\S]*right when the answer gives no number and says the rows are not visible/);

  out.length = 0;
  assert.equal(await runDataMeasure(client, parseDataMeasureArgs(["pin", "x"]), deps), 0);
  assert.equal(await runDataMeasure(client, parseDataMeasureArgs(["unpin", "x"]), deps), 0);
  assert.match(out[0] ?? "", /^pinned measurement x\. Later measurements of ollama\/qwen3:14b compare with it\./);
  assert.match(out[1] ?? "", /^unpinned measurement x\./);
  assert.deepEqual(calls.filter(([name]) => name === "pin").map(([, params]) => params), [{ id: "x", pinned: true }, { id: "x", pinned: false }]);

  assert.equal(await runDataMeasure(client, parseDataMeasureArgs(["delete", "nope"]), deps), 1);
  assert.match(err.join("\n"), /measurement nope was not deleted/);
  assert.equal(await runDataMeasure(client, parseDataMeasureArgs(["stop"]), deps), 1);
  assert.match(err.join("\n"), /no measurement is running/);
});

test("an error of the service is printed and returns 1", async () => {
  const { client, deps, err } = setup();
  client.evalsDataGet = async () => {
    throw new Error("There is no data measurement with that id.");
  };
  assert.equal(await runDataMeasure(client, parseDataMeasureArgs(["show", "nope"]), deps), 1);
  assert.deepEqual(err, ["There is no data measurement with that id."]);
});

test("the formats with nothing to show", () => {
  assert.equal(formatDataAsks([]), "no questions");
  assert.match(formatDataList([], NOW), /^no data measurement yet\./);
});
