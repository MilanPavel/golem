import type { SessionSummary } from "@golem/client";

import { CLAUDE_MARK } from "./theme.ts";

/** The mirrored Claude Code session a summary stands for, or null for any other session. */
export function claudeOf(summary: SessionSummary | undefined | null): NonNullable<SessionSummary["external"]> | null {
  const external = summary?.external ?? null;
  return external !== null && external.tool === "claude-code" ? external : null;
}

/** True when the summary is a Claude Code session; golem may not write to it. */
export function isClaudeSession(summary: SessionSummary | undefined | null): boolean {
  return claudeOf(summary) !== null;
}

/** The mark before a Claude Code session's title in the list. */
export const CLAUDE_TITLE_MARK = `${CLAUDE_MARK} `;

/** What the input line says instead of an input. */
export const CLAUDE_READ_ONLY_HINT = "Read-only. c: copy to a golem chat";

/** The "asked by" part of the approval band for a Claude Code session. */
export const CLAUDE_RULES = "Claude Code's rules";

/** The keys of the approval band for a Claude Code session: no "allow in this chat". */
export const CLAUDE_APPROVAL_KEYS = "y allow · n deny";

/** The state of a Claude Code session as the list's glyph state: it works, it asks, or it rests. */
export function claudeListState(summary: SessionSummary): { running: boolean; waiting: boolean } {
  const live = claudeOf(summary)?.live;
  return { running: live === "working", waiting: live === "waiting" };
}

/** The last path part of a folder, `~` for the home folder. */
export function folderName(cwd: string | null | undefined): string {
  if (cwd === undefined || cwd === null || cwd === "") return "";
  const parts = cwd.split("/").filter((part) => part !== "");
  return parts[parts.length - 1] ?? cwd;
}

/** `Claude Code · folder · model · watching (open in a terminal)`: the header line of an opened session. */
export function claudeHeader(summary: SessionSummary, model: string): string {
  const external = claudeOf(summary);
  if (external === null) return "";
  const folder = folderName(external.cwd ?? summary.cwd);
  const live = external.live === "ended" ? "ended" : "watching (open in a terminal)";
  return ["Claude Code", folder, model, live].filter((part) => part !== "").join(" · ");
}
