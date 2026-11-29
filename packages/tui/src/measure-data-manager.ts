import type { EvalDataMeasurement } from "@golem/client";
import {
  DATA_PRIVACY_NOTE,
  WHO_CHOICES,
  armRows,
  dataIntro,
  dataList,
  dataLiveRows,
  dataProgressView,
  dataResult,
  dataRunningId,
  dataStoppedView,
  lastDataLine,
  memoryWarning,
  questionLines,
  resumePlan,
  startPlan,
  whoNote,
  type ArmRow,
  type DataRow,
  type DataWho,
  type MeasureTone,
} from "@golem/view";

import { rule, wrapText } from "./agents-read.ts";
import type { McpManagerLine, McpTone } from "./mcp-manager.ts";
import type { MeasureAction, MeasureData, MeasureKey, MeasureState } from "./measure-manager.ts";

/**
 * `/agents`, `m`, then `d`: Measure for data questions. The same arms and memory check as for helpers, one more choice
 * (`w`: who answers), `a` to read the questions, then one measurement with its numbers, the comparison with the last
 * one, the categories and the table of questions, and `p` to pin it as the baseline of its model. This file only says
 * where the user is and what a key asks for; `use-measure.ts` reads the data.
 */

export type DataListScreen = {
  selected: number;
  ticked: readonly string[];
  saved: boolean;
  who: DataWho;
  notice?: string;
  /** A delete of this id is waiting for `y`. */
  confirm?: string;
  /** The questions of the set are on screen (`a`). */
  questions?: boolean;
  scroll?: number;
};

export type DataRunScreen = {
  id: string;
  /** The table of questions is on screen (`a`), with the row `sel` under the cursor and the row `open` showing its detail. */
  table?: boolean;
  sel?: number;
  open?: number;
  scroll?: number;
  notice?: string;
  confirm?: boolean;
};

export type DataScreen = { list: DataListScreen; run: DataRunScreen | null };

export function openData(): DataScreen {
  return { list: { selected: 0, ticked: [], saved: false, who: "chat" }, run: null };
}

const NOT_READ = "Not read yet. Try again in a moment.";
const WAIT = "Wait a moment, a call is on its way.";
const clamp = (index: number, count: number): number => Math.min(Math.max(index, 0), Math.max(0, count - 1));
const none = { kind: "none" } as const;
type Pressed = { state: MeasureState; action: MeasureAction };

const withData = (state: MeasureState, data: DataScreen): MeasureState => ({ ...state, data });
const helpersOnly = (state: MeasureState): MeasureState => ({ open: state.open, list: state.list, run: state.run });

function stepOf(key: MeasureKey, page: number): number {
  return key === "up" ? -1 : key === "down" ? 1 : key === "page-up" ? -page : key === "page-down" ? page : key === "top" ? -100000 : key === "bottom" ? 100000 : 0;
}

export function dataRows(data: MeasureData, now: Date = new Date()): { arms: ArmRow[]; earlier: ReturnType<typeof dataList> } {
  return { arms: armRows(data.dataPlan?.arms ?? []), earlier: dataList(data.dataList ?? [], now) };
}

function dataRunning(data: MeasureData): boolean {
  return dataRunningId(data.dataList ?? []) !== null || (data.dataPlan?.running ?? null) !== null;
}

function nextWho(who: DataWho): DataWho {
  const at = WHO_CHOICES.findIndex((choice) => choice.value === who);
  return WHO_CHOICES[(at + 1) % WHO_CHOICES.length]?.value ?? "chat";
}

