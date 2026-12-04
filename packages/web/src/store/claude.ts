import type { ClaudeHooksStatus, ClaudeSettings } from "@golem/client";
import { RpcError } from "@golem/client";

export type { ClaudeHooksStatus, ClaudeSettings };

/** The query key of `claude.settings.get`. A successful `claude.settings.set` marks it stale. */
export const CLAUDE_SETTINGS_KEY = ["claude.settings.get"] as const;
/** The query key of `claude.hooks.status`. An install or a remove marks it stale. */
export const CLAUDE_HOOKS_KEY = ["claude.hooks.status"] as const;

/** The code of a Claude Code call the daemon cannot answer yet (ADR-065). */
export const CLAUDE_NOT_READY = -32030;

/** True when the daemon is not ready for Claude Code calls yet. */
export function isClaudeNotReady(error: unknown): boolean {
  return error instanceof RpcError && error.code === CLAUDE_NOT_READY;
}
