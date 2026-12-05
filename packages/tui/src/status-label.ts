import { batchCounts, connectionLabel, contextLevel, formatTokens, type HelperBatch, type LiveContext } from "@golem/view";

import { newLinesLabel } from "./transcript.ts";

export type ModelInfo = {
  profile: string | null;
  provider: string | null;
  name: string | null;
};

const emptyModel: ModelInfo = { profile: null, provider: null, name: null };

export const statusLabel = connectionLabel;

export function modelChip(name: string | null, profile: string | null): string {
  // A ref such as ollama/qwen3:8b already ends in the name, so the name alone says it.
  if (name !== null && name.length > 0 && profile !== null && profile.includes("/")) {
    return name;
  }
  if (name !== null && name.length > 0 && profile !== null && profile.length > 0) {
    return `${name} · ${profile}`;
  }
  if (name !== null && name.length > 0) {
    return name;
  }
  if (profile !== null && profile.length > 0) {
    return profile;
  }
  return "";
}

export function preferModel(session: ModelInfo | null, daemon: ModelInfo | null): ModelInfo {
  if (session === null) {
    return daemon ?? emptyModel;
  }
  return {
    profile: session.profile ?? daemon?.profile ?? null,
    provider: session.provider ?? daemon?.provider ?? null,
    name: session.name ?? daemon?.name ?? null,
  };
}

export function shortCwd(cwd: string, home: string): string {
  if (home.length === 0) {
    return cwd;
  }
  if (cwd === home) {
    return "~";
  }
  const prefix = home.endsWith("/") ? home : `${home}/`;
  if (cwd.startsWith(prefix)) {
    return `~/${cwd.slice(prefix.length)}`;
  }
  return cwd;
}

export type StatusTone = "connection" | "title" | "model" | "dim" | "fresh" | "warn" | "alert";

export type StatusSegment = {
  id: string;
  text: string;
  /** Lower numbers leave the line first. Gaps are reserved for later segments. */
  priority: number;
  tone: StatusTone;
  /** Stays on a narrow terminal. Shortened only when it is the last segment left. */
  keep?: boolean;
};

/**
 * Connection never drops. After that, the right-hand segments leave first:
 * uptime, message count, folder, files changed, pinned skills, context, new lines, then model, then
 * the title, then an alert.
 */
export const STATUS_PRIORITY = {
  connection: 100,
  alert: 90,
  runs: 89,
  helpers: 61,
  title: 80,
  model: 60,
  local: 59,
  sandbox: 59,
  route: 59,
  mode: 58,
  plan: 59,
  fresh: 55,
  context: 50,
  tune: 48,
  skills: 45,
  notes: 44,
  changed: 42,
  folder: 40,
  cost: 30,
  messages: 20,
  uptime: 10,
} as const;

const SEGMENT_GAP = 2;

export function versionLabel(
  tuiVersion: string,
  daemonVersion: string,
): { text: string; warn: boolean } {
  if (daemonVersion.length === 0 || tuiVersion === daemonVersion) {
    return { text: tuiVersion, warn: false };
  }
  return { text: `tui ${tuiVersion} · daemon ${daemonVersion}`, warn: true };
}

/**
 * For the banner, after `brew upgrade` left the old daemon running: what changed, and how to restart.
 * Null when the versions match or the daemon's is not known yet.
 */
export function upgradeBanner(tuiVersion: string, daemonVersion: string, canRestart: boolean): string | null {
  if (!versionLabel(tuiVersion, daemonVersion).warn) {
    return null;
  }
  const how = canRestart ? "ctrl-r restart" : "run golem daemon restart";
  return `golem is ${tuiVersion}, its service still runs ${daemonVersion} · ${how}`;
}

/**
 * For the status line: `skills: ship, setup`, the pinned skills in pin order, or "".
 * A pin the newest model call left out reads `ship (skipped)`.
 */
export function skillsLabel(active: readonly string[], skipped: readonly string[] = []): string {
  const names = active.map((name) => (skipped.includes(name) ? `${name} (skipped)` : name));
  return names.length === 0 ? "" : `skills: ${names.join(", ")}`;
}

/** For the status line: the provider whose server did not answer, then any other alert, or "". */
export function alertLabel(down: string | null, other: string): string {
  return [down === null ? "" : `${down} ✗`, other].filter((part) => part.length > 0).join("  ");
}

export function sessionTitleLabel(title: string | null | undefined): string {
  if (title === undefined || title === null || title.trim().length === 0) {
    return "untitled";
  }
  return title;
}

/** `session.updated` wins for the session it names. The list covers a switch before replay. */
export function shownSessionTitle(
  sessionId: string | null,
  live: { sessionId: string; title: string } | null,
  indexed: string | null | undefined,
): string {
  if (sessionId === null) {
    return sessionTitleLabel(null);
  }
  if (live !== null && live.sessionId === sessionId) {
    return sessionTitleLabel(live.title);
  }
  return sessionTitleLabel(indexed);
}

/**
 * `helpers 2/5`: running over total of the newest batch that still has a helper not ended.
 * "" when every batch has ended, so the segment is hidden.
 */
