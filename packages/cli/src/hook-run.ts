// `golem hook <event>`: what Claude Code runs for each hook (ADR-065), and
// `golem claude-code hooks install|remove|status`.
//
// A hook must never get in Claude Code's way. Whatever goes wrong (no daemon, "not ready", a
// timeout, bad input) it prints nothing and exits 0, so Claude Code goes on as if golem were not there.

import type { ClaudeHookResult, ClaudeHooksStatus, GolemClient } from "@golem/client";

export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PermissionRequest", "Stop", "SessionEnd"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** How long the daemon may take to connect. A daemon that is not there answers at once. */
export const HOOK_CONNECT_TIMEOUT_MS = 500;
/** The ceiling for a permission question: the daemon waits up to 120 s for the answer, plus 2 s and some. */
export const PERMISSION_DEADLINE_MS = 125_000;
/** The ceiling for every other event. */
export const EVENT_DEADLINE_MS = 3_000;

export function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}

export function deadlineFor(event: HookEvent): number {
  return event === "PermissionRequest" ? PERMISSION_DEADLINE_MS : EVENT_DEADLINE_MS;
}

/** What `golem hook` needs from the outside. */
export interface HookDeps {
  /** The hook's stdin, whole. Resolves "" when there is none. */
  readStdin(): Promise<string>;
  /** A client for the local daemon that connects within `connectTimeoutMs` and does not retry. */
  connect(connectTimeoutMs: number): Pick<GolemClient, "claudeHook" | "close">;
  write(text: string): void;
}

/**
 * The JSON Claude Code reads from a `PermissionRequest` hook, or null when golem has no opinion.
 * Checked against Claude Code 2.1.336: `hookSpecificOutput.decision` is `{"behavior":"allow"}`
 * or `{"behavior":"deny","message":"..."}`.
 */
export function hookOutput(event: HookEvent, result: ClaudeHookResult): string | null {
  if (event !== "PermissionRequest") return null;
  if (result.decision === "allow") {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  }
  if (result.decision === "deny") {
    const message = result.message ?? "Denied from golem.";
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message } } });
  }
  return null;
}

function parsePayload(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Run one hook event. Always resolves 0. */
export async function runHook(eventName: string, deps: HookDeps, deadlineMs?: number): Promise<number> {
  if (!isHookEvent(eventName)) return 0;
  const event = eventName;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let client: ReturnType<HookDeps["connect"]> | undefined;
  try {
    const payload = parsePayload(await deps.readStdin());
    if (payload === null) return 0;
    client = deps.connect(HOOK_CONNECT_TIMEOUT_MS);
    const asking = client.claudeHook(event, payload);
    asking.catch(() => undefined);
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deadlineMs ?? deadlineFor(event));
    });
    const result = await Promise.race([asking, expired]);
    if (result === null) return 0;
    const out = hookOutput(event, result);
    if (out !== null) deps.write(`${out}\n`);
  } catch {
    // Daemon down, not ready, or anything else: say nothing.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    try {
      client?.close();
    } catch {
      // Nothing to do.
    }
  }
  return 0;
}

export const CLAUDE_CODE_USAGE = "usage: golem claude-code hooks install | remove | status";

export type ClaudeCodeArgs = { kind: "hooks"; action: "install" | "remove" | "status" } | { kind: "error"; message: string };

/** Parse what follows `golem claude-code`. */
export function parseClaudeCodeArgs(args: readonly string[]): ClaudeCodeArgs {
  const [group, action, ...rest] = args;
  if (group === "hooks" && rest.length === 0 && (action === "install" || action === "remove" || action === "status")) {
    return { kind: "hooks", action };
  }
  return { kind: "error", message: CLAUDE_CODE_USAGE };
}

/** One line: what the daemon found and whether the hooks are in. */
export function formatHooksStatus(status: ClaudeHooksStatus): string {
  if (status.found !== true) return "Claude Code was not found on this Mac.";
  const sessions = status.session_count ?? 0;
  const found = `Claude Code found, ${sessions} ${sessions === 1 ? "session" : "sessions"}`;
  const missing = status.missing ?? [];
  const hooks = status.installed ? "hooks installed" : missing.length === 5 ? "hooks not installed" : `hooks missing: ${missing.join(", ")}`;
  return `${found}; ${hooks}${status.settings_path ? ` (${status.settings_path})` : ""}.`;
}

/** `golem claude-code hooks <action>`: ask the daemon, print one line. */
export async function runClaudeCodeHooks(
  client: Pick<GolemClient, "claudeHooksStatus" | "claudeHooksInstall" | "claudeHooksRemove">,
  action: "install" | "remove" | "status",
  write: (line: string) => void,
): Promise<number> {
  if (action === "status") {
    write(formatHooksStatus(await client.claudeHooksStatus()));
    return 0;
  }
  const status = action === "install" ? await client.claudeHooksInstall() : await client.claudeHooksRemove();
  const verb = action === "install" ? "Installed" : "Removed";
  write(`${verb} golem's hooks. ${formatHooksStatus(status)}`);
  return 0;
}
