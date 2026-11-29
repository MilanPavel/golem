import { type ChildProcess, spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { logLine, measureDaemonArgs, parseDrainSeconds, parseListen, parseServeArgs, parseServeMetrics, serveEnv } from "./serve.ts";

const MAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "main.ts");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "gs-"));
const children = new Set<ChildProcess>();

after(() => {
  for (const c of children) c.kill("SIGKILL");
  fs.rmSync(root, { recursive: true, force: true });
});

test("golem serve and golem serve check, nothing else", () => {
  assert.equal(parseServeArgs([]), "run");
  assert.equal(parseServeArgs(["check"]), "check");
  for (const bad of [["--port", "1"], ["check", "x"], ["run"]]) assert.equal(parseServeArgs(bad), null, bad.join(" "));
});

test("golem serve keys create, list and revoke", () => {
  assert.deepEqual(parseServeArgs(["keys", "create", "--name", "new", "monday"]), { keys: "create", name: "new monday" });
  assert.deepEqual(parseServeArgs(["keys", "list"]), { keys: "list" });
  assert.deepEqual(parseServeArgs(["keys", "revoke", "key_ab12"]), { keys: "revoke", key: "key_ab12" });
  for (const bad of [["keys"], ["keys", "create"], ["keys", "create", "--name"], ["keys", "list", "x"], ["keys", "revoke"], ["keys", "revoke", "--x"]]) {
    assert.equal(parseServeArgs(bad), null, bad.join(" "));
  }
});

test("golem serve measure takes its options and nothing else", () => {
  assert.deepEqual(parseServeArgs(["measure"]), { measure: { sets: [], json: false } });
  const full = parseServeArgs(["measure", "--set", "a", "--set", "b", "--min-score", "0.8", "--max-usd", "2.5", "--json", "--home", "/tmp/x"]);
  assert.deepEqual(full, { measure: { sets: ["a", "b"], minScore: 0.8, maxUsd: 2.5, json: true, home: "/tmp/x" } });
  const command = full as { measure: Parameters<typeof measureDaemonArgs>[0] };
  assert.deepEqual(measureDaemonArgs(command.measure), ["serve-measure", "--set", "a", "--set", "b", "--min-score", "0.8", "--max-usd", "2.5", "--json", "--home", "/tmp/x"]);
  for (const bad of [["measure", "--min-score", "2"], ["measure", "--min-score"], ["measure", "--max-usd", "x"], ["measure", "--set"], ["measure", "--set", "--json"], ["measure", "x"]]) {
    assert.equal(parseServeArgs(bad), null, bad.join(" "));
  }
});

test("GOLEM_LISTEN is host:port, :port, [v6]:port or a port, and defaults to 0.0.0.0:8080", () => {
  assert.deepEqual(parseListen(undefined), { host: "0.0.0.0", port: 8080 });
  assert.deepEqual(parseListen(""), { host: "0.0.0.0", port: 8080 });
  assert.deepEqual(parseListen("127.0.0.1:9000"), { host: "127.0.0.1", port: 9000 });
  assert.deepEqual(parseListen(":9000"), { host: "0.0.0.0", port: 9000 });
  assert.deepEqual(parseListen("9000"), { host: "0.0.0.0", port: 9000 });
  assert.deepEqual(parseListen("[::1]:9000"), { host: "::1", port: 9000 });
  for (const bad of ["host", "1.2.3.4:", "1.2.3.4:99999", "a b:1"]) assert.equal(parseListen(bad), null, bad);
});

test("drain_seconds is read from the [serve] table only", () => {
  assert.equal(parseDrainSeconds("[serve]\ndrain_seconds = 7 # fast\n"), 7);
  assert.equal(parseDrainSeconds("drain_seconds = 3\n[web]\ndrain_seconds = 4\n"), null);
  assert.equal(parseDrainSeconds('[serve]\nask = "deny"\n[web]\ndrain_seconds = 4\n'), null);
  assert.equal(parseDrainSeconds(""), null);
});

test("metrics is on only when the [serve] table says true", () => {
  assert.equal(parseServeMetrics("[serve]\nmetrics = true # scrape me\n"), true);
  assert.equal(parseServeMetrics("[serve]\nmetrics = false\n"), false);
  assert.equal(parseServeMetrics("[serve]\nask = \"deny\"\n"), false);
  assert.equal(parseServeMetrics("metrics = true\n[web]\nmetrics = true\n"), false);
  assert.equal(parseServeMetrics(""), false);
});

test("a log line is one JSON object with ts, level and msg", () => {
  const line = logLine({ level: "info", msg: "listening", port: 1 }, () => new Date("2026-12-01T09:00:00Z"));
  assert.deepEqual(JSON.parse(line), { ts: "2026-12-01T09:00:00.000Z", process: "gateway", level: "info", msg: "listening", port: 1 });
  assert.equal(line.includes("\n"), false);
});

test("the daemon of golem serve gets mode serve and JSON logs", () => {
  const env = serveEnv({ GOLEM_MODE: "personal", KEEP: "1" });
  assert.equal(env["GOLEM_MODE"], "serve");
  assert.equal(env["GOLEM_LOG_FORMAT"], "json");
  assert.equal(env["KEEP"], "1");
});

