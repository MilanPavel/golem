// The `/v1` API of the serve listener (ADR-064, docs/api/serve-v1.yaml). Everything under `/v1` needs a
// bearer key of the app. The gateway never keeps a key: it asks the daemon (`serve.key.check`), keeps a
// positive answer for 30 seconds under the key's SHA-256, and speaks to the daemon for the app as an
// `app` connection (`connection.identify_app`), so the daemon's own list of methods applies (`APP_METHODS`).
// No CORS and no cookies: a browser never calls this.

import { connectRpc, RpcError, type Rpc } from "../daemon-rpc.ts";
import { problem, type ProblemCode } from "../problem.ts";
import { chatCompletions } from "./chat.ts";
import { KeyLimits, releaseWhenDone, tooManyOf, daemonLimit, type KeyLimitsOptions } from "./limits.ts";
import { runRoutes, type RunsOptions } from "./runs.ts";
import type { ServeContext, ServeRoute } from "./serve.ts";
import { unixDaemon } from "./unix-daemon.ts";
import { usageRoute } from "./usage.ts";
import { deleteUserRoute, exportUserRoute } from "./users.ts";
import { webhookDeliveriesRoute } from "./webhooks.ts";

/** What a key of the app is, as the daemon says. */
export interface AppIdentity {
  id: string;
  kind: string;
}

/** What the daemon sends on a connection held open for one stream. */
export interface AppSessionHooks {
  /** A notification arrived, by method name. */
  notify(method: string, params: Record<string, unknown>): void;
  /** The connection ended. */
  down(): void;
}

/** One connection to the daemon, identified as the app, that stays open. Close it when done. */
export interface AppSession {
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

/** The gateway's questions to the daemon. */
export interface AppDaemon {
  /** `serve.key.check`: the identity of a good key, or null. Throws when the daemon cannot answer. */
  check(key: string): Promise<AppIdentity | null>;
  /** One call as the app of key `keyId`: its own connection, identified before anything else. */
  call(keyId: string, method: string, params: Record<string, unknown>): Promise<unknown>;
  /**
   * A call that takes as long as the daemon needs and sends notifications while it runs
   * (`serve.chat.run`). Aborting `signal` closes the connection, which cancels the work.
   */
  stream?(keyId: string, method: string, params: Record<string, unknown>, onNotify: (method: string, params: Record<string, unknown>) => void, signal: AbortSignal): Promise<unknown>;
  /** A connection that stays open and hears notifications, for a stream (step 21.9). */
  open?(keyId: string, hooks: AppSessionHooks): Promise<AppSession>;
}

/** What a handler of `/v1` gets. */
export interface V1Request {
  req: Request;
  ctx: ServeContext;
  app: AppIdentity;
  /** The parsed JSON body of a POST, else undefined. */
  body: unknown;
  daemon: AppDaemon;
  /** The `:name` parts of the route's path, decoded. */
  params: Record<string, string>;
}

export type V1Handler = (request: V1Request) => Response | Promise<Response>;

export interface V1Options {
  daemon: AppDaemon;
  /** Largest body, in bytes. Default 25 MB (`[serve.limits] max_body_mb`). */
  maxBodyBytes?: number;
  /** How long a good key stays good without asking the daemon again. Default 30 s. */
  cacheMs?: number;
  now?: () => number;
  /** The runs API's own options (step 21.9). */
  runs?: RunsOptions;
  /** What one key may ask: requests per minute and streams open (step 21.12). The defaults are the settings' own. */
  limits?: KeyLimitsOptions | KeyLimits;
  /** Extra routes, by `METHOD path`. A `:name` part of a path is a parameter. */
  routes?: Readonly<Record<string, V1Handler>>;
}

/** 25 MB, the default of `[serve.limits] max_body_mb`: room for a few pictures. */
export const DEFAULT_MAX_BODY_BYTES = 25 * 1024 * 1024;
export const DEFAULT_KEY_CACHE_MS = 30_000;
const CACHE_LIMIT = 1024;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function fail(status: number, code: ProblemCode, title: string, detail: string, ctx: ServeContext, headers?: Record<string, string>): Response {
  return problem({ status, code, title, detail, requestId: ctx.requestId, ...(headers === undefined ? {} : { headers }) });
}

function unauthorized(ctx: ServeContext): Response {
  return fail(401, "invalid_key", "Invalid key", "The key is missing, wrong or revoked.", ctx, { "WWW-Authenticate": "Bearer" });
}

/** `Bearer <key>`: the key, or null. */
export function bearerKey(headers: Headers): string | null {
  const value = headers.get("authorization");
  if (value === null) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}

/** The body of a request as text, or null when it is longer than `limit` bytes. Never reads more than `limit` + one chunk. */
async function readLimited(req: Request, limit: number): Promise<string | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) return null;
  if (req.body === null) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** `GET /v1/models`: the agents of the app in OpenAI's list shape. */
