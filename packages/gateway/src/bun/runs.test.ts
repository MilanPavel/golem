import { afterEach, expect, test } from "bun:test";

import { RpcError } from "../daemon-rpc.ts";
import { canonicalJson } from "./runs.ts";
import { startServeListener } from "./serve.ts";
import type { ServeListener } from "./serve.ts";
import { v1Routes, type AppDaemon, type AppSession, type AppSessionHooks } from "./v1.ts";

const listeners: ServeListener[] = [];
afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";
const INVALID_PARAMS = -32602;
const auth = { Authorization: `Bearer ${GOOD}` };

type Handler = (method: string, params: Record<string, unknown>) => unknown | Promise<unknown>;

interface Fake {
  daemon: AppDaemon;
  calls: { method: string; params: Record<string, unknown> }[];
  sessions: { hooks: AppSessionHooks; closed: boolean; calls: { method: string; params: Record<string, unknown> }[] }[];
  /** What the daemon answers to a call. */
  on: Handler;
}

function fake(): Fake {
  const state: Fake = {
    calls: [],
    sessions: [],
    on: () => {
      throw new Error("unexpected call");
    },
    daemon: {
      async check(key) {
        return key === GOOD ? { id: "key_1", kind: "app" } : null;
      },
      async call(_keyId, method, params) {
        state.calls.push({ method, params });
        return state.on(method, params);
      },
      async open(_keyId, hooks): Promise<AppSession> {
        const session = { hooks, closed: false, calls: [] as { method: string; params: Record<string, unknown> }[] };
        state.sessions.push(session);
        return {
          async call(method, params) {
            session.calls.push({ method, params });
            return state.on(method, params);
          },
          close() {
            session.closed = true;
          },
        };
      },
    },
  };
  return state;
}

function start(daemon: AppDaemon, keepaliveMs?: number): string {
  const routes = [v1Routes({ daemon, ...(keepaliveMs === undefined ? {} : { runs: { keepaliveMs } }) })];
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes });
  listeners.push(l);
  return `http://127.0.0.1:${l.port}`;
}

const runRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  workflow_run_id: "run_1",
  name: "score_one",
  status: "running",
  created_at: "2026-12-01T09:00:00+00:00",
  updated_at: "2026-12-01T09:00:01+00:00",
  outputs: [],
  result: null,
  cost_usd: 0,
  metadata: {},
  ...over,
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { method: "POST", headers: { ...auth, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

async function problemOf(res: Response, status: number, code: string): Promise<Record<string, unknown>> {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  const body = (await res.json()) as Record<string, unknown>;
  expect(body["code"]).toBe(code);
  expect(body["request_id"]).toBe(res.headers.get("x-request-id"));
  return body;
}

// POST /v1/workflows/{name}/runs

test("start: 202 with Location and the run, through workflow.start with the principal and the app", async () => {
  const f = fake();
  f.on = (method) => (method === "workflow.start" ? { workflow_run_id: "run_1" } : { run: runRow({ status: "pending" }), steps: [], reviews: [] });
  const url = start(f.daemon);
  const res = await post(`${url}/v1/workflows/score_one/runs`, { input: { n: 1 }, user: "42", metadata: { source: "t" } });
  expect(res.status).toBe(202);
  expect(res.headers.get("location")).toBe("/v1/runs/run_1");
  const run = (await res.json()) as Record<string, unknown>;
  expect(run).toMatchObject({ id: "run_1", workflow: "score_one", user: "42", status: "submitted", interrupts: [], usage: { cost_usd: 0 } });
  expect("input_tokens" in (run["usage"] as object)).toBe(false);
  expect(f.calls[0]).toEqual({ method: "workflow.start", params: { name: "score_one", inputs: { n: 1 }, principal: "42", metadata: { source: "t" }, trigger: "manual" } });
  expect(f.calls[1]).toEqual({ method: "workflow.status", params: { workflow_run_id: "run_1", principal: "42" } });
});

test("start: a traceparent of the request goes to the daemon with the run", async () => {
  const f = fake();
  f.on = (method) => (method === "workflow.start" ? { workflow_run_id: "run_1" } : { run: runRow({ status: "pending" }), steps: [], reviews: [] });
  const url = start(f.daemon);
  const tp = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  await post(`${url}/v1/workflows/score_one/runs`, { input: {}, user: "42" }, { traceparent: tp });
  expect(f.calls[0]?.params["traceparent"]).toBe(tp);
  f.calls.length = 0;
  await post(`${url}/v1/workflows/score_one/runs`, { input: {}, user: "42" }, { traceparent: "nonsense" });
  expect("traceparent" in (f.calls[0]?.params ?? {})).toBe(false);
});

// Pictures the run starts with (step 27.28): image_url parts as in a chat message, data: URLs only.
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const picture = (url: string): Record<string, unknown> => ({ type: "image_url", image_url: { url } });
const startsFake = (): Fake => {
  const f = fake();
  f.on = (method) => (method === "workflow.start" ? { workflow_run_id: "run_1" } : { run: runRow({ status: "pending" }), steps: [], reviews: [] });
  return f;
};

test("start: pictures go to the daemon as base64 in `images`, and a start without any sends no such field", async () => {
  const f = startsFake();
  const url = start(f.daemon);
  const res = await post(`${url}/v1/workflows/score_one/runs`, { input: {}, user: "42", pictures: [picture(`data:image/png;base64,${PIXEL}`), picture("data:image/gif;base64,R0lGODlh")] });
  expect(res.status).toBe(202);
  expect(f.calls[0]?.params["images"]).toEqual([PIXEL, "R0lGODlh"]);
  f.calls.length = 0;
  await post(`${url}/v1/workflows/score_one/runs`, { input: {}, user: "42", pictures: [] });
  expect("images" in (f.calls[0]?.params ?? {})).toBe(false);
});

test("start: the digest of an Idempotency-Key covers the pictures", async () => {
  const f = startsFake();
  const url = start(f.daemon);
  const body = { input: {}, user: "u" };
  await post(`${url}/v1/workflows/w/runs`, body, { "Idempotency-Key": "k" });
  await post(`${url}/v1/workflows/w/runs`, { ...body, pictures: [picture(`data:image/png;base64,${PIXEL}`)] }, { "Idempotency-Key": "k" });
  await post(`${url}/v1/workflows/w/runs`, { ...body, pictures: [picture(`data:image/png;base64,${PIXEL}`)] }, { "Idempotency-Key": "k" });
  const digests = f.calls.filter((c) => c.method === "workflow.start").map((c) => c.params["request_digest"]);
  expect(digests[0]).not.toBe(digests[1]);
  expect(digests[1]).toBe(digests[2]);
});

const BAD_PICTURES: [string, unknown, number, string, string][] = [
  ["a remote address", [picture("https://example.com/cat.png")], 400, "unsupported_parameter", "never fetches"],
  ["a plain address", [picture("x")], 400, "invalid_request", "data: URL"],
  ["no base64", [picture("data:image/png,abc")], 400, "invalid_request", "base64"],
  ["no picture in it", [picture("data:image/png;base64,")], 400, "invalid_request", "no picture"],
  ["a part that is not a picture", [{ type: "text", text: "hi" }], 400, "invalid_request", "image_url part"],
  ["not a list", "data:image/png;base64,AAAA", 400, "invalid_request", "list of image_url parts"],
];
for (const [name, pictures, status, code, words] of BAD_PICTURES) {
  test(`start: pictures that are ${name} are refused before the daemon is asked`, async () => {
    const f = startsFake();
    const res = await post(`${start(f.daemon)}/v1/workflows/w/runs`, { input: {}, user: "u", pictures });
    const body = await problemOf(res, status, code);
    expect(String(body["detail"])).toContain(words);
    expect(f.calls).toEqual([]);
  });
}

const IMAGE_REFUSALS: [string, string, string | null, number, string, string | undefined][] = [
  ["invalid", "picture 1 is not valid base64", null, 400, "invalid_request", undefined],
  ["too_many", "a message may name 10 files at most and this one names 11 (max_per_message)", "max_per_message", 413, "payload_too_large", "max_per_message"],
  ["quota", "this user keeps 200 pictures (user_files)", "user_files", 413, "payload_too_large", "user_files"],
  ["full", "the file store is full", "max_total_gb", 503, "not_ready", undefined],
];
for (const [code, message, limit, status, problemCode, shown] of IMAGE_REFUSALS) {
  test(`start: the daemon's ${code} picture refusal is ${status} ${problemCode}`, async () => {
    const f = fake();
    f.on = () => {
      throw new RpcError(INVALID_PARAMS, message, { reason: "image", code, limit });
    };
    const res = await post(`${start(f.daemon)}/v1/workflows/w/runs`, { input: {}, user: "u", pictures: [picture(`data:image/png;base64,${PIXEL}`)] });
    const body = await problemOf(res, status, problemCode);
    if (status !== 503) expect(body["detail"]).toBe(message);
    expect(body["limit"]).toBe(shown);
  });
}

test("start: 400 user_required (400) without a user, 400 invalid_request for a body that is not the contract", async () => {
  const f = fake();
  const url = start(f.daemon);
  await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: {} }), 400, "user_required");
  await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "" }), 400, "user_required");
  for (const body of [
    { input: {}, user: "a\nb" },
    { input: {}, user: "x".repeat(129) },
    { user: "u" },
    { input: [], user: "u" },
    { input: {}, user: "u", extra: 1 },
    { input: {}, user: "u", metadata: { a: 1 } },
    { input: {}, user: "u", metadata: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, "v"])) },
    [],
  ]) {
    await problemOf(await post(`${url}/v1/workflows/w/runs`, body), 400, "invalid_request");
  }
  await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "u" }, { "Idempotency-Key": "k".repeat(256) }), 400, "invalid_request");
  expect(f.calls).toEqual([]);
});