export function pressData(state: MeasureState, screen: DataScreen, data: MeasureData, key: MeasureKey, now: Date = new Date()): Pressed {
  if (screen.run !== null) return pressRun(state, screen, screen.run, data, key);
  const list = screen.list;
  const base: DataListScreen = { selected: list.selected, ticked: list.ticked, saved: list.saved, who: list.who };
  const at = (next: DataListScreen): MeasureState => withData(state, { ...screen, list: next });
  const say = (notice: string): Pressed => ({ state: at({ ...base, notice }), action: none });
  if (list.confirm !== undefined) return key === "yes" ? { state: at(base), action: { kind: "data-delete", id: list.confirm } } : { state: at(base), action: none };
  if (list.questions === true) {
    if (key === "back" || key === "asks") return { state: at(base), action: none };
    return { state: at({ ...base, questions: true, scroll: Math.max(0, (list.scroll ?? 0) + stepOf(key, 8)) }), action: none };
  }
  if (key === "back" || key === "helpers") return { state: helpersOnly(state), action: { kind: "refresh" } };
  const { arms, earlier } = dataRows(data, now);
  const count = arms.length + earlier.length;
  const selected = clamp(list.selected, count);
  const row = selected < arms.length ? arms[selected] : undefined;
  const past = selected < arms.length ? undefined : earlier[selected - arms.length];
  const ticked = new Set(list.ticked.filter((name) => arms.some((arm) => arm.name === name)));
  switch (key) {
    case "up":
    case "down":
    case "page-up":
    case "page-down":
    case "top":
    case "bottom":
      return { state: at({ ...base, selected: clamp(selected + (key === "top" ? -count : key === "bottom" ? count : stepOf(key, 5)), count) }), action: none };
    case "refresh":
      return { state: at(base), action: { kind: "data-refresh" } };
    case "who": {
      const who = nextWho(list.who);
      return { state: at({ ...base, who }), action: { kind: "data-refresh", who } };
    }
    case "space": {
      if (row === undefined) return say("Space ticks an arm. Enter opens a measurement.");
      if (!row.canTick) return say(`${row.title} cannot run: ${row.reason}`);
      if (ticked.has(row.name)) ticked.delete(row.name);
      else ticked.add(row.name);
      return { state: at({ ...base, ticked: [...ticked] }), action: none };
    }
    case "saved":
      if (!arms.some((arm) => ticked.has(arm.name) && arm.needsSaved)) return say("Nothing ticked needs it. Only a tight or risky arm asks you to save your work.");
      return { state: at({ ...base, saved: !list.saved }), action: none };
    case "asks":
      return (data.dataPlan?.questions ?? []).length === 0 ? say("The questions are not read yet.") : { state: at({ ...base, questions: true, scroll: 0 }), action: none };
    case "enter": {
      if (past !== undefined) return { state: withData(state, { list: base, run: { id: past.id } }), action: { kind: "data-open", id: past.id } };
      if (data.busy) return say(WAIT);
      const plan = startPlan(arms, ticked, list.saved, dataRunning(data));
      if (!plan.canStart) return say(plan.line);
      return { state: at({ ...base, ticked: [...ticked] }), action: { kind: "data-start", arms: plan.arms, allowTight: plan.allowTight, ownRisk: plan.ownRisk, who: list.who } };
    }
    case "delete":
      if (past === undefined) return say("d deletes an earlier measurement. Move down to one first.");
      if (past.running) return say("It is running. Open it and stop it first.");
      return { state: at({ ...base, confirm: past.id }), action: none };
    default:
      return { state: at(base), action: none };
  }
}

function rowsLeft(found: EvalDataMeasurement, data: MeasureData): ArmRow[] {
  const left = new Set(found.runs.filter((run) => run.end === "not_run" || run.end === "pending").map((run) => run.arm));
  return armRows((data.dataPlan?.arms ?? []).filter((arm) => left.has(arm.name)));
}