export function listModels(created: number): V1Handler {
  return async ({ app, daemon, ctx }) => {
    const result = (await daemon.call(app.id, "agents.list", {})) as { agents?: unknown };
    const agents = Array.isArray(result.agents) ? result.agents : [];
    const data: unknown[] = [];
    for (const agent of agents) {
      const a = agent as Record<string, unknown>;
      const errors = Array.isArray(a["errors"]) ? a["errors"] : [];
      // The app's own agents are the ones under its definition root (origin "user"). A broken or blocked one is not a model.
      if (a["origin"] !== "user" || errors.length > 0 || a["trusted"] === false || typeof a["name"] !== "string") continue;
      data.push({
        id: a["name"],
        object: "model",
        created,
        owned_by: "app",
        ...(typeof a["description"] === "string" && a["description"] !== "" ? { description: a["description"] } : {}),
      });
    }
    return Response.json({ object: "list", data }, { headers: { "X-Request-Id": ctx.requestId, "Cache-Control": "no-store" } });
  };
}

/** Whether a call opens a stream: the events of a run, or a chat completion that asks for `stream`. */
function streams(method: string, path: string, body: unknown): boolean {
  if (method === "GET" && /^\/v1\/runs\/[^/]+\/events$/.test(path)) return true;
  return method === "POST" && path === "/v1/chat/completions" && typeof body === "object" && body !== null && (body as Record<string, unknown>)["stream"] === true;
}

/** The route of `/v1/*`: key, request limit, body limits, request id, then the handler of the path. */
export function v1Routes(opts: V1Options): ServeRoute {
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const cacheMs = opts.cacheMs ?? DEFAULT_KEY_CACHE_MS;
  const now = opts.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const handlers: Record<string, V1Handler> = {
    "GET /v1/models": listModels(created),
    "POST /v1/chat/completions": chatCompletions(),
    "GET /v1/usage": usageRoute(),
    "GET /v1/webhooks/deliveries": webhookDeliveriesRoute(),
    "DELETE /v1/users/:user": deleteUserRoute(),
    "GET /v1/users/:user/export": exportUserRoute(now),
    ...runRoutes(opts.runs),
    ...opts.routes,
  };
  const table = Object.entries(handlers).map(([key, handler]) => {
    const at = key.indexOf(" ");
    return { method: key.slice(0, at), template: key.slice(at + 1), parts: key.slice(at + 1).split("/"), handler };
  });
  /** The route of a path: its handler for the method, whether the path is known at all, and its `:name` parts. */
  function find(method: string, path: string): { known: boolean; template?: string; handler?: V1Handler; params: Record<string, string> } {
    const segments = path.split("/");
    let known = false;
    let template: string | undefined;
    for (const route of table) {
      if (route.parts.length !== segments.length) continue;
      const params: Record<string, string> = {};
      const fits = route.parts.every((part, i) => {
        const segment = segments[i] ?? "";
        if (!part.startsWith(":")) return part === segment;
        if (segment === "") return false;
        try {
          params[part.slice(1)] = decodeURIComponent(segment);
        } catch {
          return false;
        }
        return true;
      });
      if (!fits) continue;
      known = true;
      template = route.template;
      if (route.method === method) return { known, template, handler: route.handler, params };
    }
    return { known, ...(template === undefined ? {} : { template }), params: {} };
  }
  const good = new Map<string, { app: AppIdentity; until: number }>();
  const limits = opts.limits instanceof KeyLimits ? opts.limits : new KeyLimits({ now, ...opts.limits });

  async function identify(key: string): Promise<AppIdentity | null> {
    const digest = await sha256Hex(key);
    const kept = good.get(digest);
    if (kept !== undefined && kept.until > now()) return kept.app;
    good.delete(digest);
    const app = await opts.daemon.check(key);
    if (app === null) return null;
    if (good.size >= CACHE_LIMIT) good.clear();
    good.set(digest, { app, until: now() + cacheMs });
    return app;
  }

  return async (req, ctx) => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path !== "/v1" && !path.startsWith("/v1/")) return null;
    // The label of the request in the metrics: the template of the path, never the path.
    const found = find(req.method === "HEAD" ? "GET" : req.method, path);
    ctx.route = found.template ?? "unmatched";
    const key = bearerKey(req.headers);
    if (key === null) return unauthorized(ctx);
    let app: AppIdentity | null;
    try {
      app = await identify(key);
    } catch {
      return fail(503, "not_ready", "Not ready", "the daemon does not answer", ctx);
    }
    if (app === null) return unauthorized(ctx);
    const slowDown = limits.request(app.id);
    if (slowDown !== null) {
      ctx.metrics.refusal(slowDown.limit);
      return problem({ ...tooManyOf(slowDown), requestId: ctx.requestId });
    }

    if (!found.known) return fail(404, "not_found", "Not found", "there is nothing at this path", ctx);
    const handler = found.handler;
    if (handler === undefined) return fail(405, "invalid_request", "Method not allowed", "this path does not take that method", ctx);

    let body: unknown;
    // A POST with no body at all (a cancel) needs no content type; the handler that wants a body says so.
    const bodyless = req.body === null || req.headers.get("content-length") === "0";
    if ((req.method === "POST" || req.method === "PUT" || req.method === "PATCH") && !bodyless) {
      const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (type !== "application/json" && !type.endsWith("+json")) {
        return fail(415, "unsupported_media_type", "Unsupported media type", "send the body as application/json", ctx);
      }
      const text = await readLimited(req, maxBody);
      if (text === null) return fail(413, "payload_too_large", "Payload too large", `the body is larger than ${maxBody} bytes (${Math.round((maxBody / (1024 * 1024)) * 10) / 10} MB); the limit is max_body_mb in [serve.limits]`, ctx);
      try {
        body = JSON.parse(text);
      } catch {
        return fail(400, "invalid_request", "Invalid request", "the body is not JSON", ctx);
      }
    }
    // An event stream and a streamed chat hold a place among the key's open streams until their body ends.
    let place: { release: () => void } | null = null;
    if (streams(req.method, path, body)) {
      const taken = limits.stream(app.id);
      if ("limit" in taken) {
        ctx.metrics.refusal(taken.limit);
        return problem({ ...tooManyOf(taken), requestId: ctx.requestId });
      }
      const gauge = ctx.metrics.streamOpened();
      place = {
        release: () => {
          taken.release();
          gauge();
        },
      };
    }
    try {
      let res = await handler({ req, ctx, app, body, daemon: opts.daemon, params: found.params });
      if (place !== null) {
        const stream = res.headers.get("content-type")?.startsWith("text/event-stream") === true;
        if (stream) res = releaseWhenDone(res, place.release);
        else place.release();
      }
      res.headers.set("X-Request-Id", ctx.requestId);
      if (ctx.traceparent !== null) res.headers.set("traceparent", ctx.traceparent);
      return res;
    } catch (error) {
      place?.release();
      const limited = daemonLimit(error);
      if (limited !== null) {
        ctx.metrics.refusal(limited.extra.limit);
        return problem({ ...limited, requestId: ctx.requestId });
      }
      if (error instanceof RpcError) {
        return fail(502, "internal_error", "Daemon error", "the daemon refused or failed the call", ctx);
      }
      return fail(503, "not_ready", "Not ready", "the daemon does not answer", ctx);
    }
  };
}

