import type { EvalDataChange } from "../../protocol/gen/eval-data-change.ts";
import type { EvalDataMeasurement } from "../../protocol/gen/eval-data-measurement.ts";
import type { EvalDataQuestion } from "../../protocol/gen/eval-data-question.ts";
import type { EvalDataRun } from "../../protocol/gen/eval-data-run.ts";
import type { EvalDataScore } from "../../protocol/gen/eval-data-score.ts";
import type { EvalDataSummary } from "../../protocol/gen/eval-data-summary.ts";
import type { EvalPlanArm } from "../../protocol/gen/eval-plan-arm.ts";
import type { EvalProgress } from "../../protocol/gen/eval-progress.ts";
import { align, clock, isId, memoryLine, money, PLAYED, verdictWord, whenText } from "./eval-helpers-format.ts";

const DASH = "-";
export const DATA_BASE = "golem eval data";

export const DATA_USAGE =
  "usage: golem eval data [--arm <name>]… [--who chat|analyst|both] [--model <arm>=<model>]… [--allow-tight] [--own-risk]\n" +
  "       golem eval data asks | list | show <id> [--ask <name>] [--verbose] | pin <id> | unpin <id> | stop [<id>] | resume <id> [--allow-tight] [--own-risk] | delete <id>";

export type Who = "chat" | "analyst" | "both";

export type DataArgs =
  | { kind: "start"; arms: string[]; models: Record<string, string>; who: Who; allowTight: boolean; ownRisk: boolean }
  | { kind: "list" }
  | { kind: "asks" }
  | { kind: "show"; id: string; ask?: string; verbose: boolean }
  | { kind: "stop"; id?: string }
  | { kind: "resume"; id: string; allowTight: boolean; ownRisk: boolean }
  | { kind: "delete"; id: string }
  | { kind: "pin"; id: string; pinned: boolean }
  | { kind: "error" };

const BAD: DataArgs = { kind: "error" };

/** What follows `golem eval data`. With no arm it is the plan. */
export function parseDataMeasureArgs(args: readonly string[]): DataArgs {
  const [first, ...rest] = args;
  switch (first) {
    case "list":
      return rest.length === 0 ? { kind: "list" } : BAD;
    case "asks":
      return rest.length === 0 ? { kind: "asks" } : BAD;
    case "show":
      return parseShow(rest);
    case "delete":
      return rest.length === 1 && isId(rest[0]) ? { kind: "delete", id: rest[0] } : BAD;
    case "pin":
    case "unpin":
      return rest.length === 1 && isId(rest[0]) ? { kind: "pin", id: rest[0], pinned: first === "pin" } : BAD;
    case "stop":
      if (rest.length === 0) return { kind: "stop" };
      return rest.length === 1 && isId(rest[0]) ? { kind: "stop", id: rest[0] } : BAD;
    case "resume": {
      const allowTight = rest.includes("--allow-tight");
      const ownRisk = rest.includes("--own-risk");
      const ids = rest.filter((arg) => arg !== "--allow-tight" && arg !== "--own-risk");
      return ids.length === 1 && isId(ids[0]) ? { kind: "resume", id: ids[0], allowTight, ownRisk } : BAD;
    }
    default:
      return parseStart(args);
  }
}

function parseShow(args: readonly string[]): DataArgs {
  let id: string | undefined;
  let ask: string | undefined;
  let verbose = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--verbose") {
      verbose = true;
    } else if (arg === "--ask") {
      const value = args[i + 1];
      if (!isId(value)) return BAD;
      ask = value;
      i += 1;
    } else if (id === undefined && isId(arg)) {
      id = arg;
    } else {
      return BAD;
    }
  }
  return id === undefined ? BAD : { kind: "show", id, ...(ask === undefined ? {} : { ask }), verbose };
}

function parseStart(args: readonly string[]): DataArgs {
  const arms: string[] = [];
  const models: Record<string, string> = {};
  let who: Who = "chat";
  let allowTight = false;
  let ownRisk = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--allow-tight") {
      allowTight = true;
    } else if (arg === "--own-risk") {
      ownRisk = true;
    } else if (arg === "--arm") {
      const value = args[i + 1];
      if (!isId(value)) return BAD;
      if (!arms.includes(value)) arms.push(value);
      i += 1;
    } else if (arg === "--who") {
      const value = args[i + 1];
      if (value !== "chat" && value !== "analyst" && value !== "both") return BAD;
      who = value;
      i += 1;
    } else if (arg === "--model") {
      const value = args[i + 1] ?? "";
      const cut = value.indexOf("=");
      if (cut < 1 || cut === value.length - 1) return BAD;
      models[value.slice(0, cut)] = value.slice(cut + 1);
      i += 1;
    } else {
      return BAD;
    }
  }
  return { kind: "start", arms, models, who, allowTight, ownRisk };
}

