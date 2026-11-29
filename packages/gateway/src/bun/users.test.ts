// `DELETE /v1/users/:user` and `GET /v1/users/:user/export` over HTTP with a fake daemon: the user goes to the daemon as the
// key's own, the delete answers 202 and the same body twice, and the export is one JSON document made of the daemon's pages.

import { afterEach, expect, test } from "bun:test";

import { startServeListener } from "./serve.ts";
import type { ServeListener } from "./serve.ts";
import { v1Routes, type AppDaemon } from "./v1.ts";

const listeners: ServeListener[] = [];

afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";
const auth = { Authorization: `Bearer ${GOOD}` };

type Call = { keyId: string; method: string; params: Record<string, unknown> };

function start(): { url: string; calls: Call[]; metrics: () => Promise<string> } {
  const calls: Call[] = [];
  const answer = (keyId: string, method: string, params: Record<string, unknown>): unknown => {
    calls.push({ keyId, method, params });
    if (method === "serve.user.delete") return { user: params["principal"], counts: { runs: 0 } };
    const part = params["part"];
    if (part === "runs") return params["after"] === undefined ? { items: [{ id: "wr_1" }, { id: "wr_2" }], next: "c1" } : { items: [{ id: "wr_3" }], next: null };
    if (part === "chats") return { items: [], next: null };
    return { items: [{ calls: 2, cost_usd: 0.5, by_day: [] }], next: null };
  };
  const daemon: AppDaemon = {
    async check(key) {
      return key === GOOD ? { id: "key_1", kind: "app" } : null;
    },
    async call(keyId, method, params) {
      return answer(keyId, method, params);
    },
    async stream(keyId, method, params) {
      return answer(keyId, method, params);
    },
  };
  const l = startServeListener({
    host: "127.0.0.1",
    port: 0,
    ready: async () => ({ ok: true }),
    metrics: { authorize: async () => true, version: "test" },
    routes: [v1Routes({ daemon })],
  });
  listeners.push(l);
  const url = `http://127.0.0.1:${l.port}`;
  return { url, calls, metrics: async () => (await fetch(`${url}/metrics`, { headers: auth })).text() };
}

test("a delete asks the daemon for that user as the key and answers 202, the same twice", async () => {
  const { url, calls } = start();
  const first = await fetch(`${url}/v1/users/u%2042`, { method: "DELETE", headers: auth });
  const again = await fetch(`${url}/v1/users/u%2042`, { method: "DELETE", headers: auth });
  expect(first.status).toBe(202);
  expect(again.status).toBe(202);
  const body = (await first.json()) as unknown;
  expect(body).toEqual({ user: "u 42", deleted: true });
  expect(await again.json()).toEqual(body as object);
  expect(calls.map((c) => [c.keyId, c.method, c.params])).toEqual([
    ["key_1", "serve.user.delete", { principal: "u 42" }],
    ["key_1", "serve.user.delete", { principal: "u 42" }],
  ]);
});

test("an export is one JSON document with the runs of every page, the chats and the usage", async () => {
  const { url, calls } = start();
  const res = await fetch(`${url}/v1/users/u1/export`, { headers: auth });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/json");
  const doc = (await res.json()) as Record<string, unknown>;
  expect(doc["user"]).toBe("u1");
  expect(typeof doc["exported_at"]).toBe("string");
  expect(doc["runs"]).toEqual([{ id: "wr_1" }, { id: "wr_2" }, { id: "wr_3" }]);
  expect(doc["chats"]).toEqual([]);
  expect(doc["usage"]).toEqual({ calls: 2, cost_usd: 0.5, by_day: [] });
  expect(calls.map((c) => [c.params["part"], c.params["after"] ?? null])).toEqual([
    ["runs", null],
    ["runs", "c1"],
    ["chats", null],
    ["usage", null],
  ]);
  expect(calls.every((c) => c.keyId === "key_1" && c.params["principal"] === "u1")).toBe(true);
});

test("a user that is not valid is a 400, a wrong key is a 401, and another method is a 405", async () => {
  const { url, calls } = start();
  const long = "x".repeat(129);
  for (const user of [long, "a%00b"]) {
    for (const [method, path] of [["DELETE", ""], ["GET", "/export"]] as const) {
      const res = await fetch(`${url}/v1/users/${user}${path}`, { method, headers: auth });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_request" });
    }
  }
  expect((await fetch(`${url}/v1/users/u1`, { method: "DELETE", headers: { Authorization: "Bearer gk_app_bad" } })).status).toBe(401);
  expect((await fetch(`${url}/v1/users/u1/export`, { method: "POST", headers: auth })).status).toBe(405);
  expect(calls).toEqual([]);
});

test("the metrics count both calls by their route template, never by the user", async () => {
  const { url, metrics } = start();
  await fetch(`${url}/v1/users/secret-user`, { method: "DELETE", headers: auth });
  await (await fetch(`${url}/v1/users/secret-user/export`, { headers: auth })).text();
  const text = await metrics();
  expect(text).toContain('route="/v1/users/:user",method="DELETE",status="202"');
  expect(text).toContain('route="/v1/users/:user/export",method="GET",status="200"');
  expect(text).not.toContain("secret-user");
});
