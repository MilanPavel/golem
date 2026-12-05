import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { defaultGolemHome, resolveEndpoint, resolveSocketPath } from "./socket-path.ts";

const original = process.env["GOLEM_HOME"];

afterEach(() => {
  if (original === undefined) {
    delete process.env["GOLEM_HOME"];
  } else {
    process.env["GOLEM_HOME"] = original;
  }
});

test("explicit home wins over the environment", () => {
  process.env["GOLEM_HOME"] = "/from-env";
  assert.equal(resolveSocketPath("/explicit"), path.resolve("/explicit/run/golem.sock"));
});

test("GOLEM_HOME is used when no home is passed", () => {
  process.env["GOLEM_HOME"] = "/from-env";
  assert.equal(resolveSocketPath(), path.resolve("/from-env/run/golem.sock"));
});

test("blank GOLEM_HOME falls through to the platform default home", () => {
  process.env["GOLEM_HOME"] = "  ";
  assert.equal(resolveSocketPath(), path.join(defaultGolemHome(), "run", "golem.sock"));
});

test("resolveEndpoint names a unix endpoint, and resolveSocketPath is its address", () => {
  process.env["GOLEM_HOME"] = "/from-env";
  const endpoint = resolveEndpoint(undefined, "linux");
  assert.deepEqual(endpoint, { kind: "unix", address: path.resolve("/from-env/run/golem.sock") });
  assert.equal(resolveSocketPath(), path.resolve("/from-env/run/golem.sock"));
});

test("resolveEndpoint names a tcp endpoint on Windows, and resolveSocketPath is its address there", () => {
  process.env["GOLEM_HOME"] = "/from-env";
  const endpoint = resolveEndpoint(undefined, "win32");
  assert.deepEqual(endpoint, { kind: "tcp", address: path.resolve("/from-env/run/golem.sock") });
  if (process.platform === "win32") assert.equal(resolveSocketPath(), endpoint.address);
});

test("the default home is the LOCALAPPDATA folder on Windows and ~/.golem elsewhere", () => {
  const saved = process.env["LOCALAPPDATA"];
  process.env["LOCALAPPDATA"] = "C:\\Users\\me\\AppData\\Local";
  try {
    assert.equal(defaultGolemHome("win32"), "C:\\Users\\me\\AppData\\Local\\golem");
    assert.equal(defaultGolemHome("darwin"), path.join(os.homedir(), ".golem"));
    assert.equal(defaultGolemHome("linux"), path.join(os.homedir(), ".golem"));
  } finally {
    if (saved === undefined) {
      delete process.env["LOCALAPPDATA"];
    } else {
      process.env["LOCALAPPDATA"] = saved;
    }
  }
});

test("tilde is expanded", () => {
  delete process.env["GOLEM_HOME"];
  assert.equal(
    resolveSocketPath("~/golem-explicit"),
    path.join(os.homedir(), "golem-explicit", "run", "golem.sock"),
  );
});
