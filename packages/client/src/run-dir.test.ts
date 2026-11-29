import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { resolveRunDir, resolveSocketPath } from "./socket-path.ts";

const original = process.env["GOLEM_RUN"];

beforeEach(() => {
  delete process.env["GOLEM_RUN"];
});

afterEach(() => {
  if (original === undefined) {
    delete process.env["GOLEM_RUN"];
  } else {
    process.env["GOLEM_RUN"] = original;
  }
});

test("without GOLEM_RUN the run folder is <home>/run", () => {
  assert.equal(resolveRunDir("/h"), path.resolve("/h/run"));
});

test("GOLEM_RUN holds the socket, whatever the home is", () => {
  process.env["GOLEM_RUN"] = "/tmp/golem-run";
  assert.equal(resolveRunDir("/h"), path.resolve("/tmp/golem-run"));
  assert.equal(resolveSocketPath("/h"), path.resolve("/tmp/golem-run/golem.sock"));
});

test("a blank GOLEM_RUN is ignored", () => {
  process.env["GOLEM_RUN"] = "  ";
  assert.equal(resolveSocketPath("/h"), path.resolve("/h/run/golem.sock"));
});
