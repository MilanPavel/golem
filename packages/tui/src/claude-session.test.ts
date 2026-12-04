import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionSummary } from "@golem/client";

import { approvalLines } from "./approval.ts";
import { CLAUDE_READ_ONLY_HINT, claudeHeader } from "./claude-session.ts";
import { classifyPress, KEYS, pressKey, type KeyPlace } from "./keys.ts";
import { layoutSwitcher, openSwitcher } from "./switcher.ts";
import { CLAUDE_MARK } from "./theme.ts";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function claude(id: string, live: "working" | "waiting" | "idle" | "ended" = "idle"): SessionSummary {
  return {
    session_id: id,
    model_profile: "claude-sonnet-5-5",
    title: "iPhone timeline",
    status: "idle",
    origin: "claude-code",
    created_at: "2026-12-04T11:00:00Z",
    updated_at: "2026-12-04T11:55:00Z",
    last_seq: 1,
    external: { tool: "claude-code", source_id: "abc", transcript_path: "/x.jsonl", cwd: "/Users/me/repos/golem", live, read_only: true },
  };
}

const OWN: SessionSummary = { session_id: "s_own", model_profile: "remote", title: "Plan", status: "idle", created_at: "2026-12-04T11:00:00Z", updated_at: "2026-12-04T11:55:00Z", last_seq: 1 };

function place(overrides: Partial<KeyPlace> = {}): KeyPlace {
  return { overlay: false, help: false, switcher: false, switcherConfirm: false, switcherFiltering: false, debug: false, draftEmpty: true, busy: false, connected: true, suggestions: false, history: false, ...overrides };
}

function press(input: string, at: Partial<KeyPlace>) {
  return pressKey(place(at), classifyPress(input, { ctrl: false, meta: false } as never));
}

test("the list puts Claude's mark on a Claude Code session and shows its live state like golem's own", () => {
  const rows = layoutSwitcher({
    state: openSwitcher(null),
    sessions: [claude("c_work", "working"), claude("c_wait", "waiting"), claude("c_idle", "idle"), OWN],
    current: null,
    now: NOW,
    columns: 60,
    rows: 10,
  });
  assert.deepEqual(rows.map((row) => row.claude), [true, true, true, false]);
  assert.equal(CLAUDE_MARK, "✻");
  assert.deepEqual(rows.map((row) => [row.running, row.waiting]), [[true, false], [false, true], [false, false], [false, false]]);
});

test("an opened Claude Code session has a one-line header and a read-only input line", () => {
  assert.equal(claudeHeader(claude("c1", "idle"), "Sonnet 5.5"), "Claude Code · golem · Sonnet 5.5 · watching (open in a terminal)");
  assert.equal(claudeHeader(claude("c1", "ended"), ""), "Claude Code · golem · ended");
  assert.equal(CLAUDE_READ_ONLY_HINT, "Read-only. c: copy to a golem chat");
});

test("typing does nothing in a Claude Code session, and c copies it to a golem chat", () => {
  assert.deepEqual(press("x", { claude: true }), { kind: "ignore" });
  assert.deepEqual(press("x", {}), { kind: "insert", text: "x" });
  assert.deepEqual(press("c", { claude: true }), { kind: "claude-copy" });
  assert.deepEqual(press("c", {}), { kind: "insert", text: "c" });
});

test("y and n answer a Claude Code question, and there is no allow in this chat", () => {
  const asking = { claude: true, approval: true };
  assert.deepEqual(press("y", asking), { kind: "approve", decision: "allow" });
  assert.deepEqual(press("n", asking), { kind: "approve", decision: "deny" });
  assert.deepEqual(press("s", asking), { kind: "ignore" });
  assert.deepEqual(press("w", asking), { kind: "ignore" });
  assert.deepEqual(press("s", { approval: true }), { kind: "approve", decision: "allow_session" });
  assert.ok(KEYS.some((key) => key.id === "claude-allow"));
});

test("the band's text for Claude Code names its rules and offers only yes and no", () => {
  const approval = { callId: "c1", name: "bash", args: { command: "git push" }, source: "built-in default", diff: null };
  assert.deepEqual(
    approvalLines(approval, 80, 3, 0, null, true).map((line) => line.text),
    ["Allow bash git push?", "asked by Claude Code's rules", "y allow · n deny"],
  );
});
