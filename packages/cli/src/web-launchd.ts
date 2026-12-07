import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { serviceManager } from "@golem/client/node";
import { dirname, isAbsolute, join, sep } from "node:path";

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
  /** `reg.exe` with these arguments (Windows: the `HKCU` Run value of the job). */
  reg(args: string[]): Launched;
  /** Starts the program now, detached, with no window (Windows: the Run value starts only at logon). */
  startNow(program: string[]): void;
}

/** The `HKCU` key whose values Windows starts at logon, and the web job's value in it (ADR-067). */
export const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const WEB_VALUE = "GolemWeb";

function run(command: string, args: string[]): Launched {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error !== undefined) return { ok: false, output: `${command} not found` };
  return { ok: result.status === 0, output: `${result.stderr ?? ""}${result.stdout ?? ""}`.trim() };
}

function startDetached(program: string[]): void {
  const [command, ...args] = program;
  if (command === undefined) return;
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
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
    reg: (args) => run("reg", args),
    startNow: startDetached,
  };
}

/** The file that holds the job: the plist on macOS, the unit on Linux. Windows keeps a registry value instead. */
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

/** One word of a Windows command line, quoted the way `CommandLineToArgvW` reads it back. */
function quoteWindows(word: string): string {
  if (word !== "" && !/[\s"]/.test(word)) return word;
  const escaped = word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

/** A Run value back into its words, with the quote rules `CommandLineToArgvW` uses. */
export function splitWindowsCommand(command: string): string[] {
  const words: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  let slashes = 0;
  for (const char of command) {
    if (char === "\\") {
      slashes += 1;
      continue;
    }
    if (char === '"') {
      current += "\\".repeat(Math.floor(slashes / 2));
      if (slashes % 2 === 1) current += '"';
      else quoted = !quoted;
      slashes = 0;
      started = true;
      continue;
    }
    current += "\\".repeat(slashes);
    slashes = 0;
    if ((char === " " || char === "\t") && !quoted) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  current += "\\".repeat(slashes);
  if (started) words.push(current);
  return words;
}

/** The Run value the web job writes: its command line. */
export function renderWebRunValue(deps: LaunchDeps, port: number | null): string {
  return webProgram(deps.execPath, port).map(quoteWindows).join(" ");
}

/** The command of the web job's Run value, or null when there is none. */
export function runValueProgram(deps: LaunchDeps): string[] | null {
  const found = deps.reg(["query", RUN_KEY, "/v", WEB_VALUE]);
  if (!found.ok) return null;
  const line = new RegExp(`^\\s*${WEB_VALUE}\\s+REG_(?:EXPAND_)?SZ\\s+(.*?)\\s*$`, "m").exec(found.output);
  if (line === null) return null;
  const words = splitWindowsCommand(line[1] ?? "");
  return words.length > 0 ? words : null;
}

/** The web job is installed: its plist or unit exists, or its Run value does. */
export function jobInstalled(deps: LaunchDeps): boolean {
  if (deps.service === "run-key") return runValueProgram(deps) !== null;
  return existsSync(webPlistPath(deps));
}

/** The command the job file names, whichever service manager wrote it. */
export function jobProgram(deps: Pick<LaunchDeps, "service">, text: string): string[] | null {
  return deps.service === "systemd" ? unitProgram(text) : plistProgram(text);
}

/** The service manager has the job loaded (launchd), running (systemd), or registered (Run value). */
export function jobLoaded(deps: LaunchDeps): boolean {
  if (deps.service === "run-key") return runValueProgram(deps) !== null;
  if (deps.service === "systemd") return deps.systemctl(["is-active", "--quiet", WEB_UNIT]).ok;
  return deps.launchctl(["print", target(deps)]).ok;
}

/** Swaps the running gateway for a new one. False when the job is not loaded. */
export function kickstart(deps: LaunchDeps): boolean {
  if (!jobLoaded(deps)) return false;
  // Nothing supervises a Run value: it cannot be swapped in place, so the next login starts the new page.
  if (deps.service === "run-key") return false;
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
  return /^(bun|node|nodejs|deno)(\.exe)?$/i.test(execPath.split(/[\\/]/).pop() ?? "");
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

/** Windows: writes the Run value, and starts the page now unless one already runs. */
async function installRunValue(deps: LaunchDeps, port: number | null): Promise<JobResult> {
  try {
    mkdirSync(join(deps.golemHome, "logs"), { recursive: true });
  } catch (error) {
    return { ok: false, out: [], err: [`golem web install: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const added = deps.reg(["add", RUN_KEY, "/v", WEB_VALUE, "/t", "REG_SZ", "/d", renderWebRunValue(deps, port), "/f"]);
  if (!added.ok) return { ok: false, out: [], err: [failed("reg add", added)] };
  const live = await deps.liveGateway();
  if (live !== null) {
    return {
      ok: true,
      out: [`a gateway already runs on port ${live.port} (pid ${live.pid}); the job starts at the next login`, INSTALLED_LINE],
      err: [],
    };
  }
  deps.startNow(webProgram(deps.execPath, port));
  return { ok: true, out: [INSTALLED_LINE], err: [] };
}

/** Writes the job file and starts the job. Reloads it when it is already loaded. */
export async function installWebJob(deps: LaunchDeps, port: number | null): Promise<JobResult> {
  if (deps.service === "none") {
    return { ok: false, out: [], err: ["golem web install needs launchd (macOS), systemd (Linux) or Windows"] };
  }
  if (runsOnRuntime(deps.execPath)) {
    return { ok: false, out: [], err: [RUNTIME_REFUSAL] };
  }
  if (deps.service === "run-key") return installRunValue(deps, port);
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
    return { ok: false, out: [], err: ["golem web uninstall needs launchd (macOS), systemd (Linux) or Windows"] };
  }
  if (deps.service === "run-key") {
    if (runValueProgram(deps) === null) return { ok: true, out: [], err: [NOT_INSTALLED_LINE] };
    const gone = deps.reg(["delete", RUN_KEY, "/v", WEB_VALUE, "/f"]);
    return gone.ok ? { ok: true, out: [], err: [] } : { ok: false, out: [], err: [failed("reg delete", gone)] };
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
