// The limits of a key over HTTP, with a fake daemon: requests per minute, open streams, the daemon's own refusals
// as 429, and `GET /v1/usage`. `/healthz` and `/readyz` are never limited.

import { afterEach, expect, test } from "bun:test";

import { RpcError } from "../daemon-rpc.ts";
import type { KeyLimitsOptions } from "./limits.ts";
import { startServeListener } from "./serve.ts";
import type { ServeListener } from "./serve.ts";
import { v1Routes, type AppDaemon } from "./v1.ts";

const listeners: ServeListener[] = [];

afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";
const OTHER = "gk_app_other";

interface Fake {
  daemon: AppDaemon;
  calls: { keyId: string; method: string; params: Record<string, unknown> }[];
  /** What `serve.chat.run` and `workflow.start` do next. */
  chat: () => Promise<unknown>;
  start: () => Promise<unknown>;
}

function fake(): Fake {
  const state: Fake = {
    calls: [],
    chat: async () => ({ session_id: "s", text: "hi", finish_reason: "stop", usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    start: async () => {
      throw new Error("unexpected");
    },
    daemon: {
      async check(key) {
        if (key === GOOD) return { id: "key_1", kind: "app" };
        if (key === OTHER) return { id: "key_2", kind: "app" };
        return null;
      },
      async call(keyId, method, params) {
        state.calls.push({ keyId, method, params });
        if (method === "agents.list") return { agents: [] };
        if (method === "workflow.start") return state.start();
        if (method === "serve.usage") {
          const user = params["principal"];
          return user === undefined
            ? { day: "2026-12-01", cost_usd: 1.2, limits: { key_usd_per_day: 10, requests_per_minute: 600 }, remaining_usd: 8.8 }
            : { user, day: "2026-12-01", cost_usd: 1.6, limits: { user_usd_per_day: 2, runs_at_once: 4 }, remaining_usd: 0.4 };
        }
        throw new Error(`unexpected ${method}`);
      },
      async stream(keyId, method, params) {
        state.calls.push({ keyId, method, params });
        return state.chat();
      },
    },
  };
  return state;
}

function start(daemon: AppDaemon, limits?: KeyLimitsOptions): string {
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes: [v1Routes({ daemon, ...(limits === undefined ? {} : { limits }) })] });
  listeners.push(l);
  return `http://127.0.0.1:${l.port}`;
}

const auth = (key = GOOD): Record<string, string> => ({ Authorization: `Bearer ${key}` });
const chat = (url: string, stream: boolean, key = GOOD): Promise<Response> =>
  fetch(`${url}/v1/chat/completions`, { method: "POST", headers: { ...auth(key), "Content-Type": "application/json" }, body: JSON.stringify({ model: "coach", messages: [{ role: "user", content: "hi" }], user: "u_1", stream }) });

test("past its requests per minute a key gets 429 rate_limited with Retry-After and the limit", async () => {
  const url = start(fake().daemon, { requestsPerMinute: 3 });
  for (let i = 0; i < 3; i++) expect((await fetch(`${url}/v1/models`, { headers: auth() })).status).toBe(200);
  const res = await fetch(`${url}/v1/models`, { headers: auth() });
  expect(res.status).toBe(429);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  expect(Number.isInteger(Number(res.headers.get("retry-after")))).toBe(true);
  expect(await res.json()).toMatchObject({ code: "rate_limited", status: 429, limit: "requests_per_minute" });
});

test("another key, the health checks and a request with a wrong key are not slowed by it", async () => {
  const url = start(fake().daemon, { requestsPerMinute: 1 });
  expect((await fetch(`${url}/v1/models`, { headers: auth() })).status).toBe(200);
  expect((await fetch(`${url}/v1/models`, { headers: auth() })).status).toBe(429);
  expect((await fetch(`${url}/v1/models`, { headers: auth(OTHER) })).status).toBe(200);
  for (let i = 0; i < 5; i++) {
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    expect((await fetch(`${url}/readyz`)).status).toBe(200);
  }
  // a wrong key is 401 and spends nothing of anybody's
  expect((await fetch(`${url}/v1/models`, { headers: auth("gk_app_bad") })).status).toBe(401);
});

