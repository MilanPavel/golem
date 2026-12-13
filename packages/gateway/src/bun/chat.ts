// `POST /v1/chat/completions` (ADR-064, docs/api/serve-v1.yaml): the OpenAI Chat Completions shape,
// streamed and not. `model` is an agent of the app. The call is stateless: the daemon makes a short
// session of the principal, seeds it with `messages`, runs the last user message and answers when the
// turn ends (`serve.chat.run`). Only the assistant's text is streamed. A request the gateway cannot
// honour is refused with a problem document, naming the field; fields it does not know are ignored.

import { RpcError } from "../daemon-rpc.ts";
import { problem, type ProblemCode } from "../problem.ts";
import { daemonLimit } from "./limits.ts";
import type { Metrics } from "./metrics.ts";
import type { V1Handler, V1Request } from "./v1.ts";

/** The daemon's error codes that matter here (`golem/server/dispatcher.py`). */
const MODEL_NOT_CONFIGURED = -32005;
const INVALID_PARAMS = -32602;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  text: string;
  /** The base64 of each picture of the message (the payload of its `data:` URLs). Only the last message may have any. */
  images: string[];
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  includeUsage: boolean;
  principal: string;
  temperature?: number;
  topP?: number;
  /** The smaller of `max_tokens` and `max_completion_tokens`, when one is given. */
  maxTokens?: number;
  stop?: string[];
}

export interface Refusal {
  status: number;
  code: ProblemCode;
  title: string;
  detail: string;
  retryAfter?: number;
  extra?: Record<string, unknown>;
}

type Parsed = { ok: true; request: ChatRequest } | { ok: false; refusal: Refusal };

const no = (status: number, code: ProblemCode, title: string, detail: string): Parsed => ({ ok: false, refusal: { status, code, title, detail } });
const bad = (detail: string): Parsed => no(400, "invalid_request", "Invalid request", detail);
const unsupported = (field: string, why = "golem does not support it in version 1"): Parsed => no(400, "unsupported_parameter", "Unsupported parameter", `\`${field}\`: ${why}`);
const noTools = (field: string): Parsed => no(400, "tools_not_supported", "Tools are not supported", `\`${field}\`: the client does not run tools in version 1; the agent's own tools run inside golem`);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Absent, or an explicit null (the SDKs send null for "not set"). */
const unset = (v: unknown): boolean => v === undefined || v === null;
// Same shape as the daemon's `Principal`: 1 to 128 characters, none of them a control character.
const PRINCIPAL = /^[^\x00-\x1f\x7f]{1,128}$/u;

/** The base64 of a `data:` URL part (`{url, detail}`; `detail` is ignored), or the refusal. Remote URLs are never fetched. */
function dataUrlPayload(value: unknown, field: string): string | Parsed {
  if (!isObject(value) || typeof value["url"] !== "string") return bad(`\`${field}.url\` must be a string`);
  const url = value["url"];
  if (/^https?:/i.test(url)) return unsupported(`${field}.url`, "golem never fetches a picture from a web address; send the picture itself as a data: URL");
  const match = /^data:([^,]*),(.*)$/is.exec(url);
  if (match === null) return bad(`\`${field}.url\` must be a data: URL (data:image/png;base64,...)`);
  if (!/;\s*base64$/i.test(match[1] ?? "")) return bad(`\`${field}.url\` must be base64 encoded (data:image/png;base64,...)`);
  const payload = (match[2] ?? "").trim();
  if (payload === "") return bad(`\`${field}.url\` has no picture in it`);
  return payload;
}

/** The base64 of each picture in a list of `image_url` parts (`pictures` of a run start), or the refusal. Same parts and same checks as in a chat message. */
export function pictureParts(value: unknown, field: string): string[] | Refusal {
  if (!Array.isArray(value)) return { status: 400, code: "invalid_request", title: "Invalid request", detail: `\`${field}\` must be a list of image_url parts` };
  const found: string[] = [];
  for (const [i, part] of value.entries()) {
    const where = `${field}[${i}]`;
    if (!isObject(part) || part["type"] !== "image_url") return { status: 400, code: "invalid_request", title: "Invalid request", detail: `\`${where}\` must be an image_url part: {"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}` };
    const one = dataUrlPayload(part["image_url"], `${where}.image_url`);
    if (typeof one !== "string") return one.ok ? { status: 400, code: "invalid_request", title: "Invalid request", detail: where } : one.refusal;
    found.push(one);
  }
  return found;
}