/** A daemon that answers on the run folder's socket. `run/slow` makes `daemon.status` take 800 ms. */
const FAKE_DAEMON = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const run = process.env.GOLEM_RUN;
const noModel = fs.existsSync(path.join(run, "no-model"));
if (process.argv[2] === "serve-check") process.exit(0);
fs.writeFileSync(path.join(run, "pid"), String(process.pid));
fs.writeFileSync(path.join(run, "env.json"), JSON.stringify({ mode: process.env.GOLEM_MODE, format: process.env.GOLEM_LOG_FORMAT, arg: process.argv[2] }));
const server = net.createServer((socket) => {
  socket.on("error", () => {});
  let buffered = "";
  socket.on("data", (chunk) => {
    buffered += chunk.toString();
    for (let end = buffered.indexOf("\\n"); end >= 0; end = buffered.indexOf("\\n")) {
      const request = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      const reply = (result) => socket.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
      if (request.method === "daemon.status") {
        const delay = fs.existsSync(path.join(run, "slow")) ? 800 : 0;
        setTimeout(() => reply({ state: "running", mode: "serve", model_provider: noModel ? null : "openai" }), delay);
      } else reply({});
    }
  });
});
server.listen(path.join(run, "golem.sock"));
process.on("SIGTERM", () => {
  fs.writeFileSync(path.join(run, "stopped"), String(Date.now()));
  server.close();
  process.exit(0);
});
`;

interface Served {
  child: ChildProcess;
  run: string;
  port: Promise<number>;
  lines: () => Array<Record<string, unknown>>;
  exit: Promise<number | null>;
}

function serve(extra: Record<string, string> = {}, daemon = FAKE_DAEMON): Served {
  const dir = fs.mkdtempSync(path.join(root, "r-"));
  const script = path.join(dir, "fake-daemon.cjs");
  fs.writeFileSync(script, daemon, { mode: 0o755 });
  const child = spawn("bun", [MAIN, "serve"], {
    env: { ...process.env, GOLEM_HOME: dir, GOLEM_RUN: dir, GOLEM_DAEMON: script, GOLEM_LISTEN: "127.0.0.1:0", GOLEM_APP: "", ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let out = "";
  const lines = (): Array<Record<string, unknown>> =>
    out
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const port = new Promise<number>((resolve, reject) => {
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      const hit = lines().find((l) => l["msg"] === "listening");
      if (hit !== undefined) resolve(hit["port"] as number);
    });
    child.on("close", () => reject(new Error(`golem serve ended before it listened: ${out}`)));
  });
  port.catch(() => undefined);
  const exit = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  return { child, run: dir, port, lines, exit };
}

test("golem serve starts the daemon in serve mode, answers /healthz and /readyz, and logs JSON", async () => {
  const s = serve();
  const port = await s.port;
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/readyz`)).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.run, "env.json"), "utf8")), { mode: "serve", format: "json", arg: "run" });
  const first = s.lines()[0];
  assert.ok(first !== undefined && typeof first["ts"] === "string" && first["level"] === "info" && first["msg"] === "listening");
  s.child.kill("SIGTERM");
  assert.equal(await s.exit, 0);
});

test("/readyz is 503 not_ready while the daemon has no model endpoint", async () => {
  const dir = fs.mkdtempSync(path.join(root, "nm-"));
  fs.writeFileSync(path.join(dir, "no-model"), "");
  const s = serve({ GOLEM_RUN: dir, GOLEM_HOME: dir });
  const port = await s.port;
  const res = await fetch(`http://127.0.0.1:${port}/readyz`);
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code: string }).code, "not_ready");
  s.child.kill("SIGTERM");
  assert.equal(await s.exit, 0);
});

test("SIGTERM drains: the request in flight finishes, /readyz says draining, the daemon stops after, exit 0", async () => {
  const s = serve();
  const port = await s.port;
  const base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(s.run, "slow"), "");
  const running = fetch(`${base}/readyz`); // takes 800 ms in the daemon
  await new Promise((r) => setTimeout(r, 200));
  s.child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 100));
  const during = await fetch(`${base}/readyz`);
  assert.equal(during.status, 503);
  assert.equal(((await during.json()) as { code: string }).code, "draining");
  const done = await running;
  assert.equal(done.status, 200);
  const finishedAt = Date.now();
  assert.equal(await s.exit, 0);
  const stoppedAt = Number(fs.readFileSync(path.join(s.run, "stopped"), "utf8"));
  assert.ok(stoppedAt <= finishedAt + 50 && stoppedAt > finishedAt - 2000, "the daemon was stopped after the request ended");
  assert.ok(s.lines().some((l) => l["msg"] === "stopping"));
});

test("when the daemon dies, golem serve exits non-zero", async () => {
  const s = serve();
  await s.port;
  const pid = Number(fs.readFileSync(path.join(s.run, "pid"), "utf8"));
  assert.ok(pid > 0);
  process.kill(pid, "SIGKILL");
  assert.equal(await s.exit, 1);
  assert.ok(s.lines().some((l) => l["msg"] === "the daemon exited"));
});

test("golem serve exits non-zero when the daemon never comes up", async () => {
  const s = serve({}, "#!/usr/bin/env node\nprocess.exit(3);\n");
  assert.equal(await s.exit, 1);
  assert.ok(s.lines().some((l) => l["msg"] === "the daemon did not come up"));
});

test("a bad GOLEM_LISTEN is refused before anything starts", async () => {
  const s = serve({ GOLEM_LISTEN: "nonsense" });
  assert.equal(await s.exit, 2);
  assert.equal(fs.existsSync(path.join(s.run, "env.json")), false);
});

test("golem serve check passes through the daemon's exit code", async () => {
  const dir = fs.mkdtempSync(path.join(root, "c-"));
  const script = path.join(dir, "fake-daemon.cjs");
  fs.writeFileSync(script, "#!/usr/bin/env node\nconsole.log(process.argv[2] + ' ' + process.env.GOLEM_MODE);\nprocess.exit(1);\n", { mode: 0o755 });
  const child = spawn("bun", [MAIN, "serve", "check"], { env: { ...process.env, GOLEM_DAEMON: script }, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((done) => child.on("close", done));
  assert.equal(code, 1);
  assert.equal(out, "serve-check serve\n");
});
