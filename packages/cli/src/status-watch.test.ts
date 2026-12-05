import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConnectionState, SessionSummary } from "@golem/client";

import { DOWN_LINE, formatWatchLine, parseApproveArgs, parseStatusArgs, watchLine } from "./status-watch.ts";
import { watchStatus, type WatchClient } from "./status-watch-run.ts";

const NOW = Date.parse("2026-12-05T10:00:00Z");

function session(id: string, status: string, pending?: Record<string, unknown>): never {
  return {
    session_id: id,
    status,
    title: `chat ${id}`,
    updated_at: "2026-12-05T09:59:00Z",
    last_seq: 1,
    ...(pending === undefined ? {} : { pending }),
  } as never;
}

const shell = { kind: "approval", name: "shell", subject: "git push", call_id: "call_1", since: "2026-12-05T09:59:00Z" };

test("watchLine counts running sessions and lists what needs the user", () => {
  const line = watchLine("running", [session("s_a", "running"), session("s_b", "waiting", shell)], NOW);
  assert.deepEqual(line, {
    daemon: "up",
    state: "running",
    running: 1,
    needs: [{ id: "s_b:call_1", session_id: "s_b", kind: "approval", summary: "Run git push", answerable: true }],
  });
});

test("a consent is listed but cannot be answered with allow or deny", () => {
  const line = watchLine("running", [session("s_c", "waiting", { kind: "consent", since: "2026-12-05T09:59:00Z" })], NOW);
  assert.equal(line.needs[0]?.answerable, false);
  assert.equal(line.needs[0]?.id, "s_c");
});

test("formatWatchLine is one JSON object and a newline", () => {
  const text = formatWatchLine(DOWN_LINE);
  assert.equal(text.endsWith("\n"), true);
  assert.equal(text.split("\n").length, 2);
  assert.deepEqual(JSON.parse(text), { daemon: "down", state: "", running: 0, needs: [] });
});

test("parseStatusArgs", () => {
  assert.deepEqual(parseStatusArgs([]), { kind: "plain" });
  assert.deepEqual(parseStatusArgs(["--json"]), { kind: "json" });
  assert.deepEqual(parseStatusArgs(["--watch", "--json"]), { kind: "watch" });
  assert.deepEqual(parseStatusArgs(["--json", "--watch"]), { kind: "watch" });
  assert.equal(parseStatusArgs(["--watch"]).kind, "error");
  assert.equal(parseStatusArgs(["--json", "--json"]).kind, "error");
  assert.equal(parseStatusArgs(["--bogus"]).kind, "error");
});

test("parseApproveArgs", () => {
  assert.deepEqual(parseApproveArgs(["s_b:call_1", "allow"]), { kind: "approve", sessionId: "s_b", callId: "call_1", decision: "allow" });
  assert.deepEqual(parseApproveArgs(["s_b:toolu:9", "deny"]), { kind: "approve", sessionId: "s_b", callId: "toolu:9", decision: "deny" });
  assert.equal(parseApproveArgs(["s_b:call_1"]).kind, "error");
  assert.equal(parseApproveArgs(["s_b:call_1", "maybe"]).kind, "error");
  assert.equal(parseApproveArgs(["s_b", "allow"]).kind, "error");
  assert.equal(parseApproveArgs(["s_b:", "allow"]).kind, "error");
  assert.equal(parseApproveArgs(["s_b:c", "allow", "extra"]).kind, "error");
});

test("watchStatus prints only when the line changes", async () => {
  const stateListeners: ((s: ConnectionState) => void)[] = [];
  const summaryListeners: ((s: SessionSummary) => void)[] = [];
  const client = {
    state: { status: "connecting" },
    onState: (l: (s: ConnectionState) => void) => {
      stateListeners.push(l);
      return () => undefined;
    },
    onSessionSummary: (l: (s: SessionSummary) => void) => {
      summaryListeners.push(l);
      return () => undefined;
    },
    watchSessions: () => Promise.resolve(),
    status: () => Promise.resolve({ state: "running" }),
  } as unknown as WatchClient;
  const out: string[] = [];
  watchStatus(client, (text) => out.push(text), () => NOW);
  assert.equal(out.length, 1);
  stateListeners[0]?.({ status: "connected" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(out.length, 2);
  summaryListeners[0]?.(session("s_a", "running") as SessionSummary);
  summaryListeners[0]?.(session("s_a", "running") as SessionSummary);
  summaryListeners[0]?.(session("s_b", "waiting", shell) as SessionSummary);
  const lines = out.map((text) => JSON.parse(text) as { daemon: string; running: number; needs: unknown[] });
  assert.deepEqual(lines.map((l) => [l.daemon, l.running, l.needs.length]), [["down", 0, 0], ["up", 0, 0], ["up", 1, 0], ["up", 1, 1]]);
  stateListeners[0]?.({ status: "reconnecting", attempt: 1, delayMs: 100 });
  assert.equal((JSON.parse(out[out.length - 1] as string) as { daemon: string }).daemon, "down");
});
