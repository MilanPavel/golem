import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { serviceManager } from "@golem/client/node";
import { basename, dirname, isAbsolute, join, sep } from "node:path";

/**
 * The web page's job: a launchd agent `dev.golem.web` on macOS, a systemd user unit
 * `golem-web.service` on Linux. It runs `golem web serve` at login and keeps it running. The
 * daemon's own job is written in Python (`golem/launchd.py`, `golem/systemd.py`); this one lives
 * in the CLI because the gateway is part of the `golem` binary. Nothing here needs root.
 */

type ServiceKind = ReturnType<typeof serviceManager>;

export const WEB_LABEL = "dev.golem.web";

/** The systemd user unit of the web job: the Linux twin of `WEB_LABEL`. */
export const WEB_UNIT = "golem-web.service";

/** Retry delay, so a job that exits 75 because a foreground gateway runs retries slowly. */
const THROTTLE_SECONDS = 10;

/** What a launchctl call said. */
export interface Launched {
  ok: boolean;
  output: string;
}

/** Everything the job code touches outside itself. Tests pass fakes: no real job is ever loaded. */
export interface LaunchDeps {
  /** The service manager of this system: launchd (macOS) or systemd (Linux) can hold the job. */
  service: ServiceKind;
  uid: number;
  /** The user's `~/Library/LaunchAgents`. */
  launchAgentsDir: string;
  /** The golem home (`~/.golem`, or `GOLEM_HOME`). */
  golemHome: string;
  /** The user's home directory: the job's working directory. */
  userHome: string;
  /** The running `golem` program. */
  execPath: string;
  launchctl(args: string[]): Launched;
  /** The user's `~/.config/systemd/user` (or under `XDG_CONFIG_HOME`). */
  systemdUserDir: string;
  /** `systemctl --user` with these arguments. */
  systemctl(args: string[]): Launched;
  /** The gateway that already runs, if any. */
  liveGateway(): Promise<{ port: number; pid: number } | null>;
}

function run(command: string, args: string[]): Launched {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error !== undefined) return { ok: false, output: `${command} not found` };
  return { ok: result.status === 0, output: `${result.stderr ?? ""}${result.stdout ?? ""}`.trim() };
}

function configHome(): string {
  const base = process.env["XDG_CONFIG_HOME"] ?? "";
  return base !== "" && isAbsolute(base) ? base : join(homedir(), ".config");
}

export function realLaunchDeps(
  golemHome: string,
  liveGateway: LaunchDeps["liveGateway"],
): LaunchDeps {
  return {
    service: serviceManager(),
    uid: process.getuid?.() ?? 0,
    launchAgentsDir: join(homedir(), "Library", "LaunchAgents"),
    golemHome,
    userHome: homedir(),
    execPath: process.execPath,
    launchctl: (args) => run("launchctl", args),
    systemdUserDir: join(configHome(), "systemd", "user"),
    systemctl: (args) => run("systemctl", ["--user", ...args]),
    liveGateway,
  };
}

/** The file that holds the job: the plist on macOS, the unit on Linux. */
export function webPlistPath(deps: Pick<LaunchDeps, "launchAgentsDir" | "systemdUserDir" | "service">): string {
  if (deps.service === "systemd") return join(deps.systemdUserDir, WEB_UNIT);
  return join(deps.launchAgentsDir, `${WEB_LABEL}.plist`);
}

function target(deps: Pick<LaunchDeps, "uid">): string {
  return `gui/${deps.uid}/${WEB_LABEL}`;
}

/**
 * `executable` through Homebrew's `opt` link when it is in a keg: a plist that named
 * `Cellar/<formula>/<version>` would keep starting the old binary after `brew upgrade`. Any other
 * path is kept as is.
 */
export function stablePath(executable: string): string {
  let real: string;
  try {
    real = realpathSync(executable);
  } catch {
    return executable;
  }
  const parts = real.split(sep);
  for (let index = parts.length - 4; index > 0; index -= 1) {
    if (parts[index] !== "Cellar") continue;
    const formula = parts[index + 1];
    const rest = parts.slice(index + 3);
    if (formula === undefined) continue;
    const candidate = [...parts.slice(0, index), "opt", formula, ...rest].join(sep);
    try {
      if (realpathSync(candidate) === real) return candidate;
    } catch {
      // The link is missing: keep looking, then keep the path.
    }
  }
  return executable;
}