export function helpersLabel(batches: Readonly<Record<string, HelperBatch>> | undefined): string {
  const open = Object.values(batches ?? {}).filter((batch) =>
    batch.helpers.some((helper) => helper.state === "running" || helper.state === "waiting" || helper.state === "queued"),
  );
  const batch = open[open.length - 1];
  if (batch === undefined) return "";
  const { running, total } = batchCounts(batch);
  return `helpers ${String(running)}/${String(total)}`;
}

/** `Δ 3 files`, or "" for none. */
export function changedLabel(count: number): string {
  return count > 0 ? `Δ ${count} ${count === 1 ? "file" : "files"}` : "";
}

export function formatMessageCount(count: number): string {
  const messages = Math.max(0, Math.floor(count));
  return messages === 1 ? "1 msg" : `${messages} msgs`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "";
  }
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  if (days > 0) {
    return hours > 0 ? `up ${days}d ${hours}h` : `up ${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `up ${hours}h ${minutes}m` : `up ${hours}h`;
  }
  if (minutes > 0) {
    return `up ${minutes}m`;
  }
  return `up ${secs}s`;
}

/** Seconds refresh every second. A coarser unit can wait a minute. */
export function uptimeRefreshMs(seconds: number | null): number | null {
  if (seconds === null || !Number.isFinite(seconds)) {
    return null;
  }
  return seconds < 60 ? 1_000 : 60_000;
}

/** Wall-clock instant the daemon process started, from one `daemon.status` sample. */
export function startedAtMs(nowMs: number, uptimeSeconds: number): number | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(uptimeSeconds) || uptimeSeconds < 0) {
    return null;
  }
  return nowMs - uptimeSeconds * 1000;
}

const CONTEXT_BAR_CELLS = 8;

/**
 * `█░░░░░░░ 8% 84.0K/1049.4K`, with `≈` before the percent when the window is estimated.
 * Just the tokens, `84.0K`, when the window is unknown. Empty when the size is unknown.
 */
export function contextLabel(
  context: { used: number | null; window: number | null; windowEstimated?: boolean } | null,
): string {
  if (context === null || context.used === null) {
    return "";
  }
  const { used, window } = context;
  if (window === null || !(window > 0)) {
    return formatTokens(used);
  }
  const ratio = used / window;
  const filled = Math.min(
    CONTEXT_BAR_CELLS,
    used > 0 ? Math.max(1, Math.round(ratio * CONTEXT_BAR_CELLS)) : 0,
  );
  const bar = "█".repeat(filled) + "░".repeat(CONTEXT_BAR_CELLS - filled);
  const percent = ratio * 100;
  const share = percent > 0 && percent < 1 ? "<1%" : `${Math.floor(percent)}%`;
  const mark = context.windowEstimated === true ? "≈" : "";
  return `${bar} ${mark}${share} ${formatTokens(used)}/${formatTokens(window)}`;
}

/** Red from 95% or when the input reached `num_ctx`, yellow from 80%. */
export function contextTone(context: LiveContext | null): StatusTone {
  if (context === null) {
    return "dim";
  }
  if (context.numCtx !== null && context.used >= context.numCtx) {
    return "alert";
  }
  const level = contextLevel(context.used, context.window);
  return level === "full" ? "alert" : level === "high" ? "warn" : "dim";
}

/** `no sandbox` when shell commands run unconfined, empty when the daemon confines them or has not said. */
export function sandboxLabel(sandbox: string | null): string {
  return sandbox === "none" ? "no sandbox" : "";
}

export function statusSegments(input: {
  connection: string;
  title: string;
  model: string;
  folder: string;
  messageCount: number | null;
  uptimeSeconds: number | null;
  freshLines?: number;
  /** Something the session uses is down, such as an MCP server. */
  alert?: string;
  /** The skills pinned in the session, in pin order. */
  skills?: readonly string[];
  /** The pinned skills the newest model call left out. */
  skippedSkills?: readonly string[];
  /** The context of the newest model call that reported its input. */
  context?: LiveContext | null;
  /** The options changed from the model's defaults, as `tuneChip` says them. */
  tune?: string;
  /** The route mode after the model: `auto`, `local`. Empty on `pinned`. */
  route?: string;
  /** The permission mode the session runs in: `balanced`. */
  mode?: string;
  /** The session is in plan first. */
  plan?: boolean;
  /** The session's cost so far, as `$0.03`. Empty until a call has cost something. */
  cost?: string;
  /** How many files the session changed. The segment is hidden at 0. */
  changedFiles?: number;
  /** The review notes waiting for the next message, as `notesChip` says them. Hidden when empty. */
  notes?: string;
  /** `runs: 2 waiting`, from `runsWaitingLabel`. Red, and hidden when empty. */
  runs?: string;
  /** `helpers 2/5`, from `helpersLabel`. Hidden when empty. */
  helpers?: string;
  /** `local only` while the session's folder stays on this Mac. */
  localOnly?: string;
  /** `no sandbox` when the daemon confines shell commands by nothing (`daemon.status.sandbox` is `none`). */
  sandbox?: string;
}): StatusSegment[] {
  return [
    segment("connection", input.connection, STATUS_PRIORITY.connection, "connection", true),
    segment("alert", input.alert ?? "", STATUS_PRIORITY.alert, "alert"),
    segment("runs", input.runs ?? "", STATUS_PRIORITY.runs, "alert"),
    segment("title", input.title, STATUS_PRIORITY.title, "title"),
    segment("model", input.model, STATUS_PRIORITY.model, "model"),
    segment("route", input.route ?? "", STATUS_PRIORITY.route, "dim"),
    segment("mode", input.mode ?? "", STATUS_PRIORITY.mode, "dim"),
    segment("context", contextLabel(input.context ?? null), STATUS_PRIORITY.context, contextTone(input.context ?? null)),
    segment("helpers", input.helpers ?? "", STATUS_PRIORITY.helpers, "fresh"),
    segment("plan", input.plan === true ? "◇ plan" : "", STATUS_PRIORITY.plan, "fresh"),
    segment("local", input.localOnly ?? "", STATUS_PRIORITY.local, "warn"),
    segment("sandbox", input.sandbox ?? "", STATUS_PRIORITY.sandbox, "warn"),
    segment("tune", input.tune ?? "", STATUS_PRIORITY.tune, "dim"),
    segment("skills", skillsLabel(input.skills ?? [], input.skippedSkills ?? []), STATUS_PRIORITY.skills, "dim"),
    segment("notes", input.notes === undefined || input.notes === "" ? "" : `💬 ${input.notes}`, STATUS_PRIORITY.notes, "warn"),
    segment("changed", changedLabel(input.changedFiles ?? 0), STATUS_PRIORITY.changed, "dim"),
    segment("folder", input.folder, STATUS_PRIORITY.folder, "dim"),
    segment(
      "messages",
      input.messageCount === null ? "" : formatMessageCount(input.messageCount),
      STATUS_PRIORITY.messages,
      "dim",
    ),
    segment("fresh", newLinesLabel(input.freshLines ?? 0), STATUS_PRIORITY.fresh, "fresh"),
    segment(
      "uptime",
      input.uptimeSeconds === null ? "" : formatUptime(input.uptimeSeconds),
      STATUS_PRIORITY.uptime,
      "dim",
    ),
    segment("cost", input.cost ?? "", STATUS_PRIORITY.cost, "dim"),
  ];
}

/** Drop the lowest-priority segment until the line fits. The connection segment is kept. */
export function fitSegments(segments: readonly StatusSegment[], columns: number): StatusSegment[] {
  if (columns <= 0) {
    return [];
  }
  let kept = segments.filter((part) => part.text.length > 0);
  while (segmentWidth(kept) > columns) {
    const drop = lowestDroppable(kept);
    if (drop === undefined) {
      return truncateLast(kept, columns);
    }
    if (drop.id === "title") {
      const shrunk = shrinkTitle(kept, drop, columns);
      if (shrunk !== null) {
        return shrunk;
      }
    }
    kept = kept.filter((part) => part !== drop);
  }
  return kept;
}

function segment(
  id: string,
  text: string,
  priority: number,
  tone: StatusTone,
  keep = false,
): StatusSegment {
  return { id, text, priority, tone, keep };
}

function lowestDroppable(segments: readonly StatusSegment[]): StatusSegment | undefined {
  let found: StatusSegment | undefined;
  for (const part of segments) {
    if (part.keep === true) {
      continue;
    }
    if (found === undefined || part.priority <= found.priority) {
      found = part;
    }
  }
  return found;
}

/** The title stays, shortened, until there is no room left beside the connection. */
function shrinkTitle(
  segments: readonly StatusSegment[],
  title: StatusSegment,
  columns: number,
): StatusSegment[] | null {
  const others = segments.filter((part) => part !== title);
  const room = columns - segmentWidth(others) - (others.length > 0 ? SEGMENT_GAP : 0);
  const text = shrinkTo(title.text, room);
  if (text === null) {
    return null;
  }
  return segments.map((part) => (part === title ? { ...part, text } : part));
}

function shrinkTo(text: string, room: number): string | null {
  if (room <= 0) {
    return null;
  }
  if (text.length <= room) {
    return text;
  }
  if (room === 1) {
    return text.slice(0, 1);
  }
  return `${text.slice(0, room - 1)}\u2026`;
}

function truncateLast(segments: readonly StatusSegment[], columns: number): StatusSegment[] {
  const last = segments[segments.length - 1];
  if (last === undefined) {
    return [];
  }
  const others = segments.slice(0, -1);
  const room = columns - segmentWidth(others) - (others.length > 0 ? SEGMENT_GAP : 0);
  return [...others, { ...last, text: last.text.slice(0, Math.max(0, room)) }];
}

function segmentWidth(segments: readonly StatusSegment[]): number {
  if (segments.length === 0) {
    return 0;
  }
  const text = segments.reduce((sum, segment) => sum + segment.text.length, 0);
  return text + SEGMENT_GAP * (segments.length - 1);
}
