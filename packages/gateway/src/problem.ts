// RFC 9457 problem responses of the serve API (docs/api/serve-v1.yaml). Web standards only, so it
// stays in the core: `code` is the stable word a client branches on, `request_id` matches the
// `X-Request-Id` header.

/** The `code` values the serve API lists. New ones are only added. */
export type ProblemCode =
  | "invalid_request"
  | "invalid_key"
  | "not_found"
  | "payload_too_large"
  | "rate_limited"
  | "draining"
  | "not_ready"
  | "internal_error";

const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** The caller's own `X-Request-Id` when it is safe to echo, else a new `req_` id. */
export function requestId(headers: Headers): string {
  const given = headers.get("x-request-id");
  if (given !== null && REQUEST_ID.test(given)) return given;
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return `req_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export interface ProblemOptions {
  status: number;
  code: ProblemCode;
  title: string;
  detail: string;
  requestId: string;
  /** Seconds, for a 429 or 503. */
  retryAfter?: number;
}

/** An `application/problem+json` response. It never holds a secret or message text: callers pass fixed words. */
export function problem(opts: ProblemOptions): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/problem+json",
    "Cache-Control": "no-store",
    "X-Request-Id": opts.requestId,
  };
  if (opts.retryAfter !== undefined) headers["Retry-After"] = String(opts.retryAfter);
  return new Response(
    JSON.stringify({
      type: `urn:golem:problem:${opts.code}`,
      title: opts.title,
      status: opts.status,
      detail: opts.detail,
      code: opts.code,
      request_id: opts.requestId,
    }),
    { status: opts.status, headers },
  );
}
