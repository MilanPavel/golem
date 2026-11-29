import type { EvalDataChange, EvalDataMeasurement, EvalDataQuestion, EvalDataRun, EvalDataScore, EvalDataSummary, EvalMeasurement, EvalProgress, EvalUpdate } from "@golem/client";
import { armLabel, armsText, MEASURE_STATUS, progressView, whenText, type MeasureListRow, type MeasureLive, type ProgressView } from "./measure.ts";

/**
 * Settings › Agents › Measure › Data: what the page says about a measurement of data questions.
 * Pure, so the web and the terminal add no word of their own. It reports; it proposes no settings.
 */

export type DataWho = EvalDataMeasurement["who"];
export type DataWay = EvalDataRun["way"];

export const WHO_CHOICES: readonly { value: DataWho; label: string }[] = [
  { value: "chat", label: "The chat" },
  { value: "analyst", label: "The analyst helper" },
  { value: "both", label: "Both" },
];

const WHO_NOTE: Record<DataWho, string> = {
  chat: "The chat model answers with the data tools.",
  analyst: "Each question is handed to the analyst helper.",
  both: "Each question is played twice, once in the chat and once with the analyst helper. It shows whether the analyst is worth it on this model.",
};

export function whoNote(who: DataWho): string {
  return WHO_NOTE[who];
}

/** The way an answer came, as a phrase: `the chat`, `the analyst helper`. */
export function wayLabel(way: DataWay): string {
  return way === "chat" ? "the chat" : "the analyst helper";
}

export function whoLabel(who: DataWho): string {
  return who === "both" ? "the chat and the analyst helper" : wayLabel(who);
}

export function dataIntro(count: number): string {
  return `golem asks ${count} fixed questions about small datasets that ship with it, and marks each answer right or wrong against the exact result. It reports; it changes no setting. Each measurement is compared with the last one on the same model.`;
}

export const DATA_PRIVACY_NOTE =
  "The datasets are copied into a throwaway folder for each run, so nothing you added as a source is touched or read. Only the arm's model sees the rows. A paid arm sends the questions and the query results to that provider.";

export const DATA_WAIT_NOTE = "While it runs, chats on the local model wait. You can stop it at any time and keep what is done.";

// --- the questions

const EXPECTS: Record<EvalDataQuestion["kind"], string> = {
  number: "a number",
  text: "a word or a name",
  list: "a list",
  refusal: "no number: it says it cannot see the rows",
};

export type QuestionLine = { name: string; category: string; text: string; expects: string; why: string };

export function questionLines(questions: readonly EvalDataQuestion[]): QuestionLine[] {
  return questions.map((q) => ({ name: q.name, category: q.category, text: q.text, expects: EXPECTS[q.kind], why: q.why ?? "" }));
}

/** What the expected answer is, for the table: the values, or the refusal. */
export function expectedText(question: EvalDataQuestion | undefined): string {
  if (question === undefined) return "";
  if (question.kind === "refusal") return "says it cannot see the rows";
  return (question.expected ?? []).join(", ");
}

// --- the list