/** The command launchd runs. `--port` only when it was given at install. */
export function webProgram(executable: string, port: number | null): string[] {
  const program = [stablePath(executable), "web", "serve"];
  return port === null ? program : [...program, "--port", String(port)];
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** The plist launchd reads, in XML. */
export function renderWebPlist(deps: LaunchDeps, port: number | null): string {
  const s = (value: string): string => `<string>${escapeXml(value)}</string>`;
  const logs = join(deps.golemHome, "logs");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `\t<key>Label</key>\n\t${s(WEB_LABEL)}`,
    `\t<key>ProgramArguments</key>\n\t<array>\n${webProgram(deps.execPath, port)
      .map((part) => `\t\t${s(part)}`)
      .join("\n")}\n\t</array>`,
    "\t<key>RunAtLoad</key>\n\t<true/>",
    "\t<key>KeepAlive</key>\n\t<true/>",
    `\t<key>ThrottleInterval</key>\n\t<integer>${THROTTLE_SECONDS}</integer>`,
    `\t<key>WorkingDirectory</key>\n\t${s(deps.userHome)}`,
    `\t<key>EnvironmentVariables</key>\n\t<dict>\n\t\t<key>GOLEM_HOME</key>\n\t\t${s(deps.golemHome)}\n\t</dict>`,
    `\t<key>StandardOutPath</key>\n\t${s(join(logs, "web.stdout.log"))}`,
    `\t<key>StandardErrorPath</key>\n\t${s(join(logs, "web.stderr.log"))}`,
    "\t<key>ProcessType</key>\n\t<string>Background</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** `ProgramArguments` of a plist this module wrote, or null when it has none. */
export function plistProgram(xml: string): string[] | null {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (array === null) return null;
  const parts = [...(array[1] ?? "").matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unescapeXml(m[1] ?? ""));
  return parts.length > 0 ? parts : null;
}

function quoteUnit(word: string): string {
  const escaped = word.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$$$");
  return `"${escaped}"`;
}

function unquoteUnit(word: string): string {
  return word.replace(/\\(.)/g, "$1").replaceAll("%%", "%").replaceAll("$$", "$");
}

/** The systemd user unit, the Linux twin of `renderWebPlist`. Output goes to the same log files. */
export function renderWebUnit(deps: LaunchDeps, port: number | null): string {
  const logs = join(deps.golemHome, "logs");
  const home = deps.golemHome.replaceAll("%", "%%");
  return [
    "[Unit]",
    "Description=golem web page",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${webProgram(deps.execPath, port).map(quoteUnit).join(" ")}`,
    "WorkingDirectory=%h",
    `Environment=${quoteUnit(`GOLEM_HOME=${home}`)}`,
    "Restart=always",
    `RestartSec=${THROTTLE_SECONDS}`,
    `StandardOutput=append:${join(logs, "web.stdout.log")}`,
    `StandardError=append:${join(logs, "web.stderr.log")}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** `ExecStart` of a unit this module wrote, or null when it has none. */
export function unitProgram(text: string): string[] | null {
  const line = /^ExecStart=(.*)$/m.exec(text);
  if (line === null) return null;
  const parts = [...(line[1] ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => unquoteUnit(m[1] ?? ""));
  return parts.length > 0 ? parts : null;
}

/** The command the job file names, whichever service manager wrote it. */
export function jobProgram(deps: Pick<LaunchDeps, "service">, text: string): string[] | null {
  return deps.service === "systemd" ? unitProgram(text) : plistProgram(text);
}

/** The service manager has the job loaded (launchd) or running (systemd). */
export function jobLoaded(deps: LaunchDeps): boolean {
  if (deps.service === "systemd") return deps.systemctl(["is-active", "--quiet", WEB_UNIT]).ok;
  return deps.launchctl(["print", target(deps)]).ok;
}

/** Swaps the running gateway for a new one. False when the job is not loaded. */
export function kickstart(deps: LaunchDeps): boolean {
  if (!jobLoaded(deps)) return false;
  if (deps.service === "systemd") return deps.systemctl(["restart", WEB_UNIT]).ok;
  return deps.launchctl(["kickstart", "-k", target(deps)]).ok;
}

export interface JobResult {
  ok: boolean;
  /** What to print on stdout. */
  out: string[];
  /** What to print on stderr. */
  err: string[];
}

export const RUNTIME_REFUSAL =
  "golem web install needs the installed golem binary; this one runs through bun or node from a checkout";

/** True when the program is a JS runtime (a checkout run through bun or node), not the compiled `golem`. */
export function runsOnRuntime(execPath: string): boolean {
  return /^(bun|node|nodejs|deno)(\.exe)?$/i.test(basename(execPath));
}

export const INSTALLED_LINE = "golem web: the page now starts at login · golem opens it";
export const NOT_INSTALLED_LINE = "the web service is not installed";

function failed(command: string, result: Launched): string {
  return `${command} failed${result.output.length > 0 ? `: ${result.output}` : ""}`;
}

/** Reloads and bootstraps the launchd job. Returns the failure line, or null. */
function bootstrapJob(deps: LaunchDeps, plist: string): string | null {
  if (jobLoaded(deps)) deps.launchctl(["bootout", target(deps)]);
  const booted = deps.launchctl(["bootstrap", `gui/${deps.uid}`, plist]);
  return booted.ok ? null : failed("launchctl bootstrap", booted);
}

/** Enables and starts the systemd unit; restarts it when it already runs. Returns the failure line, or null. */
function enableUnit(deps: LaunchDeps): string | null {
  const wasLoaded = jobLoaded(deps);
  const steps = [["daemon-reload"], ["enable", "--now", WEB_UNIT], ...(wasLoaded ? [["restart", WEB_UNIT]] : [])];
  for (const args of steps) {
    const result = deps.systemctl(args);
    if (!result.ok) return failed(`systemctl --user ${args[0] ?? ""}`, result);
  }
  return null;
}

/** Writes the job file and starts the job. Reloads it when it is already loaded. */
export async function installWebJob(deps: LaunchDeps, port: number | null): Promise<JobResult> {
  if (deps.service === "none") {
    return { ok: false, out: [], err: ["golem web install needs launchd (macOS) or systemd (Linux)"] };
  }
  if (runsOnRuntime(deps.execPath)) {
    return { ok: false, out: [], err: [RUNTIME_REFUSAL] };
  }
  const plist = webPlistPath(deps);
  try {
    mkdirSync(join(deps.golemHome, "logs"), { recursive: true, mode: 0o700 });
    mkdirSync(dirname(plist), { recursive: true });
    const text = deps.service === "systemd" ? renderWebUnit(deps, port) : renderWebPlist(deps, port);
    writeFileSync(plist, text, { mode: 0o600 });
    chmodSync(plist, 0o600);
  } catch (error) {
    return { ok: false, out: [], err: [`golem web install: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const failure = deps.service === "systemd" ? enableUnit(deps) : bootstrapJob(deps, plist);
  if (failure !== null) return { ok: false, out: [], err: [failure] };
  const live = await deps.liveGateway();
  const out = [INSTALLED_LINE];
  if (live !== null) {
    out.unshift(`a gateway already runs on port ${live.port} (pid ${live.pid}); the job starts when it stops`);
  }
  return { ok: true, out, err: [] };
}

/** Unloads the job and deletes the plist. `run/` and the logs stay. */
export function uninstallWebJob(deps: LaunchDeps): JobResult {
  if (deps.service === "none") {
    return { ok: false, out: [], err: ["golem web uninstall needs launchd (macOS) or systemd (Linux)"] };
  }
  const systemd = deps.service === "systemd";
  const plist = webPlistPath(deps);
  if (systemd ? existsSync(plist) : jobLoaded(deps)) {
    const gone = systemd ? deps.systemctl(["disable", "--now", WEB_UNIT]) : deps.launchctl(["bootout", target(deps)]);
    if (!gone.ok) {
      return { ok: false, out: [], err: [failed(systemd ? "systemctl --user disable" : "launchctl bootout", gone)] };
    }
  }
  if (!existsSync(plist)) return { ok: true, out: [], err: [NOT_INSTALLED_LINE] };
  unlinkSync(plist);
  if (systemd) deps.systemctl(["daemon-reload"]);
  return { ok: true, out: [], err: [] };
}

/**
 * After the daemon restarted: restarts the web job when its plist exists, so an installed app
 * never shows an old page. Says nothing without the plist. A failure is one warning line, never
 * an error.
 */
export function restartWebWithDaemon(
  restartWebJob: () => Promise<boolean>,
  hasPlist: () => boolean,
  warn: (line: string) => void,
): Promise<void> {
  if (!hasPlist()) return Promise.resolve();
  return restartWebJob().then(
    (restarted) => {
      if (!restarted) warn("golem web: the web service did not restart; run golem web install");
    },
    (error: unknown) => {
      warn(`golem web: the web service did not restart: ${error instanceof Error ? error.message : String(error)}`);
    },
  );
}