function pressRun(state: MeasureState, screen: DataScreen, run: DataRunScreen, data: MeasureData, key: MeasureKey): Pressed {
  const clean: DataRunScreen = { id: run.id, ...(run.table === undefined ? {} : { table: run.table }), ...(run.sel === undefined ? {} : { sel: run.sel }), ...(run.open === undefined ? {} : { open: run.open }), ...(run.scroll === undefined ? {} : { scroll: run.scroll }) };
  const at = (next: DataRunScreen): MeasureState => withData(state, { ...screen, run: next });
  const say = (notice: string): Pressed => ({ state: at({ ...clean, notice }), action: none });
  const found = data.dataMeasurement !== undefined && data.dataMeasurement !== null && data.dataMeasurement.id === run.id ? data.dataMeasurement : null;
  if (run.table === true) {
    const rows = found === null ? 0 : (dataResult(found).panels[0]?.rows.length ?? 0);
    if (key === "back" || key === "asks") return { state: at({ id: run.id }), action: none };
    if (key === "open" || key === "enter") {
      const sel = clamp(run.sel ?? 0, rows);
      return { state: at({ ...clean, ...(run.open === sel ? { open: undefined } : { open: sel }) }), action: none };
    }
    const step = stepOf(key, 8);
    if (step !== 0) return { state: at({ ...clean, sel: clamp((run.sel ?? 0) + step, rows) }), action: none };
    return { state: at(clean), action: none };
  }
  if (key === "back") return { state: withData(state, { ...screen, run: null }), action: { kind: "data-refresh" } };
  if (run.confirm === true) return key === "yes" ? { state: at(clean), action: { kind: "data-delete", id: run.id } } : { state: at(clean), action: none };
  if (key === "asks") return found === null ? say(NOT_READ) : { state: at({ ...clean, table: true, sel: 0 }), action: none };
  const step = stepOf(key, 8);
  if (step !== 0) return { state: at({ ...clean, scroll: Math.max(0, (run.scroll ?? 0) + step) }), action: none };
  if (found === null) return key === "refresh" ? { state: at(clean), action: { kind: "data-open", id: run.id } } : say(NOT_READ);
  if (key === "saved") return found.state === "stopped" ? { state: withData(state, { list: { ...screen.list, saved: !screen.list.saved }, run: clean }), action: none } : say("Nothing here needs it.");
  if (data.busy && (key === "enter" || key === "stop" || key === "delete" || key === "pin")) return say(WAIT);
  switch (key) {
    case "stop":
      return found.state === "running" ? { state: at(clean), action: { kind: "data-stop", id: run.id } } : say("It is not running.");
    case "enter": {
      if (found.state !== "stopped") return say(found.state === "running" ? "It is running. x stops it, Esc goes back and it goes on." : "Nothing is left to run.");
      const view = dataStoppedView(found);
      if (view.resume === null) return say("Nothing is left to run.");
      const again = resumePlan(rowsLeft(found, data), screen.list.saved);
      if (!again.ready) return say(again.needsSaved && !screen.list.saved ? "Press t to tick the box first." : (again.warning ?? "It cannot run now."));
      return { state: at(clean), action: { kind: "data-resume", id: run.id, allowTight: again.allowTight, ownRisk: again.ownRisk } };
    }
    case "pin":
      return found.state === "done" ? { state: at(clean), action: { kind: "data-pin", id: run.id, pinned: found.pinned !== true } } : say("Only a finished measurement can be pinned.");
    case "delete":
      return found.state === "running" ? say("It is running. Stop it first (x).") : { state: at({ ...clean, confirm: true }), action: none };
    case "refresh":
      return { state: at(clean), action: { kind: "data-open", id: run.id } };
    default:
      return { state: at(clean), action: none };
  }
}

// --- the layout

const TONES: Record<MeasureTone, McpTone> = { ok: "ok", act: "wait", bad: "bad", dim: "off", view: "off" };

export const DATA_LIST_HINT = "↑/↓ move · space tick · t \"I saved my work\" · w who answers · enter start or open · a the questions · d delete · h helpers · Esc helpers";

function armLine(row: ArmRow, ticked: boolean, selected: boolean, titleWidth: number, modelWidth: number): McpManagerLine {
  const mark = !row.canTick ? { text: " - ", tone: "off" as const } : ticked ? { text: "[x]", tone: row.needsSaved ? ("wait" as const) : ("ok" as const) } : { text: "[ ]", tone: "off" as const };
  return { prefix: selected ? "❯ " : "  ", mark, text: `${row.title.padEnd(titleWidth)}  ${row.model.replace(/^[^/]+\//, "").padEnd(modelWidth)}  ${row.memoryLine}  ${row.tag.text}`, selected, dim: !row.canTick };
}