/** Check a request body against the supported subset. Fields that are not listed are ignored. */
export function parseChatRequest(body: unknown): Parsed {
  if (!isObject(body)) return bad("the body must be a JSON object");

  for (const field of ["tools", "functions"] as const) {
    const v = body[field];
    if (!unset(v) && !(Array.isArray(v) && v.length === 0)) return noTools(field);
  }
  for (const field of ["tool_choice", "function_call", "parallel_tool_calls"] as const) {
    if (!unset(body[field])) return noTools(field);
  }

  const model = body["model"];
  if (typeof model !== "string" || model === "") return bad("`model` must be the name of an agent");
  const raw = body["messages"];
  if (!Array.isArray(raw) || raw.length === 0) return bad("`messages` must be a non-empty array");

  const messages: ChatMessage[] = [];
  for (const [i, entry] of raw.entries()) {
    const at = `messages[${i}]`;
    if (!isObject(entry)) return bad(`\`${at}\` must be an object`);
    const role = entry["role"];
    if (role === "tool" || role === "function") return unsupported(`${at}.role`, `role \`${role}\` is for client-run tools, which golem does not support in version 1`);
    if (role !== "system" && role !== "user" && role !== "assistant") return bad(`\`${at}.role\` must be system, user or assistant`);
    for (const field of ["tool_calls", "function_call"] as const) {
      if (!unset(entry[field])) return noTools(`${at}.${field}`);
    }
    const content = entry["content"];
    let text: string;
    const images: string[] = [];
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const [j, part] of content.entries()) {
        const where = `${at}.content[${j}]`;
        if (!isObject(part) || typeof part["type"] !== "string") return bad(`\`${where}\` must be a content part`);
        if (part["type"] === "image_url") {
          if (role !== "user") return bad(`\`${where}\`: only a user message may carry a picture`);
          const found = dataUrlPayload(part["image_url"], `${where}.image_url`);
          if (typeof found !== "string") return found;
          // A picture of an earlier turn stays a place in the text: the call is stateless, so the history is only words.
          if (i === raw.length - 1) images.push(found);
          else parts.push("[a picture was sent here]");
          continue;
        }
        if (part["type"] !== "text") return unsupported(where, `a \`${part["type"]}\` part is not supported, only text and image_url`);
        if (typeof part["text"] !== "string") return bad(`\`${where}.text\` must be a string`);
        parts.push(part["text"]);
      }
      text = parts.join("");
    } else return bad(`\`${at}.content\` must be a string or a list of content parts`);
    messages.push({ role, text, images });
  }
  if (messages[messages.length - 1]?.role !== "user") return bad("the last message must have role `user`");

  const n = body["n"];
  if (!unset(n) && n !== 1) return unsupported("n", "only one choice is supported");
  const logprobs = body["logprobs"];
  if (!unset(logprobs) && logprobs !== false) return unsupported("logprobs");
  if (!unset(body["top_logprobs"])) return unsupported("top_logprobs");
  const format = body["response_format"];
  if (!unset(format) && !(isObject(format) && format["type"] === "text")) return unsupported("response_format", "only `text` is supported");
  const modalities = body["modalities"];
  if (!unset(modalities) && !(Array.isArray(modalities) && modalities.length === 1 && modalities[0] === "text")) return unsupported("modalities", "only `text` is supported");
  for (const field of ["audio", "prediction"] as const) {
    if (!unset(body[field])) return unsupported(field);
  }

  // Checked for their shape here; the daemon applies them to the model call, or refuses one the model cannot take.
  const temperature = body["temperature"];
  if (!unset(temperature) && !(typeof temperature === "number" && temperature >= 0 && temperature <= 2)) return bad("`temperature` must be a number from 0 to 2");
  const topP = body["top_p"];
  if (!unset(topP) && !(typeof topP === "number" && topP >= 0 && topP <= 1)) return bad("`top_p` must be a number from 0 to 1");
  for (const field of ["max_tokens", "max_completion_tokens"] as const) {
    const v = body[field];
    if (!unset(v) && !(typeof v === "number" && Number.isInteger(v) && v >= 1)) return bad(`\`${field}\` must be a positive integer`);
  }
  const stop = body["stop"];
  if (!unset(stop)) {
    const okStop = typeof stop === "string" || (Array.isArray(stop) && stop.length <= 4 && stop.every((s) => typeof s === "string"));
    if (!okStop) return bad("`stop` must be a string or a list of up to 4 strings");
  }

  const stream = body["stream"];
  if (!unset(stream) && typeof stream !== "boolean") return bad("`stream` must be true or false");
  const options = body["stream_options"];
  if (!unset(options) && !isObject(options)) return bad("`stream_options` must be an object");
  const include = isObject(options) ? options["include_usage"] : undefined;
  if (!unset(include) && typeof include !== "boolean") return bad("`stream_options.include_usage` must be true or false");

  const principal = [body["safety_identifier"], body["user"]].find((v) => v !== undefined && v !== null && v !== "");
  if (principal === undefined) return no(400, "user_required", "User required", "send the end user in `safety_identifier`, or in `user`");
  if (typeof principal !== "string" || !PRINCIPAL.test(principal)) return bad("`safety_identifier` and `user` must be 1 to 128 characters, none of them a control character");

  const limits = (["max_tokens", "max_completion_tokens"] as const).map((f) => body[f]).filter((v): v is number => typeof v === "number");
  const request: ChatRequest = { model, messages, stream: stream === true, includeUsage: include === true, principal };
  if (typeof temperature === "number") request.temperature = temperature;
  if (typeof topP === "number") request.topP = topP;
  if (limits.length > 0) request.maxTokens = Math.min(...limits);
  if (typeof stop === "string") request.stop = [stop];
  else if (Array.isArray(stop) && stop.length > 0) request.stop = stop as string[];
  return { ok: true, request };
}

