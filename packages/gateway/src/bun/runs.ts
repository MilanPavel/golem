// The runs of the `/v1` API (steps 21.9 and 21.10): start a workflow, read a run, follow its events, cancel it, list
// runs, answer its open reviews. Each call is one or two daemon methods as the app (`workflow.start|status|events|runs|cancel`),
// always with the principal. The daemon keeps one user's runs from another's, and answers an id that is not
// the principal's as an unknown one: here that is `404 not_found`, never `403`.
//
// Idempotency lives in the daemon, not here (`workflow.start` with `idempotency_key`): the key, the digest of
// the request and the run are written in one transaction with the run, so two retries that race make one run.
// A gateway would need its own store to do that, and two gateways would race anyway.

import { RpcError } from "../daemon-rpc.ts";
import { pictureParts, refusalOf } from "./chat.ts";
import { problem, type ProblemCode } from "../problem.ts";
import { limitResponse } from "./limits.ts";
import { API_STATES, isEnding, isTerminal, sseFrame, stateFrame, termsOf, toApiEvent, toRun, type ApiState, type LoggedEvent } from "./runs-map.ts";
import type { ServeContext } from "./serve.ts";
import type { AppDaemon, AppSession, V1Handler, V1Request } from "./v1.ts";

/** `INVALID_PARAMS` of the daemon: an unknown id, a principal that does not own it, or a bad value. */
const INVALID_PARAMS = -32602;
const USER_MAX = 128;
const KEEPALIVE_MS = 15_000;
const PAGE = 500;
const CANCEL_WAIT_MS = 3_000;
const CANCEL_POLL_MS = 50;

export interface RunsOptions {
  /** A comment line goes out on an idle stream this often. Default 15 s. */
  keepaliveMs?: number;
}

function fail(
  status: number,
  code: ProblemCode,
  title: string,
  detail: string,
  ctx: ServeContext,
  headers?: Record<string, string>,
  extra?: Record<string, unknown>,
): Response {
  return problem({ status, code, title, detail, requestId: ctx.requestId, ...(headers === undefined ? {} : { headers }), ...(extra === undefined ? {} : { extra }) });
}

/** Tell the metrics a run was seen in a final state (they only count a run this gateway started). Returns the run. */
function seen(ctx: ServeContext, run: Record<string, unknown>): Record<string, unknown> {
  const state = run["status"] as ApiState;
  if (isTerminal(state)) ctx.metrics.runEnded(String(run["id"]), state);
  return run;
}

const notFound = (ctx: ServeContext): Response => fail(404, "not_found", "Not found", "There is no run with this id.", ctx);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The user of a call, from a string: 1 to 128 characters, none a control character (what the daemon accepts). */
function validUser(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= USER_MAX && !/[\u0000-\u001f\u007f]/.test(v);
}

/** The `user` query parameter, or the problem to answer. */
function userOf(req: Request, ctx: ServeContext): { user: string } | { error: Response } {
  const given = new URL(req.url).searchParams.get("user");
  if (given === null || given === "") return { error: fail(400, "user_required", "User required", "Send the `user` query parameter: the app's id for the person.", ctx) };
  if (!validUser(given)) return { error: fail(400, "invalid_request", "Invalid request", `\`user\` is 1 to ${USER_MAX} characters, none a control character.`, ctx) };
  return { user: given };
}

