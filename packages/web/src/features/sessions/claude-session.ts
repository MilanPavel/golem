import type { SessionSummary } from "../../store/session-list.ts";

/** What the daemon says about a session that Claude Code owns (ADR-065). */
export type ClaudeSession = NonNullable<SessionSummary["external"]>;

/** Where the sessions panel takes its rows from. */
export type SourceFilter = "all" | "golem" | "claude-code";

/** The Claude Code side of a session, or null for any other. */
export function claudeOf(session: Pick<SessionSummary, "external"> | undefined | null): ClaudeSession | null {
  const external = session?.external;
  return external?.tool === "claude-code" ? external : null;
}

/** True when the list has a Claude Code session; the source filter shows only then. */
export function hasClaudeSessions(sessions: readonly Pick<SessionSummary, "external">[]): boolean {
  return sessions.some((session) => claudeOf(session) !== null);
}

export function matchesSource(session: Pick<SessionSummary, "external">, filter: SourceFilter): boolean {
  if (filter === "all") return true;
  return (claudeOf(session) !== null) === (filter === "claude-code");
}

/** The words after the folder in a row: where Claude Code is running, or that it needs you. Nothing for idle and ended. */
export function claudeRowNote(live: ClaudeSession["live"]): string | null {
  if (live === "working") return "in Terminal";
  if (live === "waiting") return "needs you";
  return null;
}

/** A session that still runs in a terminal. Its bottom is the "open in a terminal" box. */
export function inTerminal(claude: ClaudeSession): boolean {
  return claude.live !== "ended";
}

const hhmm = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** `started at 14:02`, or `ended at 11:58`. The weekday goes in front when it is not today. */
export function originWhen(claude: ClaudeSession, created: string, updated: string, now: number = Date.now()): string {
  const ended = claude.live === "ended";
  const at = ended ? updated : created;
  const day = new Date(at);
  const prefix = day.toDateString() === new Date(now).toDateString() ? "" : `${day.toLocaleDateString([], { weekday: "short" })} `;
  return `${ended ? "ended" : "started"} at ${prefix}${hhmm(at)}`;
}