interface Result {
  text: string;
  finish_reason: "stop" | "length";
  usage: { prompt_tokens: number; completion_tokens: number };
}

function resultOf(raw: unknown): Result {
  const r = (isObject(raw) ? raw : {}) as Record<string, unknown>;
  const u = (isObject(r["usage"]) ? r["usage"] : {}) as Record<string, unknown>;
  const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    text: typeof r["text"] === "string" ? r["text"] : "",
    finish_reason: r["finish_reason"] === "length" ? "length" : "stop",
    usage: { prompt_tokens: count(u["prompt_tokens"]), completion_tokens: count(u["completion_tokens"]) },
  };
}

/** What a failed call is, as a problem. The daemon's own words are never passed on. */
export function refusalOf(error: unknown): Refusal {
  const limited = daemonLimit(error);
  if (limited !== null) return limited;
  if (error instanceof RpcError) {
    const reason = isObject(error.data) ? error.data["reason"] : undefined;
    if (error.code === INVALID_PARAMS && reason === "model_not_found") return { status: 404, code: "model_not_found", title: "Model not found", detail: "there is no agent with this name; see GET /v1/models" };
    if (error.code === INVALID_PARAMS && reason === "unsupported_parameter") {
      const field = isObject(error.data) && typeof error.data["field"] === "string" ? error.data["field"] : "a parameter";
      return { status: 400, code: "unsupported_parameter", title: "Unsupported parameter", detail: `\`${field}\`: the model of this agent cannot take it` };
    }
    if (error.code === INVALID_PARAMS && reason === "image") {
      // The daemon's words for a picture are plain and fixed in form: what is wrong and which setting it hit.
      const code = isObject(error.data) ? error.data["code"] : undefined;
      const limit = isObject(error.data) && typeof error.data["limit"] === "string" ? error.data["limit"] : undefined;
      const extra = limit === undefined ? {} : { extra: { limit } };
      if (code === "too_many" || code === "quota") return { status: 413, code: "payload_too_large", title: "Too many pictures", detail: error.message, ...extra };
      if (code === "full") return { status: 503, code: "not_ready", title: "Not ready", detail: "golem has no room to keep more pictures", retryAfter: 60 };
      return { status: 400, code: "invalid_request", title: "Invalid picture", detail: error.message, ...extra };
    }
    if (error.code === INVALID_PARAMS && reason === "last_not_user") return { status: 400, code: "invalid_request", title: "Invalid request", detail: "the last message must have role `user`" };
    if (error.code === MODEL_NOT_CONFIGURED || reason === "run_failed" || reason === "cancelled") {
      return { status: 502, code: "upstream_error", title: "The model did not answer", detail: "the model of the agent failed or is not set up" };
    }
    return { status: 502, code: "internal_error", title: "Daemon error", detail: "the daemon refused or failed the call" };
  }
  return { status: 503, code: "not_ready", title: "Not ready", detail: "the daemon does not answer" };
}

function failure(r: Refusal, requestId: string, metrics?: Metrics): Response {
  const limit = r.extra?.["limit"];
  if (r.status === 429 && typeof limit === "string") metrics?.refusal(limit);
  return problem({ ...r, requestId });
}