/** A daemon refusal of a run lookup (`INVALID_PARAMS`) as the 404 it is; anything else goes on. */
function asNotFound(error: unknown, ctx: ServeContext): Response | null {
  return error instanceof RpcError && error.code === INVALID_PARAMS ? notFound(ctx) : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON with object keys sorted, so two bodies with the same content have the same digest. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function readStatus(
  daemon: AppDaemon,
  keyId: string,
  id: string,
  user: string,
): Promise<{ run: Record<string, unknown>; reviews?: unknown[]; steps?: unknown[] }> {
  const got = (await daemon.call(keyId, "workflow.status", { workflow_run_id: id, principal: user })) as { run?: unknown; reviews?: unknown[]; steps?: unknown[] };
  if (!isRecord(got.run)) throw new Error("the daemon sent no run");
  return { run: got.run, ...(Array.isArray(got.reviews) ? { reviews: got.reviews } : {}), ...(Array.isArray(got.steps) ? { steps: got.steps } : {}) };
}

function jsonRun(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return Response.json(body, { status: init.status ?? 200, headers: { "Cache-Control": "no-store", ...init.headers } });
}

/** `POST /v1/workflows/:name/runs`. */
function startRun(): V1Handler {
  return async ({ req, ctx, app, body, daemon, params }) => {
    const name = params["name"] ?? "";
    if (!isRecord(body)) return fail(400, "invalid_request", "Invalid request", "The body is a JSON object with `input` and `user`.", ctx);
    for (const key of Object.keys(body)) {
      if (key !== "input" && key !== "user" && key !== "metadata" && key !== "pictures") return fail(400, "invalid_request", "Invalid request", `\`${key}\` is not a field of the request.`, ctx);
    }
    const user = body["user"];
    if (user === undefined || user === null || user === "") return fail(400, "user_required", "User required", "Send `user`: the app's id for the person this run is for.", ctx);
    if (!validUser(user)) return fail(400, "invalid_request", "Invalid request", `\`user\` is 1 to ${USER_MAX} characters, none a control character.`, ctx);
    const input = body["input"];
    if (!isRecord(input)) return fail(400, "invalid_request", "Invalid request", "`input` is an object: the inputs of the workflow, by name.", ctx);
    const metadata = body["metadata"] ?? {};
    if (
      !isRecord(metadata) ||
      Object.keys(metadata).length > 16 ||
      !Object.values(metadata).every((v) => typeof v === "string" && v.length <= 512)
    ) {
      return fail(400, "invalid_request", "Invalid request", "`metadata` is up to 16 string pairs, each value up to 512 characters.", ctx);
    }
    // Pictures the run starts with: `image_url` parts as in a chat message, data: URLs only. The daemon checks the bytes and the limits.
    let pictures: string[] = [];
    if (body["pictures"] !== undefined && body["pictures"] !== null) {
      const found = pictureParts(body["pictures"], "pictures");
      if (!Array.isArray(found)) return problem({ ...found, requestId: ctx.requestId });
      pictures = found;
    }
    const key = req.headers.get("idempotency-key");
    if (key !== null && (key.length < 1 || key.length > 255)) {
      return fail(400, "invalid_request", "Invalid request", "`Idempotency-Key` is 1 to 255 characters.", ctx);
    }
    const start: Record<string, unknown> = { name, inputs: input, principal: user, metadata, trigger: "manual" };
    if (pictures.length > 0) start["images"] = pictures;
    if (ctx.traceparent !== null) start["traceparent"] = ctx.traceparent;
    if (key !== null) {
      start["idempotency_key"] = key;
      start["request_digest"] = await sha256Hex(canonicalJson(pictures.length > 0 ? { name, input, user, metadata, pictures } : { name, input, user, metadata }));
    }
    let started: { workflow_run_id?: unknown; replayed?: unknown };
    try {
      started = (await daemon.call(app.id, "workflow.start", start)) as typeof started;
    } catch (error) {
      const limited = limitResponse(error, ctx.requestId, ctx.metrics);
      if (limited !== null) return limited;
      if (error instanceof RpcError && error.code === INVALID_PARAMS && isRecord(error.data) && error.data["reason"] === "image") {
        return problem({ ...refusalOf(error), requestId: ctx.requestId });
      }
      if (error instanceof RpcError && error.code === INVALID_PARAMS && isRecord(error.data)) {
        const code = error.data["code"];
        if (code === "workflow_not_found") return fail(404, "workflow_not_found", "Workflow not found", `There is no workflow called ${name}.`, ctx);
        if (code === "input_invalid") {
          const field = typeof error.data["field"] === "string" ? error.data["field"] : "input";
          return fail(422, "input_invalid", "Input is not valid", `The input \`${field}\` does not fit what the workflow declares: ${error.message}`, ctx, undefined, { field });
        }
        if (code === "idempotency_conflict") {
          return fail(409, "idempotency_conflict", "Idempotency key reused", "This Idempotency-Key was used with a different body.", ctx);
        }
        if (code === "idempotency_in_progress") {
          return fail(409, "idempotency_in_progress", "Idempotency key in use", "The first request with this key is still being made. Try again.", ctx, { "Retry-After": "1" });
        }
      }
      if (error instanceof RpcError && error.code === INVALID_PARAMS) {
        return fail(422, "input_invalid", "Request cannot be done", "golem refused to start this workflow.", ctx);
      }
      throw error;
    }
    const id = String(started.workflow_run_id);
    const run = toRun(await readStatus(daemon, app.id, id, user), user);
    if (started.replayed !== true) ctx.metrics.runStarted(name, id);
    seen(ctx, run);
    return jsonRun(run, { status: started.replayed === true ? 200 : 202, headers: { Location: `/v1/runs/${encodeURIComponent(id)}` } });
  };
}

/** `GET /v1/runs/:id`. */
function getRun(): V1Handler {
  return async ({ req, ctx, app, daemon, params }) => {
    const who = userOf(req, ctx);
    if ("error" in who) return who.error;
    try {
      return jsonRun(seen(ctx, toRun(await readStatus(daemon, app.id, params["id"] ?? "", who.user), who.user)));
    } catch (error) {
      const missing = asNotFound(error, ctx);
      if (missing !== null) return missing;
      throw error;
    }
  };
}

/**
 * `POST /v1/runs/:id/cancel`: idempotent, and answers the run once it has ended (or after a short wait), with
 * `canceled_by_this_call`: true when this call stopped a run that was going, false when the run had already ended
 * (or was stopped by someone else first). Always `200`, never a `409`: a caller that retries gets the same answer shape.
 */
function cancelRun(): V1Handler {
  return async ({ req, ctx, app, daemon, params }) => {
    const who = userOf(req, ctx);
    if ("error" in who) return who.error;
    const id = params["id"] ?? "";
    try {
      const stopped = (await daemon.call(app.id, "workflow.cancel", { workflow_run_id: id, principal: who.user })) as { cancelled?: unknown };
      const deadline = Date.now() + CANCEL_WAIT_MS;
      let status = await readStatus(daemon, app.id, id, who.user);
      while (!isTerminal(toRun(status, who.user)["status"] as ApiState) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, CANCEL_POLL_MS));
        status = await readStatus(daemon, app.id, id, who.user);
      }
      return jsonRun({ ...seen(ctx, toRun(status, who.user)), canceled_by_this_call: stopped.cancelled === true });
    } catch (error) {
      const missing = asNotFound(error, ctx);
      if (missing !== null) return missing;
      throw error;
    }
  };
}