test("start: 404 workflow_not_found and 422 input_invalid naming the field", async () => {
  const f = fake();
  const url = start(f.daemon);
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "no workflow nope", { code: "workflow_not_found" });
  };
  await problemOf(await post(`${url}/v1/workflows/nope/runs`, { input: {}, user: "u" }), 404, "workflow_not_found");
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "input 'n' is a int", { code: "input_invalid", field: "n" });
  };
  const body = await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: { n: "x" }, user: "u" }), 422, "input_invalid");
  expect(String(body["detail"])).toContain("`n`");
  expect(body["field"]).toBe("n");
});

test("start: Idempotency-Key goes to the daemon with a digest that ignores key order; a replay is 200 with the same Location", async () => {
  const f = fake();
  f.on = (method, params) =>
    method === "workflow.start" ? { workflow_run_id: "run_1", replayed: params["idempotency_key"] === "k2" } : { run: runRow(), steps: [], reviews: [] };
  const url = start(f.daemon);
  const first = await post(`${url}/v1/workflows/w/runs`, { input: { a: 1, b: 2 }, user: "u" }, { "Idempotency-Key": "k1" });
  const same = await post(`${url}/v1/workflows/w/runs`, { user: "u", input: { b: 2, a: 1 } }, { "Idempotency-Key": "k1" });
  const replay = await post(`${url}/v1/workflows/w/runs`, { input: { a: 1, b: 2 }, user: "u" }, { "Idempotency-Key": "k2" });
  expect(first.status).toBe(202);
  expect(replay.status).toBe(200);
  expect(replay.headers.get("location")).toBe(first.headers.get("location"));
  const starts = f.calls.filter((c) => c.method === "workflow.start").map((c) => c.params);
  expect(starts[0]?.["request_digest"]).toBe(starts[1]?.["request_digest"]);
  expect(starts[0]?.["idempotency_key"]).toBe("k1");
  expect(canonicalJson({ b: [2, { d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[2,{"c":2,"d":1}]}');
  void same;
});

test("start: 409 idempotency_conflict and 409 idempotency_in_progress", async () => {
  const f = fake();
  const url = start(f.daemon);
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "x", { code: "idempotency_conflict" });
  };
  await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "u" }, { "Idempotency-Key": "k" }), 409, "idempotency_conflict");
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "x", { code: "idempotency_in_progress" });
  };
  const res = await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "u" }, { "Idempotency-Key": "k" });
  expect(res.headers.get("retry-after")).toBe("1");
  await problemOf(res, 409, "idempotency_in_progress");
});

test("start: 401 without a key, 503 when the daemon does not answer", async () => {
  const f = fake();
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/workflows/w/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  await problemOf(res, 401, "invalid_key");
  f.on = () => {
    throw new Error("the daemon connection ended");
  };
  await problemOf(await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "u" }), 503, "not_ready");
});

// GET /v1/runs/{id}, cancel, list

