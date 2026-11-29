// The serve listener (ADR-064): the HTTP face of `golem serve`. It is not the personal web gateway of
// ADR-028: no cookies, no CORS, no pages, no login token. It serves `/healthz`, `/readyz` and, when `[serve] metrics = true`, `/metrics`.
// `routes` is the seam where the `/v1` API (bearer keys, runs, chat) plugs in.

import { connectRpc } from "../daemon-rpc.ts";
import { problem, requestId, traceparent } from "../problem.ts";
import { Metrics } from "./metrics.ts";
import { unixDaemon } from "./unix-daemon.ts";

export { Metrics } from "./metrics.ts";

export { bearerKey, callDaemon, unixAppDaemon, v1Routes } from "./v1.ts";
export type { AppDaemon, AppIdentity, V1Options } from "./v1.ts";
export { KeyLimits, parseKeyLimits } from "./limits.ts";

/** What a request is told about itself. */
export interface ServeContext {
  requestId: string;
  /** The caller's valid W3C `traceparent`, or null. The daemon has no field for it yet, so a route logs or echoes it. */
  traceparent: string | null;
  /** The route template the request matched (`/v1/runs/:id`), or a fixed word. A route sets it; it is a metrics label. */
  route: string;
  /** The counters of this listener. */
  metrics: Metrics;
  /** Log a line of this request: it carries the request id and the trace id of a valid `traceparent`. */
  log(event: ServeLogEvent): void;
}

/** A route of the API. Return null for a path it does not own. It may return a streaming body. */
export type ServeRoute = (req: Request, ctx: ServeContext) => Response | Promise<Response> | null | Promise<Response | null>;

/** `ok`, or why the daemon is not ready for work. */
export type Readiness = { ok: true } | { ok: false; detail: string };

/** One line to log. Never a key, a header value or message text. */
export interface ServeLogEvent {
  level: "info" | "warn" | "error";
  msg: string;
  request_id?: string;
  [field: string]: string | number | undefined;
}

export interface ServeListenerOptions {
  host: string;
  port: number;
  /** Does the daemon answer, with a model to run? Asked on every `/readyz`. */
  ready: () => Promise<Readiness>;
  /** The API's routes, tried in order before the 404. Default none. */
  routes?: readonly ServeRoute[];
  log?: (event: ServeLogEvent) => void;
  /**
   * `GET /metrics` (Prometheus text), off unless this is set. `authorize` says whether the request holds a good
   * app key: true, false, or "down" when the daemon cannot say. `version` is the label of `golem_build_info`.
   */
  metrics?: { authorize: (req: Request) => Promise<boolean | "down">; version: string };
  /** Count into this instead of a new one (a test reads it). */
  counters?: Metrics;
}

export interface ServeListener {
  port: number;
  /** True once `stop` was called: `/readyz` answers 503 `draining`. */
  draining(): boolean;
  /** Requests and streams still open. */
  inflight(): number;
  /**
   * Stop taking new requests (`/readyz` says `draining`, a route says 503), wait up to `drainMs` for the
   * open ones to finish, then close. Resolves true when everything finished in time.
   */
  stop(drainMs: number): Promise<boolean>;
}

const RETRY_SECONDS = 5;
const POLL_MS = 25;

function text(status: number, body: string, id: string): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Request-Id": id },
  });
}

/** The trace id of a W3C `traceparent` that `traceparent()` accepted: its second part. */
export function traceIdOf(header: string | null): string | null {
  return header === null ? null : (header.split("-")[1] ?? null);
}

