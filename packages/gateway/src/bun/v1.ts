// The `/v1` API of the serve listener (ADR-064, docs/api/serve-v1.yaml). Everything under `/v1` needs a
// bearer key of the app. The gateway never keeps a key: it asks the daemon (`serve.key.check`), keeps a
// positive answer for 30 seconds under the key's SHA-256, and speaks to the daemon for the app as an
// `app` connection (`connection.identify_app`), so the daemon's own list of methods applies (`APP_METHODS`).
// No CORS and no cookies: a browser never calls this.

import { connectRpc, RpcError, type Rpc } from "../daemon-rpc.ts";
import { problem, type ProblemCode } from "../problem.ts";
import { chatCompletions } from "./chat.ts";
import type { ServeContext, ServeRoute } from "./serve.ts";
import { unixDaemon } from "./unix-daemon.ts";

/** What a key of the app is, as the daemon says. */
export interface AppIdentity {
  id: string;
  kind: string;
}

/** The gateway's two questions to the daemon. */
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
}

/** What a handler of `/v1` gets. */
export interface V1Request {
  req: Request;
  ctx: ServeContext;
  app: AppIdentity;
  /** The parsed JSON body of a POST, else undefined. */
  body: unknown;
  daemon: AppDaemon;
}

export type V1Handler = (request: V1Request) => Response | Promise<Response>;

export interface V1Options {
  daemon: AppDaemon;
  /** Largest body, in bytes. Default 1 MB. */
  maxBodyBytes?: number;
  /** How long a good key stays good without asking the daemon again. Default 30 s. */
  cacheMs?: number;
  now?: () => number;
  /** Extra routes, by `METHOD path`. */
  routes?: Readonly<Record<string, V1Handler>>;
}

export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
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

/** The route of `/v1/*`: key, body limits, request id, then the handler of the path. */
export function v1Routes(opts: V1Options): ServeRoute {
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const cacheMs = opts.cacheMs ?? DEFAULT_KEY_CACHE_MS;
  const now = opts.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const handlers: Record<string, V1Handler> = { "GET /v1/models": listModels(created), "POST /v1/chat/completions": chatCompletions(), ...opts.routes };
  const known = new Set(Object.keys(handlers).map((k) => k.slice(k.indexOf(" ") + 1)));
  const good = new Map<string, { app: AppIdentity; until: number }>();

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
    const key = bearerKey(req.headers);
    if (key === null) return unauthorized(ctx);
    let app: AppIdentity | null;
    try {
      app = await identify(key);
    } catch {
      return fail(503, "not_ready", "Not ready", "the daemon does not answer", ctx);
    }
    if (app === null) return unauthorized(ctx);

    if (!known.has(path)) return fail(404, "not_found", "Not found", "there is nothing at this path", ctx);
    const handler = handlers[`${req.method === "HEAD" ? "GET" : req.method} ${path}`];
    if (handler === undefined) return fail(405, "invalid_request", "Method not allowed", "this path does not take that method", ctx);

    let body: unknown;
    if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
      const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (type !== "application/json" && !type.endsWith("+json")) {
        return fail(415, "unsupported_media_type", "Unsupported media type", "send the body as application/json", ctx);
      }
      const text = await readLimited(req, maxBody);
      if (text === null) return fail(413, "payload_too_large", "Payload too large", `the body is larger than ${maxBody} bytes`, ctx);
      try {
        body = JSON.parse(text);
      } catch {
        return fail(400, "invalid_request", "Invalid request", "the body is not JSON", ctx);
      }
    }
    try {
      const res = await handler({ req, ctx, app, body, daemon: opts.daemon });
      res.headers.set("X-Request-Id", ctx.requestId);
      if (ctx.traceparent !== null) res.headers.set("traceparent", ctx.traceparent);
      return res;
    } catch (error) {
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
  };
}
