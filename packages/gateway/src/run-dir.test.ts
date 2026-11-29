import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { resolveRunDir } from "./token-file.ts";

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

test("GOLEM_RUN is the run folder for the token, run and session files", () => {
  process.env["GOLEM_RUN"] = "/tmp/golem-run";
  assert.equal(resolveRunDir("/h"), path.resolve("/tmp/golem-run"));
});
