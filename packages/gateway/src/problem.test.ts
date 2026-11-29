import assert from "node:assert/strict";
import { test } from "node:test";

import { problem, requestId } from "./problem.ts";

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

test("the caller's request id is kept when safe, else golem makes one", () => {
  assert.equal(requestId(new Headers({ "x-request-id": "abc-123" })), "abc-123");
  assert.match(requestId(new Headers({ "x-request-id": "bad id with spaces" })), /^req_[0-9a-f]{18}$/);
  assert.match(requestId(new Headers()), /^req_[0-9a-f]{18}$/);
  assert.notEqual(requestId(new Headers()), requestId(new Headers()));
});
