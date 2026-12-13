import { afterEach, expect, test } from "bun:test";

import { RpcError } from "../daemon-rpc.ts";
import { parseChatRequest } from "./chat.ts";
import { startServeListener } from "./serve.ts";
import type { ServeListener } from "./serve.ts";
import { v1Routes, type AppDaemon } from "./v1.ts";

const listeners: ServeListener[] = [];

afterEach(async () => {
  for (const l of listeners.splice(0)) await l.stop(0);
});

const GOOD = "gk_app_good";
type Notify = (method: string, params: Record<string, unknown>) => void;

interface Fake {
  daemon: AppDaemon;
  calls: { keyId: string; method: string; params: Record<string, unknown> }[];
  aborted: boolean;
}

/** A daemon whose `serve.chat.run` runs `script`: it may notify, wait, then answer or throw. */
function fake(script: (notify: Notify, signal: AbortSignal) => Promise<unknown>): Fake {
  const state: Fake = {
    calls: [],
    aborted: false,
    daemon: {
      async check(key) {
        return key === GOOD ? { id: "key_1", kind: "app" } : null;
      },
      async call() {
        throw new Error("unexpected");
      },
      async stream(keyId, method, params, onNotify, signal) {
        state.calls.push({ keyId, method, params });
        signal.addEventListener("abort", () => (state.aborted = true));
        return script(onNotify, signal);
      },
    },
  };
  return state;
}

const delta = (text: string): [string, Record<string, unknown>] => ["event", { type: "message.delta", seq: 1, session_id: "s", run_id: "r", ts: "t", data: { message_id: "m", text } }];
const OK = { session_id: "s_1", text: "Hello there", finish_reason: "stop", usage: { prompt_tokens: 7, completion_tokens: 3 } };

function start(daemon: AppDaemon): string {
  const l = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes: [v1Routes({ daemon })] });
  listeners.push(l);
  return `http://127.0.0.1:${l.port}`;
}

