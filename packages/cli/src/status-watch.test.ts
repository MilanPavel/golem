import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConnectionState, SessionSummary } from "@golem/client";

import { DOWN_LINE, formatWatchLine, parseApproveArgs, parseStatusArgs, routinesFact, watchLine } from "./status-watch.ts";
import { watchStatus, type Every, type WatchClient } from "./status-watch-run.ts";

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
    working: [{ session_id: "s_a", title: "chat s_a", since: "", routine: false }],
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
    listRoutines: () => Promise.reject(new Error("not offered")),
    loadedModels: () => Promise.reject(new Error("not offered")),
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

test("working lists up to five running sessions, newest first, and marks routine ones", () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    ...(session(`s_${i}`, "running") as object),
    created_at: `2026-12-05T09:0${i}:00Z`,
    origin: i === 6 ? "routine:digest" : "user",
  })) as never[];
  const line = watchLine("running", [...many, session("s_idle", "idle")], NOW);
  assert.equal(line.running, 7);
  assert.deepEqual(line.working?.map((w) => w.session_id), ["s_6", "s_5", "s_4", "s_3", "s_2"]);
  assert.equal(line.working?.[0]?.routine, true);
  assert.equal(line.working?.[1]?.routine, false);
  assert.equal(line.working?.[0]?.since, "2026-12-05T09:06:00Z");
});

test("routinesFact picks the next two runs and says when all are paused", () => {
  const r = (name: string, next_at: string | null, extra: object = {}) => ({ config: { name }, next_at, ...extra });
  const fact = routinesFact([r("c", "2026-12-05T12:00:00Z"), r("a", "2026-12-05T10:30:00Z"), r("b", "2026-12-05T11:00:00Z"), r("p", "2026-12-05T10:10:00Z", { paused: true }), r("x", null)]);
  assert.deepEqual(fact, { paused: false, next: [{ name: "a", at: "2026-12-05T10:30:00Z" }, { name: "b", at: "2026-12-05T11:00:00Z" }] });
  assert.deepEqual(routinesFact([r("p", "2026-12-05T10:10:00Z", { paused: true })]), { paused: true, next: [] });
  assert.deepEqual(routinesFact([]), { paused: false, next: [] });
});

function fakeClient(opts: { routines?: () => Promise<unknown>; loaded?: () => Promise<unknown>; model?: { provider: string; name: string } }) {
  const stateListeners: ((s: ConnectionState) => void)[] = [];
  let polls = 0;
  let tick: () => void = () => undefined;
  let stopped = 0;
  const calls = { status: 0, routines: 0, loaded: 0 };
  const client = {
    state: { status: "connecting" },
    onState: (l: (s: ConnectionState) => void) => {
      stateListeners.push(l);
      return () => undefined;
    },
    onSessionSummary: () => () => undefined,
    watchSessions: () => Promise.resolve(),
    status: () => {
      calls.status += 1;
      return Promise.resolve({ state: "running", model_provider: opts.model?.provider, model_name: opts.model?.name });
    },
    listRoutines: () => {
      calls.routines += 1;
      return (opts.routines ?? (() => Promise.reject(new Error("not offered"))))();
    },
    loadedModels: () => {
      calls.loaded += 1;
      return (opts.loaded ?? (() => Promise.reject(new Error("not offered"))))();
    },
  } as unknown as WatchClient;
  const every: Every = (run, ms) => {
    assert.equal(ms, 10_000);
    polls += 1;
    tick = run;
    return () => {
      stopped += 1;
    };
  };
  return { client, every, stateListeners, calls, tick: () => tick(), polls: () => polls, stopped: () => stopped };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

test("watchStatus adds the default model and routines, asks again only on the timer, prints only on change", async () => {
  let next = "2026-12-05T10:30:00Z";
  const fake = fakeClient({
    model: { provider: "omlx", name: "qwen" },
    routines: () => Promise.resolve({ routines: [{ config: { name: "digest" }, next_at: next }] }),
  });
  const out: string[] = [];
  watchStatus(fake.client, (text) => out.push(text), () => NOW, fake.every);
  fake.stateListeners[0]?.({ status: "connected" });
  await settle();
  const last = (): Record<string, unknown> => JSON.parse(out[out.length - 1] as string) as Record<string, unknown>;
  assert.equal(last()["default_model"], "omlx/qwen");
  assert.deepEqual(last()["routines"], { paused: false, next: [{ name: "digest", at: next }] });
  assert.deepEqual(last()["working"], []);
  const printed = out.length;
  assert.deepEqual([fake.calls.status, fake.calls.routines, fake.polls()], [1, 1, 1]);
  fake.tick();
  await settle();
  assert.equal(out.length, printed, "same facts print nothing");
  assert.deepEqual([fake.calls.status, fake.calls.routines], [2, 2]);
  next = "2026-12-05T11:30:00Z";
  fake.tick();
  await settle();
  assert.equal(out.length, printed + 1);
  fake.stateListeners[0]?.({ status: "reconnecting", attempt: 1, delayMs: 100 });
  assert.equal(fake.stopped(), 1);
  assert.deepEqual(JSON.parse(out[out.length - 1] as string), { daemon: "down", state: "", running: 0, needs: [] });
});

test("a daemon that does not offer routines or a default model leaves those fields out", async () => {
  const fake = fakeClient({});
  const out: string[] = [];
  watchStatus(fake.client, (text) => out.push(text), () => NOW, fake.every);
  fake.stateListeners[0]?.({ status: "connected" });
  await settle();
  const line = JSON.parse(out[out.length - 1] as string) as Record<string, unknown>;
  assert.equal(line["daemon"], "up");
  assert.equal("routines" in line, false);
  assert.equal("default_model" in line, false);
  assert.equal("models" in line, false);
});

test("the loaded models join the line, a change prints a new line, and a refusal leaves them out", async () => {
  let rows = [{ ref: "omlx/qwen", engine: "omlx", bytes: 5_000, used_at: null }];
  let refuse = false;
  const fake = fakeClient({ loaded: () => (refuse ? Promise.reject(new Error("serve mode")) : Promise.resolve({ models: rows })) });
  const out: string[] = [];
  watchStatus(fake.client, (text) => out.push(text), () => NOW, fake.every);
  fake.stateListeners[0]?.({ status: "connected" });
  await settle();
  const last = (): Record<string, unknown> => JSON.parse(out[out.length - 1] as string) as Record<string, unknown>;
  assert.deepEqual(last()["models"], [{ ref: "omlx/qwen", engine: "omlx", bytes: 5_000 }]);
  const printed = out.length;
  fake.tick();
  await settle();
  assert.equal(out.length, printed, "same list prints nothing");
  rows = [];
  fake.tick();
  await settle();
  assert.equal(out.length, printed + 1);
  assert.deepEqual(last()["models"], []);
  refuse = true;
  fake.tick();
  await settle();
  assert.equal("models" in last(), false);
  assert.equal(last()["daemon"], "up");
});