/** The response with the caller's `traceparent` on it. */
function withTraceparent(res: Response, given: string): Response {
  try {
    res.headers.set("traceparent", given);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    headers.set("traceparent", given);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

/** Count a response as open until its body is read to the end or cancelled. */
function counted(res: Response, done: () => void): Response {
  if (res.body === null) {
    done();
    return res;
  }
  const reader = res.body.getReader();
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    done();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          finish();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Listen on `host:port`. Port 0 picks a free port, reported in `port`. */
export function startServeListener(opts: ServeListenerOptions): ServeListener {
  const routes = opts.routes ?? [];
  const log = opts.log ?? (() => undefined);
  const metrics = opts.counters ?? new Metrics();
  let open = 0;
  let draining = false;

  function drainingProblem(id: string): Response {
    return problem({ status: 503, code: "draining", title: "Draining", detail: "golem is stopping", requestId: id, retryAfter: RETRY_SECONDS });
  }

  /** `GET /metrics`: the app's key is needed, and the page is off (404) unless `[serve] metrics = true`. */
  async function metricsPage(req: Request, id: string): Promise<Response> {
    const settings = opts.metrics;
    if (settings === undefined) return problem({ status: 404, code: "not_found", title: "Not found", detail: "there is nothing at this path", requestId: id });
    if (req.method !== "GET" && req.method !== "HEAD") {
      return problem({ status: 405, code: "invalid_request", title: "Method not allowed", detail: "use GET", requestId: id });
    }
    const allowed = await settings.authorize(req);
    if (allowed === "down") return problem({ status: 503, code: "not_ready", title: "Not ready", detail: "the daemon does not answer", requestId: id, retryAfter: RETRY_SECONDS });
    if (!allowed) {
      return problem({ status: 401, code: "invalid_key", title: "Invalid key", detail: "The key is missing, wrong or revoked.", requestId: id, headers: { "WWW-Authenticate": "Bearer" } });
    }
    const ready = await opts.ready();
    return new Response(metrics.render(ready.ok, settings.version), {
      status: 200,
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store", "X-Request-Id": id },
    });
  }

  async function answer(req: Request, ctx: ServeContext): Promise<Response> {
    const id = ctx.requestId;
    const path = new URL(req.url).pathname;
    if (path === "/metrics") {
      ctx.route = "/metrics";
      return metricsPage(req, id);
    }
    if (path === "/healthz" || path === "/readyz") {
      ctx.route = path;
      if (req.method !== "GET" && req.method !== "HEAD") {
        return problem({ status: 405, code: "invalid_request", title: "Method not allowed", detail: "use GET", requestId: id });
      }
      if (path === "/healthz") return text(200, "ok", id);
      if (draining) return drainingProblem(id);
      const readiness = await opts.ready();
      if (!readiness.ok) {
        return problem({ status: 503, code: "not_ready", title: "Not ready", detail: readiness.detail, requestId: id, retryAfter: RETRY_SECONDS });
      }
      return text(200, "ok", id);
    }
    if (draining) return drainingProblem(id);
    for (const route of routes) {
      const res = await route(req, ctx);
      if (res !== null) return res;
    }
    return problem({ status: 404, code: "not_found", title: "Not found", detail: "there is nothing at this path", requestId: id });
  }

  const server = Bun.serve({
    hostname: opts.host,
    port: opts.port,
    // A chat turn that is not streamed sends nothing until the model is done, which can take minutes.
    idleTimeout: 0,
    async fetch(req) {
      const id = requestId(req.headers);
      const given = traceparent(req.headers);
      const trace = traceIdOf(given);
      const started = performance.now();
      open += 1;
      const ctx: ServeContext = {
        requestId: id,
        traceparent: given,
        route: "unmatched",
        metrics,
        log: (event) => log({ ...event, request_id: id, ...(trace === null ? {} : { trace_id: trace }) }),
      };
      let res: Response;
      try {
        res = await answer(req, ctx);
      } catch {
        res = problem({ status: 500, code: "internal_error", title: "Internal error", detail: "something failed inside golem", requestId: id });
      }
      const seconds = (performance.now() - started) / 1000;
      metrics.request(ctx.route, req.method, res.status, seconds);
      const quiet = ctx.route === "/healthz" || ctx.route === "/readyz" || ctx.route === "/metrics";
      if (!quiet || res.status !== 200) {
        ctx.log({
          level: res.status >= 500 ? "warn" : "info",
          msg: "request",
          method: req.method,
          path: new URL(req.url).pathname,
          route: ctx.route,
          status: res.status,
          ms: Math.round(seconds * 1000),
        });
      }
      if (given !== null) res = withTraceparent(res, given);
      return counted(res, () => {
        open -= 1;
      });
    },
  });

  return {
    port: server.port ?? 0,
    draining: () => draining,
    inflight: () => open,
    async stop(drainMs) {
      draining = true;
      const deadline = Date.now() + drainMs;
      while (open > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const finished = open === 0;
      await Promise.race([server.stop(true), new Promise((resolve) => setTimeout(resolve, 200))]);
      return finished;
    },
  };
}

const READY_TIMEOUT_MS = 2_000;
const READY_CACHE_MS = 1_000;

interface DaemonStatusLike {
  state?: unknown;
  model_provider?: unknown;
}

/**
 * `/readyz` against a daemon: it answers `daemon.status` on its socket, is not draining, and has a model
 * endpoint (the default model resolves to a provider). The answer is kept for a second.
 */
export function daemonReadiness(socketPath: string): () => Promise<Readiness> {
  let kept: { at: number; value: Readiness } | null = null;
  return async () => {
    if (kept !== null && Date.now() - kept.at < READY_CACHE_MS) return kept.value;
    const value = await probe(socketPath);
    kept = { at: Date.now(), value };
    return value;
  };
}

async function probe(socketPath: string): Promise<Readiness> {
  const opening = connectRpc(unixDaemon(socketPath), { notify: () => undefined, down: () => undefined });
  const timer = setTimeout(() => opening.cancel(), READY_TIMEOUT_MS);
  try {
    const rpc = await opening.ready;
    try {
      const status = (await rpc.call("daemon.status", {})) as DaemonStatusLike;
      if (status.state !== "running") return { ok: false, detail: "the daemon is stopping" };
      if (typeof status.model_provider !== "string") return { ok: false, detail: "no model endpoint is configured" };
      return { ok: true };
    } finally {
      rpc.close();
    }
  } catch {
    return { ok: false, detail: "the daemon does not answer" };
  } finally {
    clearTimeout(timer);
  }
}
