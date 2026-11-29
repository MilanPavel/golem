import { afterEach, expect, test } from "bun:test";

import { RpcError } from "../daemon-rpc.ts";
import { startServeListener } from "./serve.ts";
import type { ServeListener, ServeLogEvent } from "./serve.ts";
import { v1Routes, type AppDaemon, type AppSession } from "./v1.ts";

const listeners: ServeListener[] = [];
afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";
const auth = { Authorization: `Bearer ${GOOD}` };
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const TP = `00-${TRACE}-b7ad6b7169203331-01`;

type Handler = (method: string) => unknown;

function daemonOf(on: Handler): AppDaemon {
  return {
    async check(key) {
      return key === GOOD ? { id: "key_1", kind: "app" } : null;
    },
    async call(_keyId, method) {
      return on(method);
    },
    async open(): Promise<AppSession> {
      return { call: async (method) => on(method), close: () => undefined };
    },
  };
}

const row = (status: string): Record<string, unknown> => ({
  workflow_run_id: "run_secret_1",
  name: "score_one",
  status,
  created_at: "2026-12-01T09:00:00+00:00",
  updated_at: "2026-12-01T09:00:01+00:00",
  outputs: [],
  result: null,
  cost_usd: 0,
  metadata: {},
});

interface Started {
  url: string;
  logs: ServeLogEvent[];
}

function start(on: Handler, options: { metrics?: boolean; requestsPerMinute?: number; daemonDown?: boolean } = {}): Started {
  const logs: ServeLogEvent[] = [];
  const daemon = daemonOf(on);
  const l = startServeListener({
    host: "127.0.0.1",
    port: 0,
    ready: async () => (options.daemonDown === true ? { ok: false, detail: "the daemon does not answer" } : { ok: true }),
    routes: [v1Routes({ daemon, limits: { requestsPerMinute: options.requestsPerMinute ?? 600 } })],
    log: (e) => logs.push(e),
    ...(options.metrics === false
      ? {}
      : {
          metrics: {
            version: "1.2.3",
            authorize: async (req: Request) => {
              const header = req.headers.get("authorization") ?? "";
              return header === `Bearer ${GOOD}` ? true : false;
            },
          },
        }),
  });
  listeners.push(l);
  return { url: `http://127.0.0.1:${l.port}`, logs };
}

