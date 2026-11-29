// `GET /v1/webhooks/deliveries` over HTTP with a fake daemon: the query goes to `serve.webhook.deliveries` as the key,
// and the answer drops the fields that are null.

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

function start(): { url: string; calls: { keyId: string; method: string; params: Record<string, unknown> }[] } {
  const calls: { keyId: string; method: string; params: Record<string, unknown> }[] = [];
  const daemon: AppDaemon = {
    async check(key) {
      return key === GOOD ? { id: "key_1", kind: "app" } : null;
    },
    async call(keyId, method, params) {
      calls.push({ keyId, method, params });
      return {
        deliveries: [
          { id: "msg_1", type: "run.failed", run_id: "wr_1", status: "failed", attempts: 2, last_status: 500, last_error: "the receiver answered 500", created_at: "2026-12-01T10:00:00.000+00:00", next_try: "2026-12-01T10:02:30.000+00:00", gave_up: false },
          { id: "msg_2", type: "run.completed", run_id: "wr_2", status: "delivered", attempts: 1, last_status: 200, last_error: null, created_at: "2026-12-01T09:00:00.000+00:00", next_try: null, gave_up: false },
        ],
      };
    },
    async stream() {
      throw new Error("unexpected");
    },
  };
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes: [v1Routes({ daemon })] });
  listeners.push(l);
  return { url: `http://127.0.0.1:${l.port}`, calls };
}

test("the deliveries of the key are listed, and a null field is left out", async () => {
  const { url, calls } = start();
  const res = await fetch(`${url}/v1/webhooks/deliveries?status=failed&limit=10`, { headers: auth });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: Record<string, unknown>[] };
  expect(body.data).toHaveLength(2);
  expect(body.data[0]).toMatchObject({ id: "msg_1", type: "run.failed", run_id: "wr_1", status: "failed", attempts: 2, last_status: 500, next_try: "2026-12-01T10:02:30.000+00:00" });
  expect(body.data[1]).toEqual({ id: "msg_2", type: "run.completed", run_id: "wr_2", status: "delivered", attempts: 1, last_status: 200, created_at: "2026-12-01T09:00:00.000+00:00" });
  expect(calls.map((c) => [c.keyId, c.method, c.params])).toEqual([["key_1", "serve.webhook.deliveries", { status: "failed", limit: 10 }]]);
});

test("without a query the default limit is asked for", async () => {
  const { url, calls } = start();
  expect((await fetch(`${url}/v1/webhooks/deliveries`, { headers: auth })).status).toBe(200);
  expect(calls[0]?.params).toEqual({ limit: 50 });
});

test("a status or a limit that is not valid is a 400, and a wrong key is a 401", async () => {
  const { url, calls } = start();
  for (const query of ["status=sent", "limit=0", "limit=201", "limit=x"]) {
    const res = await fetch(`${url}/v1/webhooks/deliveries?${query}`, { headers: auth });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_request" });
  }
  expect((await fetch(`${url}/v1/webhooks/deliveries`, { headers: { Authorization: "Bearer gk_app_bad" } })).status).toBe(401);
  expect(calls).toEqual([]);
});