const VERDICTS = ["approve", "edit", "reject"];
const RESUME_REFUSALS: Record<string, { status: number; title: string }> = {
  run_not_waiting: { status: 409, title: "The run is not waiting" },
  answers_incomplete: { status: 422, title: "Every open question needs an answer" },
  answer_invalid: { status: 422, title: "An answer is not valid" },
};

/**
 * `POST /v1/runs/:id/resume`: answer every open interrupt of a run in one call. The daemon checks all the answers and
 * saves them in one transaction (`workflow.review.answer_all`), so a refusal leaves every review open. There is no
 * `Idempotency-Key` here: the same call again finds the run no longer waiting and is `409 run_not_waiting`.
 */
function resumeRun(): V1Handler {
  return async ({ req, ctx, app, body, daemon, params }) => {
    const who = userOf(req, ctx);
    if ("error" in who) return who.error;
    const id = params["id"] ?? "";
    const shape = 'The body is {"answers": [{"id", "verdict", "text"?}]} with at least one answer.';
    if (!isRecord(body) || Object.keys(body).some((k) => k !== "answers") || !Array.isArray(body["answers"]) || body["answers"].length === 0) {
      return fail(400, "invalid_request", "Invalid request", shape, ctx);
    }
    const answers: { key: string; verdict: string; text?: string }[] = [];
    for (const a of body["answers"] as unknown[]) {
      if (!isRecord(a) || Object.keys(a).some((k) => k !== "id" && k !== "verdict" && k !== "text")) return fail(400, "invalid_request", "Invalid request", shape, ctx);
      const text = a["text"];
      if (typeof a["id"] !== "string" || a["id"] === "" || typeof a["verdict"] !== "string" || (text !== undefined && typeof text !== "string")) {
        return fail(400, "invalid_request", "Invalid request", shape, ctx);
      }
      answers.push({ key: a["id"], verdict: a["verdict"], ...(text === undefined ? {} : { text }) });
    }
    try {
      // Another user's run is a 404 before anything else is said about the body.
      await readStatus(daemon, app.id, id, who.user);
      if (answers.some((a) => !VERDICTS.includes(a.verdict))) {
        return fail(422, "answer_invalid", "An answer is not valid", `\`verdict\` is one of ${VERDICTS.join(", ")}.`, ctx);
      }
      await daemon.call(app.id, "workflow.review.answer_all", { workflow_run_id: id, answers, principal: who.user });
      return jsonRun(seen(ctx, toRun(await readStatus(daemon, app.id, id, who.user), who.user)), { status: 202, headers: { Location: `/v1/runs/${encodeURIComponent(id)}` } });
    } catch (error) {
      if (error instanceof RpcError && error.code === INVALID_PARAMS) {
        const code = isRecord(error.data) ? error.data["code"] : undefined;
        const refusal = typeof code === "string" ? RESUME_REFUSALS[code] : undefined;
        if (refusal !== undefined) {
          const missing = isRecord(error.data) ? error.data["missing"] : undefined;
          return fail(refusal.status, code as ProblemCode, refusal.title, error.message, ctx, undefined, Array.isArray(missing) ? { missing } : undefined);
        }
        return notFound(ctx);
      }
      throw error;
    }
  };
}

