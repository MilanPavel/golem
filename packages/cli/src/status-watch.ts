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
}

export const DOWN_LINE: WatchLine = { daemon: "down", state: "", running: 0, needs: [] };

/** The sessions of the list, as the line says them. Pure. */
export function watchLine(state: string, sessions: readonly InboxSession[], now: number): WatchLine {
  const running = sessions.filter((session) => session.status === "running").length;
  const needs = inboxItems(sessions, now).map(needOf);
  return { daemon: "up", state, running, needs };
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