test("a key may hold only so many streams open, and gets one back when a stream ends", async () => {
  const f = fake();
  let finish: () => void = () => undefined;
  f.chat = () => new Promise((resolve) => (finish = () => resolve({ session_id: "s", text: "hi", finish_reason: "stop", usage: { prompt_tokens: 1, completion_tokens: 1 } })));
  const url = start(f.daemon, { streamsAtOnce: 1 });
  // a streamed chat answers at its first text or its end: it opens the stream when the daemon ends the call
  const first = chat(url, true);
  await new Promise((r) => setTimeout(r, 100));
  const refused = await chat(url, true);
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  expect(await refused.json()).toMatchObject({ code: "rate_limited", limit: "streams_at_once" });
  // a chat that is not streamed holds no stream, and another key has its own
  f.chat = async () => ({ session_id: "s", text: "hi", finish_reason: "stop", usage: { prompt_tokens: 1, completion_tokens: 1 } });
  expect((await chat(url, false)).status).toBe(200);
  expect((await chat(url, true, OTHER)).status).toBe(200);
  finish();
  const done = await first;
  expect(done.status).toBe(200);
  await done.text(); // the body is read to its end, which gives the place back
  expect((await chat(url, true)).status).toBe(200);
});

test("the daemon's refusal of a run start is a 429 with Retry-After and the name of the limit", async () => {
  const f = fake();
  const url = start(f.daemon);
  const post = (): Promise<Response> => fetch(`${url}/v1/workflows/w/runs`, { method: "POST", headers: { ...auth(), "Content-Type": "application/json" }, body: JSON.stringify({ input: {}, user: "u1" }) });
  f.start = async () => {
    throw new RpcError(-32602, "busy", { code: "rate_limited", limit: "runs_at_once", retry_after: 3 });
  };
  let res = await post();
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe("3");
  expect(await res.json()).toMatchObject({ code: "rate_limited", limit: "runs_at_once" });

  f.start = async () => {
    throw new RpcError(-32602, "spent", { code: "budget_exceeded", limit: "user_usd_per_day", retry_after: 7200 });
  };
  res = await post();
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe("7200");
  expect(await res.json()).toMatchObject({ code: "budget_exceeded", limit: "user_usd_per_day" });
});

test("the daemon's refusal of a chat turn is a 429, streamed or not", async () => {
  const f = fake();
  f.chat = async () => {
    throw new RpcError(-32602, "spent", { code: "budget_exceeded", limit: "key_usd_per_day", retry_after: 60 });
  };
  const url = start(f.daemon);
  for (const stream of [false, true]) {
    const res = await chat(url, stream);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toMatchObject({ code: "budget_exceeded", limit: "key_usd_per_day" });
  }
});

test("GET /v1/usage answers for one user, or for the key without one", async () => {
  const f = fake();
  const url = start(f.daemon);
  const user = await fetch(`${url}/v1/usage?user=u_1`, { headers: auth() });
  expect(user.status).toBe(200);
  expect(await user.json()).toEqual({ user: "u_1", day: "2026-12-01", cost_usd: 1.6, limits: { user_usd_per_day: 2, runs_at_once: 4 }, remaining_usd: 0.4 });
  const key = await fetch(`${url}/v1/usage`, { headers: auth() });
  expect(await key.json()).toEqual({ day: "2026-12-01", cost_usd: 1.2, limits: { key_usd_per_day: 10, requests_per_minute: 600 }, remaining_usd: 8.8 });
  expect(f.calls.filter((c) => c.method === "serve.usage").map((c) => c.params)).toEqual([{ principal: "u_1" }, {}]);
  const bad = await fetch(`${url}/v1/usage?user=`, { headers: auth() });
  expect(bad.status).toBe(400);
  expect((await fetch(`${url}/v1/usage`, { headers: auth("gk_app_bad") })).status).toBe(401);
});