/** `GET /v1/runs?user=&status=&after=&limit=`. */
function listRuns(): V1Handler {
  return async ({ req, ctx, app, daemon }) => {
    const who = userOf(req, ctx);
    if ("error" in who) return who.error;
    const q = new URL(req.url).searchParams;
    const state = q.get("status");
    if (state !== null && !(API_STATES as readonly string[]).includes(state)) {
      return fail(400, "invalid_request", "Invalid request", `\`status\` is one of ${API_STATES.join(", ")}.`, ctx);
    }
    const limitText = q.get("limit");
    const limit = limitText === null ? 20 : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail(400, "invalid_request", "Invalid request", "`limit` is a whole number from 1 to 100.", ctx);
    const after = q.get("after");
    const ask: Record<string, unknown> = { principal: who.user, limit, where: state === null ? [] : termsOf(state as ApiState) };
    if (after !== null && after !== "") ask["after"] = after;
    let page: { runs?: unknown[]; reviewing?: unknown[]; next?: unknown };
    try {
      page = (await daemon.call(app.id, "workflow.runs", ask)) as typeof page;
    } catch (error) {
      if (error instanceof RpcError && error.code === INVALID_PARAMS) return fail(400, "invalid_request", "Invalid request", "`after` is not a cursor this API gave.", ctx);
      throw error;
    }
    const reviewing = new Set((page.reviewing ?? []).map(String));
    const data = (page.runs ?? []).filter(isRecord).map((run) => toRun({ run, reviews: reviewing.has(String(run["workflow_run_id"])) ? [{}] : [] }, who.user));
    return jsonRun({ data, next: typeof page.next === "string" ? page.next : null });
  };
}

/**
 * The sequence number a client says it has: `Last-Event-ID`, else `starting_after`; or the problem to answer.
 * `given` is false for a fresh connection (neither is sent): it gets the state first, and never a `410`.
 */
function resumePoint(req: Request, ctx: ServeContext): { after: number; given: boolean } | { error: Response } {
  const header = req.headers.get("last-event-id");
  const query = new URL(req.url).searchParams.get("starting_after");
  const text = header !== null && header !== "" ? header : query;
  if (text === null || text === "") return { after: 0, given: false };
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(n)) {
    return { error: fail(400, "invalid_request", "Invalid request", "`Last-Event-ID` and `starting_after` are whole numbers, 0 or more.", ctx) };
  }
  return { after: n, given: true };
}

interface EventsPage {
  events?: unknown[];
  more?: unknown;
  ended?: unknown;
  first_seq?: unknown;
}

const asLogged = (v: unknown): LoggedEvent | null =>
  isRecord(v) && typeof v["seq"] === "number" && typeof v["name"] === "string" && isRecord(v["params"]) ? (v as unknown as LoggedEvent) : null;

/** `GET /v1/runs/:id/events`: server-sent events, resumed after a sequence number, ended after the run's end. */
/** The final state a run's ending event stands for. */
const ENDING_STATE: Record<string, ApiState> = {
  "workflow.run.done": "completed",
  "workflow.run.failed": "failed",
  "workflow.run.cancelled": "canceled",
};

