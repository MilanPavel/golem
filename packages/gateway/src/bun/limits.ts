// What one key may ask of the gateway (ADR-064, step 21.12): requests per minute and streams open at once.
// Both are kept in memory, per key id, in this process: one replica. The daemon keeps the limits that must hold
// across gateways (runs at once, money). `/healthz` and `/readyz` never come here.

import { RpcError } from "../daemon-rpc.ts";
import { problem, type ProblemCode } from "../problem.ts";
import type { Metrics } from "./metrics.ts";

export const DEFAULT_REQUESTS_PER_MINUTE = 600;
export const DEFAULT_STREAMS_AT_ONCE = 64;

export interface KeyLimitsOptions {
  /** Requests a key may make in a minute, as a token bucket that holds this many and refills evenly. Default 600. */
  requestsPerMinute?: number;
  /** Event and chat streams a key may hold open. Default 64. */
  streamsAtOnce?: number;
  now?: () => number;
}

/** A refusal: the limit's name, as the problem says it, and the seconds to wait (a whole number, at least 1). */
export interface LimitRefusal {
  limit: "requests_per_minute" | "streams_at_once";
  retryAfter: number;
}

/** How long a refused stream asks the caller to wait: a stream usually ends in seconds or minutes. */
const STREAM_RETRY_SECONDS = 5;

interface Bucket {
  tokens: number;
  at: number;
}

export class KeyLimits {
  private readonly capacity: number;
  private readonly perMs: number;
  private readonly streams: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();
  private readonly open = new Map<string, number>();

  constructor(opts: KeyLimitsOptions = {}) {
    this.capacity = opts.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE;
    this.perMs = this.capacity / 60_000;
    this.streams = opts.streamsAtOnce ?? DEFAULT_STREAMS_AT_ONCE;
    this.now = opts.now ?? Date.now;
  }

  /** Spend one request of `keyId`: null when it may go on, else the refusal. */
  request(keyId: string): LimitRefusal | null {
    const now = this.now();
    const bucket = this.buckets.get(keyId) ?? { tokens: this.capacity, at: now };
    bucket.tokens = Math.min(this.capacity, bucket.tokens + Math.max(0, now - bucket.at) * this.perMs);
    bucket.at = now;
    this.buckets.set(keyId, bucket);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return null;
    }
    return { limit: "requests_per_minute", retryAfter: Math.max(1, Math.ceil((1 - bucket.tokens) / this.perMs / 1000)) };
  }

  /** Take a stream of `keyId`: a function that gives it back (safe to call twice), or the refusal. */
  stream(keyId: string): { release: () => void } | LimitRefusal {
    const count = this.open.get(keyId) ?? 0;
    if (count >= this.streams) return { limit: "streams_at_once", retryAfter: STREAM_RETRY_SECONDS };
    this.open.set(keyId, count + 1);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        const left = (this.open.get(keyId) ?? 1) - 1;
        if (left > 0) this.open.set(keyId, left);
        else this.open.delete(keyId);
      },
    };
  }

  /** Streams of `keyId` open now. */
  openStreams(keyId: string): number {
    return this.open.get(keyId) ?? 0;
  }
}

/** The `[serve.limits]` table of a config.toml: what the gateway keeps (the two counts and the body size in MB), each null when not set there. */
export function parseKeyLimits(toml: string): { requestsPerMinute: number | null; streamsAtOnce: number | null; maxBodyMb: number | null } {
  const found = { requestsPerMinute: null as number | null, streamsAtOnce: null as number | null, maxBodyMb: null as number | null };
  let inLimits = false;
  for (const raw of toml.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("[")) {
      inLimits = line === "[serve.limits]";
      continue;
    }
    if (!inLimits) continue;
    const body = /^max_body_mb\s*=\s*(\d+(?:\.\d+)?)$/.exec(line);
    if (body !== null) {
      const mb = Number(body[1]);
      if (mb > 0 && mb <= 1024) found.maxBodyMb = mb;
      continue;
    }
    const match = /^(requests_per_minute|streams_at_once)\s*=\s*(\d+)$/.exec(line);
    if (match === null) continue;
    const n = Number(match[2]);
    if (n < 1) continue;
    if (match[1] === "requests_per_minute") found.requestsPerMinute = n;
    else found.streamsAtOnce = n;
  }
  return found;
}

/** Wrap a streaming response so its stream is given back when the body ends, fails or is cancelled. */
export function releaseWhenDone(res: Response, release: () => void): Response {
  const source = res.body;
  if (source === null) {
    release();
    return res;
  }
  const reader = source.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await reader.read();
        if (part.done) {
          release();
          controller.close();
        } else {
          controller.enqueue(part.value);
        }
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    async cancel(reason) {
      release();
      await reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** A `429` as a problem: what `problem()` takes besides the request id. */
export interface TooMany {
  status: 429;
  code: ProblemCode;
  title: string;
  detail: string;
  retryAfter: number;
  extra: { limit: string };
}

/** The problem of a refused request or stream of a key. */
export function tooManyOf(refusal: LimitRefusal): TooMany {
  const stream = refusal.limit === "streams_at_once";
  return {
    status: 429,
    code: "rate_limited",
    title: "Too many requests",
    detail: stream ? "This key holds too many streams open. Close one or try again later." : `This key sent too many requests. Try again in ${refusal.retryAfter} seconds.`,
    retryAfter: refusal.retryAfter,
    extra: { limit: refusal.limit },
  };
}

/** The daemon's refusal of a start (`data.code` `rate_limited` or `budget_exceeded`, `INVALID_PARAMS`) as a `429`, else null. */
export function daemonLimit(error: unknown): TooMany | null {
  if (!(error instanceof RpcError) || error.code !== -32602) return null;
  const data = typeof error.data === "object" && error.data !== null ? (error.data as Record<string, unknown>) : {};
  const code = data["code"];
  if (code !== "rate_limited" && code !== "budget_exceeded") return null;
  const limit = typeof data["limit"] === "string" ? data["limit"] : code;
  const asked = typeof data["retry_after"] === "number" && Number.isFinite(data["retry_after"]) ? Math.ceil(data["retry_after"]) : 3;
  const retryAfter = Math.max(1, asked);
  return {
    status: 429,
    code,
    title: code === "budget_exceeded" ? "Budget reached" : "Too many requests",
    detail:
      code === "budget_exceeded"
        ? `The daily budget (${limit}) is reached. It starts again at midnight UTC.`
        : `The limit ${limit} is reached. Try again in ${retryAfter} seconds.`,
    retryAfter,
    extra: { limit },
  };
}

/** `daemonLimit` as a response, or null when the error is not a refusal of a limit. */
export function limitResponse(error: unknown, requestId: string, metrics?: Metrics): Response | null {
  const found = daemonLimit(error);
  if (found === null) return null;
  metrics?.refusal(found.extra.limit);
  return problem({ ...found, requestId });
}
