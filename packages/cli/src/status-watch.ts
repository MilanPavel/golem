import { inboxItems, type InboxItem, type InboxSession } from "@golem/view";

/** One item that needs the user, as the desktop tray reads it. */
export interface NeedItem {
  /** `<session id>:<call id>`, what `golem approve` takes. For a question that has no call (a consent) it is the session id alone. */
  id: string;
  session_id: string;
  kind: "approval" | "consent" | "batch";
  /** One line, as the Inbox says it: `Run git push`. */
  summary: string;
  /** True when `golem approve <id> allow|deny` answers it. */
  answerable: boolean;
}

/** One line of `golem status --watch --json`. */
export interface WatchLine {
  /** `up` while the daemon answers, `down` while it does not. */
  daemon: "up" | "down";
  /** The daemon's own state (`running`), empty while it is down. */
  state: string;
  /** Sessions with a run open. */
  running: number;
  needs: NeedItem[];
  /** Up to 5 sessions with a run open, newest first. Left out while the daemon is down. */
  working?: WorkingItem[];
  /** The model a new session gets, `provider/name`. Left out when the daemon does not say. */
  default_model?: string;
  /** What the routines list says. Left out while the daemon does not answer it. */
  routines?: RoutinesFact;
  /** The models held in memory now (`ref` is what `golem models unload` takes). Left out when the daemon does not say. */
  models?: LoadedFact[];
}

/** One model an engine holds in memory. */
export interface LoadedFact {
  ref: string;
  engine: string;
  bytes: number;
}

/** One session with a run open. */
export interface WorkingItem {
  session_id: string;
  title: string;
  /** When the session was created (stable, so the line does not change every second). */
  since: string;
  /** True when a routine started the session (`origin` is `routine:<name>`). */
  routine: boolean;
}

/** `paused` is true when there are routines and all of them are paused; `next` the next two runs. */
export interface RoutinesFact {
  paused: boolean;
  next: { name: string; at: string }[];
}

/** What the polled replies of the daemon add to the line. */
export interface Polled {
  defaultModel?: string;
  routines?: RoutinesFact;
  models?: LoadedFact[];
}

export const MAX_WORKING = 5;
export const NEXT_ROUTINES = 2;

export const DOWN_LINE: WatchLine = { daemon: "down", state: "", running: 0, needs: [] };

/** The sessions of the list, as the line says them. Pure. */
export function watchLine(state: string, sessions: readonly WatchSession[], now: number, polled: Polled = {}): WatchLine {
  const open = sessions.filter((session) => session.status === "running");
  const needs = inboxItems(sessions, now).map(needOf);
  const line: WatchLine = { daemon: "up", state, running: open.length, needs, working: working(open) };
  if (polled.defaultModel !== undefined) line.default_model = polled.defaultModel;
  if (polled.routines !== undefined) line.routines = polled.routines;
  if (polled.models !== undefined) line.models = polled.models;
  return line;
}

/** A session of the list with the two fields the working rows need; an older daemon may leave them out. */
export type WatchSession = InboxSession & { created_at?: string; origin?: string };

function working(open: readonly WatchSession[]): WorkingItem[] {
  return open
    .map((session) => ({
      session_id: session.session_id,
      title: session.title?.trim() ? session.title : "Untitled",
      since: session.created_at ?? "",
      routine: session.origin?.startsWith("routine:") === true,
    }))
    .sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : a.session_id < b.session_id ? -1 : 1))
    .slice(0, MAX_WORKING);
}

/** The routines of `routine.list` as the line says them: the next two runs of those that can run. Pure. */
export function routinesFact(routines: readonly { config: { name: string }; next_at?: string | null; paused?: boolean; blocked?: boolean }[]): RoutinesFact {
  const usable = routines.filter((routine) => routine.blocked !== true);
  const next = usable
    .filter((routine) => routine.paused !== true && typeof routine.next_at === "string" && routine.next_at !== "")
    .map((routine) => ({ name: routine.config.name, at: routine.next_at as string }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(0, NEXT_ROUTINES);
  return { paused: usable.length > 0 && usable.every((routine) => routine.paused === true), next };
}

/** The rows of `model.loaded` as the line says them. Pure. */
export function loadedFact(models: readonly { ref: string; engine: string; bytes: number }[]): LoadedFact[] {
  return models.map((model) => ({ ref: model.ref, engine: model.engine, bytes: model.bytes }));
}

function needOf(item: InboxItem): NeedItem {
  const answerable = item.kind === "approval" && item.callId !== null;
  return {
    id: answerable ? `${item.answerSessionId}:${item.callId}` : item.answerSessionId,
    session_id: item.answerSessionId,
    kind: item.kind,
    summary: item.headline.replace(/`/g, ""),
    answerable,
  };
}

/** The line as one JSON object and a newline. */
export function formatWatchLine(line: WatchLine): string {
  return `${JSON.stringify(line)}\n`;
}

export type StatusArgs = { kind: "plain" } | { kind: "json" } | { kind: "watch" } | { kind: "error"; message: string };

export const STATUS_USAGE = "usage: golem status [--json] | golem status --watch --json";

/** The words after `golem status`. `--watch` only streams JSON lines, so it needs `--json`. */
export function parseStatusArgs(given: readonly string[]): StatusArgs {
  const flags = new Set(given);
  if (flags.size !== given.length || given.some((arg) => arg !== "--watch" && arg !== "--json")) {
    return { kind: "error", message: STATUS_USAGE };
  }
  if (flags.has("--watch")) {
    return flags.has("--json") ? { kind: "watch" } : { kind: "error", message: "golem status --watch needs --json" };
  }
  return flags.has("--json") ? { kind: "json" } : { kind: "plain" };
}

export type ApproveArgs = { kind: "approve"; sessionId: string; callId: string; decision: "allow" | "deny" } | { kind: "error"; message: string };

export const APPROVE_USAGE = "usage: golem approve <id> allow|deny (the id is the one golem status --watch --json prints)";

/** `golem approve <session>:<call> allow|deny`. */
export function parseApproveArgs(given: readonly string[]): ApproveArgs {
  const [id, decision, ...extra] = given;
  if (id === undefined || extra.length > 0 || (decision !== "allow" && decision !== "deny")) {
    return { kind: "error", message: APPROVE_USAGE };
  }
  const colon = id.indexOf(":");
  if (colon <= 0 || colon === id.length - 1) {
    return { kind: "error", message: `${id} is not an approval id. ${APPROVE_USAGE}` };
  }
  return { kind: "approve", sessionId: id.slice(0, colon), callId: id.slice(colon + 1), decision };
}