function post(url: string, body: unknown, extra: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}/v1/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${GOOD}`, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
}

const REQUEST = { model: "coach", messages: [{ role: "user", content: "hi" }], user: "u_1" };

interface Chunk {
  id: string;
  object: string;
  model: string;
  choices: { index: number; delta: { role?: string; content?: string }; finish_reason: string | null }[];
  usage?: unknown;
  error?: unknown;
}
type Body = Record<string, unknown>;

/** The `data:` payloads of an SSE body, parsed, with `[DONE]` as the string. */
function events(text: string): (Chunk | "[DONE]")[] {
  return text
    .split("\n\n")
    .filter((b) => b !== "")
    .map((b) => {
      expect(b.startsWith("data: ")).toBe(true);
      const data = b.slice("data: ".length);
      return data === "[DONE]" ? "[DONE]" : JSON.parse(data);
    });
}

test("a request that is not streamed answers a chat.completion with usage", async () => {
  const f = fake(async () => OK);
  const res = await post(start(f.daemon), { ...REQUEST, messages: [{ role: "system", content: "Be short." }, { role: "user", content: [{ type: "text", text: "hi " }, { type: "text", text: "there" }] }], safety_identifier: "ana" });
  expect(res.status).toBe(200);
  const body = (await res.json()) as Body;
  expect(body["object"]).toBe("chat.completion");
  expect(body["id"]).toMatch(/^chatcmpl-/);
  expect(body["model"]).toBe("coach");
  expect(body["choices"]).toEqual([{ index: 0, message: { role: "assistant", content: "Hello there" }, finish_reason: "stop" }]);
  expect(body["usage"]).toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  // safety_identifier wins over user; text parts are joined; the caller's key is the app.
  expect(f.calls).toEqual([
    { keyId: "key_1", method: "serve.chat.run", params: { model: "coach", principal: "ana", messages: [{ role: "system", text: "Be short." }, { role: "user", text: "hi there" }] } },
  ]);
});

test("finish_reason length comes through", async () => {
  const f = fake(async () => ({ ...OK, finish_reason: "length" }));
  const body = (await (await post(start(f.daemon), REQUEST)).json()) as { choices: { finish_reason: string }[] };
  expect(body.choices[0]!.finish_reason).toBe("length");
});

test("a stream is chunks with a role first, deltas, a finish chunk, then [DONE]", async () => {
  const f = fake(async (notify) => {
    for (const t of ["Hello", " there"]) {
      notify(...delta(t));
      await Bun.sleep(5);
    }
    notify("event", { type: "tool.requested", data: {} }); // never shown
    return OK;
  });
  const res = await post(start(f.daemon), { ...REQUEST, stream: true });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const parts = events(await res.text());
  expect(parts.at(-1)).toBe("[DONE]");
  const chunks = parts.slice(0, -1) as Chunk[];
  expect(chunks.every((c) => c.object === "chat.completion.chunk" && c.model === "coach" && c.id === chunks[0]!.id)).toBe(true);
  expect(chunks[0]!.choices[0]).toEqual({ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null });
  expect(chunks.slice(1, -1).map((c) => c.choices[0]!.delta.content).join("")).toBe("Hello there");
  expect(chunks.at(-1)!.choices[0]).toEqual({ index: 0, delta: {}, finish_reason: "stop" });
  expect(chunks.every((c) => !("usage" in c))).toBe(true);
});

test("include_usage adds a last chunk with no choices and the usage", async () => {
  const f = fake(async (notify) => {
    notify(...delta("Hi"));
    return OK;
  });
  const res = await post(start(f.daemon), { ...REQUEST, stream: true, stream_options: { include_usage: true } });
  const parts = events(await res.text());
  expect(parts.at(-1)).toBe("[DONE]");
  const last = parts.at(-2) as Chunk;
  expect(last.choices).toEqual([]);
  expect(last.usage).toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  expect((parts.slice(0, -2) as Chunk[]).every((c) => c.usage === null)).toBe(true);
});

test("a reply that was not sent as deltas is sent once at the end", async () => {
  const f = fake(async () => OK);
  const parts = events(await (await post(start(f.daemon), { ...REQUEST, stream: true })).text());
  expect((parts.slice(1, -2) as Chunk[]).map((c) => c.choices[0]!.delta.content).join("")).toBe("Hello there");
});

test("an error before any text is a problem document", async () => {
  const unknown = fake(async () => {
    throw new RpcError(-32602, "there is no agent named x", { reason: "model_not_found" });
  });
  for (const stream of [false, true]) {
    const res = await post(start(unknown.daemon), { ...REQUEST, stream });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(((await res.json()) as Record<string, unknown>)["code"]).toBe("model_not_found");
  }
  const failed = fake(async () => {
    throw new RpcError(-32603, "boom with a secret", { reason: "run_failed" });
  });
  for (const stream of [false, true]) {
    const res = await post(start(failed.daemon), { ...REQUEST, stream });
    expect(res.status).toBe(502);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["code"]).toBe("upstream_error");
    expect(JSON.stringify(body)).not.toContain("secret");
  }
  const down = fake(async () => {
    throw new Error("socket closed");
  });
  expect((await post(start(down.daemon), REQUEST)).status).toBe(503);
});

test("an error after the text started is an error object in the stream, with no [DONE]", async () => {
  const f = fake(async (notify) => {
    notify(...delta("Hel"));
    await Bun.sleep(5);
    throw new RpcError(-32603, "model gone", { reason: "run_failed" });
  });
  const res = await post(start(f.daemon), { ...REQUEST, stream: true });
  expect(res.status).toBe(200);
  const parts = events(await res.text());
  expect(parts.includes("[DONE]")).toBe(false);
  expect((parts.at(-1) as Chunk).error).toEqual({ message: "The model did not answer", type: "server_error", code: "upstream_error" });
  expect((parts.slice(1, -1) as Chunk[]).map((c) => c.choices[0]!.delta.content).join("")).toBe("Hel");
});

test("a client that hangs up cancels the call to the daemon", async () => {
  let ready!: () => void;
  const gotText = new Promise<void>((r) => (ready = r));
  const f = fake(async (notify, signal) => {
    notify(...delta("Hel"));
    ready();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(new Error("closed"))));
    return OK;
  });
  const control = new AbortController();
  const res = await fetch(`${start(f.daemon)}/v1/chat/completions`, { method: "POST", signal: control.signal, headers: { Authorization: `Bearer ${GOOD}`, "Content-Type": "application/json" }, body: JSON.stringify({ ...REQUEST, stream: true }) });
  await gotText;
  const reader = res.body!.getReader();
  await reader.read();
  control.abort();
  for (let i = 0; i < 100 && !f.aborted; i++) await Bun.sleep(10);
  expect(f.aborted).toBe(true);

  // not streamed: the request itself going away is enough
  const g = fake((_n, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("closed")))));
  const c2 = new AbortController();
  const pending = fetch(`${start(g.daemon)}/v1/chat/completions`, { method: "POST", signal: c2.signal, headers: { Authorization: `Bearer ${GOOD}`, "Content-Type": "application/json" }, body: JSON.stringify(REQUEST) }).catch(() => null);
  for (let i = 0; i < 100 && g.calls.length === 0; i++) await Bun.sleep(10);
  c2.abort();
  await pending;
  for (let i = 0; i < 100 && !g.aborted; i++) await Bun.sleep(10);
  expect(g.aborted).toBe(true);
});

const PIXEL = "iVBORw0KGgo=";
const dataUrl = (b64: string, mime = "image/png"): string => `data:${mime};base64,${b64}`;
const withPicture = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...REQUEST, ...extra, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: dataUrl(PIXEL) } }] }] });

test("text and picture parts go to the daemon as text and base64, detail ignored", async () => {
  const f = fake(async () => OK);
  const res = await post(start(f.daemon), {
    ...REQUEST,
    messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: dataUrl(PIXEL), detail: "high" } }, { type: "image_url", image_url: { url: dataUrl("R0lGODlh", "image/gif") } }] }],
  });
  expect(res.status).toBe(200);
  expect(f.calls[0]!.params["messages"]).toEqual([{ role: "user", text: "what is this?", images: [PIXEL, "R0lGODlh"] }]);
});

test("a plain string content is sent as before, with no images field", async () => {
  const f = fake(async () => OK);
  await post(start(f.daemon), REQUEST);
  expect(f.calls[0]!.params["messages"]).toEqual([{ role: "user", text: "hi" }]);
});

test("a picture of an earlier turn is a place in the text, only the last message sends pictures", async () => {
  const f = fake(async () => OK);
  await post(start(f.daemon), {
    ...REQUEST,
    messages: [
      { role: "user", content: [{ type: "text", text: "look: " }, { type: "image_url", image_url: { url: dataUrl(PIXEL) } }] },
      { role: "assistant", content: "A cat." },
      { role: "user", content: [{ type: "image_url", image_url: { url: dataUrl(PIXEL) } }] },
    ],
  });
  expect(f.calls[0]!.params["messages"]).toEqual([
    { role: "user", text: "look: [a picture was sent here]" },
    { role: "assistant", text: "A cat." },
    { role: "user", text: "", images: [PIXEL] },
  ]);
});

test("a streamed chat with a picture works the same", async () => {
  const f = fake(async (notify) => {
    notify(...delta("Hi"));
    return OK;
  });
  const res = await post(start(f.daemon), withPicture({ stream: true }));
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("[DONE]");
  expect(f.calls[0]!.params["messages"]).toEqual([{ role: "user", text: "", images: [PIXEL] }]);
});

test("a remote picture address is never passed to the daemon", async () => {
  const f = fake(async () => OK);
  const res = await post(start(f.daemon), { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://10.0.0.1/cat.png" } }] }] });
  expect(res.status).toBe(400);
  expect(f.calls).toEqual([]);
});

// What the daemon says of a picture, as the API answers it: code, words, limit, status, problem code, limit shown.
const IMAGE_REFUSALS: [string, string, string | null, number, string, string | undefined][] = [
  ["invalid", "picture 1 is not valid base64", null, 400, "invalid_request", undefined],
  ["invalid", "the file is 30 MB, over the limit of 20 MB for one file (max_file_mb)", "max_file_mb", 400, "invalid_request", "max_file_mb"],
  ["too_many", "a message may name 10 files at most and this one names 11 (max_per_message)", "max_per_message", 413, "payload_too_large", "max_per_message"],
  ["quota", "this user keeps 200 pictures (user_files)", "user_files", 413, "payload_too_large", "user_files"],
  ["full", "the file store is full", "max_total_gb", 503, "not_ready", undefined],
];

for (const [code, message, limit, status, problemCode, shown] of IMAGE_REFUSALS) {
  test(`the daemon's ${code} picture refusal is ${status} ${problemCode}`, async () => {
    const f = fake(async () => {
      throw new RpcError(-32602, message, { reason: "image", code, limit });
    });
    const res = await post(start(f.daemon), withPicture());
    expect(res.status).toBe(status);
    const problem = (await res.json()) as Record<string, unknown>;
    expect(problem["code"]).toBe(problemCode);
    if (status !== 503) expect(problem["detail"]).toBe(message);
    expect(problem["limit"]).toBe(shown);
  });
}

