import { afterEach, expect, test } from "bun:test";

import { startServeListener } from "./serve.ts";
import type { ServeListener } from "./serve.ts";
import { bearerKey, v1Routes, type AppDaemon } from "./v1.ts";

const listeners: ServeListener[] = [];

afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";

interface Fake {
  daemon: AppDaemon;
  checks: string[];
  calls: { keyId: string; method: string }[];
}

function fake(agents: unknown[] = []): Fake {
  const state: Fake = {
    checks: [],
    calls: [],
    daemon: {
      async check(key) {
        state.checks.push(key);
        return key === GOOD ? { id: "key_1", kind: "app" } : null;
      },
      async call(keyId, method) {
        state.calls.push({ keyId, method });
        if (method === "agents.list") return { agents };
        throw new Error("unexpected");
      },
    },
  };
  return state;
}

function start(daemon: AppDaemon, extra: Parameters<typeof v1Routes>[0]["routes"] = {}, max?: number): string {
  const routes = [v1Routes({ daemon, routes: extra, ...(max === undefined ? {} : { maxBodyBytes: max }) })];
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes });
  listeners.push(l);
  return `http://127.0.0.1:${l.port}`;
}

const auth = (key = GOOD): Record<string, string> => ({ Authorization: `Bearer ${key}` });

test("a missing, wrong or malformed key is 401 invalid_key with WWW-Authenticate: Bearer", async () => {
  const url = start(fake().daemon);
  for (const headers of [{}, auth("gk_app_bad"), { Authorization: "Basic abc" }, { Authorization: "Bearer" }]) {
    const res = await fetch(`${url}/v1/models`, { headers });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(res.headers.get("x-request-id")).toMatch(/^req_/);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["code"]).toBe("invalid_key");
    expect(body["status"]).toBe(401);
    expect(body["request_id"]).toBe(res.headers.get("x-request-id"));
  }
});

test("a response never carries CORS headers, and the caller's request id is kept", async () => {
  const url = start(fake().daemon);
  const ok = await fetch(`${url}/v1/models`, { headers: { ...auth(), Origin: "https://evil.example", "X-Request-Id": "mine-7" } });
  const bad = await fetch(`${url}/v1/models`, { headers: { Origin: "https://evil.example" } });
  const pre = await fetch(`${url}/v1/models`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
  for (const res of [ok, bad, pre]) {
    for (const name of res.headers.keys()) expect(name.startsWith("access-control-")).toBe(false);
  }
  expect(ok.headers.get("x-request-id")).toBe("mine-7");
});

test("GET /v1/models lists the agents of the app in OpenAI's shape", async () => {
  const f = fake([
    { name: "writer", description: "Writes.", origin: "user", errors: [], trusted: true },
    { name: "explorer", description: "Bundled.", origin: "bundled", errors: [], trusted: true },
    { name: "broken", description: "", origin: "user", errors: ["bad"], trusted: true },
    { name: "plain", description: "", origin: "user", errors: [], trusted: true },
  ]);
  const url = start(f.daemon);
  const res = await fetch(`${url}/v1/models`, { headers: { ...auth(), traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" } });
  expect(res.status).toBe(200);
  expect(res.headers.get("traceparent")).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  const body = (await res.json()) as { object: string; data: Record<string, unknown>[] };
  expect(body.object).toBe("list");
  expect(body.data.map((m) => m["id"])).toEqual(["writer", "plain"]);
  expect(body.data[0]).toMatchObject({ object: "model", owned_by: "app", description: "Writes." });
  expect(typeof body.data[0]?.["created"]).toBe("number");
  expect(body.data[1]).not.toHaveProperty("description");
  expect(f.calls).toEqual([{ keyId: "key_1", method: "agents.list" }]);
});

test("a good key is asked about once in 30 seconds", async () => {
  const f = fake();
  const url = start(f.daemon);
  for (let i = 0; i < 3; i++) expect((await fetch(`${url}/v1/models`, { headers: auth() })).status).toBe(200);
  expect(f.checks).toEqual([GOOD]);
});

test("an unknown /v1 path is a 404 problem, and a wrong method a 405", async () => {
  const url = start(fake().daemon);
  const missing = await fetch(`${url}/v1/nothing`, { headers: auth() });
  expect(missing.status).toBe(404);
  expect(((await missing.json()) as Record<string, unknown>)["code"]).toBe("not_found");
  const wrong = await fetch(`${url}/v1/models`, { method: "DELETE", headers: auth() });
  expect(wrong.status).toBe(405);
});

test("a POST needs JSON (415) and a body of at most the limit (413)", async () => {
  const echo = async (): Promise<Response> => Response.json({ ok: true });
  const url = start(fake().daemon, { "POST /v1/echo": echo }, 100);
  const post = (body: string, type?: string): Promise<Response> =>
    fetch(`${url}/v1/echo`, { method: "POST", headers: { ...auth(), ...(type === undefined ? {} : { "Content-Type": type }) }, body });
  const text = await post("{}", "text/plain");
  expect(text.status).toBe(415);
  expect(((await text.json()) as Record<string, unknown>)["code"]).toBe("unsupported_media_type");
  expect((await post("{}")).status).toBe(415);
  const big = await post(JSON.stringify({ pad: "x".repeat(200) }), "application/json");
  expect(big.status).toBe(413);
  expect(((await big.json()) as Record<string, unknown>)["code"]).toBe("payload_too_large");
  expect((await post("{nope", "application/json")).status).toBe(400);
  expect((await post("{}", "application/json; charset=utf-8")).status).toBe(200);
});

test("a daemon that does not answer is a 503, not a 401", async () => {
  const down: AppDaemon = {
    async check() {
      throw new Error("down");
    },
    async call() {
      throw new Error("down");
    },
  };
  const res = await fetch(`${start(down)}/v1/models`, { headers: auth() });
  expect(res.status).toBe(503);
});

test("bearerKey reads only a Bearer header", () => {
  expect(bearerKey(new Headers({ authorization: "Bearer abc" }))).toBe("abc");
  expect(bearerKey(new Headers({ authorization: "bearer abc" }))).toBe("abc");
  expect(bearerKey(new Headers({ authorization: "Bearer a b" }))).toBeNull();
  expect(bearerKey(new Headers())).toBeNull();
});