test("get: the run; another user's run and an unknown run are the same 404; the user is required", async () => {
  const f = fake();
  f.on = (_m, params) => {
    if (params["principal"] === "owner") return { run: runRow({ status: "done", result: { score: 3 }, outputs: [{ title: "T", summary: "S", value: "v" }], cost_usd: 0.5 }), steps: [], reviews: [] };
    throw new RpcError(INVALID_PARAMS, "no workflow run run_1");
  };
  const url = start(f.daemon);
  const ok = await fetch(`${url}/v1/runs/run_1?user=owner`, { headers: auth });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ status: "completed", output: { result: { score: 3 }, items: [{ position: 0, value: "v" }] }, usage: { cost_usd: 0.5 }, user: "owner" });
  const other = await problemOf(await fetch(`${url}/v1/runs/run_1?user=intruder`, { headers: auth }), 404, "not_found");
  const none = await problemOf(await fetch(`${url}/v1/runs/run_zz?user=intruder`, { headers: auth }), 404, "not_found");
  expect(other["detail"]).toBe(none["detail"]);
  await problemOf(await fetch(`${url}/v1/runs/run_1`, { headers: auth }), 400, "user_required");
});

test("cancel: asks the daemon, answers the run once it has ended, 404 for a run that is not the user's", async () => {
  const f = fake();
  let statuses = ["running", "cancelled"];
  let stopped = true;
  f.on = (method, params) => {
    if (params["principal"] !== "u1") throw new RpcError(INVALID_PARAMS, "no workflow run");
    if (method === "workflow.cancel") return { cancelled: stopped };
    return { run: runRow({ status: statuses.length > 1 ? statuses.shift() : statuses[0] }), steps: [], reviews: [] };
  };
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/runs/run_1/cancel?user=u1`, { method: "POST", headers: auth });
  expect(res.status).toBe(200);
  const first = (await res.json()) as Record<string, unknown>;
  expect(first["status"]).toBe("canceled");
  expect(first["canceled_by_this_call"]).toBe(true);
  expect(f.calls.map((c) => c.method)[0]).toBe("workflow.cancel");
  // again: a run that has ended is returned as it is
  statuses = ["cancelled"];
  stopped = false;
  const again = await fetch(`${url}/v1/runs/run_1/cancel?user=u1`, { method: "POST", headers: auth });
  const second = (await again.json()) as Record<string, unknown>;
  expect(again.status).toBe(200);
  expect(second["status"]).toBe("canceled");
  expect(second["canceled_by_this_call"]).toBe(false);
  await problemOf(await fetch(`${url}/v1/runs/run_1/cancel?user=u2`, { method: "POST", headers: auth }), 404, "not_found");
  await problemOf(await fetch(`${url}/v1/runs/run_1/cancel`, { method: "POST", headers: auth }), 400, "user_required");
});

test("resume: the answers go to the daemon in one call; its refusals become 409 and 422; another user's run is 404", async () => {
  const f = fake();
  let status = "waiting";
  const refuse = (code: string): never => {
    throw new RpcError(INVALID_PARAMS, code, code === "answers_incomplete" ? { code, missing: ["review:b"] } : { code });
  };
  let refusal: string | null = null;
  f.on = (method, params) => {
    if (params["principal"] !== "u1") throw new RpcError(INVALID_PARAMS, "no workflow run");
    if (method === "workflow.review.answer_all") {
      if (refusal !== null) refuse(refusal);
      status = "running";
      return { run: runRow() };
    }
    return {
      run: runRow({ status }),
      steps: [{ key: "review:reply", kind: "review", title: "Send this reply?" }],
      reviews: status === "waiting" ? [{ key: "review:reply", ask: "Look at it", draft: "Hello", created_at: "c", answered: false }] : [],
    };
  };
  const url = start(f.daemon);
  const post = (body: unknown, user = "u1"): Promise<Response> =>
    fetch(`${url}/v1/runs/run_1/resume?user=${user}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = { id: "review:reply", verdict: "edit", text: "shorter" };

  // the run shows its interrupt
  const read = (await (await fetch(`${url}/v1/runs/run_1?user=u1`, { headers: auth })).json()) as Record<string, unknown>;
  expect(read["status"]).toBe("input-required");
  expect(read["interrupts"]).toEqual([{ id: "review:reply", kind: "review", title: "Send this reply?", ask: "Look at it", draft: "Hello" }]);

  // refusals of the daemon
  for (const [code, status] of [["run_not_waiting", 409], ["answers_incomplete", 422], ["answer_invalid", 422]] as const) {
    refusal = code;
    const body = await problemOf(await post({ answers: [answer] }), status, code);
    expect(body["missing"]).toEqual(code === "answers_incomplete" ? ["review:b"] : undefined);
  }
  refusal = null;
  // shape problems and unknown verdicts never reach the daemon's answer_all
  const before = f.calls.filter((c) => c.method === "workflow.review.answer_all").length;
  await problemOf(await post({ answers: [] }), 400, "invalid_request");
  await problemOf(await post({ answers: [{ id: "x" }] }), 400, "invalid_request");
  await problemOf(await post({ answers: [{ id: "x", verdict: "maybe" }] }), 422, "answer_invalid");
  await problemOf(await post({ answers: [answer] }, "u2"), 404, "not_found");
  await problemOf(await fetch(`${url}/v1/runs/run_1/resume`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}" }), 400, "user_required");
  expect(f.calls.filter((c) => c.method === "workflow.review.answer_all").length).toBe(before);

  const ok = await post({ answers: [answer] });
  expect(ok.status).toBe(202);
  expect(ok.headers.get("location")).toBe("/v1/runs/run_1");
  expect(((await ok.json()) as Record<string, unknown>)["status"]).toBe("working");
  const sent = f.calls.find((c) => c.method === "workflow.review.answer_all" && c.params["answers"] !== undefined && refusal === null);
  expect(sent?.params).toEqual({ workflow_run_id: "run_1", principal: "u1", answers: [{ key: "review:reply", verdict: "edit", text: "shorter" }] });
});

test("list: the user's runs with the next cursor; the status becomes the daemon's terms; bad values are 400", async () => {
  const f = fake();
  f.on = () => ({
    runs: [runRow({ workflow_run_id: "run_2", status: "waiting" }), runRow({ workflow_run_id: "run_1", status: "done" })],
    reviewing: ["run_2"],
    next: "cur",
  });
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/runs?user=u1&status=input-required&limit=2&after=abc`, { headers: auth });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: Record<string, unknown>[]; next: string | null };
  expect(body.next).toBe("cur");
  expect(body.data.map((r) => r["status"])).toEqual(["input-required", "completed"]);
  expect(f.calls[0]?.params).toEqual({ principal: "u1", limit: 2, where: [{ status: "waiting", reviewing: true }], after: "abc" });
  await problemOf(await fetch(`${url}/v1/runs`, { headers: auth }), 400, "user_required");
  for (const q of ["status=paused", "limit=0", "limit=101", "limit=x"]) {
    await problemOf(await fetch(`${url}/v1/runs?user=u1&${q}`, { headers: auth }), 400, "invalid_request");
  }
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "the cursor is not one this daemon gave");
  };
  await problemOf(await fetch(`${url}/v1/runs?user=u1&after=zz`, { headers: auth }), 400, "invalid_request");
});

// GET /v1/runs/{id}/events

/** A daemon that answers `workflow.status` with a run in `state` (a fresh connection asks for it) and everything else with `events`. */
const withState =
  (events: Handler, state = "running"): Handler =>
  (method, params) =>
    method === "workflow.status" ? { run: runRow({ status: state }), steps: [], reviews: [] } : events(method, params);

const ev = (seq: number, name: string, params: Record<string, unknown> = {}): Record<string, unknown> => ({ seq, name, at: "t", params });

/** Read an event stream to its end, or until `stop` says so. */
async function readSse(res: Response, stop: (text: string) => boolean = () => false): Promise<string> {
  const reader = res.body?.getReader();
  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) return text;
    text += decoder.decode(part.value);
    if (stop(text)) {
      await reader.cancel();
      return text;
    }
  }
}

test("events: ids are sequence numbers, the stream resumes after Last-Event-ID (which wins over starting_after) and ends after the end", async () => {
  const f = fake();
  f.on = withState((_m, params) => {
    const after = params["after_seq"] as number;
    const all = [ev(1, "workflow.run.started"), ev(2, "workflow.step.started", { key: "a", kind: "step", title: "A", attempts: 1 }), ev(3, "workflow.step.done", { key: "a", kind: "step", title: "A", status: "done" }), ev(4, "workflow.run.done")];
    return { events: all.filter((e) => (e["seq"] as number) > after), more: false, ended: true, subscribed: false, first_seq: 1, last_seq: 4 };
  });
  const url = start(f.daemon);
  const full = await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth });
  expect(full.status).toBe(200);
  expect(full.headers.get("content-type")).toContain("text/event-stream");
  const text = await readSse(full);
  expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => m[1])).toEqual(["1", "2", "3", "4"]);
  // a fresh connection starts with the state, with no id so it never moves a client's resume point
  expect(text.startsWith('event: run.status\ndata: {"status":"working"}\n\n')).toBe(true);
  expect(f.sessions[0]?.calls[0]).toEqual({ method: "workflow.status", params: { workflow_run_id: "run_1", principal: "u1" } });
  expect(text).toContain("event: step.finished");
  expect(text.endsWith('data: {"status":"completed"}\n\n')).toBe(true);

  const cut = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1&starting_after=1`, { headers: { ...auth, "Last-Event-ID": "3" } }));
  expect([...cut.matchAll(/^id: (\d+)$/gm)].map((m) => m[1])).toEqual(["4"]);
  expect(f.sessions.at(-1)?.calls[0]?.params).toMatchObject({ after_seq: 3, principal: "u1", subscribe: true });
  const viaQuery = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1&starting_after=2`, { headers: auth }));
  expect([...viaQuery.matchAll(/^id: (\d+)$/gm)].map((m) => m[1])).toEqual(["3", "4"]);
  expect(f.sessions.every((s) => s.closed)).toBe(true);
});

test("events: live events follow the first page in order, with no repeat of what the page had, and the stream ends after the end", async () => {
  const f = fake();
  f.on = withState(() => ({ events: [ev(1, "workflow.run.started"), ev(2, "workflow.step.started", { key: "a", kind: "step", title: "A" })], more: false, ended: false, subscribed: true, first_seq: 1, last_seq: 2 }));
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth });
  const session = f.sessions[0];
  expect(session).toBeDefined();
  const push = (e: Record<string, unknown>): void => session?.hooks.notify("workflow.run.event", { workflow_run_id: "run_1", event: e });
  push(ev(2, "workflow.step.started", { key: "a", kind: "step", title: "A" })); // a repeat
  push(ev(3, "workflow.step.done", { key: "a", kind: "step", title: "A", status: "done" }));
  session?.hooks.notify("workflow.run.event", { workflow_run_id: "other_run", event: ev(4, "workflow.run.done") }); // another run
  push(ev(4, "workflow.run.failed", { error: "x" }));
  push(ev(5, "workflow.run.done")); // after the end: never sent
  const text = await readSse(res);
  expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => m[1])).toEqual(["1", "2", "3", "4"]);
  expect(text).toContain('data: {"status":"failed"}');
  expect(session?.closed).toBe(true);
});

test("events: a page that is not the last is followed by the next one", async () => {
  const f = fake();
  const pages = [
    { events: [ev(1, "workflow.run.started"), ev(2, "workflow.run.resumed")], more: true, ended: false, subscribed: false, first_seq: 1, last_seq: 3 },
    { events: [ev(3, "workflow.run.done")], more: false, ended: true, subscribed: false, first_seq: 1, last_seq: 3 },
  ];
  f.on = withState(() => pages.shift());
  const url = start(f.daemon);
  const text = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth }));
  expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => m[1])).toEqual(["1", "2", "3"]);
  expect(f.sessions[0]?.calls.filter((c) => c.method === "workflow.events").map((c) => c.params["after_seq"])).toEqual([0, 2]);
});

test("events: a comment line goes out on an idle stream, and the client leaving closes the stream and not the run", async () => {
  const f = fake();
  f.on = withState(() => ({ events: [ev(1, "workflow.run.started")], more: false, ended: false, subscribed: true, first_seq: 1, last_seq: 1 }));
  const url = start(f.daemon, 30);
  const ac = new AbortController();
  const res = await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth, signal: ac.signal });
  const text = await readSse(res, (t) => t.includes(": keepalive\n\n"));
  ac.abort();
  expect(text).toContain("id: 1\n");
  expect(text).toContain(": keepalive\n\n");
  for (let i = 0; i < 50 && f.sessions[0]?.closed !== true; i += 1) await new Promise((r) => setTimeout(r, 20));
  expect(f.sessions[0]?.closed).toBe(true);
  expect(f.calls.some((c) => c.method === "workflow.cancel")).toBe(false);
  expect(f.sessions[0]?.calls.some((c) => c.method === "workflow.cancel")).toBe(false);
});

test("events: the daemon connection ending ends the stream, so the client resumes", async () => {
  const f = fake();
  f.on = withState(() => ({ events: [ev(1, "workflow.run.started")], more: false, ended: false, subscribed: true, first_seq: 1, last_seq: 1 }));
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth });
  f.sessions[0]?.hooks.down();
  const text = await readSse(res);
  expect(text).toBe('event: run.status\ndata: {"status":"working"}\n\nid: 1\nevent: run.status\ndata: {"status":"working"}\n\n');
});

test("events: 404 for a run that is not the user's, 410 for events no longer kept, 400 for a bad resume point or no user", async () => {
  const f = fake();
  const url = start(f.daemon);
  f.on = () => {
    throw new RpcError(INVALID_PARAMS, "no workflow run run_1");
  };
  await problemOf(await fetch(`${url}/v1/runs/run_1/events?user=u2`, { headers: auth }), 404, "not_found");
  expect(f.sessions.every((s) => s.closed)).toBe(true);
  f.on = () => ({ events: [ev(9, "workflow.run.resumed")], more: false, ended: false, subscribed: true, first_seq: 8, last_seq: 9 });
  await problemOf(await fetch(`${url}/v1/runs/run_1/events?user=u1&starting_after=3`, { headers: auth }), 410, "events_expired");
  expect(f.sessions.every((s) => s.closed)).toBe(true);
  await problemOf(await fetch(`${url}/v1/runs/run_1/events`, { headers: auth }), 400, "user_required");
  for (const bad of ["x", "-1", "1.5"]) {
    await problemOf(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: { ...auth, "Last-Event-ID": bad } }), 400, "invalid_request");
  }
});

test("events: a fresh connection to a run that waits or has ended starts with that state; a resume does not", async () => {
  for (const [golem, api] of [["pending", "submitted"], ["waiting", "input-required"], ["done", "completed"]] as const) {
    const f = fake();
    f.on = (method) =>
      method === "workflow.status"
        ? { run: runRow({ status: golem }), steps: [], reviews: golem === "waiting" ? [{ key: "review:r", ask: "a", draft: "d" }] : [] }
        : { events: [ev(1, "workflow.run.started")], more: false, ended: golem === "done", subscribed: false, first_seq: 1, last_seq: 1 };
    const url = start(f.daemon);
    const text = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth }), (t) => t.includes("id: 1\n"));
    expect(text.startsWith(`event: run.status\ndata: {"status":"${api}"}\n\n`)).toBe(true);
  }
  const f = fake();
  f.on = withState(() => ({ events: [ev(2, "workflow.run.done")], more: false, ended: true, subscribed: false, first_seq: 1, last_seq: 2 }), "done");
  const url = start(f.daemon);
  const resumed = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: { ...auth, "Last-Event-ID": "1" } }));
  expect(resumed).toBe('id: 2\nevent: run.status\ndata: {"status":"completed"}\n\n');
  expect(f.sessions[0]?.calls.map((c) => c.method)).toEqual(["workflow.events"]);
});

test("events: a run whose old events are trimmed is 410 for a resume point before what is kept, and a fresh connection gets the state and what is kept", async () => {
  const f = fake();
  f.on = withState(() => ({ events: [ev(8, "workflow.run.done")], more: false, ended: true, subscribed: false, first_seq: 8, last_seq: 8 }), "done");
  const url = start(f.daemon);
  const gone = await problemOf(await fetch(`${url}/v1/runs/run_1/events?user=u1&starting_after=0`, { headers: auth }), 410, "events_expired");
  expect(gone["first_seq"]).toBe(8);
  expect(String(gone["detail"])).toContain("without Last-Event-ID");
  // the last number before the kept ones leaves no gap
  const edge = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: { ...auth, "Last-Event-ID": "7" } }));
  expect(edge).toBe('id: 8\nevent: run.status\ndata: {"status":"completed"}\n\n');
  const fresh = await readSse(await fetch(`${url}/v1/runs/run_1/events?user=u1`, { headers: auth }));
  expect(fresh).toBe('event: run.status\ndata: {"status":"completed"}\n\nid: 8\nevent: run.status\ndata: {"status":"completed"}\n\n');
});

test("a path or a method the runs API does not have is 404 or 405", async () => {
  const url = start(fake().daemon);
  await problemOf(await fetch(`${url}/v1/runs/run_1/nothing?user=u`, { headers: auth }), 404, "not_found");
  await problemOf(await fetch(`${url}/v1/runs/run_1?user=u`, { method: "DELETE", headers: auth }), 405, "invalid_request");
  await problemOf(await fetch(`${url}/v1/workflows/w/runs`, { headers: auth }), 405, "invalid_request");
});
