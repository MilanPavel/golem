import { expect, test } from "bun:test";

import { RpcError } from "../daemon-rpc.ts";
import { daemonLimit, KeyLimits, limitResponse, parseKeyLimits, releaseWhenDone, tooManyOf } from "./limits.ts";
import { runError } from "./runs-map.ts";

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => void (t += ms) };
}

test("a key may make its requests per minute, then is refused with a whole number of seconds to wait", () => {
  const c = clock();
  const limits = new KeyLimits({ requestsPerMinute: 60, now: c.now });
  for (let i = 0; i < 60; i++) expect(limits.request("k1")).toBeNull();
  const refused = limits.request("k1");
  expect(refused).toEqual({ limit: "requests_per_minute", retryAfter: 1 });
  expect(Number.isInteger(refused?.retryAfter)).toBe(true);
  c.advance(1000); // one token per second at 60 a minute
  expect(limits.request("k1")).toBeNull();
  expect(limits.request("k1")?.retryAfter).toBe(1);
});

test("a slow rate asks for a longer wait, and the wait is at least a second", () => {
  const c = clock();
  const limits = new KeyLimits({ requestsPerMinute: 6, now: c.now }); // one every ten seconds
  for (let i = 0; i < 6; i++) expect(limits.request("k")).toBeNull();
  expect(limits.request("k")?.retryAfter).toBe(10);
  c.advance(9_999);
  expect(limits.request("k")?.retryAfter).toBe(1);
  c.advance(1);
  expect(limits.request("k")).toBeNull();
  const fast = new KeyLimits({ requestsPerMinute: 6000, now: c.now });
  for (let i = 0; i < 6000; i++) fast.request("k");
  expect(fast.request("k")?.retryAfter).toBe(1);
});

test("the bucket refills to its size and no further", () => {
  const c = clock();
  const limits = new KeyLimits({ requestsPerMinute: 5, now: c.now });
  limits.request("k");
  c.advance(10 * 60_000);
  for (let i = 0; i < 5; i++) expect(limits.request("k")).toBeNull();
  expect(limits.request("k")).not.toBeNull();
});

test("one key at its limit does not slow another", () => {
  const c = clock();
  const limits = new KeyLimits({ requestsPerMinute: 2, now: c.now });
  expect(limits.request("a")).toBeNull();
  expect(limits.request("a")).toBeNull();
  expect(limits.request("a")).not.toBeNull();
  expect(limits.request("b")).toBeNull();
});

test("open streams are counted per key, refused over the limit and given back once", () => {
  const limits = new KeyLimits({ streamsAtOnce: 2 });
  const one = limits.stream("k");
  const two = limits.stream("k");
  if ("limit" in one || "limit" in two) throw new Error("expected places");
  expect(limits.openStreams("k")).toBe(2);
  const third = limits.stream("k");
  expect(third).toEqual({ limit: "streams_at_once", retryAfter: 5 });
  expect("limit" in limits.stream("other")).toBe(false);
  one.release();
  one.release(); // a second release changes nothing
  expect(limits.openStreams("k")).toBe(1);
  expect("limit" in limits.stream("k")).toBe(false);
});

test("the defaults are 600 requests a minute and 64 streams", () => {
  const limits = new KeyLimits();
  for (let i = 0; i < 600; i++) expect(limits.request("k")).toBeNull();
  expect(limits.request("k")).not.toBeNull();
  for (let i = 0; i < 64; i++) expect("limit" in limits.stream("k")).toBe(false);
  expect("limit" in limits.stream("k")).toBe(true);
});

test("tooManyOf names the limit and the wait", () => {
  const found = tooManyOf({ limit: "requests_per_minute", retryAfter: 7 });
  expect(found).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 7, extra: { limit: "requests_per_minute" } });
});

