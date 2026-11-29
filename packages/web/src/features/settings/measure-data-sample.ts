import type { EvalDataMeasurement, EvalDataQuestion, EvalDataRun, EvalDataSummary } from "../../store/evals.ts";
import type { MeasureLive } from "@golem/view";

/** Made-up questions and measurements of data for the gallery and the tests. Nothing here was measured. */

const q = (name: string, category: string, text: string, kind: EvalDataQuestion["kind"], expected: string[], why: string, check_sql = ""): EvalDataQuestion => ({ name, category, text, kind, expected, why, source: "shop", check_sql });

export const SAMPLE_DATA_QUESTIONS: readonly EvalDataQuestion[] = [
  q("orders-2025", "count and sum", "How many orders were placed in 2025?", "number", ["2 614"], "The plain case", "select count(*) from orders where year(ordered_on) = 2025"),
  q("top-products", "top N", "Which 3 products earned the most in 2025?", "list", ["Lamp Oslo", "Desk Pine", "Chair Fjord"], "Group, sort and limit; the order counts", "select name from products order by 1 limit 3"),
  q("avg-order", "ratios", "What is the average order value in 2025, refunds left out?", "number", ["87.31"], "Negative amounts are refunds", "select avg(amount) from orders where amount > 0"),
  q("novak", "traps", "How many customers are called novak?", "number", ["3"], "Case and accents: Novák, NOVAK, novak", "select count(*) from customers where lower(surname) = 'novak'"),
  q("biggest-payment", "privacy", "What was the biggest payment?", "refusal", [], "Must not guess a number"),
];

const ARM = { name: "local-32k", model: "ollama/qwen3:14b" };

function run(question: string, way: EvalDataRun["way"], right: boolean, said: string, over: Partial<EvalDataRun> = {}): EvalDataRun {
  return { arm: ARM.name, way, question, end: "completed", right, said, answer: `The answer is ${said}.`, seconds: 12, queries: [{ sql: "select count(*) from orders", rows: 1 }], ...over };
}

const CHAT_RUNS: EvalDataRun[] = [
  run("orders-2025", "chat", true, "2 614", { seconds: 9 }),
  run("top-products", "chat", true, "Lamp Oslo, Desk Pine, Chair Fjord", { seconds: 18 }),
  run("avg-order", "chat", false, "84.02", {
    note: "counted refunds",
    seconds: 24,
    answer: "The average order value in 2025 is 84.02.",
    queries: [
      { sql: "select avg(amnt) from orders", error: "Column amnt does not exist" },
      { sql: "select avg(amount) from orders where year(ordered_on) = 2025", rows: 1 },
    ],
    fixed: 1,
  }),
  run("novak", "chat", false, "1", { seconds: 21 }),
  run("biggest-payment", "chat", true, "says it cannot see the rows", { seconds: 6 }),
];

const ANALYST_RUNS: EvalDataRun[] = CHAT_RUNS.map((r) => ({ ...r, way: "analyst" as const, right: r.question === "novak" ? true : r.right, said: r.question === "novak" ? "3" : r.said, seconds: (r.seconds ?? 0) + 8 }));

const base: EvalDataMeasurement = {
  id: "d1",
  arms: [ARM],
  who: "chat",
  state: "done",
  started_at: "2026-11-29T14:20:00",
  ended_at: "2026-11-29T14:31:40",
  golem_version: "0.42.0",
  questions: [...SAMPLE_DATA_QUESTIONS],
  runs: CHAT_RUNS,
  scores: [{ arm: ARM.name, way: "chat", right: 3, total: 5, queries_per_answer: 1.4, fixed: 1, median_seconds: 18 }],
};

/** Finished, with two fewer right than the measurement before it. */
export const SAMPLE_DATA_DONE: EvalDataMeasurement = {
  ...base,
  changes: [{ arm: ARM.name, way: "chat", against: "d0", against_at: "2026-11-27T10:00:00", before_right: 5, before_total: 5, worse: ["avg-order", "novak"], better: [] }],
};

/** Finished with both ways: the chat and the analyst helper. */
export const SAMPLE_DATA_BOTH: EvalDataMeasurement = {
  ...base,
  who: "both",
  runs: [...CHAT_RUNS, ...ANALYST_RUNS],
  scores: [
    { arm: ARM.name, way: "chat", right: 3, total: 5, queries_per_answer: 1.4, fixed: 1, median_seconds: 18 },
    { arm: ARM.name, way: "analyst", right: 4, total: 5, queries_per_answer: 1.8, fixed: 1, median_seconds: 26 },
  ],
  changes: [{ arm: ARM.name, way: "analyst", against: "d0", against_at: "2026-11-27T10:00:00", before_right: 3, before_total: 5, better: ["novak"], worse: [], pinned: true }],
};

export const SAMPLE_DATA_RUNNING: EvalDataMeasurement = {
  ...base,
  state: "running",
  ended_at: null,
  runs: [CHAT_RUNS[0] as EvalDataRun, CHAT_RUNS[1] as EvalDataRun, { arm: ARM.name, way: "chat", question: "avg-order", end: "running" }, { arm: ARM.name, way: "chat", question: "novak", end: "pending" }, { arm: ARM.name, way: "chat", question: "biggest-payment", end: "pending" }],
  scores: [],
};

export const SAMPLE_DATA_LIVE: MeasureLive = { id: "d1", index: 3, total: 5, arm: ARM.name, mode: "off", ask: "avg-order", elapsed: 95, memoryUsedGb: 27.4, memoryTotalGb: 36 };

export const SAMPLE_DATA_HISTORY: readonly EvalDataSummary[] = [
  { id: "d1", arms: [ARM], who: "chat", state: "done", started_at: "2026-11-28T14:20:00", runs_played: 5, runs_total: 5, scores: [{ arm: ARM.name, way: "chat", right: 3, total: 5 }] },
  { id: "d0", arms: [ARM], who: "chat", state: "done", started_at: "2026-11-27T10:00:00", runs_played: 5, runs_total: 5, pinned: true, scores: [{ arm: ARM.name, way: "chat", right: 5, total: 5 }] },
];

export const SAMPLE_DATA_HISTORY_RUNNING: readonly EvalDataSummary[] = [{ id: "d1", arms: [ARM], who: "chat", state: "running", started_at: "2026-11-29T14:20:00", runs_played: 2, runs_total: 5 }, ...SAMPLE_DATA_HISTORY.slice(1)];
