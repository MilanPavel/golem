// `golem serve` (ADR-064): one command that runs a served golem as process 1 of a container. It starts
// the daemon (`golem-daemon run`, mode serve), waits for its socket, then runs the serve listener of
// @golem/gateway on `GOLEM_LISTEN`. If either dies the other is stopped and the command exits
// non-zero. SIGTERM drains: `/readyz` says 503 `draining`, open requests finish up to `[serve]
// drain_seconds`, then the daemon is stopped (it keeps unfinished runs for the next start).
//
// `golem serve check` reads the app folder with the daemon's own loaders and starts nothing.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { GOLEM_VERSION, connectEndpoint, resolveSocketPath } from "@golem/client/node";
import { bearerKey, callDaemon, daemonReadiness, parseKeyLimits, startServeListener, unixAppDaemon, v1Routes, type ServeListener, type ServeLogEvent } from "@golem/gateway/serve";

import type { DaemonCommand } from "./daemon-locator.ts";

export const DEFAULT_LISTEN = "0.0.0.0:8080";
export const DEFAULT_DRAIN_SECONDS = 25;
const SOCKET_WAIT_MS = 60_000;
const DAEMON_STOP_MS = 20_000;

export type KeysCommand = { keys: "create"; name: string } | { keys: "list" } | { keys: "revoke"; key: string };
export interface MeasureArgs {
  sets: string[];
  minScore?: number;
  maxUsd?: number;
  json: boolean;
  home?: string;
}
export interface MeasureCommand {
  measure: MeasureArgs;
}
export type ServeCommand = "run" | "check" | KeysCommand | MeasureCommand;