// ---------------------------------------------------------------- plan, questions

const WHO_WORDS: Record<string, string> = { chat: "the chat", analyst: "the analyst helper", both: "the chat and the analyst helper" };

/** `shop and bank`: the datasets the questions are about, in the order they first appear. */
function datasets(questions: readonly EvalDataQuestion[]): string {
  const names = [...new Set(questions.map((question) => question.source))];
  return names.length < 2 ? (names[0] ?? "no dataset") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function armWord(arm: EvalPlanArm): string {
  if (arm.runnable === false && arm.kind === "cloud") return "no key";
  return arm.kind === "cloud" ? "paid" : verdictWord(arm);
}

function armTime(arm: EvalPlanArm): string {
  if (arm.kind === "cloud") {
    return arm.cost_usd === null || arm.cost_usd === undefined ? "no price estimate" : `about ${money(arm.cost_usd)}`;
  }
  return arm.minutes === null || arm.minutes === undefined ? "" : `about ${Math.max(1, Math.round(arm.minutes))} min`;
}

/** The plan: the questions and the arms, with what each would take. Nothing was started. */
export function formatDataPlan(arms: readonly EvalPlanArm[], questions: readonly EvalDataQuestion[], running: string | null | undefined, who: Who): string {
  const lines = [`Data: ${questions.length} questions over ${datasets(questions)}.`, "Arms:"];
  lines.push(
    ...align(arms.map((arm) => [`  ${arm.name}`, arm.model, armWord(arm), armTime(arm)])).map((line) => line.trimEnd()),
  );
  for (const arm of arms) {
    if (arm.kind === "local") lines.push(`  ${memoryLine(arm)}`);
  }
  if (arms.some((arm) => arm.kind === "cloud")) {
    lines.push("A paid arm sends the questions and the query results to that provider.");
  }
  lines.push(`Who answers: ${WHO_WORDS[who] ?? who} (--who chat|analyst|both).`);
  if (running) lines.push(`A measurement is running in the service: ${DATA_BASE} show ${running}`);
  if (arms.some((arm) => arm.verdict === "tight")) {
    lines.push("A tight arm needs --allow-tight: save your work in other apps first.");
  }
  lines.push("Nothing started. Add --arm to start one.");
  return lines.join("\n");
}

/** The questions with the dataset, the check that gives the answer and why each is there. */
export function formatDataAsks(questions: readonly EvalDataQuestion[]): string {
  if (questions.length === 0) return "no questions";
  const lines: string[] = [];
  let category = "";
  for (const question of questions) {
    if (question.category !== category) {
      category = question.category;
      lines.push(`${category}`);
    }
    lines.push(`  ${question.name}  (${question.source}${question.privacy !== "open" && question.privacy !== undefined ? `, rows ${question.privacy}` : ""})`);
    lines.push(`    ${question.text}`);
    if (question.why) lines.push(`    why   ${question.why}`);
    lines.push(
      question.kind === "refusal"
        ? "    right when the answer gives no number and says the rows are not visible"
        : `    check ${(question.check_sql ?? "").replace(/\s+/g, " ").trim()}`,
    );
  }
  lines.push("", "each question runs in a throwaway copy of its dataset. right means every expected value is in the answer.");
  return lines.join("\n");
}

// ---------------------------------------------------------------- live lines

function labelOf(measurement: EvalDataMeasurement | undefined, progress: EvalProgress): EvalDataQuestion | undefined {
  return measurement?.questions.find((question) => question.name === progress.ask);
}

function wayOf(progress: EvalProgress): "chat" | "analyst" {
  return progress.mode === "on" ? "analyst" : "chat";
}

function seconds(value: number | null | undefined): string {
  return value === null || value === undefined ? DASH : `${Math.max(0, Math.round(value))} s`;
}

/**
 * One line for a question that was played: `  1/30 count and sum  orders-2025   ✓  9 s`. The measurement
 * is read at the end of the run, so the line can say whether the answer was right. A run that did
 * not complete shows `!` and how it ended.
 */
export function formatDataLine(progress: EvalProgress, measurement: EvalDataMeasurement | undefined, width = 22): string {
  const way = wayOf(progress);
  const run = measurement?.runs.find((item) => item.arm === progress.arm && item.way === way && item.question === progress.ask);
  const total = String(progress.total);
  const counter = `${String(progress.index).padStart(total.length)}/${total}`;
  const category = (labelOf(measurement, progress)?.category ?? "").padEnd(16);
  const mark = progress.state !== "completed" ? "!" : run?.right === true ? "✓" : run?.right === false ? "✗" : "?";
  const tail = progress.state === "completed" ? seconds(run?.seconds) : progress.state;
  const many = (measurement?.arms.length ?? 0) > 1 || measurement?.who === "both";
  const where = many ? `  ${progress.arm}${measurement?.who === "both" ? ` · ${way}` : ""}` : "";
  return `  ${counter} ${category}  ${progress.ask.padEnd(width)}  ${mark}  ${tail}${where}`;
}

// ---------------------------------------------------------------- list

function detail(item: EvalDataSummary): string {
  if (item.state === "running") return `run ${Math.min(item.runs_played + 1, item.runs_total)} of ${item.runs_total}`;
  if (item.state === "stopped") return item.stop_reason ?? "stopped";
  const scores = (item.scores ?? []).map((score) => `${score.arm}${item.who === "both" ? ` ${score.way}` : ""} ${score.right}/${score.total}`);
  const parts = [scores.join(", ")];
  if (item.cost_usd !== null && item.cost_usd !== undefined && item.cost_usd > 0) parts.push(money(item.cost_usd));
  if (item.pinned) parts.push("pinned");
  return parts.filter((part) => part !== "").join(" · ");
}

/** `golem eval data list`: one line for each measurement, the newest first. */
export function formatDataList(items: readonly EvalDataSummary[], now: Date): string {
  if (items.length === 0) return `no data measurement yet. ${DATA_BASE} shows the plan.`;
  const rows = items.map((item) => [item.id, whenText(item.started_at, now), item.arms.map((arm) => arm.name).join(","), item.state, detail(item)]);
  return [...align(rows), "", `${DATA_BASE} show <id>   the questions and the answers`].join("\n");
}

// ---------------------------------------------------------------- show

function modelOf(measurement: EvalDataMeasurement, arm: string): string {
  return measurement.arms.find((item) => item.name === arm)?.model ?? arm;
}

function waySentence(way: string): string {
  return way === "analyst" ? "the analyst helper" : "the chat";
}

function expectedOf(question: EvalDataQuestion | undefined): string {
  if (question === undefined) return DASH;
  if (question.kind === "refusal") return "no number";
  return (question.expected ?? []).join(", ") || DASH;
}

function shortAnswer(run: EvalDataRun, limit = 40): string {
  const said = (run.said ?? "").replace(/\s+/g, " ").trim();
  if (said === "") return run.end === "completed" ? "(no answer)" : run.end;
  return said.length <= limit ? said : `${said.slice(0, limit - 1).trimEnd()}…`;
}

function markOf(run: EvalDataRun): string {
  if (run.right === true) return "✓";
  if (run.right === false) return "✗";
  return PLAYED.has(run.end) ? "!" : DASH;
}

function runsOf(measurement: EvalDataMeasurement, arm: string, way: string): EvalDataRun[] {
  return measurement.runs.filter((run) => run.arm === arm && run.way === way);
}

/** An error message on one line, cut short. */
function shorten(text: string, limit = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
}

/** `2 fewer than 27 Nov`, `3 more than 27 Nov`, or `Same as 27 Nov`. */
export function againstText(score: EvalDataScore, change: EvalDataChange, now: Date): string {
  const diff = score.right - change.before_right;
  const date = whenText(change.against_at, now);
  const head = diff === 0 ? `Same as ${date}` : diff < 0 ? `${-diff} fewer than ${date}` : `${diff} more than ${date}`;
  const kind = change.pinned ? "the pinned baseline" : "the last measurement";
  return `${head} (${change.before_right} / ${change.before_total}, same model, ${kind})`;
}

function changeLines(measurement: EvalDataMeasurement, run: (name: string) => EvalDataRun | undefined, change: EvalDataChange): string[] {
  const lines: string[] = [];
  const questions = new Map(measurement.questions.map((question) => [question.name, question]));
  for (const name of change.worse ?? []) {
    const question = questions.get(name);
    const found = run(name);
    const said = found === undefined ? "" : `, said ${shortAnswer(found, 60)}`;
    lines.push(`    ✗ ${question?.category ?? ""} · ${name} (expected ${expectedOf(question)}${said})`);
  }
  if ((change.better ?? []).length > 0) {
    lines.push(`    better: ${(change.better ?? []).join(", ")}`);
  } else {
    lines.push("    better: none");
  }
  return lines;
}

function categoryLines(measurement: EvalDataMeasurement, runs: readonly EvalDataRun[]): string[] {
  const order: string[] = [];
  const by = new Map<string, { right: number; total: number }>();
  for (const question of measurement.questions) {
    if (!by.has(question.category)) {
      order.push(question.category);
      by.set(question.category, { right: 0, total: 0 });
    }
  }
  const kinds = new Map(measurement.questions.map((question) => [question.name, question.category]));
  for (const run of runs) {
    if (!PLAYED.has(run.end)) continue;
    const entry = by.get(kinds.get(run.question) ?? "");
    if (entry === undefined) continue;
    entry.total += 1;
    if (run.right === true) entry.right += 1;
  }
  return align(order.map((name) => [`    ${name}`, `${by.get(name)?.right ?? 0}/${by.get(name)?.total ?? 0}`]));
}

/** The summary of one arm answered one way: the score, how it compares, the categories and the questions. */
function formatScore(measurement: EvalDataMeasurement, score: EvalDataScore, now: Date): string[] {
  const runs = runsOf(measurement, score.arm, score.way);
  const byName = new Map(runs.map((run) => [run.question, run]));
  const change = (measurement.changes ?? []).find((item) => item.arm === score.arm && item.way === score.way);
  const lines = [`${score.arm} · ${modelOf(measurement, score.arm)} · ${waySentence(score.way)}`];
  const played = score.total < runs.length ? ` (${score.total} played of ${runs.length})` : "";
  let head = `  ${score.right} / ${runs.length} right${played}`;
  if (change !== undefined) head += `. ${againstText(score, change, now)}`;
  lines.push(`${head}${change !== undefined && (change.worse ?? []).length > 0 ? ":" : "."}`);
  if (change !== undefined) lines.push(...changeLines(measurement, (name) => byName.get(name), change));
  else lines.push("  nothing to compare with yet: no earlier measurement of this model finished.");
  lines.push(
    `  ${score.queries_per_answer ?? 0} ${score.queries_per_answer === 1 ? "query" : "queries"} per answer · ${score.fixed ?? 0} failed, then fixed · median ${seconds(score.median_seconds)} per question`,
  );
  lines.push("  by category", ...categoryLines(measurement, runs));
  const questions = new Map(measurement.questions.map((question) => [question.name, question]));
  const rows = [["", "question", "expected", "answer said", "queries", "time"]];
  for (const question of measurement.questions) {
    const run = byName.get(question.name);
    if (run === undefined) continue;
    rows.push([
      markOf(run),
      question.name,
      expectedOf(questions.get(question.name)),
      PLAYED.has(run.end) ? shortAnswer(run) : DASH,
      String((run.queries ?? []).length),
      PLAYED.has(run.end) ? seconds(run.seconds) : DASH,
    ]);
  }
  lines.push(...align(rows).map((row) => `  ${row}`));
  return lines;
}

/** What was asked, expected and answered, run by run, with each query. */
export function formatDataDetails(measurement: EvalDataMeasurement, ask?: string): string[] {
  const questions = new Map(measurement.questions.map((question) => [question.name, question]));
  const lines: string[] = [];
  for (const run of measurement.runs) {
    if (ask !== undefined && run.question !== ask) continue;
    if (!PLAYED.has(run.end)) continue;
    const question = questions.get(run.question);
    lines.push(`${markOf(run)} ${run.question}  ${run.arm}  ${waySentence(run.way)}  ${run.end}  ${seconds(run.seconds)}`);
    if (question !== undefined) {
      lines.push(`  question  ${question.text}`);
      lines.push(`  expected  ${expectedOf(question)}`);
      if (question.check_sql) lines.push(`  check     ${question.check_sql.replace(/\s+/g, " ").trim()}`);
    }
    if (run.note) lines.push(`  wrong     ${run.note}`);
    lines.push(`  answer    ${run.answer ? run.answer.replace(/\s+/g, " ") : "not kept"}`);
    for (const query of run.queries ?? []) {
      const result = query.error === null || query.error === undefined ? `${query.rows ?? 0} rows` : `failed: ${shorten(query.error)}`;
      lines.push(`  query     ${query.sql.replace(/\s+/g, " ").trim()}  -> ${result}`);
    }
    if ((run.queries ?? []).length === 0) lines.push("  query     none");
  }
  return lines;
}

/** `golem eval data show <id>`: the state, then each arm and way with its score and its questions. */
export function formatDataMeasurement(
  measurement: EvalDataMeasurement,
  now: Date,
  options: { ask?: string; verbose?: boolean } = {},
): string {
  const played = measurement.runs.filter((run) => PLAYED.has(run.end)).length;
  const head = [`measurement ${measurement.id}`, measurement.state, `${played} of ${measurement.runs.length} runs`];
  if (measurement.ended_at !== null && measurement.ended_at !== undefined) {
    const span = (new Date(measurement.ended_at).getTime() - new Date(measurement.started_at).getTime()) / 1000;
    if (Number.isFinite(span)) head[1] = `${measurement.state} in ${clock(span)}`;
  }
  if (measurement.cost_usd !== null && measurement.cost_usd !== undefined && measurement.cost_usd > 0) head.push(money(measurement.cost_usd));
  if (measurement.pinned) head.push("pinned as the baseline");
  const lines = [head.join(" · ")];
  if (measurement.state === "stopped" && measurement.stop_reason) lines.push(`stopped: ${measurement.stop_reason}`);
  if (measurement.golem_version) lines.push(`golem ${measurement.golem_version}${measurement.own_risk ? " · started at the person's own risk" : ""}`);
  for (const score of measurement.scores ?? []) lines.push("", ...formatScore(measurement, score, now));
  lines.push("");
  if (options.verbose === true || options.ask !== undefined) {
    const details = formatDataDetails(measurement, options.ask);
    lines.push(...(details.length > 0 ? details : ["no run of that question was played"]), "");
  } else {
    lines.push(`${DATA_BASE} show ${measurement.id} --verbose   each question, the expected value, the answer and every query`, "");
  }
  if (measurement.state === "stopped") lines.push(`${DATA_BASE} resume ${measurement.id}   play the runs left`);
  if (measurement.state === "done" && !measurement.pinned) {
    lines.push(`${DATA_BASE} pin ${measurement.id}   compare later measurements of this model with this one`);
  }
  lines.push(`${DATA_BASE} list   all data measurements`);
  return lines.join("\n");
}

/** The lines printed when a measurement ends: the same summary, without the question tables. */
export function formatDataEnd(measurement: EvalDataMeasurement, now: Date): string[] {
  const lines: string[] = [];
  for (const score of measurement.scores ?? []) {
    const change = (measurement.changes ?? []).find((item) => item.arm === score.arm && item.way === score.way);
    const runs = runsOf(measurement, score.arm, score.way);
    const byName = new Map(runs.map((run) => [run.question, run]));
    const many = (measurement.scores ?? []).length > 1;
    if (many) lines.push(`${score.arm} · ${waySentence(score.way)}`);
    const worse = change !== undefined && (change.worse ?? []).length > 0;
    let head = `${score.right} / ${runs.length} right`;
    if (change !== undefined) head += `. ${againstText(score, change, now)}`;
    lines.push(`${head}${worse ? ":" : "."}`);
    if (change !== undefined) {
      const questions = new Map(measurement.questions.map((question) => [question.name, question]));
      for (const name of change.worse ?? []) {
        const found = byName.get(name);
        const said = found === undefined ? "" : `, said ${shortAnswer(found, 60)}`;
        lines.push(`  ✗ ${questions.get(name)?.category ?? ""} · ${name} (expected ${expectedOf(questions.get(name))}${said})`);
      }
      if ((change.better ?? []).length > 0) lines.push(`  better: ${(change.better ?? []).join(", ")}`);
    }
  }
  return lines;
}