const CALL_TIMEOUT_MS = 10_000;

async function withRpc<T>(socketPath: string, use: (rpc: Rpc) => Promise<T>, notify: (method: string, params: Record<string, unknown>) => void = () => undefined): Promise<T> {
  const opening = connectRpc(unixDaemon(socketPath), { notify, down: () => undefined });
  const timer = setTimeout(() => opening.cancel(), CALL_TIMEOUT_MS);
  try {
    const rpc = await opening.ready;
    clearTimeout(timer); // the limit is for connecting; a call has its own
    try {
      return await use(rpc);
    } finally {
      rpc.close();
    }
  } finally {
    clearTimeout(timer);
  }
}

/** One call as the owner, on the daemon's Unix socket. `golem serve keys` uses it. */
export function callDaemon(socketPath: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  return withRpc(socketPath, (rpc) => rpc.call(method, params));
}

/** The daemon on its Unix socket. Each call is its own short connection. */
export function unixAppDaemon(socketPath: string): AppDaemon {
  return {
    check: (key) =>
      withRpc(socketPath, async (rpc) => {
        const answer = (await rpc.call("serve.key.check", { key })) as { valid?: unknown; id?: unknown; kind?: unknown };
        return answer.valid === true && typeof answer.id === "string" ? { id: answer.id, kind: typeof answer.kind === "string" ? answer.kind : "app" } : null;
      }),
    call: (keyId, method, params) =>
      withRpc(socketPath, async (rpc) => {
        await rpc.call("connection.identify_app", { key_id: keyId });
        return rpc.call(method, params);
      }),
    stream: (keyId, method, params, onNotify, signal) =>
      withRpc(
        socketPath,
        async (rpc) => {
          if (signal.aborted) throw new Error("aborted");
          const stop = (): void => rpc.close();
          signal.addEventListener("abort", stop, { once: true });
          try {
            await rpc.call("connection.identify_app", { key_id: keyId });
            return await rpc.call(method, params, { timeoutMs: null });
          } finally {
            signal.removeEventListener("abort", stop);
          }
        },
        onNotify,
      ),
    async open(keyId, hooks) {
      const opening = connectRpc(unixDaemon(socketPath), hooks);
      const timer = setTimeout(() => opening.cancel(), CALL_TIMEOUT_MS);
      let rpc: Rpc;
      try {
        rpc = await opening.ready;
      } finally {
        clearTimeout(timer);
      }
      try {
        await rpc.call("connection.identify_app", { key_id: keyId });
      } catch (error) {
        rpc.close();
        throw error;
      }
      return rpc;
    },
  };
}