test("a refusal of the daemon is a 429 with its own limit and wait", () => {
  const rate = new RpcError(-32602, "no", { code: "rate_limited", limit: "runs_at_once", retry_after: 3 });
  expect(daemonLimit(rate)).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 3, extra: { limit: "runs_at_once" } });
  const money = new RpcError(-32602, "no", { code: "budget_exceeded", limit: "user_usd_per_day", retry_after: 3601.2 });
  expect(daemonLimit(money)).toMatchObject({ code: "budget_exceeded", retryAfter: 3602, extra: { limit: "user_usd_per_day" } });
  const none = new RpcError(-32602, "no", { code: "rate_limited", limit: "runs_at_once" });
  expect(daemonLimit(none)?.retryAfter).toBe(3);
  expect(daemonLimit(new RpcError(-32602, "no", { code: "input_invalid" }))).toBeNull();
  expect(daemonLimit(new RpcError(-32000, "no", { code: "rate_limited" }))).toBeNull();
  expect(daemonLimit(new Error("x"))).toBeNull();
  expect(limitResponse(new Error("x"), "req_1")).toBeNull();
});

test("a 429 response carries Retry-After and the limit in the problem", async () => {
  const res = limitResponse(new RpcError(-32602, "no", { code: "budget_exceeded", limit: "key_usd_per_day", retry_after: 120 }), "req_9");
  expect(res?.status).toBe(429);
  expect(res?.headers.get("retry-after")).toBe("120");
  expect(res?.headers.get("content-type")).toBe("application/problem+json");
  const body = (await res?.json()) as Record<string, unknown>;
  expect(body).toMatchObject({ code: "budget_exceeded", status: 429, limit: "key_usd_per_day", request_id: "req_9" });
});

test("[serve.limits] gives the two counts the gateway keeps and nothing from other tables", () => {
  const toml = ['default_model = "x"', "[serve]", "requests_per_minute = 5", "[serve.limits]", "requests_per_minute = 120 # a minute", "runs_at_once = 3", "streams_at_once = 8", "[other]", "streams_at_once = 1"].join("\n");
  expect(parseKeyLimits(toml)).toEqual({ requestsPerMinute: 120, streamsAtOnce: 8, maxBodyMb: null });
  expect(parseKeyLimits("[serve]\nask = \"deny\"\n")).toEqual({ requestsPerMinute: null, streamsAtOnce: null, maxBodyMb: null });
  expect(parseKeyLimits("[serve.limits]\nrequests_per_minute = 0\n").requestsPerMinute).toBeNull();
});

test("[serve.limits] max_body_mb is read as a number of MB, and a wrong one is left unset", () => {
  expect(parseKeyLimits("[serve.limits]\nmax_body_mb = 40\n").maxBodyMb).toBe(40);
  expect(parseKeyLimits("[serve.limits]\nmax_body_mb = 2.5 # small\n").maxBodyMb).toBe(2.5);
  expect(parseKeyLimits("[serve.limits]\nmax_body_mb = 0\n").maxBodyMb).toBeNull();
  expect(parseKeyLimits("[serve.limits]\nmax_body_mb = 5000\n").maxBodyMb).toBeNull();
  expect(parseKeyLimits("[serve]\nmax_body_mb = 40\n").maxBodyMb).toBeNull();
});

test("a stream is given back when its body ends, fails or is cancelled", async () => {
  let released = 0;
  const done = releaseWhenDone(new Response("hello"), () => void released++);
  expect(await done.text()).toBe("hello");
  expect(released).toBe(1);

  const cancelled = releaseWhenDone(new Response(new ReadableStream({ pull: () => new Promise(() => undefined) })), () => void released++);
  await cancelled.body?.cancel();
  expect(released).toBe(2);

  const broken = releaseWhenDone(
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new Error("boom"));
        },
      }),
    ),
    () => void released++,
  );
  await broken.text().catch(() => undefined);
  expect(released).toBe(3);
});

test("a failed run whose error holds BudgetExceeded has the code budget_exceeded", () => {
  expect(runError("step 'c' failed: BudgetExceeded: the daily limit of this user is reached")).toEqual({
    code: "budget_exceeded",
    message: "the daily limit of this user is reached",
  });
  expect(runError("RuntimeError: it broke")).toEqual({ code: "workflow_failed", message: "RuntimeError: it broke" });
  expect(runError(null)).toEqual({ code: "workflow_failed", message: "the workflow failed" });
});