test("the body limit is a setting: a large request of pictures passes by default and is 413 over a small limit", async () => {
  const f = fake(async () => OK);
  const big = { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: dataUrl("A".repeat(2 * 1024 * 1024)) } }] }] };
  // The old default of 1 MB would refuse this one.
  expect((await post(start(f.daemon), big)).status).toBe(200);
  const small = startServeListener({ host: "127.0.0.1", port: 0, ready: async () => ({ ok: true }), routes: [v1Routes({ daemon: f.daemon, maxBodyBytes: 1024 * 1024 })] });
  listeners.push(small);
  const res = await post(`http://127.0.0.1:${small.port}`, big);
  expect(res.status).toBe(413);
  const problem = (await res.json()) as Record<string, unknown>;
  expect(problem["code"]).toBe("payload_too_large");
  expect(String(problem["detail"])).toContain("max_body_mb");
});

// Every refusal: the status, the code, and the field named in the detail.
const REFUSALS: [string, Record<string, unknown>, number, string, string][] = [
  ["no user", { model: "coach", messages: [{ role: "user", content: "hi" }] }, 400, "user_required", "safety_identifier"],
  ["empty user", { ...REQUEST, user: "" }, 400, "user_required", "safety_identifier"],
  ["tools", { ...REQUEST, tools: [{ type: "function", function: { name: "f" } }] }, 400, "tools_not_supported", "tools"],
  ["functions", { ...REQUEST, functions: [{ name: "f" }] }, 400, "tools_not_supported", "functions"],
  ["tool_choice", { ...REQUEST, tool_choice: "auto" }, 400, "tools_not_supported", "tool_choice"],
  ["function_call", { ...REQUEST, function_call: "auto" }, 400, "tools_not_supported", "function_call"],
  ["tool_calls in history", { ...REQUEST, messages: [{ role: "assistant", content: "", tool_calls: [{ id: "1" }] }, { role: "user", content: "hi" }] }, 400, "tools_not_supported", "messages[0].tool_calls"],
  ["tool role", { ...REQUEST, messages: [{ role: "tool", content: "x" }, { role: "user", content: "hi" }] }, 400, "unsupported_parameter", "messages[0].role"],
  ["remote picture", { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/cat.png" } }] }] }, 400, "unsupported_parameter", "never fetches"],
  ["picture that is a plain address", { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }] }, 400, "invalid_request", "data: URL"],
  ["picture without base64", { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png,abc" } }] }] }, 400, "invalid_request", "base64"],
  ["picture of nothing", { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64," } }] }] }, 400, "invalid_request", "no picture"],
  ["picture without url", { ...REQUEST, messages: [{ role: "user", content: [{ type: "image_url", image_url: {} }] }] }, 400, "invalid_request", "image_url.url"],
  ["picture from the assistant", { ...REQUEST, messages: [{ role: "assistant", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }, { role: "user", content: "hi" }] }, 400, "invalid_request", "only a user message"],
  ["audio part", { ...REQUEST, messages: [{ role: "user", content: [{ type: "input_audio", input_audio: {} }] }] }, 400, "unsupported_parameter", "messages[0].content[0]"],
  ["n", { ...REQUEST, n: 2 }, 400, "unsupported_parameter", "`n`"],
  ["logprobs", { ...REQUEST, logprobs: true }, 400, "unsupported_parameter", "logprobs"],
  ["response_format", { ...REQUEST, response_format: { type: "json_object" } }, 400, "unsupported_parameter", "response_format"],
  ["modalities", { ...REQUEST, modalities: ["text", "audio"] }, 400, "unsupported_parameter", "modalities"],
  ["audio", { ...REQUEST, audio: { voice: "x" } }, 400, "unsupported_parameter", "audio"],
  ["no model", { messages: [{ role: "user", content: "hi" }], user: "u" }, 400, "invalid_request", "model"],
  ["no messages", { model: "coach", messages: [], user: "u" }, 400, "invalid_request", "messages"],
  ["last not user", { ...REQUEST, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }] }, 400, "invalid_request", "last message"],
  ["bad temperature", { ...REQUEST, temperature: 3 }, 400, "invalid_request", "temperature"],
  ["bad stop", { ...REQUEST, stop: [1] }, 400, "invalid_request", "stop"],
  ["bad max_tokens", { ...REQUEST, max_tokens: 0 }, 400, "invalid_request", "max_tokens"],
  ["control char user", { ...REQUEST, user: "a\nb" }, 400, "invalid_request", "control"],
];

for (const [name, body, status, code, field] of REFUSALS) {
  test(`refused: ${name}`, async () => {
    const f = fake(async () => OK);
    const res = await post(start(f.daemon), body);
    expect(res.status).toBe(status);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const problem = (await res.json()) as Record<string, unknown>;
    expect(problem["code"]).toBe(code);
    expect(String(problem["detail"])).toContain(field);
    expect(f.calls).toEqual([]); // nothing reached the daemon
  });
}

test("unknown fields, null options, metadata and the supported parameters are accepted", async () => {
  const f = fake(async () => OK);
  const res = await post(start(f.daemon), { ...REQUEST, user: undefined, safety_identifier: "ana", temperature: 0.2, top_p: 1, max_tokens: 50, max_completion_tokens: 50, stop: ["x"], metadata: { a: "b" }, tools: null, n: 1, logprobs: false, response_format: { type: "text" }, store: true, some_new_field: 1 });
  expect(res.status).toBe(200);
});

test("temperature, top_p, max_tokens and stop go to the daemon, the smaller limit wins and a string stop is a list", async () => {
  const f = fake(async () => OK);
  await post(start(f.daemon), { ...REQUEST, temperature: 0, top_p: 0.5, max_tokens: 50, max_completion_tokens: 20, stop: "END" });
  const params = f.calls[0]?.params as Record<string, unknown>;
  expect(params["temperature"]).toBe(0);
  expect(params["top_p"]).toBe(0.5);
  expect(params["max_tokens"]).toBe(20);
  expect(params["stop"]).toEqual(["END"]);
  const plain = fake(async () => OK);
  await post(start(plain.daemon), REQUEST);
  expect(Object.keys(plain.calls[0]?.params as Record<string, unknown>)).not.toEqual(expect.arrayContaining(["temperature"]));
});

test("a parameter the model cannot take is 400 unsupported_parameter naming the field", async () => {
  const f = fake(async () => {
    throw new RpcError(-32602, "top_p: no", { reason: "unsupported_parameter", field: "top_p" });
  });
  for (const stream of [false, true]) {
    const res = await post(start(f.daemon), { ...REQUEST, top_p: 0.5, stream });
    expect(res.status).toBe(400);
    const problem = (await res.json()) as Record<string, unknown>;
    expect(problem["code"]).toBe("unsupported_parameter");
    expect(String(problem["detail"])).toContain("top_p");
  }
});

test("parseChatRequest takes the principal from safety_identifier first", () => {
  const r = parseChatRequest({ ...REQUEST, safety_identifier: "ana" });
  expect(r.ok && r.request.principal).toBe("ana");
});

test("a request without a key is 401 before anything else", async () => {
  const f = fake(async () => OK);
  const res = await fetch(`${start(f.daemon)}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(REQUEST) });
  expect(res.status).toBe(401);
  expect(f.calls).toEqual([]);
});
