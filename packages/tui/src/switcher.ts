import type { SessionSummary } from "@golem/client";
import { CLAUDE_TITLE_MARK, claudeListState, isClaudeSession } from "./claude-session.ts";
import { groupHelpers, helperLabel, helperRowCard, helperRowState, helperWords, isRoutineSession, isWaiting, sessionState, type HelperRowState, type HelperSquare } from "@golem/view";

/** The selection is a session id, so it stays put while live summaries reorder the list. */
export type SwitcherState = {
  open: boolean;
  selected: string | null;
  query: string;
  confirm: boolean;
};

export const closedSwitcher: SwitcherState = { open: false, selected: null, query: "", confirm: false };

export type SwitcherKey =
  | "up"
  | "down"
  | "enter"
  | "new"
  | "close"
  | "arm"
  | "confirm"
  | "disarm"
  | "backspace"
  | "clear-query"
  | { kind: "type"; text: string };

export type SwitcherAction =
  | { kind: "none" }
  | { kind: "open"; sessionId: string }
  | { kind: "new" }
  | { kind: "close" }
  | { kind: "close-session"; sessionId: string };

/** One helper of the open lead, as a line under its row. */
export type SwitcherHelperLine = {
  sessionId: string;
  /** The mark: working, queued, asks you, or done. */
  square: HelperRowState;
  /** The agent type and the rest of its title. */
  text: string;
  /** Its newest step, or null before the first step. */
  step: string | null;
};

export type SwitcherRow = {
  /** The helpers of this session, under its row, in the order of the call. Only the lead of the open chat has any. */
  lines: SwitcherHelperLine[];
  /** The session is a fork of another: a small grey tag after its title. */
  fork: boolean;
  sessionId: string;
  selected: boolean;
  current: boolean;
  running: boolean;
  /** The running run's model call waits in line (`slot`, `provider` or `load`). */
  queued: boolean;
  /** A run waits for a tool approval. */
  waiting: boolean;
  /** A routine started the session. */
  routine: boolean;
  /** A Claude Code session: the list draws Claude's mark before the title. */
  claude: boolean;
  title: string;
  age: string;
  /** One square for each helper of this session that is not done. */
  helpers: HelperSquare[];
  /** `2 helpers working`, or null for no squares. */
  helperWords: string | null;
};

export const NO_SESSIONS = "No sessions yet. Press n to start one.";
export const UNTITLED = "untitled";

const QUERY_MAX = 200;

export function openSwitcher(current: string | null): SwitcherState {
  return { open: true, selected: current, query: "", confirm: false };
}

/**
 * Sessions whose title contains `query`, ignoring case. An empty query keeps every session.
 * A helper is not a row: its lead shows it (see `groupHelpers`).
 */
export function visibleSessions(sessions: readonly SessionSummary[], query: string): SessionSummary[] {
  const { rows } = groupHelpers(sessions);
  if (query.length === 0) {
    return rows;
  }
  const needle = query.toLowerCase();
  return rows.filter((summary) => (summary.title ?? UNTITLED).toLowerCase().includes(needle));
}

/** The hint under the switcher header. Confirm, a typed filter, then the idle list. */
export function switcherHint(state: SwitcherState, sessions: readonly SessionSummary[]): string {
  if (state.confirm) {
    return `Close "${rowTitle(state, sessions)}"? y / Esc`;
  }
  if (state.query.length > 0) {
    return `filter: ${state.query}  ↑↓ move · Enter open · Ctrl-D close · Esc clear`;
  }
  return "↑↓ move · Enter open · n new · type to filter · Ctrl-D close · Esc close";
}

/** Apply one key while the switcher is open. Enter on the current session just closes it. */
export function pressSwitcher(
  state: SwitcherState,
  sessions: readonly SessionSummary[],
  key: SwitcherKey,
  current: string | null,
): { state: SwitcherState; action: SwitcherAction } {
  if (state.confirm && key !== "confirm" && key !== "disarm") {
    return { state, action: { kind: "none" } };
  }
  if (key === "disarm") {
    return { state: { ...state, confirm: false }, action: { kind: "none" } };
  }
  if (key === "close") {
    return { state: closedSwitcher, action: { kind: "close" } };
  }
  if (key === "clear-query") {
    return { state: { ...state, query: "" }, action: { kind: "none" } };
  }
  if (key === "backspace") {
    return { state: { ...state, query: state.query.slice(0, -1) }, action: { kind: "none" } };
  }
  if (typeof key === "object") {
    return {
      state: { ...state, query: (state.query + key.text).slice(0, QUERY_MAX) },
      action: { kind: "none" },
    };
  }
  const visible = visibleSessions(sessions, state.query);
  if (key === "arm") {
    if (visible.length === 0) {
      return { state, action: { kind: "none" } };
    }
    return { state: { ...state, confirm: true }, action: { kind: "none" } };
  }
  if (key === "confirm") {
    const chosen = visible[selectedIndex(state, visible)];
    if (chosen === undefined) {
      return { state: { ...state, confirm: false }, action: { kind: "none" } };
    }
    return {
      state: { ...state, confirm: false },
      action: { kind: "close-session", sessionId: chosen.session_id },
    };
  }
  if (key === "new") {
    return { state: closedSwitcher, action: { kind: "new" } };
  }
  const index = selectedIndex(state, visible);
  if (key === "enter") {
    const chosen = visible[index];
    if (chosen === undefined || chosen.session_id === current) {
      return { state: closedSwitcher, action: { kind: "close" } };
    }
    return { state: closedSwitcher, action: { kind: "open", sessionId: chosen.session_id } };
  }
  const step = key === "up" ? -1 : 1;
  const next = visible[Math.min(Math.max(index + step, 0), visible.length - 1)];
  return { state: { ...state, selected: next?.session_id ?? null }, action: { kind: "none" } };
}

