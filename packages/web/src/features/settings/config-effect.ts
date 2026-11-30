/** When a changed setting of `config.toml` takes effect, by the part of the file it is in (docs/guide/settings.md). */
const WHEN: Record<string, string> = {
  default_model: "at the next model call",
  models: "at the next model call",
  providers: "at the next model call",
  rule: "at the next tool call",
  trusted_projects: "at the next tool call",
  shell: "at the next tool call",
  web: "at the next tool call",
  permissions: "at the next tool call",
  skills: "when the file changes",
  mcp: "when the file changes: golem starts, stops or restarts the servers that changed",
};

/** One part of the file: a key before the first table, or all the tables that start with one name. */
type Part = { body: string[]; label: string };

const HEADER = /^\s*(\[\[?)\s*([A-Za-z0-9_-]+)/;
const KEY = /^([A-Za-z0-9_-]+)\s*=/;

/** The file by part. Comments and blank lines do not count. */
function partsOf(text: string): Map<string, Part> {
  const parts = new Map<string, Part>();
  let current: string | null = null;
  let inTable = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const header = HEADER.exec(line);
    if (header?.[2] !== undefined) {
      inTable = true;
      current = header[2];
      if (!parts.has(current)) parts.set(current, { body: [], label: header[1] === "[[" ? `[[${current}]]` : `[${current}]` });
    } else if (!inTable) {
      const key = KEY.exec(line)?.[1];
      if (key !== undefined) {
        current = key;
        if (!parts.has(key)) parts.set(key, { body: [], label: key });
      }
    }
    if (current !== null) parts.get(current)?.body.push(trimmed);
  }
  return parts;
}

/** What a save changed, grouped by when it takes effect. Names the daemon lists in `restart` (read only when it starts) are left out. */
export function effectsOfChange(before: string, after: string, restart: readonly string[]): { when: string; names: string[] }[] {
  const old = partsOf(before);
  const now = partsOf(after);
  const groups = new Map<string, string[]>();
  for (const name of new Set([...old.keys(), ...now.keys()])) {
    const when = WHEN[name];
    if (when === undefined || restart.includes(name)) continue;
    if (old.get(name)?.body.join("\n") === now.get(name)?.body.join("\n")) continue;
    const label = (now.get(name) ?? old.get(name))?.label ?? name;
    groups.set(when, [...(groups.get(when) ?? []), label]);
  }
  return [...groups].map(([when, names]) => ({ when, names }));
}