export function dataListLines(data: MeasureData, screen: DataScreen, width: number, now: Date): McpManagerLine[] {
  const view = screen.list;
  const out: McpManagerLine[] = [];
  if (data.error !== null) out.push({ text: data.error, mark: { text: "✘", tone: "bad" } }, { text: "" });
  if (data.dataPlan === undefined || data.dataPlan === null) {
    out.push({ text: data.error === null ? "asking the daemon…" : "The arms could not be read. r tries again.", dim: true });
    return out;
  }
  const { arms, earlier } = dataRows(data, now);
  const selected = clamp(view.selected, arms.length + earlier.length);
  for (const part of wrapText(dataIntro((data.dataPlan.questions ?? []).length || 30), Math.max(10, width - 2))) out.push({ text: part, dim: true });
  const last = lastDataLine(data.dataList ?? [], now);
  if (last !== null) out.push({ text: last, dim: true });
  out.push({ text: "" });
  const noRoom = memoryWarning(arms);
  if (noRoom !== null) out.push(...wrapText(noRoom, Math.max(10, width - 2)).map((text, at): McpManagerLine => (at === 0 ? { text, mark: { text: "!", tone: "wait" } } : { text: `  ${text}` })), { text: "" });
  const titleWidth = Math.max(0, ...arms.map((row) => row.title.length));
  const modelWidth = Math.max(0, ...arms.map((row) => row.model.replace(/^[^/]+\//, "").length));
  const ticked = new Set(view.ticked);
  arms.forEach((row, index) => {
    out.push(armLine(row, ticked.has(row.name), index === selected, titleWidth, modelWidth));
    if (index === selected && row.reason.length > 0) for (const part of wrapText(row.reason, Math.max(10, width - 8))) out.push({ text: `      ${part}`, dim: true });
  });
  const plan = startPlan(arms, ticked, view.saved, dataRunning(data));
  if (plan.needsSaved) out.push({ text: "" }, { prefix: "  ", mark: { text: view.saved ? "[x]" : "[ ]", tone: view.saved ? "ok" : "wait" }, text: `t  ${plan.confirm}` });
  out.push({ text: "" }, { text: `Who answers (w): ${WHO_CHOICES.map((choice) => (choice.value === view.who ? `[${choice.label}]` : choice.label)).join("  ")}` }, { text: `  ${whoNote(view.who)}`, dim: true });
  out.push({ text: "" }, { text: plan.canStart ? `enter start · ${plan.line}` : plan.line, dim: !plan.canStart });
  for (const part of wrapText(DATA_PRIVACY_NOTE, Math.max(10, width - 2))) out.push({ text: part, dim: true });
  if (earlier.length > 0) {
    out.push({ text: "" }, { text: rule("earlier", width), dim: true });
    earlier.forEach((row, index) => {
      const here = arms.length + index === selected;
      out.push({ prefix: here ? "❯ " : "  ", mark: { text: row.status.mark, tone: TONES[row.status.tone] }, text: `${row.status.text.padEnd(7)} ${row.when.padEnd(11)} ${row.arms}${row.note === "" ? "" : ` · ${row.note}`}`, selected: here });
      if (view.confirm === row.id) out.push({ text: "      Delete this measurement? y to delete · any other key to cancel", bold: true });
    });
  } else if (data.dataList !== undefined && data.dataList !== null) out.push({ text: "" }, { text: "No earlier measurements.", dim: true });
  return out;
}

export function dataQuestionsLines(data: MeasureData, width: number): McpManagerLine[] {
  const out: McpManagerLine[] = [{ text: "The questions. Each is marked right or wrong against the exact result.", dim: true }, { text: "" }];
  for (const line of questionLines(data.dataPlan?.questions ?? [])) {
    out.push({ text: line.category, bold: true });
    for (const part of wrapText(`"${line.text}"`, Math.max(10, width - 4))) out.push({ text: `  ${part}` });
    for (const part of wrapText(`The answer is ${line.expects}.${line.why === "" ? "" : ` ${line.why}`}`, Math.max(10, width - 4))) out.push({ text: `  ${part}`, dim: true });
    out.push({ text: "" });
  }
  return out;
}

function detailLines(row: DataRow, width: number): McpManagerLine[] {
  const wrap = (text: string, indent: string, max?: number): McpManagerLine[] => {
    const parts = wrapText(text, Math.max(10, width - indent.length - 2));
    const shown = max === undefined ? parts : parts.slice(0, max);
    return [...shown.map((part): McpManagerLine => ({ text: `${indent}${part}` })), ...(max !== undefined && parts.length > max ? [{ text: `${indent}…`, dim: true } as McpManagerLine] : [])];
  };
  const out: McpManagerLine[] = [...wrap(`The question: "${row.detail.question}"`, "      "), ...wrap(`Expected: ${row.detail.expected}`, "      ")];
  if (row.detail.checkSql !== "") out.push({ text: "      The check query:" }, ...wrap(row.detail.checkSql, "        ", 4).map((line) => ({ ...line, dim: true })));
  for (const way of row.detail.ways) {
    out.push({ text: `      Answer from ${way.label}:` });
    if (way.answer === null) out.push({ text: "        No answer was kept for this run.", dim: true });
    else out.push(...wrap(way.answer, "        ", 8));
    for (const query of way.queries) {
      out.push(...wrap(query.sql, "        ", 3).map((line) => ({ ...line, dim: true })), { text: `          ${query.failed ? `Error: ${query.result}` : query.result}`, mark: query.failed ? { text: "✗", tone: "bad" as const } : { text: "✓", tone: "ok" as const } });
    }
  }
  return out;
}

function bar(share: number, cells: number): string {
  const full = Math.round(Math.min(1, Math.max(0, share)) * cells);
  return "█".repeat(full) + "░".repeat(cells - full);
}

function tableLines(m: EvalDataMeasurement, run: DataRunScreen, width: number, room: number): McpManagerLine[] {
  const rows = dataResult(m).panels[0]?.rows ?? [];
  const body: McpManagerLine[] = [];
  const sel = clamp(run.sel ?? 0, rows.length);
  let at = 0;
  rows.forEach((row, index) => {
    if (index === sel) at = body.length;
    const here = index === sel;
    const first = row.cells[0];
    const cells = row.cells.map((cell) => `${cell.mark} ${cell.said.slice(0, 18)} ${cell.queries}q ${cell.time}`.trimEnd()).join(" | ");
    body.push({
      prefix: here ? "❯ " : "  ",
      mark: first === undefined ? undefined : { text: first.mark, tone: first.state === "right" ? "ok" : first.state === "wrong" ? "bad" : "off" },
      text: `${row.text.slice(0, 32).padEnd(32)} ${row.expected.slice(0, 14).padEnd(14)} ${cells}`.trimEnd(),
      selected: here,
    });
    if (run.open === index) body.push(...detailLines(row, width));
  });
  const start = Math.min(Math.max(0, at - Math.floor(room / 2)), Math.max(0, body.length - room));
  return body.slice(start, start + room);
}

export function dataRunLines(data: MeasureData, screen: DataScreen, run: DataRunScreen, width: number, room: number, now: Date): { lines: McpManagerLine[]; hint: string; trail: string } {
  const m = data.dataMeasurement !== undefined && data.dataMeasurement !== null && data.dataMeasurement.id === run.id ? data.dataMeasurement : null;
  const out: McpManagerLine[] = [];
  const summary = (data.dataList ?? []).find((item) => item.id === run.id);
  const when = summary === undefined ? run.id : (dataList([summary], now)[0]?.when ?? run.id);
  const trail = `Agents › Measure › Data › ${when}`;
  if (data.error !== null) out.push({ text: data.error, mark: { text: "✘", tone: "bad" } }, { text: "" });
  if (m === null) {
    out.push({ text: "reading the measurement…", dim: true });
    return { lines: out, hint: "r read again · Esc back", trail };
  }
  if (run.table === true) return { lines: [...out, ...tableLines(m, run, width, Math.max(1, room - out.length))], hint: "↑/↓ move · o open the question · a or Esc back", trail: `${trail} · questions` };
  if (m.state === "running") {
    const view = dataProgressView(m, data.live);
    out.push({ text: `${bar(view.share, Math.min(20, Math.max(5, width - 30)))}  ${view.time}`.trimEnd(), mark: { text: "●", tone: "wait" } });
    if (view.what !== "") out.push({ text: view.what });
    if (view.memory !== null) out.push({ text: `mem ${view.memory}`, dim: true });
    out.push({ text: "" });
    for (const row of dataLiveRows(m).slice(-Math.max(1, Math.min(6, room - out.length - 2)))) {
      out.push({ mark: { text: row.mark, tone: row.state === "right" ? "ok" : row.state === "wrong" ? "bad" : row.state === "running" ? "wait" : "off" }, text: `${row.name.slice(0, 28).padEnd(28)} ${row.text}`.trimEnd() });
    }
    return { lines: out, hint: "x stop · a the questions · Esc back to the list (the run goes on)", trail: `${trail} · ${view.title.toLowerCase()}` };
  }
  if (m.state === "stopped") {
    const view = dataStoppedView(m);
    out.push({ text: view.title, mark: { text: "■", tone: "bad" }, bold: true });
    for (const part of wrapText(view.detail, Math.max(10, width - 2))) out.push({ text: part });
    const again = resumePlan(rowsLeft(m, data), screen.list.saved);
    if (view.resume !== null && again.warning !== null) out.push({ text: "" }, ...wrapText(again.warning, Math.max(10, width - 2)).map((text, at): McpManagerLine => (at === 0 ? { text, mark: { text: "!", tone: "wait" } } : { text: `  ${text}` })));
    if (view.resume !== null && again.needsSaved) out.push({ text: "" }, { prefix: "  ", mark: { text: screen.list.saved ? "[x]" : "[ ]", tone: screen.list.saved ? "ok" : "wait" }, text: `t  ${again.confirm}` });
    const keys = [view.resume === null ? null : `enter ${view.resume.toLowerCase()}`, view.resume !== null && again.needsSaved ? "t the box" : null, "d delete", "Esc back"].filter((text): text is string => text !== null);
    return { lines: out, hint: keys.join(" · "), trail: `${trail} · stopped` };
  }
  const result = dataResult(m, now);
  out.push({ text: `${result.when} · answered by ${result.who}${result.pinned ? " · the baseline" : ""}${result.footer === "" ? "" : ` · ${result.footer}`}`, bold: true });
  for (const panel of result.panels) {
    out.push({ text: panel.title, dim: true });
    for (const way of panel.ways) {
      const numbers = way.tiles.map((tile) => `${tile.value} ${tile.label}`).join(" · ");
      out.push({ text: panel.ways.length > 1 ? `${way.label}: ${numbers}` : numbers, mark: { text: "✓", tone: "ok" } });
      if (way.compare !== null) {
        const tone = way.compare.tone === "bad" ? "bad" : way.compare.tone === "ok" ? "ok" : "off";
        for (const [at, part] of wrapText(`${way.compare.title} ${way.compare.detail}`, Math.max(10, width - 2)).entries()) out.push(at === 0 ? { text: part, mark: { text: tone === "bad" ? "▼" : tone === "ok" ? "▲" : "=", tone } } : { text: `  ${part}` });
      }
      for (const category of way.categories) out.push({ text: `  ${category.name.padEnd(18)} ${bar(category.share, 10)} ${category.right}/${category.total}` });
    }
  }
  out.push({ text: "" }, { text: "Nothing to apply: this measurement is a report.", dim: true });
  const start = Math.min(run.scroll ?? 0, Math.max(0, out.length - room));
  return { lines: out.slice(start, start + room), hint: `p ${result.pinned ? "unpin the baseline" : "pin as baseline"} · a the questions · d delete · ↑/↓ scroll · Esc back`, trail: `${trail} · done` };
}