/** At most `rows` sessions, scrolled so the selected one is visible. */
export function layoutSwitcher(input: {
  state: SwitcherState;
  sessions: readonly SessionSummary[];
  current: string | null;
  now: number;
  columns: number;
  rows: number;
}): SwitcherRow[] {
  const sessions = visibleSessions(input.sessions, input.state.query);
  const { rows } = input;
  if (rows <= 0) {
    return [];
  }
  const index = selectedIndex(input.state, sessions);
  const { squares, nested } = groupHelpers(input.sessions, { openId: input.current });
  // The lead of the open chat shows its helpers as lines under its row; they take their share of the height.
  const openLead = openLeadId(input.sessions, input.current);
  const openLines = helperLines(nested.get(openLead ?? "") ?? [], input.now, input.columns).slice(0, Math.max(0, rows - 1));
  const budget = rows - openLines.length;
  const start = Math.min(Math.max(0, index - budget + 1), Math.max(0, sessions.length - budget));
  return sessions.slice(start, start + budget).map((summary, offset) => {
    const age = relativeAge(summary.updated_at, input.now);
    const helpers = squares.get(summary.session_id) ?? [];
    const claude = isClaudeSession(summary);
    const claudeState = claude ? claudeListState(summary) : null;
    return {
      lines: summary.session_id === openLead ? openLines : [],
      fork: summary.forked_from !== undefined && summary.forked_from !== null,
      sessionId: summary.session_id,
      selected: start + offset === index,
      current: summary.session_id === input.current,
      running: claudeState === null ? summary.status === "running" : claudeState.running,
      queued: claudeState === null && sessionState(summary) === "queued",
      waiting: claudeState === null ? isWaiting(summary) : claudeState.waiting || isWaiting(summary),
      routine: isRoutineSession(summary),
      claude,
      title: fit(
        summary.title ?? UNTITLED,
        input.columns - ROW_CHROME - age.length - (isRoutineSession(summary) ? 2 : 0) - (claude ? CLAUDE_TITLE_MARK.length : 0) - (summary.forked_from === undefined || summary.forked_from === null ? 0 : FORK_TAG.length + 1) - (helpers.length > 0 ? helpers.length + 1 : 0),
      ),
      age,
      helpers,
      helperWords: helperWords(helpers),
    };
  });
}

/** The lead of the open chat: the chat itself, or the lead when it is a helper. Null when no chat is open. */
function openLeadId(sessions: readonly SessionSummary[], current: string | null): string | null {
  if (current === null) {
    return null;
  }
  return sessions.find((summary) => summary.session_id === current)?.parent_session_id ?? current;
}

/** The grey word after a fork's title. */
export const FORK_TAG = "fork";

/** The helpers of a lead as lines: a mark, the agent type and brief, the newest step while it works. */
function helperLines(helpers: readonly SessionSummary[], now: number, columns: number): SwitcherHelperLine[] {
  return helpers.map((helper) => {
    const { agent, brief } = helperLabel(helper);
    const state = helperRowState(helper);
    const text = fit([agent, brief].filter((part) => part !== "").join(" "), Math.max(8, Math.floor((columns - LINE_CHROME) / 2)));
    const room = columns - LINE_CHROME - text.length - 2;
    const step = state === "done" ? "" : (helperRowCard([helper], now)?.blocks[0]?.step ?? "");
    return {
      sessionId: helper.session_id,
      square: state,
      text,
      step: step === "" || room < 4 ? null : fit(step, room),
    };
  });
}

/** The indent, the mark and the spaces around the text of a helper line. */
const LINE_CHROME = 7;

/** `now`, then minutes, hours, and days, then the date. */
export function relativeAge(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "";
  }
  const minutes = Math.floor(Math.max(0, now - then) / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return `${days}d`;
  }
  return new Date(then).toISOString().slice(0, 10);
}

/** Pointer, dot, and the spaces around them and the age. */
const ROW_CHROME = 6;

function rowTitle(state: SwitcherState, sessions: readonly SessionSummary[]): string {
  const visible = visibleSessions(sessions, state.query);
  const chosen = visible[selectedIndex(state, visible)];
  const title = chosen?.title;
  return title === undefined || title === null || title.length === 0 ? UNTITLED : title;
}

function selectedIndex(state: SwitcherState, sessions: readonly SessionSummary[]): number {
  const found = sessions.findIndex((summary) => summary.session_id === state.selected);
  return found < 0 ? 0 : found;
}

function fit(text: string, width: number): string {
  if (width <= 0) {
    return "";
  }
  return text.length <= width ? text : `${text.slice(0, Math.max(0, width - 1))}…`;
}
