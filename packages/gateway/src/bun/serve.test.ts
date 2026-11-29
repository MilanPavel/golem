import { afterEach, expect, test } from "bun:test";

import { startServeListener } from "./serve.ts";
import type { Readiness, ServeListener, ServeLogEvent, ServeRoute } from "./serve.ts";

const listeners: ServeListener[] = [];

afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

function start(ready: () => Promise<Readiness>, routes: ServeRoute[] = [], log?: (e: ServeLogEvent) => void): { l: ServeListener; url: string } {
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready, routes, ...(log === undefined ? {} : { log }) });
  listeners.push(l);
  return { l, url: `http://127.0.0.1:${l.port}` };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("/healthz is ok, /readyz follows the daemon, and neither needs a key", async () => {
  let ok = true;
  const { url } = start(async () => (ok ? { ok: true } : { ok: false, detail: "the daemon does not answer" }));
  const health = await fetch(`${url}/healthz`);
  expect(health.status).toBe(200);
  expect(await health.text()).toBe("ok");
  expect(health.headers.get("x-request-id")).toMatch(/^req_/);
  expect((await fetch(`${url}/readyz`)).status).toBe(200);
  ok = false;
  const down = await fetch(`${url}/readyz`, { headers: { "X-Request-Id": "mine-1" } });
  expect(down.status).toBe(503);
  expect(down.headers.get("content-type")).toBe("application/problem+json");
  expect(await down.json()).toMatchObject({ code: "not_ready", status: 503, request_id: "mine-1" });
});

test("no cookies, no CORS, and an unknown path is a problem 404", async () => {
  const { url } = start(async () => ({ ok: true }));
  const res = await fetch(`${url}/v1/runs`, { headers: { Origin: "https://example.test" } });
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: "not_found" });
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
  expect((await fetch(`${url}/healthz`, { method: "POST" })).status).toBe(405);
});

test("a route plugged into the seam answers before the 404", async () => {
  const { url } = start(async () => ({ ok: true }), [(req, ctx) => (new URL(req.url).pathname === "/v1/ping" ? Response.json({ id: ctx.requestId }) : null)]);
  expect(await (await fetch(`${url}/v1/ping`, { headers: { "X-Request-Id": "r9" } })).json()).toEqual({ id: "r9" });
});

test("stop drains: /readyz says draining, a running request finishes, then it closes", async () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { l, url } = start(async () => ({ ok: true }), [
    async (req) => {
      if (new URL(req.url).pathname !== "/v1/slow") return null;
      await gate;
      return Response.json({ done: true });
    },
  ]);
  const slow = fetch(`${url}/v1/slow`);
  while (l.inflight() === 0) await sleep(5);
  const stopped = l.stop(5_000);
  const ready = await fetch(`${url}/readyz`);
  expect(ready.status).toBe(503);
  expect(await ready.json()).toMatchObject({ code: "draining" });
  expect((await fetch(`${url}/v1/other`)).status).toBe(503);
  expect((await fetch(`${url}/healthz`)).status).toBe(200);
  release();
  expect(await (await slow).json()).toEqual({ done: true });
  expect(await stopped).toBe(true);
  await expect(fetch(`${url}/healthz`)).rejects.toThrow();
});

test("stop gives up on a request that outlasts the drain time", async () => {
  const { l, url } = start(async () => ({ ok: true }), [
    async (req) => {
      if (new URL(req.url).pathname !== "/v1/stuck") return null;
      await sleep(2_000);
      return Response.json({});
    },
  ]);
  const stuck = fetch(`${url}/v1/stuck`).catch(() => null);
  while (l.inflight() === 0) await sleep(5);
  expect(await l.stop(100)).toBe(false);
  await stuck;
});

test("a log line holds no header value and no body", async () => {
  const lines: ServeLogEvent[] = [];
  const { url } = start(async () => ({ ok: true }), [], (e) => lines.push(e));
  await fetch(`${url}/v1/x`, { headers: { Authorization: "Bearer gk_secretsecret" } });
  expect(JSON.stringify(lines)).not.toContain("secretsecret");
  expect(lines[0]).toMatchObject({ msg: "request", method: "GET", path: "/v1/x", status: 404 });
});
