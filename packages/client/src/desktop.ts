import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * The desktop's own programs: the one that opens an address or a folder, the one that
 * copies to the clipboard, and which service manager keeps a job running. Every OS
 * check of the TypeScript side lives here, so 8.2 (Linux) and 8.3 (Windows) change one file.
 * The platform is an argument, so a test pins the system it asserts about.
 */

/** A program and its arguments. */
export type Program = { command: string; args: string[] };

/** The program that opens `target` (an address or a path) in the desktop's default app. */
export function openProgram(target: string, platform: NodeJS.Platform = process.platform): Program {
  if (platform === "darwin") return { command: "open", args: [target] };
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", target] };
  return { command: "xdg-open", args: [target] };
}

/** The program that shows `file` in the file manager: Finder selects it, others open its folder. */
export function revealProgram(file: string, platform: NodeJS.Platform = process.platform): Program {
  if (platform === "darwin") return { command: "open", args: ["-R", file] };
  if (platform === "win32") return { command: "explorer", args: [`/select,${file}`] };
  return { command: "xdg-open", args: [path.dirname(file)] };
}

/** True when `target` is an address a browser may open. */
export function isWebAddress(target: string): boolean {
  return /^https?:\/\//.test(target);
}

/**
 * Run a program detached and silent. Best effort: `onError` hears a program that is
 * missing or cannot start, and the caller shows the address anyway.
 */
export function launch(program: Program, onError: () => void = () => undefined): void {
  try {
    const child = spawn(program.command, program.args, { stdio: "ignore", detached: true });
    child.on("error", onError);
    child.unref();
  } catch {
    onError();
  }
}

/** Open a web address in the default browser. Anything else is ignored. */
export function openUrl(url: string, platform: NodeJS.Platform = process.platform): void {
  if (!isWebAddress(url)) return;
  launch(openProgram(url, platform));
}

/** A program on `PATH`, as a full path, or null. */
export function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
): string | null {
  for (const dir of (env["PATH"] ?? "").split(path.delimiter)) {
    if (dir === "") continue;
    const file = path.join(dir, name);
    if (exists(file)) return file;
  }
  return null;
}

/**
 * The program that reads text on stdin and puts it on the clipboard, or null when
 * there is none. `exists` answers for a full path, so a test fakes the machine.
 */
export function clipboardProgram(
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = existsSync,
  env: NodeJS.ProcessEnv = process.env,
): Program | null {
  if (platform === "darwin") return exists("/usr/bin/pbcopy") ? { command: "/usr/bin/pbcopy", args: [] } : null;
  if (platform === "win32") return { command: "clip.exe", args: [] };
  const wayland = (env["WAYLAND_DISPLAY"] ?? "") !== "";
  const choices: Program[] = [
    ...(wayland ? [{ command: "wl-copy", args: [] }] : []),
    { command: "xclip", args: ["-selection", "clipboard"] },
    { command: "wl-copy", args: [] },
  ];
  for (const choice of choices) {
    if (findOnPath(choice.command, env, exists) !== null) return choice;
  }
  return null;
}

/** The service manager that keeps a per-user job running: launchd on macOS, systemd (--user) on Linux, an `HKCU` Run value on Windows (ADR-067), none elsewhere. */
export function serviceManager(platform: NodeJS.Platform = process.platform): "launchd" | "systemd" | "run-key" | "none" {
  if (platform === "darwin") return "launchd";
  if (platform === "win32") return "run-key";
  return platform === "linux" ? "systemd" : "none";
}
