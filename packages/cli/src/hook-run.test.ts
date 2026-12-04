import assert from "node:assert/strict";
import { test } from "node:test";

import { RpcError } from "@golem/client";
import type { ClaudeHookResult } from "@golem/client";

import { formatHooksStatus, type HookDeps, hookOutput, parseClaudeCodeArgs, runHook } from "./hook-run.ts";

function setup(answer: () => Promise<ClaudeHookResult>, stdin = '{"session_id":"s1"}') {
  const written: string[] = [];
  const calls: Array<[string, Record<string, unknown>]> = [];
  let closed = 0;
  const deps: HookDeps = {
    readStdin: async () => stdin,
    connect: () => ({
      claudeHook: (event, payload) => {
        calls.push([event, payload]);
        return answer();
      },
      close: () => {
        closed += 1;
      },
    }),
    write: (text) => written.push(text),
  };
  return { deps, written, calls, closed: () => closed };
}

test("PermissionRequest allow prints the decision Claude Code expects", async () => {
  const { deps, written, calls, closed } = setup(async () => ({ decision: "allow" }));
  assert.equal(await runHook("PermissionRequest", deps), 0);
  assert.deepEqual(calls, [["PermissionRequest", { session_id: "s1" }]]);
  assert.deepEqual(JSON.parse(written.join("")), {
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
  });
  assert.equal(closed(), 1);
});

test("PermissionRequest deny carries the message", async () => {
  const { deps, written } = setup(async () => ({ decision: "deny", message: "Not now." }));
  await runHook("PermissionRequest", deps);
  assert.deepEqual(JSON.parse(written.join("")).hookSpecificOutput.decision, { behavior: "deny", message: "Not now." });
});

test("no opinion, ask and other events print nothing", async () => {
  for (const [event, result] of [
    ["PermissionRequest", { decision: null }],
    ["PermissionRequest", { decision: "ask" }],
    ["Stop", { decision: "allow" }],
    ["SessionStart", {}],
  ] as const) {
    const { deps, written } = setup(async () => result);
    assert.equal(await runHook(event, deps), 0);
    assert.deepEqual(written, []);
  }
  assert.equal(hookOutput("Stop", { decision: "deny" }), null);
});

test("a daemon that is down or not ready prints nothing and exits 0", async () => {
  for (const error of [new Error("connect ECONNREFUSED /x.sock"), new RpcError(-32029, "not ready", { reason: "not_ready" })]) {
    const { deps, written, closed } = setup(() => Promise.reject(error));
    assert.equal(await runHook("PermissionRequest", deps), 0);
    assert.deepEqual(written, []);
    assert.equal(closed(), 1);
  }
});

test("a connect that throws still exits 0 with no output", async () => {
  const written: string[] = [];
  const deps: HookDeps = {
    readStdin: async () => "{}",
    connect: () => {
      throw new Error("boom");
    },
    write: (text) => written.push(text),
  };
  assert.equal(await runHook("Stop", deps), 0);
  assert.deepEqual(written, []);
});

test("a daemon that never answers is given up on at the deadline", async () => {
  const { deps, written } = setup(() => new Promise<ClaudeHookResult>(() => undefined));
  const started = Date.now();
  assert.equal(await runHook("Stop", deps, 50), 0);
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(written, []);
});

test("bad stdin or an unknown event prints nothing and does not call the daemon", async () => {
  const bad = setup(async () => ({ decision: "allow" }), "not json");
  assert.equal(await runHook("PermissionRequest", bad.deps), 0);
  assert.deepEqual(bad.calls, []);
  const unknown = setup(async () => ({ decision: "allow" }));
  assert.equal(await runHook("PreToolUse", unknown.deps), 0);
  assert.deepEqual(unknown.calls, []);
});

test("claude-code arguments and the status line", () => {
  assert.deepEqual(parseClaudeCodeArgs(["hooks", "install"]), { kind: "hooks", action: "install" });
  assert.equal(parseClaudeCodeArgs(["hooks"]).kind, "error");
  assert.equal(parseClaudeCodeArgs(["hooks", "install", "x"]).kind, "error");
  assert.equal(formatHooksStatus({ installed: false }), "Claude Code was not found on this Mac.");
  assert.equal(
    formatHooksStatus({ found: true, session_count: 1, installed: true, missing: [], settings_path: "/c/settings.json" }),
    "Claude Code found, 1 session; hooks installed (/c/settings.json).",
  );
});
