import os from "node:os";
import path from "node:path";

/** The default golem home: `~/.golem`, or `%LOCALAPPDATA%\golem` on Windows. Same rule as the daemon's platform module. */
export function defaultGolemHome(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const local = process.env["LOCALAPPDATA"]?.trim() ?? "";
    return path.win32.join(local.length > 0 ? local : path.win32.join(os.homedir(), "AppData", "Local"), "golem");
  }
  return path.join(os.homedir(), ".golem");
}

/** Same precedence as ``golem.paths.resolve_paths``: argument, then ``GOLEM_HOME``, then the platform default. */
export function resolveGolemHome(home?: string): string {
  const fromEnv = process.env["GOLEM_HOME"]?.trim() ?? "";
  const selected = home ?? (fromEnv.length > 0 ? fromEnv : defaultGolemHome());
  return resolveHome(selected);
}

/** The run folder: `GOLEM_RUN` when it is set, otherwise `<home>/run`. Same rule as `GolemPaths.run_dir`. */
export function resolveRunDir(home?: string): string {
  const fromEnv = process.env["GOLEM_RUN"]?.trim() ?? "";
  return fromEnv.length > 0 ? resolveHome(fromEnv) : path.join(resolveGolemHome(home), "run");
}

/**
 * Where the daemon listens. `unix`: `address` is a socket path. `tcp` (Windows, ADR-067): `address`
 * is the connection file that names a loopback port and a token. `pipe` is reserved. Open any of
 * them with `connectEndpoint`.
 */
export type Endpoint = { kind: "unix" | "pipe" | "tcp"; address: string };

export function resolveEndpoint(home?: string, platform: NodeJS.Platform = process.platform): Endpoint {
  const file = path.join(resolveRunDir(home), "golem.sock");
  return { kind: platform === "win32" ? "tcp" : "unix", address: file };
}

/** The address of {@link resolveEndpoint}. Kept for the callers that only connect. */
export function resolveSocketPath(home?: string): string {
  return resolveEndpoint(home).address;
}

function resolveHome(input: string): string {
  let expanded = input;
  if (expanded === "~") {
    expanded = os.homedir();
  } else if (expanded.startsWith("~/")) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  }
  return path.resolve(expanded);
}