/** A number from 0 to `max`, or null. */
function numberIn(text: string | undefined, max: number): number | null {
  if (text === undefined || !/^\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return n <= max ? n : null;
}

/** `golem serve measure [--set NAME]... [--min-score 0..1] [--max-usd N] [--json] [--home DIR]`; null when it is not that. */
export function parseMeasureArgs(args: string[]): MeasureArgs | null {
  const out: MeasureArgs = { sets: [], json: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (flag === "--json") {
      out.json = true;
    } else if (flag === "--set" && value !== undefined && value !== "" && !value.startsWith("-")) {
      out.sets.push(value);
      i++;
    } else if (flag === "--min-score") {
      const n = numberIn(value, 1);
      if (n === null) return null;
      out.minScore = n;
      i++;
    } else if (flag === "--max-usd") {
      const n = numberIn(value, Number.MAX_SAFE_INTEGER);
      if (n === null) return null;
      out.maxUsd = n;
      i++;
    } else if (flag === "--home" && value !== undefined && value !== "" && !value.startsWith("-")) {
      out.home = value;
      i++;
    } else {
      return null;
    }
  }
  return out;
}

/** `golem serve`, `golem serve check` and `golem serve keys ...`; null for anything else. */
export function parseServeArgs(args: string[]): ServeCommand | null {
  if (args.length === 0) return "run";
  if (args.length === 1 && args[0] === "check") return "check";
  if (args[0] === "measure") {
    const measure = parseMeasureArgs(args.slice(1));
    return measure === null ? null : { measure };
  }
  if (args[0] === "keys") {
    const [, sub, ...rest] = args;
    if (sub === "list" && rest.length === 0) return { keys: "list" };
    if (sub === "create" && rest.length >= 2 && rest[0] === "--name") {
      const name = rest.slice(1).join(" ").trim();
      return name === "" ? null : { keys: "create", name };
    }
    const [key] = rest;
    if (sub === "revoke" && rest.length === 1 && key !== undefined && !key.startsWith("-")) return { keys: "revoke", key };
  }
  return null;
}

interface AppKeyInfo {
  id: string;
  name: string;
  kind: string;
  created_at: string;
  last_used_at?: string | null;
  revoked_at?: string | null;
}

function minute(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

/** The keys as lines, active ones first. A key itself is never listed: it is shown once, at creation. */
export function formatKeys(keys: readonly AppKeyInfo[]): string {
  if (keys.length === 0) return "There are no keys. Make one with: golem serve keys create --name <name>";
  return keys
    .map((k) => {
      const state = k.revoked_at != null ? `revoked ${minute(k.revoked_at)}` : "active";
      const used = k.last_used_at != null ? `used ${minute(k.last_used_at)}` : "never used";
      return `${k.id}  ${k.name}  ${k.kind}  ${state}  ${used}`;
    })
    .join("\n");
}

/** `golem serve keys create|list|revoke`: the owner's calls on the daemon's socket. */
export async function runServeKeys(command: KeysCommand, socketPath: string = resolveSocketPath()): Promise<number> {
  try {
    if (command.keys === "create") {
      const made = (await callDaemon(socketPath, "serve.key.create", { name: command.name })) as { key: string; info: AppKeyInfo };
      process.stdout.write(`${made.key}\n`);
      process.stderr.write(`Key ${made.info.id} (${made.info.name}). This is the only time it is shown: keep it now.\n`);
    } else if (command.keys === "list") {
      const listed = (await callDaemon(socketPath, "serve.key.list", {})) as { keys: AppKeyInfo[] };
      process.stdout.write(`${formatKeys(listed.keys)}\n`);
    } else {
      const done = (await callDaemon(socketPath, "serve.key.revoke", { key: command.key })) as { key: AppKeyInfo; revoked: boolean };
      process.stdout.write(`${done.key.name} (${done.key.id}) ${done.revoked ? "revoked" : "was already revoked"}\n`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`golem serve keys: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

export interface Listen {
  host: string;
  port: number;
}

/** `GOLEM_LISTEN`: `host:port`, `:port`, `[v6]:port` or a bare port. Null when it is none of these. */
export function parseListen(value: string | undefined): Listen | null {
  const text = (value ?? "").trim() === "" ? DEFAULT_LISTEN : (value ?? "").trim();
  const bare = /^\d{1,5}$/.exec(text);
  const match = bare !== null ? ["", "", text] : /^(?:\[([0-9A-Fa-f:.]+)\]|([^:\s[\]]*)):(\d{1,5})$/.exec(text);
  if (match === null) return null;
  const portText = bare !== null ? text : (match[3] ?? "");
  const port = Number(portText);
  if (port > 65535) return null;
  const host = bare !== null ? "0.0.0.0" : (match[1] ?? match[2] ?? "");
  return { host: host === "" ? "0.0.0.0" : host, port };
}

/** `drain_seconds` of the `[serve]` table of a config.toml, or null when it is not set there. */
export function parseDrainSeconds(toml: string): number | null {
  let inServe = false;
  for (const raw of toml.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("[")) {
      inServe = line === "[serve]";
      continue;
    }
    if (!inServe) continue;
    const match = /^drain_seconds\s*=\s*(\d+)$/.exec(line);
    if (match !== null) return Number(match[1]);
  }
  return null;
}

/** `metrics` of the `[serve]` table of a config.toml: true only when it is `true` there. */
export function parseServeMetrics(toml: string): boolean {
  let inServe = false;
  for (const raw of toml.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("[")) {
      inServe = line === "[serve]";
      continue;
    }
    if (!inServe) continue;
    const match = /^metrics\s*=\s*(true|false)$/.exec(line);
    if (match !== null) return match[1] === "true";
  }
  return false;
}

function appConfigPath(env: NodeJS.ProcessEnv): string {
  const app = env["GOLEM_APP"]?.trim() ?? "";
  const home = env["GOLEM_HOME"]?.trim() ?? "";
  const root = app !== "" ? app : home !== "" ? home : join(homedir(), ".golem");
  return join(root, "config.toml");
}

function drainSeconds(env: NodeJS.ProcessEnv): number {
  try {
    return parseDrainSeconds(readFileSync(appConfigPath(env), "utf8")) ?? DEFAULT_DRAIN_SECONDS;
  } catch {
    return DEFAULT_DRAIN_SECONDS;
  }
}

function serveMetricsOn(env: NodeJS.ProcessEnv): boolean {
  try {
    return parseServeMetrics(readFileSync(appConfigPath(env), "utf8"));
  } catch {
    return false;
  }
}

/** `requests_per_minute` and `streams_at_once` of `[serve.limits]`: the two the gateway keeps. Unset ones take the defaults. */
function serveKeyLimits(env: NodeJS.ProcessEnv): { requestsPerMinute?: number; streamsAtOnce?: number } {
  try {
    const found = parseKeyLimits(readFileSync(appConfigPath(env), "utf8"));
    return {
      ...(found.requestsPerMinute === null ? {} : { requestsPerMinute: found.requestsPerMinute }),
      ...(found.streamsAtOnce === null ? {} : { streamsAtOnce: found.streamsAtOnce }),
    };
  } catch {
    return {};
  }
}

/** `max_body_mb` of `[serve.limits]` as bytes, or undefined for the default. The daemon reads the same key for the length of a line. */
function serveMaxBodyBytes(env: NodeJS.ProcessEnv): number | undefined {
  try {
    const mb = parseKeyLimits(readFileSync(appConfigPath(env), "utf8")).maxBodyMb;
    return mb === null ? undefined : Math.floor(mb * 1024 * 1024);
  } catch {
    return undefined;
  }
}

/** One JSON object per line on stdout: `ts`, `level`, `msg`, and the event's own fields. */
export function logLine(event: ServeLogEvent, now: () => Date = () => new Date()): string {
  return JSON.stringify({ ts: now().toISOString(), process: "gateway", ...event });
}

function log(event: ServeLogEvent): void {
  process.stdout.write(`${logLine(event)}\n`);
}

/** The environment of a served golem: serve mode, and JSON logs on stdout. */
export function serveEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, GOLEM_MODE: "serve", GOLEM_LOG_FORMAT: "json" };
}

/** `golem serve check`: the daemon's loaders read the app folder. One line per problem, exit 1. */
export function runServeCheck(daemon: DaemonCommand, env: NodeJS.ProcessEnv = process.env): number {
  const done = spawnSync(daemon.command, [...daemon.args, "serve-check"], { env: serveEnv(env), stdio: "inherit" });
  if (done.error !== undefined) {
    process.stderr.write(`golem serve check: ${done.error.message}\n`);
    return 1;
  }
  return done.status ?? 1;
}

/** The arguments of the daemon's hidden `serve-measure` command. */
export function measureDaemonArgs(m: MeasureArgs): string[] {
  const out = ["serve-measure"];
  for (const name of m.sets) out.push("--set", name);
  if (m.minScore !== undefined) out.push("--min-score", String(m.minScore));
  if (m.maxUsd !== undefined) out.push("--max-usd", String(m.maxUsd));
  if (m.json) out.push("--json");
  if (m.home !== undefined) out.push("--home", m.home);
  return out;
}

/**
 * `golem serve measure`: the app's Measure sets, run by a daemon of their own on a state folder of their own
 * (a temporary one unless `--home`). No listener, and the live deployment's data is never opened. Exit 0 when
 * every set passes, 1 when one does not, 2 when it could not run.
 */
export function runServeMeasure(daemon: DaemonCommand, measure: MeasureArgs, env: NodeJS.ProcessEnv = process.env): number {
  const done = spawnSync(daemon.command, [...daemon.args, ...measureDaemonArgs(measure)], { env: serveEnv(env), stdio: "inherit" });
  if (done.error !== undefined) {
    process.stderr.write(`golem serve measure: ${done.error.message}\n`);
    return 2;
  }
  return done.status ?? 2;
}

function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connectEndpoint(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForSocket(path: string, daemon: ChildProcess, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return false;
    if (await socketAnswers(path)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
}

/** Stop the daemon with SIGTERM, and with SIGKILL when it has not left after `ms`. */
async function stopDaemon(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), ms);
  await exited(child);
  clearTimeout(timer);
}

/**
 * `golem serve`. The daemon runs as a child (stdout and stderr shared, so both processes log to the same
 * stream). It reaps its own child only. The image runs it under tini, which reaps the daemon's children
 * (MCP servers); any other container should use an init too (`docker run --init`).
 */
export async function runServe(daemon: DaemonCommand, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const listen = parseListen(env["GOLEM_LISTEN"]);
  if (listen === null) {
    log({ level: "error", msg: "GOLEM_LISTEN is not host:port" });
    return 2;
  }
  const child = spawn(daemon.command, [...daemon.args, "run"], { env: serveEnv(env), stdio: ["ignore", "inherit", "inherit"] });
  let spawnFailed = false;
  child.on("error", () => {
    spawnFailed = true;
  });
  const daemonGone = exited(child);
  let listener: ServeListener | null = null;
  let stopping = false;
  let code = 0;

  const onSignal = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    log({ level: "info", msg: "stopping", signal });
    void (async () => {
      const seconds = drainSeconds(env);
      const finished = (await listener?.stop(seconds * 1000)) ?? true;
      if (!finished) log({ level: "warn", msg: "drain time ran out with requests open" });
      await stopDaemon(child, DAEMON_STOP_MS);
    })();
  };
  process.once("SIGTERM", () => onSignal("SIGTERM"));
  process.once("SIGINT", () => onSignal("SIGINT"));

  const socketPath = resolveSocketPath();
  const up = await waitForSocket(socketPath, child, SOCKET_WAIT_MS);
  if (!up) {
    if (!stopping) {
      log({ level: "error", msg: spawnFailed ? "the daemon could not be started" : "the daemon did not come up" });
      code = 1;
    }
    await stopDaemon(child, DAEMON_STOP_MS);
    return stopping ? 0 : code;
  }
  if (stopping) {
    await daemonGone;
    return 0;
  }
  try {
    const keyLimits = serveKeyLimits(env);
    const maxBody = serveMaxBodyBytes(env);
    const appDaemon = unixAppDaemon(socketPath);
    const metrics = serveMetricsOn(env)
      ? {
          version: GOLEM_VERSION,
          // The app's key, as for /v1. No cache: a scrape is every 15 seconds or so.
          authorize: async (req: Request): Promise<boolean | "down"> => {
            const key = bearerKey(req.headers);
            if (key === null) return false;
            try {
              return (await appDaemon.check(key)) !== null;
            } catch {
              return "down";
            }
          },
        }
      : undefined;
    listener = startServeListener({
      host: listen.host,
      port: listen.port,
      ready: daemonReadiness(socketPath),
      routes: [v1Routes({ daemon: appDaemon, limits: keyLimits, ...(maxBody === undefined ? {} : { maxBodyBytes: maxBody }) })],
      ...(metrics === undefined ? {} : { metrics }),
      log,
    });
  } catch (error) {
    log({ level: "error", msg: error instanceof Error && error.message.includes("EADDRINUSE") ? "the listen address is in use" : "the listener did not start" });
    await stopDaemon(child, DAEMON_STOP_MS);
    return 1;
  }
  log({ level: "info", msg: "listening", host: listen.host, port: listener.port });

  await daemonGone;
  if (!stopping) {
    log({ level: "error", msg: "the daemon exited", exit_code: child.exitCode ?? -1 });
    await listener.stop(0);
    return 1;
  }
  return 0;
}