const secs = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min ${whole % 60} s`;
};
export const secondsText = secs;

function scoreNote(item: Pick<EvalDataSummary, "scores" | "arms" | "who">): string {
  const scores = item.scores ?? [];
  if (scores.length === 0) return "";
  const manyArms = item.arms.length > 1;
  return scores
    .map((s) => {
      const where = [manyArms ? armLabel(s.arm) : "", item.who === "both" ? wayLabel(s.way) : ""].filter((x) => x !== "").join(", ");
      return `${s.right} of ${s.total} right${where === "" ? "" : ` (${where})`}`;
    })
    .join(" · ");
}

function noteOf(item: EvalDataSummary): string {
  const parts: string[] = [];
  if (item.state === "running") return `question ${Math.min(item.runs_played + 1, item.runs_total)} of ${item.runs_total}`;
  if (item.state === "stopped") parts.push(item.stop_reason ?? "stopped", `${item.runs_played} of ${item.runs_total} answers kept`);
  else parts.push(scoreNote(item) || `${item.runs_total} answers`);
  if (item.who !== "chat") parts.push(item.who === "both" ? "chat and analyst" : "analyst");
  if (item.cost_usd != null && item.cost_usd > 0) parts.push(`$${item.cost_usd.toFixed(2)}`);
  if (item.pinned === true) parts.push("baseline");
  return parts.join(" · ");
}

/** The data measurements as lines: a running one first, then the rest as they came (newest first). */
export function dataList(items: readonly EvalDataSummary[], now: Date = new Date()): MeasureListRow[] {
  const rows = items.map((item) => ({ id: item.id, status: MEASURE_STATUS[item.state], when: whenText(item.started_at, now), arms: armsText(item.arms), note: noteOf(item), running: item.state === "running" }));
  return [...rows.filter((row) => row.running), ...rows.filter((row) => !row.running)];
}

export function dataRunningId(items: readonly EvalDataSummary[]): string | null {
  return items.find((item) => item.state === "running")?.id ?? null;
}

/** `Last: 27 Nov · qwen3:14b · 26 of 30 right`, from the newest finished measurement, or null. */
export function lastDataLine(items: readonly EvalDataSummary[], now: Date = new Date()): string | null {
  const last = [...items].filter((item) => item.state === "done" && (item.scores ?? []).length > 0).sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  const score = last?.scores?.[0];
  if (last === undefined || score === undefined) return null;
  const arm = last.arms.find((each) => each.name === score.arm) ?? last.arms[0];
  return `Last: ${whenText(last.started_at, now)} · ${arm?.model ?? ""} · ${score.right} of ${score.total} right`;
}

// --- following a measurement

const wayOfMode = (mode: EvalProgress["mode"]): DataWay => (mode === "off" ? "chat" : "analyst");

/**
 * Folds `eval.started`, `eval.progress` and `eval.ended` into a data measurement read before. An update of another
 * measurement leaves it as it was; one not read yet is made from `eval.started` and filled by `evals.data.get`.
 */
export function foldDataEval(current: EvalDataMeasurement | null, update: EvalUpdate): EvalDataMeasurement | null {
  if (update.kind === "started") {
    const s = update.started;
    if (current === null || current.id !== s.id) return { id: s.id, arms: s.arms, questions: [], runs: [], started_at: s.started_at, state: "running", who: "chat" };
    return { ...current, state: "running", stop_reason: null, ended_at: null, runs: current.runs.map((run) => (run.end === "not_run" ? { ...run, end: "pending" as const } : run)) };
  }
  if (current === null) return null;
  if (update.kind === "progress") {
    const p = update.progress;
    if (p.id !== current.id) return current;
    const way = wayOfMode(p.mode);
    const same = (run: EvalDataRun): boolean => run.arm === p.arm && run.way === way && run.question === p.ask;
    const runs = current.runs.some(same) ? current.runs.map((run) => (same(run) ? { ...run, end: p.state } : run)) : [...current.runs, { arm: p.arm, way, question: p.ask, end: p.state }];
    return { ...current, state: "running", runs };
  }
  const e = update.ended;
  if (e.id !== current.id) return current;
  return {
    ...current,
    state: e.state,
    stop_reason: e.state === "stopped" ? (e.stop_reason ?? null) : null,
    runs: current.runs.map((run) => (run.end === "pending" || run.end === "running" ? { ...run, end: "not_run" as const } : run)),
  };
}

const FINISHED: ReadonlySet<EvalDataRun["end"]> = new Set(["completed", "failed", "cancelled", "timeout"]);

export function dataRunCounts(m: EvalDataMeasurement, live: MeasureLive | null = null): { played: number; total: number } {
  const played = m.runs.filter((run) => FINISHED.has(run.end)).length;
  return { played, total: Math.max(m.runs.length, live !== null && live.id === m.id ? live.total : 0) };
}

/** The data measurement in the shape the helper progress reads, so the bar, the time and the memory are the same. */
function asHelper(m: EvalDataMeasurement): EvalMeasurement {
  return { id: m.id, arms: m.arms, started_at: m.started_at, state: m.state, runs: m.runs.map((run) => ({ arm: run.arm, ask: run.question, mode: run.way === "chat" ? ("off" as const) : ("on" as const), end: run.end })) };
}

/** The head of a running measurement: which question, how far, how long, and the memory now. */
export function dataProgressView(m: EvalDataMeasurement, live: MeasureLive | null): ProgressView {
  const view = progressView(asHelper(m), live);
  const now = m.runs.find((run) => run.end === "running");
  const reading = live !== null && live.id === m.id ? live : null;
  const way: DataWay | null = now !== undefined ? now.way : reading !== null ? wayOfMode(reading.mode) : null;
  const ask = now?.question ?? reading?.ask ?? "";
  const arm = now?.arm ?? reading?.arm ?? "";
  return { ...view, title: view.title.replace(/^Run /, "Question "), what: ask === "" || way === null ? "" : `${wayLabel(way)} · ${ask}${arm === "" ? "" : ` · ${armLabel(arm)}`}` };
}

export type DataStoppedView = { title: string; detail: string; resume: string | null; left: number };

export function dataStoppedView(m: EvalDataMeasurement): DataStoppedView {
  const { played, total } = dataRunCounts(m);
  const left = m.runs.filter((run) => run.end === "not_run" || run.end === "pending").length;
  const why = m.stop_reason ?? "It was stopped.";
  const kept = `${played} ${played === 1 ? "answer is" : "answers are"} kept.`;
  const rest = left === 0 ? "" : ` ${left} ${left === 1 ? "was" : "were"} not asked and ${left === 1 ? "is" : "are"} not counted.`;
  return { title: `Stopped after ${played} of ${total} answers.`, detail: `${why} ${kept}${rest}`, resume: left === 0 ? null : `Run the other ${left}`, left };
}

// --- a finished measurement

export type DataTile = { value: string; label: string };
export type DataCompare = { tone: "bad" | "ok" | "dim"; title: string; detail: string };
export type DataCategory = { name: string; right: number; total: number; share: number };
export type DataCellState = "right" | "wrong" | "running" | "pending" | "not_run";
export type DataCell = { way: DataWay; state: DataCellState; mark: string; said: string; queries: string; time: string };
export type DataQueryLine = { sql: string; result: string; failed: boolean };
export type DataDetail = {
  question: string;
  expected: string;
  checkSql: string;
  ways: { way: DataWay; label: string; answer: string | null; queries: DataQueryLine[] }[];
};
export type DataRow = { key: string; name: string; category: string; text: string; expected: string; cells: DataCell[]; wrong: boolean; detail: DataDetail };
export type DataWayView = { way: DataWay; label: string; tiles: DataTile[]; compare: DataCompare | null; categories: DataCategory[] };
export type DataPanel = { arm: string; title: string; model: string; ways: DataWayView[]; rows: DataRow[] };
export type DataResult = {
  when: string;
  who: string;
  /** `golem 0.42 · 11 min 40 s`, or an empty string. */
  footer: string;
  pinned: boolean;
  panels: DataPanel[];
};

export function dataWays(who: DataWho): DataWay[] {
  return who === "both" ? ["chat", "analyst"] : [who];
}

const ANSWER_CAP = 2000;

function cellOf(run: EvalDataRun | undefined, way: DataWay): DataCell {
  const none = { way, said: "", queries: "", time: "" };
  if (run === undefined || run.end === "pending") return { ...none, state: "pending", mark: "·" };
  if (run.end === "running") return { ...none, state: "running", mark: "●" };
  if (run.end === "not_run" || run.end === "cancelled") return { ...none, state: "not_run", mark: "–" };
  const right = run.right === true;
  const said = run.said ?? "";
  const failed = run.end === "failed" || run.end === "timeout";
  const word = failed && run.right == null ? (run.end === "timeout" ? "did not finish in time" : "did not finish") : "";
  const note = run.note === undefined || run.note === "" ? "" : ` (${run.note})`;
  return {
    way,
    state: right ? "right" : "wrong",
    mark: right ? "✓" : "✗",
    said: `${said === "" ? word : said}${note}`.trim(),
    queries: String((run.queries ?? []).length),
    time: run.seconds == null ? "" : secs(run.seconds),
  };
}

function queryLine(query: NonNullable<EvalDataRun["queries"]>[number]): DataQueryLine {
  if (query.error != null) return { sql: query.sql, result: query.error, failed: true };
  return { sql: query.sql, result: query.rows == null ? "" : `${query.rows} ${query.rows === 1 ? "row" : "rows"}`, failed: false };
}

function compareOf(change: EvalDataChange, score: EvalDataScore | undefined, right: number, now: Date): DataCompare {
  const diff = (score?.right ?? right) - change.before_right;
  const on = change.pinned === true ? `the baseline of ${whenText(change.against_at, now)}` : whenText(change.against_at, now);
  const names = (list: readonly string[] | undefined): string => (list === undefined || list.length === 0 ? "none" : list.join(", "));
  const title = diff < 0 ? `${-diff} fewer right than ${on}` : diff > 0 ? `${diff} more right than ${on}` : `The same number right as ${on}`;
  const before = `(${change.before_right} / ${change.before_total}, same model)`;
  return { tone: diff < 0 ? "bad" : diff > 0 ? "ok" : "dim", title, detail: `${before}. Worse: ${names(change.worse)}. Better: ${names(change.better)}.` };
}

/** A question as a person names it in a comparison: its category and its short name. */
export function questionTitle(questions: readonly EvalDataQuestion[], name: string): string {
  const q = questions.find((each) => each.name === name);
  const short = name.replace(/[-_]+/g, " ");
  return q === undefined ? short : `${q.category} · ${short}`;
}

function durationText(m: EvalDataMeasurement): string {
  if (m.ended_at == null) return "";
  const ms = new Date(m.ended_at).getTime() - new Date(m.started_at).getTime();
  return Number.isNaN(ms) || ms < 0 ? "" : secs(ms / 1000);
}

/** A finished (or stopped) measurement, per arm: tiles, the comparison, the categories and the table of questions. */
export function dataResult(m: EvalDataMeasurement, now: Date = new Date()): DataResult {
  const ways = dataWays(m.who);
  const runOf = new Map(m.runs.map((run) => [`${run.arm}|${run.way}|${run.question}`, run]));
  const named = (list: readonly string[] | undefined): string[] => (list ?? []).map((name) => questionTitle(m.questions, name));
  const panels = m.arms.map((arm): DataPanel => {
    const wayViews = ways.map((way): DataWayView => {
      const score = (m.scores ?? []).find((each) => each.arm === arm.name && each.way === way);
      const runs = m.questions.map((q) => runOf.get(`${arm.name}|${way}|${q.name}`));
      const right = runs.filter((run) => run?.right === true).length;
      const answered = runs.filter((run) => run !== undefined && FINISHED.has(run.end)).length;
      const order: string[] = [];
      const by = new Map<string, { right: number; total: number }>();
      m.questions.forEach((q, at) => {
        if (!by.has(q.category)) {
          order.push(q.category);
          by.set(q.category, { right: 0, total: 0 });
        }
        const bucket = by.get(q.category);
        if (bucket !== undefined) {
          bucket.total += 1;
          if (runs[at]?.right === true) bucket.right += 1;
        }
      });
      const change = (m.changes ?? []).find((each) => each.arm === arm.name && each.way === way);
      const queries = score?.queries_per_answer;
      const fixed = score?.fixed ?? runs.reduce((sum, run) => sum + (run?.fixed ?? 0), 0);
      const median = score?.median_seconds;
      const total = score?.total ?? answered;
      const compare = change === undefined ? null : compareOf({ ...change, worse: named(change.worse), better: named(change.better) }, score, right, now);
      return {
        way,
        label: wayLabel(way),
        tiles: [
          { value: `${score?.right ?? right} / ${total}`, label: "right" },
          { value: queries == null ? "–" : String(Math.round(queries * 10) / 10), label: "queries per answer" },
          { value: String(fixed), label: "queries that failed, then fixed" },
          { value: median == null ? "–" : secs(median), label: "median time per question" },
        ],
        compare,
        categories: order.map((name) => {
          const bucket = by.get(name) ?? { right: 0, total: 0 };
          return { name, right: bucket.right, total: bucket.total, share: bucket.total === 0 ? 0 : bucket.right / bucket.total };
        }),
      };
    });
    const rows = m.questions.map((q): DataRow => {
      const cells = ways.map((way) => cellOf(runOf.get(`${arm.name}|${way}|${q.name}`), way));
      return {
        key: `${arm.name}|${q.name}`,
        name: q.name,
        category: q.category,
        text: q.text,
        expected: expectedText(q),
        cells,
        wrong: cells.some((cell) => cell.state === "wrong"),
        detail: {
          question: q.text,
          expected: expectedText(q),
          checkSql: q.check_sql ?? "",
          ways: ways.map((way) => {
            const run = runOf.get(`${arm.name}|${way}|${q.name}`);
            const answer = run?.answer;
            return { way, label: wayLabel(way), answer: answer === undefined || answer === "" ? null : answer.length > ANSWER_CAP ? `${answer.slice(0, ANSWER_CAP)}…` : answer, queries: (run?.queries ?? []).map(queryLine) };
          }),
        },
      };
    });
    return { arm: arm.name, title: `${armLabel(arm.name)} · ${arm.model}`, model: arm.model, ways: wayViews, rows };
  });
  const version = m.golem_version == null || m.golem_version === "" ? "" : `golem ${m.golem_version}`;
  const footer = [version, durationText(m)].filter((part) => part !== "").join(" · ");
  return { when: whenText(m.started_at, now), who: whoLabel(m.who), footer, pinned: m.pinned === true, panels };
}

/** The rows a running measurement shows so far: those answered and the one that plays now. */
export function dataLiveRows(m: EvalDataMeasurement): { key: string; mark: string; state: DataCellState; name: string; way: DataWay; arm: string; text: string }[] {
  return m.runs
    .filter((run) => FINISHED.has(run.end) || run.end === "running")
    .map((run) => {
      const cell = cellOf(run, run.way);
      return { key: `${run.arm}|${run.way}|${run.question}`, mark: cell.mark, state: cell.state, name: run.question, way: run.way, arm: run.arm, text: cell.state === "running" ? "now" : `${cell.time} · ${cell.queries} queries` };
    });
}
