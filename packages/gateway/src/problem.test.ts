import assert from "node:assert/strict";
import { test } from "node:test";

import { problem, requestId, traceparent } from "./problem.ts";

test("a problem is problem+json with a code and the request id", async () => {
  const res = problem({ status: 503, code: "draining", title: "Draining", detail: "golem is stopping", requestId: "req_1", retryAfter: 5 });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("content-type"), "application/problem+json");
  assert.equal(res.headers.get("x-request-id"), "req_1");
  assert.equal(res.headers.get("retry-after"), "5");
  assert.deepEqual(await res.json(), {
    type: "urn:golem:problem:draining",
    title: "Draining",
    status: 503,
    detail: "golem is stopping",
    code: "draining",
    request_id: "req_1",
  });
});

test("a traceparent is kept only when it is well formed", () => {
  const good = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  assert.equal(traceparent(new Headers({ traceparent: good })), good);
  for (const bad of ["", "nope", "00-00000000000000000000000000000000-b7ad6b7169203331-01", "00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01"]) {
    assert.equal(traceparent(new Headers({ traceparent: bad })), null);
  }
  assert.equal(traceparent(new Headers()), null);
});

test("extra headers ride on a problem", () => {
  const res = problem({ status: 401, code: "invalid_key", title: "Invalid key", detail: "x", requestId: "r", headers: { "WWW-Authenticate": "Bearer" } });
  assert.equal(res.headers.get("www-authenticate"), "Bearer");
});

test("the caller's request id is kept when safe, else golem makes one", () => {
  assert.equal(requestId(new Headers({ "x-request-id": "abc-123" })), "abc-123");
  assert.match(requestId(new Headers({ "x-request-id": "bad id with spaces" })), /^req_[0-9a-f]{18}$/);
  assert.match(requestId(new Headers()), /^req_[0-9a-f]{18}$/);
  assert.notEqual(requestId(new Headers()), requestId(new Headers()));
});