const ids = (): string => `chatcmpl-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** A text delta of the daemon's `event` notification, or null for anything else. */
function deltaOf(method: string, params: Record<string, unknown>): string | null {
  if (method !== "event" || params["type"] !== "message.delta") return null;
  const data = params["data"];
  return isObject(data) && typeof data["text"] === "string" && data["text"] !== "" ? data["text"] : null;
}

export function chatCompletions(): V1Handler {
  return async ({ req, ctx, app, body, daemon }: V1Request): Promise<Response> => {
    const parsed = parseChatRequest(body);
    if (!parsed.ok) return failure(parsed.refusal, ctx.requestId);
    const chat = parsed.request;
    if (daemon.stream === undefined) return failure({ status: 503, code: "not_ready", title: "Not ready", detail: "the daemon does not answer" }, ctx.requestId);

    const params: Record<string, unknown> = { model: chat.model, principal: chat.principal, messages: chat.messages.map((m) => ({ role: m.role, text: m.text, ...(m.images.length > 0 ? { images: m.images } : {}) })) };
    if (ctx.traceparent !== null) params["traceparent"] = ctx.traceparent;
    if (chat.temperature !== undefined) params["temperature"] = chat.temperature;
    if (chat.topP !== undefined) params["top_p"] = chat.topP;
    if (chat.maxTokens !== undefined) params["max_tokens"] = chat.maxTokens;
    if (chat.stop !== undefined) params["stop"] = chat.stop;
    const abort = new AbortController();
    if (req.signal.aborted) abort.abort();
    else req.signal.addEventListener("abort", () => abort.abort(), { once: true });

    const id = ids();
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Result["usage"] | null): string => {
      const body: Record<string, unknown> = { id, object: "chat.completion.chunk", created, model: chat.model, choices: usage === undefined || usage === null ? [{ index: 0, delta, finish_reason: finish }] : [] };
      if (chat.includeUsage) body["usage"] = usage === undefined || usage === null ? null : { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens };
      return `data: ${JSON.stringify(body)}\n\n`;
    };

    if (!chat.stream) {
      let result: Result;
      try {
        result = resultOf(await daemon.stream(app.id, "serve.chat.run", params, () => undefined, abort.signal));
      } catch (error) {
        return failure(refusalOf(error), ctx.requestId, ctx.metrics);
      }
      return Response.json(
        {
          id,
          object: "chat.completion",
          created,
          model: chat.model,
          choices: [{ index: 0, message: { role: "assistant", content: result.text }, finish_reason: result.finish_reason }],
          usage: { ...result.usage, total_tokens: result.usage.prompt_tokens + result.usage.completion_tokens },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // Streamed. Errors before the first text are problem documents; after it, an error object in the stream.
    const encoder = new TextEncoder();
    const pending: string[] = [];
    let sink: ((text: string) => void) | null = null;
    let wake: () => void = () => undefined;
    const firstText = new Promise<"text">((resolve) => {
      wake = () => resolve("text");
    });
    const call = daemon.stream(
      app.id,
      "serve.chat.run",
      params,
      (method, p) => {
        const text = deltaOf(method, p);
        if (text === null) return;
        if (sink !== null) sink(text);
        else {
          pending.push(text);
          wake();
        }
      },
      abort.signal,
    );
    const settled = call.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    const first = await Promise.race([firstText, settled]);
    if (first !== "text" && "error" in first) return failure(refusalOf(first.error), ctx.requestId, ctx.metrics);

    const body$ = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (text: string): void => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            // the reader is gone
          }
        };
        send(chunk({ role: "assistant", content: "" }, null));
        for (const text of pending.splice(0)) send(chunk({ content: text }, null));
        sink = (text) => send(chunk({ content: text }, null));
        const outcome = await settled;
        sink = null;
        if ("error" in outcome) {
          const r = refusalOf(outcome.error);
          send(`data: ${JSON.stringify({ error: { message: r.title, type: "server_error", code: r.code } })}\n\n`);
        } else {
          const result = resultOf(outcome.value);
          if (pending.length === 0 && result.text !== "" && first !== "text") send(chunk({ content: result.text }, null));
          send(chunk({}, result.finish_reason));
          if (chat.includeUsage) send(chunk({}, null, { ...result.usage }));
          send("data: [DONE]\n\n");
        }
        try {
          controller.close();
        } catch {
          // already closed by a cancel
        }
      },
      cancel() {
        abort.abort(); // the client hung up: closing the daemon connection cancels the turn
      },
    });
    return new Response(body$, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" },
    });
  };
}