/** The samples of a Prometheus text page as `name{labels}` to value. Throws on a line that is not the text format. */
function parse(page: string): Map<string, number> {
  const samples = new Map<string, number>();
  for (const line of page.split("\n")) {
    if (line === "" || line.startsWith("# HELP ") || line.startsWith("# TYPE ")) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\{(?:[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\]|\\.)*",?)*\})?) (-?[0-9.e+-]+|\+Inf|NaN)$/.exec(line);
    if (match === null) throw new Error(`not the Prometheus text format: ${line}`);
    samples.set(match[1] ?? "", Number(match[2]));
  }
  return samples;
}

async function scrape(url: string): Promise<{ text: string; samples: Map<string, number> }> {
  const res = await fetch(`${url}/metrics`, { headers: auth });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toStartWith("text/plain; version=0.0.4");
  const text = await res.text();
  return { text, samples: parse(text) };
}

const post = (url: string, body: unknown): Promise<Response> =>
  fetch(url, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("/metrics is 404 when metrics are off, and 401 without a good key", async () => {
  const off = start(() => ({}), { metrics: false });
  expect((await fetch(`${off.url}/metrics`, { headers: auth })).status).toBe(404);
  const on = start(() => ({}));
  const none = await fetch(`${on.url}/metrics`);
  expect(none.status).toBe(401);
  expect(none.headers.get("www-authenticate")).toBe("Bearer");
  expect((await fetch(`${on.url}/metrics`, { headers: { Authorization: "Bearer gk_app_wrong" } })).status).toBe(401);
});

test("the page is Prometheus text with every metric, build info and the daemon gauge", async () => {
  const { url } = start(() => ({}));
  const { text, samples } = await scrape(url);
  for (const name of [
    "golem_http_requests_total",
    "golem_http_request_duration_seconds",
    "golem_runs_started_total",
    "golem_runs_finished_total",
    "golem_runs_in_flight",
    "golem_sse_streams_open",
    "golem_limit_refusals_total",
    "golem_daemon_up",
    "golem_build_info",
  ]) {
    expect(text).toContain(`# TYPE ${name} `);
  }
  expect(samples.get('golem_build_info{version="1.2.3"}')).toBe(1);
  expect(samples.get("golem_daemon_up")).toBe(1);
  expect(samples.get("golem_runs_in_flight")).toBe(0);
  const down = start(() => ({}), { daemonDown: true });
  expect((await scrape(down.url)).samples.get("golem_daemon_up")).toBe(0);
});

test("counters move with real requests, and the route label is the template", async () => {
  let state = "pending";
  const { url } = start((method) => (method === "workflow.start" ? { workflow_run_id: "run_secret_1" } : { run: row(state), steps: [], reviews: [] }));
  expect((await post(`${url}/v1/workflows/score_one/runs`, { input: {}, user: "user-secret-77" })).status).toBe(202);
  let page = await scrape(url);
  expect(page.samples.get('golem_runs_started_total{workflow="score_one"}')).toBe(1);
  expect(page.samples.get("golem_runs_in_flight")).toBe(1);

  state = "done";
  const got = await fetch(`${url}/v1/runs/run_secret_1?user=user-secret-77`, { headers: auth });
  expect(((await got.json()) as { status: string }).status).toBe("completed");
  await fetch(`${url}/v1/runs/run_secret_1?user=user-secret-77`, { headers: auth }); // a second read counts nothing more
  expect((await fetch(`${url}/v1/nothing/here/run_secret_1`, { headers: auth })).status).toBe(404);
  expect((await fetch(`${url}/v1/models`)).status).toBe(401);

  page = await scrape(url);
  const { samples, text } = page;
  expect(samples.get('golem_runs_finished_total{workflow="score_one",status="completed"}')).toBe(1);
  expect(samples.get("golem_runs_in_flight")).toBe(0);
  expect(samples.get('golem_http_requests_total{route="POST /v1/workflows/:name/runs",method="POST",status="202"}')).toBeUndefined();
  expect(samples.get('golem_http_requests_total{route="/v1/workflows/:name/runs",method="POST",status="202"}')).toBe(1);
  expect(samples.get('golem_http_requests_total{route="/v1/runs/:id",method="GET",status="200"}')).toBe(2);
  expect(samples.get('golem_http_requests_total{route="unmatched",method="GET",status="404"}')).toBe(1);
  expect(samples.get('golem_http_requests_total{route="/v1/models",method="GET",status="401"}')).toBe(1);
  expect(samples.get('golem_http_request_duration_seconds_count{route="/v1/runs/:id"}')).toBe(2);
  expect(samples.get('golem_http_request_duration_seconds_bucket{route="/v1/runs/:id",le="+Inf"}')).toBe(2);
  // No user id, run id or key anywhere on the page.
  expect(text).not.toContain("user-secret-77");
  expect(text).not.toContain("run_secret_1");
  expect(text).not.toContain(GOOD);
});

test("a refused request counts under the limit that refused it", async () => {
  const { url } = start(() => ({ agents: [] }), { requestsPerMinute: 2 });
  await fetch(`${url}/v1/models`, { headers: auth });
  await fetch(`${url}/v1/models`, { headers: auth });
  expect((await fetch(`${url}/v1/models`, { headers: auth })).status).toBe(429);
  const { samples } = await scrape(url);
  expect(samples.get('golem_limit_refusals_total{limit="requests_per_minute"}')).toBe(1);
  expect(samples.get('golem_http_requests_total{route="/v1/models",method="GET",status="429"}')).toBe(1);
});

test("a refusal of the daemon counts too, and an odd limit name is 'other'", async () => {
  const { url } = start((method) => {
    if (method === "workflow.start") throw new RpcError(-32602, "limit", { code: "rate_limited", limit: "runs_at_once", retry_after: 2 });
    return {};
  });
  expect((await post(`${url}/v1/workflows/w/runs`, { input: {}, user: "u" })).status).toBe(429);
  const odd = start((method) => {
    if (method === "workflow.start") throw new RpcError(-32602, "limit", { code: "rate_limited", limit: "user-42-secret", retry_after: 2 });
    return {};
  });
  expect((await post(`${odd.url}/v1/workflows/w/runs`, { input: {}, user: "u" })).status).toBe(429);
  expect((await scrape(url)).samples.get('golem_limit_refusals_total{limit="runs_at_once"}')).toBe(1);
  const page = await scrape(odd.url);
  expect(page.samples.get('golem_limit_refusals_total{limit="other"}')).toBe(1);
  expect(page.text).not.toContain("user-42-secret");
});

test("an open event stream is counted until it ends", async () => {
  const { url } = start((method) => (method === "workflow.events" ? { events: [], more: false, ended: false } : { run: row("running"), steps: [], reviews: [] }));
  const abort = new AbortController();
  const res = await fetch(`${url}/v1/runs/run_secret_1/events?user=u`, { headers: auth, signal: abort.signal });
  expect(res.status).toBe(200);
  expect((await scrape(url)).samples.get("golem_sse_streams_open")).toBe(1);
  abort.abort();
  for (let i = 0; i < 40 && (await scrape(url)).samples.get("golem_sse_streams_open") !== 0; i++) await new Promise((r) => setTimeout(r, 25));
  expect((await scrape(url)).samples.get("golem_sse_streams_open")).toBe(0);
});

test("a valid traceparent puts its trace id on the log line and comes back on the response", async () => {
  const { url, logs } = start(() => ({ agents: [] }));
  const res = await fetch(`${url}/v1/models`, { headers: { ...auth, traceparent: TP, "X-Request-Id": "r-1" } });
  expect(res.status).toBe(200);
  expect(res.headers.get("traceparent")).toBe(TP);
  const line = logs.find((l) => l.request_id === "r-1");
  expect(line).toMatchObject({ msg: "request", trace_id: TRACE, route: "/v1/models", status: 200 });
  // An error answer carries it too, and so does the 404 of an unknown path.
  const missing = await fetch(`${url}/nope`, { headers: { traceparent: TP, "X-Request-Id": "r-2" } });
  expect(missing.headers.get("traceparent")).toBe(TP);
  expect(logs.find((l) => l.request_id === "r-2")).toMatchObject({ trace_id: TRACE, status: 404 });
});

test("an invalid traceparent is ignored, not refused", async () => {
  const { url, logs } = start(() => ({ agents: [] }));
  for (const bad of ["nonsense", `00-${"0".repeat(32)}-b7ad6b7169203331-01`, `${TP}-extra`]) {
    const res = await fetch(`${url}/v1/models`, { headers: { ...auth, traceparent: bad, "X-Request-Id": "r-bad" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("traceparent")).toBeNull();
  }
  expect(logs.filter((l) => l.request_id === "r-bad").every((l) => l["trace_id"] === undefined)).toBe(true);
});