function streamEvents(opts: RunsOptions): V1Handler {
  const keepaliveMs = opts.keepaliveMs ?? KEEPALIVE_MS;
  return async ({ req, ctx, app, daemon, params }) => {
    const who = userOf(req, ctx);
    if ("error" in who) return who.error;
    const from = resumePoint(req, ctx);
    if ("error" in from) return from.error;
    if (daemon.open === undefined) return fail(503, "not_ready", "Not ready", "this gateway cannot follow a run", ctx);
    const id = params["id"] ?? "";
    const encoder = new TextEncoder();

    let sent = from.after;
    let ready = false;
    let closed = false;
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let session: AppSession | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    const held: LoggedEvent[] = [];

    function finish(): void {
      if (closed) return;
      closed = true;
      if (timer !== null) clearInterval(timer);
      session?.close();
      try {
        controller?.close();
      } catch {
        // already closed by the client
      }
    }

    /** Write the events after the last one sent, in order; end the stream after the run's end. */
    function emit(events: LoggedEvent[]): void {
      for (const e of events) {
        if (closed) return;
        if (e.seq <= sent) continue;
        sent = e.seq;
        const api = toApiEvent(e);
        if (api !== null) controller?.enqueue(encoder.encode(sseFrame(api)));
        if (isEnding(e.name)) {
          ctx.metrics.runEnded(id, ENDING_STATE[e.name] ?? "failed");
          finish();
          return;
        }
      }
    }

    let opened: AppSession;
    try {
      opened = await daemon.open(app.id, {
        notify(method, p) {
          if (method !== "workflow.run.event" || p["workflow_run_id"] !== id) return;
          const e = asLogged(p["event"]);
          if (e === null) return;
          if (ready) emit([e]);
          else held.push(e);
        },
        down: () => finish(),
      });
    } catch {
      return fail(503, "not_ready", "Not ready", "the daemon does not answer", ctx);
    }
    session = opened;

    // The first page is read before the answer starts, so an unknown run is a 404 and a gap is a 410.
    const pages: LoggedEvent[][] = [];
    let ended = false;
    let state: ApiState | null = null;
    try {
      if (!from.given) {
        // A fresh connection starts with the run's state, so a caller never needs a `GET` before it follows.
        const got = (await opened.call("workflow.status", { workflow_run_id: id, principal: who.user })) as { run?: unknown; reviews?: unknown[]; steps?: unknown[] };
        if (!isRecord(got.run)) throw new Error("the daemon sent no run");
        state = toRun({ run: got.run, ...(Array.isArray(got.reviews) ? { reviews: got.reviews } : {}) }, who.user)["status"] as ApiState;
        if (isTerminal(state)) ctx.metrics.runEnded(id, state);
      }
      let after = from.after;
      for (let first = true; ; first = false) {
        const page = (await opened.call("workflow.events", { workflow_run_id: id, principal: who.user, after_seq: after, limit: PAGE, subscribe: true })) as EventsPage;
        if (first && from.given && typeof page.first_seq === "number" && page.first_seq > 0 && from.after + 1 < page.first_seq) {
          opened.close();
          return fail(
            410,
            "events_expired",
            "Events are no longer kept",
            `The events before ${page.first_seq} of this run are gone. Connect again without Last-Event-ID and starting_after: you get the run's state and the events that are kept.`,
            ctx,
            undefined,
            { first_seq: page.first_seq },
          );
        }
        const events = (page.events ?? []).map(asLogged).filter((e): e is LoggedEvent => e !== null);
        pages.push(events);
        ended = page.ended === true;
        const last = events[events.length - 1];
        if (page.more !== true || last === undefined) break;
        after = last.seq;
      }
    } catch (error) {
      opened.close();
      const missing = asNotFound(error, ctx);
      if (missing !== null) return missing;
      throw error;
    }

    // The client going away is seen on the request's signal (and on the stream's own cancel).
    const left = (): void => {
      closed = true;
      if (timer !== null) clearInterval(timer);
      session?.close();
    };
    req.signal.addEventListener("abort", left, { once: true });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        if (state !== null) c.enqueue(encoder.encode(stateFrame(state)));
        for (const page of pages) emit(page);
        if (!closed) {
          ready = true;
          emit(held.splice(0));
        }
        // A run that is over and had its end sent, or has no end logged, has nothing more to say.
        if (!closed && ended) finish();
        if (!closed) {
          timer = setInterval(() => {
            try {
              controller?.enqueue(encoder.encode(": keepalive\n\n"));
            } catch {
              left();
            }
          }, keepaliveMs);
        }
      },
      cancel() {
        // The client went away. The run goes on: only this stream closes.
        left();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  };
}

/** The routes of the runs API, to hand to `v1Routes({ routes })`. */
export function runRoutes(opts: RunsOptions = {}): Record<string, V1Handler> {
  return {
    "POST /v1/workflows/:name/runs": startRun(),
    "GET /v1/runs": listRuns(),
    "GET /v1/runs/:id": getRun(),
    "GET /v1/runs/:id/events": streamEvents(opts),
    "POST /v1/runs/:id/cancel": cancelRun(),
    "POST /v1/runs/:id/resume": resumeRun(),
  };
}

export type { V1Request };
