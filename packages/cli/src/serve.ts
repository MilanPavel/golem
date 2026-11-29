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
import { createConnection } from "node:net";

import { resolveSocketPath } from "@golem/client/node";
import { startServeListener, daemonReadiness, type ServeListener, type ServeLogEvent } from "@golem/gateway/serve";

import type { DaemonCommand } from "./daemon-locator.ts";

export const DEFAULT_LISTEN = "0.0.0.0:8080";
export const DEFAULT_DRAIN_SECONDS = 25;
const SOCKET_WAIT_MS = 60_000;
const DAEMON_STOP_MS = 20_000;

export type ServeCommand = "run" | "check";

/** `golem serve` and `golem serve check`; null for anything else. */
export function parseServeArgs(args: string[]): ServeCommand | null {
  if (args.length === 0) return "run";
  if (args.length === 1 && args[0] === "check") return "check";
  return null;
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

function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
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
 * stream). As process 1 this process receives the container's signals, and reaps its child. A container
 * should still run it under an init (`docker run --init`) when the daemon's own children (MCP servers)
 * may outlive it.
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
    listener = startServeListener({ host: listen.host, port: listen.port, ready: daemonReadiness(socketPath), log });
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
