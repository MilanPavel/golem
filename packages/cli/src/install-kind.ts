import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

/** The marker file the desktop app's build writes into the release tree's `libexec/`. */
export const INSTALL_KIND_MARKER = "install-kind";

/**
 * True when `execPath` (`<tree>/bin/golem`) is in the desktop app's release tree: inside
 * `<name>.app/Contents/Resources/`, or next to a `libexec/install-kind` file that says `app`.
 * The daemon decides the same way (`golem/install_info.py`).
 */
export function isAppTree(execPath: string, read: (file: string) => string = (file) => readFileSync(file, "utf8")): boolean {
  const parts = execPath.split(path.sep);
  for (let index = 0; index + 2 < parts.length; index += 1) {
    if (parts[index]?.endsWith(".app") && parts[index + 1] === "Contents" && parts[index + 2] === "Resources") {
      return true;
    }
  }
  try {
    const marker = path.join(path.dirname(path.dirname(execPath)), "libexec", INSTALL_KIND_MARKER);
    return read(marker).trim() === "app";
  } catch {
    return false;
  }
}

/** `isAppTree` for the running `golem` program. */
export function runningFromApp(): boolean {
  try {
    return isAppTree(realpathSync(process.execPath));
  } catch {
    return false;
  }
}
