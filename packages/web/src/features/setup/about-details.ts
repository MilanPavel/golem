import type { SetupStatusResult } from "../../store/models.ts";

type Install = NonNullable<SetupStatusResult["install"]>;

/** What the desktop app tells the page about itself (it sets `window.__GOLEM_APP__` before the page loads). */
export type DesktopFacts = {
  version: string;
  /** "macOS 15.1 · Apple M2", when the app could tell. */
  computer: string | null;
};

/** The app's facts, or null in a browser, in `golem web`, or when the value is not what we expect. */
export function readDesktopFacts(source: unknown = (globalThis as { __GOLEM_APP__?: unknown }).__GOLEM_APP__): DesktopFacts | null {
  if (typeof source !== "object" || source === null) return null;
  const { version, computer } = source as Record<string, unknown>;
  if (typeof version !== "string" || version === "") return null;
  return { version: version.replace(/^v/, ""), computer: typeof computer === "string" && computer !== "" ? computer : null };
}

export type Details = {
  version: string;
  install: Install | null | undefined;
  app: DesktopFacts | null;
  dataFolder: string | null;
};

/** True when the app and the daemon run different versions, so both are worth showing. */
export function appDiffers(app: DesktopFacts | null, version: string): boolean {
  return app !== null && version !== "" && app.version !== version;
}

/** The golem command: installed when the daemon found a `golem` on the PATH. Null when it sent no install facts. */
export function commandState(install: Install | null | undefined): "installed" | "not installed" | null {
  if (install == null) return null;
  return install.binary === null || install.binary === undefined ? "not installed" : "installed";
}

/** The plain text "Copy details" puts on the clipboard, for a bug report. */
export function detailsText({ version, install, app, dataFolder }: Details): string {
  const lines = [appDiffers(app, version) && app !== null ? `app ${app.version} · golem ${version}` : `golem ${version}`];
  if (install != null) lines.push(`Installed as: ${install.method}`);
  if (dataFolder !== null) lines.push(`Data folder: ${dataFolder}`);
  if (app?.computer != null) lines.push(`Computer: ${app.computer}`);
  const command = commandState(install);
  if (command !== null) lines.push(`golem command: ${command}${install?.binary == null ? "" : ` (${install.binary})`}`);
  return lines.join("\n");
}
