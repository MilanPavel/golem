import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Draft } from "./edit.ts";

/**
 * Pictures and files in the composer. A file is one token in the draft, such as `[shot.png]`, that
 * backspace removes whole and that never reaches the model as text: the file goes by its id in
 * `message.send`. A pasted or dropped path, an `@path` and the clipboard picture make one. The
 * daemon reads the path itself (`file.add_path`), so no bytes go through the socket.
 */

/** What the daemon says of a kept file (the part of `FileInfo` the composer uses). */
export type KeptFile = { id: string; name: string; mime: string; size: number };

export type FileEntry = {
  token: string;
  path: string;
  name: string;
  status: "uploading" | "ready" | "refused";
  picture: boolean;
  file?: KeptFile;
  reason?: string;
};

/** The files behind the tokens of the draft, by token. */
export type DraftFiles = ReadonlyMap<string, FileEntry>;

export const noFiles: DraftFiles = new Map();

const PICTURE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff"]);

/** True for a name that is a picture by its extension. */
export function isPictureName(name: string): boolean {
  return PICTURE_EXTENSIONS.has(extname(name).toLowerCase());
}

/** The token for `name`: `[shot.png]`, and `[shot.png #2]` when the draft already has that one. */
export function fileToken(files: DraftFiles, name: string): string {
  const clean = name.replace(/[[\]\n\r]/g, "_");
  let token = `[${clean}]`;
  for (let n = 2; files.has(token); n += 1) {
    token = `[${clean} #${n}]`;
  }
  return token;
}

/** `files` with a new entry for `path`, and the entry, whose token stands for it in the draft. */
export function addEntry(files: DraftFiles, path: string): { files: DraftFiles; entry: FileEntry } {
  const name = basename(path);
  const entry: FileEntry = {
    token: fileToken(files, name),
    path,
    name,
    status: "uploading",
    picture: isPictureName(name),
  };
  return { files: new Map(files).set(entry.token, entry), entry };
}

/** `files` with the entry of `token` changed. */
export function updateEntry(files: DraftFiles, token: string, change: Partial<FileEntry>): DraftFiles {
  const entry = files.get(token);
  if (entry === undefined) {
    return files;
  }
  return new Map(files).set(token, { ...entry, ...change });
}

/** The entries whose token is still in `text`, in the order they stand there. */
export function liveEntries(text: string, files: DraftFiles): FileEntry[] {
  const found: { at: number; entry: FileEntry }[] = [];
  for (const entry of files.values()) {
    const at = text.indexOf(entry.token);
    if (at >= 0) {
      found.push({ at, entry });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((one) => one.entry);
}

/** `text` without the file tokens and the space that stood before each. */
export function withoutTokens(text: string, files: DraftFiles): string {
  let out = text;
  for (const token of files.keys()) {
    out = out.split(` ${token}`).join("").split(token).join("");
  }
  return out.replace(/^[ \t]+/, "").replace(/[ \t]{2,}/g, " ").trim();
}

/** Backspace right after a file token removes all of it, or null when the cursor is not after one. */
export function deleteFileToken(draft: Draft, files: DraftFiles): Draft | null {
  const before = draft.text.slice(0, draft.cursor);
  for (const token of files.keys()) {
    if (before.endsWith(token)) {
      const at = draft.cursor - token.length;
      return { text: draft.text.slice(0, at) + draft.text.slice(draft.cursor), cursor: at };
    }
  }
  return null;
}

/* Paths */

/** Split a paste the way a shell would: spaces separate words, quotes and backslashes keep them together. */
export function shellWords(text: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let open = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        i += 1;
        word += text.charAt(i);
      } else {
        word += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      open = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      word += text.charAt(i);
      open = true;
    } else if (/\s/.test(ch)) {
      if (open || word !== "") {
        words.push(word);
      }
      word = "";
      open = false;
    } else {
      word += ch;
      open = true;
    }
  }
  if (quote !== null) {
    return null;
  }
  if (open || word !== "") {
    words.push(word);
  }
  return words;
}

/** A path as written: `~/x`, `file:///x`, or absolute. Null for anything else. */
function literalPath(word: string, home: string): string | null {
  if (word.startsWith("file://")) {
    try {
      return fileURLToPath(word);
    } catch {
      return null;
    }
  }
  if (word === "~" || word.startsWith("~/")) {
    return join(home, word.slice(1));
  }
  return isAbsolute(word) ? word : null;
}

export type PathDeps = {
  /** True when `path` is a regular file. */
  isFile: (path: string) => boolean;
  home?: string;
};

/**
 * The pictures a paste names, or null when it is text. The path of any other file stays text, so
 * the model gets the path; those files come in through `@path`. A terminal pastes a dropped file as its path,
 * maybe quoted or with backslashes before the spaces, several of them one after another. Every
 * word has to be a picture that exists: a sentence that happens to hold a path stays text.
 */
export function pastedPaths(text: string, deps: PathDeps): string[] | null {
  const trimmed = text.replace(/\r\n?/g, "\n").trim();
  if (trimmed === "") {
    return null;
  }
  const home = deps.home ?? homedir();
  const whole = literalPath(trimmed, home);
  if (whole !== null && deps.isFile(whole)) {
    if (!isPictureName(whole)) {
      return null;
    }
    // An unquoted path with spaces in it, pasted as it is.
    return [whole];
  }
  const words = shellWords(trimmed);
  if (words === null || words.length === 0) {
    return null;
  }
  const paths: string[] = [];
  for (const word of words) {
    const path = literalPath(word, home);
    if (path === null || !isPictureName(path) || !deps.isFile(path)) {
      return null;
    }
    paths.push(path);
  }
  return paths;
}

export type Mention = { start: number; end: number; path: string };

/**
 * The `@path` words of a draft that name a file: `@/Users/me/shot.png`, `@~/shot.png`, `@./shot.png`,
 * `@../shot.png`. A plain `@name` stays a data source, and an `@path` of a file that is not there
 * stays text.
 */
export function mentionedPaths(text: string, cwd: string, deps: PathDeps): Mention[] {
  const home = deps.home ?? homedir();
  const found: Mention[] = [];
  const pattern = /(^|\s)@((?:\\ |[^\s])+)/g;
  for (const match of text.matchAll(pattern)) {
    const word = match[2] ?? "";
    const raw = word.replace(/\\ /g, " ");
    if (!/^(\/|~\/|\.\.?\/)/.test(raw)) {
      continue;
    }
    const path = raw.startsWith("~/") ? join(home, raw.slice(1)) : resolve(cwd, raw);
    if (deps.isFile(path)) {
      const start = match.index + (match[1] ?? "").length;
      found.push({ start, end: start + 1 + word.length, path });
    }
  }
  return found;
}

/** `text` with each mention swapped for the absolute path it names, so the model knows where the file is. */
export function replaceMentions(text: string, mentions: readonly Mention[]): string {
  let out = "";
  let at = 0;
  for (const mention of mentions) {
    out += text.slice(at, mention.start) + mention.path;
    at = mention.end;
  }
  return out + text.slice(at);
}

/* The hint line */

/** "290 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1000) {
    return `${bytes} B`;
  }
  return bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The line under the composer while the draft holds files: how many, what is still going in, and
 * each one golem refused with its reason. It informs; sending the rest still works. Null when the
 * draft has no file.
 */
export function filesHint(entries: readonly FileEntry[]): string | null {
  if (entries.length === 0) {
    return null;
  }
  const kept = entries.filter((entry) => entry.status !== "refused");
  const pictures = kept.filter((entry) => entry.picture).length;
  const others = kept.length - pictures;
  const line: string[] = [];
  const counts: string[] = [];
  if (pictures > 0) {
    counts.push(count(pictures, "picture", "pictures"));
  }
  if (others > 0) {
    counts.push(count(others, "file", "files"));
  }
  if (counts.length > 0) {
    line.push(counts.join(", "));
  }
  const uploading = entries.filter((entry) => entry.status === "uploading").length;
  if (uploading > 0) {
    line.push(`${uploading} still going in`);
  }
  for (const entry of entries) {
    if (entry.status === "refused") {
      line.push(`${entry.name} was not taken: ${entry.reason ?? "golem could not read it"}`);
    }
  }
  return line.join(" · ");
}

/* The transcript */

/** A short mark for the kind of a file: `IMG`, or its extension in capitals. */
export function fileMark(name: string, mime?: string): string {
  if (mime?.startsWith("image/") === true || isPictureName(name)) {
    return "IMG";
  }
  const ext = extname(name).slice(1).toUpperCase();
  return ext === "" ? "FILE" : ext.slice(0, 4);
}

/** The row under a sent message for one file: mark, name, size. */
export function fileRow(file: { name: string; mime?: string; size: number }): string {
  return `[${fileMark(file.name, file.mime)}] ${file.name} · ${sizeText(file.size)}`;
}

/* Upload */

export type UploadClient = { addFilePath: (path: string, sessionId?: string) => Promise<KeptFile> };

export type UploadDeps = {
  platform?: NodeJS.Platform;
  /** Make a smaller copy of the picture at `path` and give its path, or null when it cannot. */
  shrink?: (path: string) => Promise<string | null>;
};

/** What a refusal says: the daemon's own words, and the limit it names. */
function reasonOf(error: unknown): { reason: string; limit: string | null } {
  const data = (error as { data?: Record<string, unknown> | null }).data ?? null;
  const limit = typeof data?.["limit"] === "string" ? data["limit"] : null;
  const message = error instanceof Error ? error.message : String(error);
  return { reason: message, limit };
}

/** `sips -Z 2048`: a copy of a picture no side of which is longer than 2048 pixels. */
export async function sipsShrink(path: string): Promise<string | null> {
  let dir: string;
  try {
    dir = await mkdtemp(join(tmpdir(), "golem-pic-"));
  } catch {
    return null;
  }
  const out = join(dir, basename(path));
  return new Promise<string | null>((done) => {
    execFile("sips", ["-Z", "2048", path, "--out", out], { timeout: 30_000 }, (error) => {
      if (error === null) {
        done(out);
      } else {
        void rm(dir, { recursive: true, force: true });
        done(null);
      }
    });
  });
}

export type UploadResult = { ok: true; file: KeptFile } | { ok: false; reason: string };

/**
 * Hand the path to the daemon. The daemon does not shrink a picture, so on a Mac a picture it
 * refuses for its size or pixels is shrunk with `sips` and tried once more. A refusal comes back
 * with the daemon's reason; it is never thrown.
 */
export async function uploadPath(
  client: UploadClient,
  path: string,
  sessionId: string | undefined,
  deps: UploadDeps = {},
): Promise<UploadResult> {
  try {
    return { ok: true, file: await client.addFilePath(path, sessionId) };
  } catch (error) {
    const first = reasonOf(error);
    const sizeLimit = first.limit === "max_file_mb" || first.limit === "max_pixels";
    if (!sizeLimit || !isPictureName(path) || (deps.platform ?? process.platform) !== "darwin") {
      return { ok: false, reason: first.reason };
    }
    const smaller = await (deps.shrink ?? sipsShrink)(path);
    if (smaller === null) {
      return { ok: false, reason: first.reason };
    }
    try {
      return { ok: true, file: await client.addFilePath(smaller, sessionId) };
    } catch (again) {
      return { ok: false, reason: reasonOf(again).reason };
    } finally {
      await rm(dirname(smaller), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/* The clipboard picture */

export type ClipboardPictureDeps = {
  platform?: NodeJS.Platform;
  /** Run `osascript` with these arguments. Rejects when it fails. */
  run?: (args: string[]) => Promise<void>;
  tmp?: () => Promise<string>;
};

function runOsascript(args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    execFile("osascript", args, { timeout: 10_000 }, (error) => (error === null ? done() : fail(error)));
  });
}

/**
 * The picture on the clipboard, written to a temporary file, on a Mac. `osascript` reads the
 * clipboard as PNG, so nothing else needs installing. Null when there is no picture or this is
 * not a Mac. The caller removes `dir` once the daemon has its copy.
 */
export async function clipboardPicture(deps: ClipboardPictureDeps = {}): Promise<{ path: string; dir: string } | null> {
  if ((deps.platform ?? process.platform) !== "darwin") {
    return null;
  }
  const dir = await (deps.tmp ?? (() => mkdtemp(join(tmpdir(), "golem-clip-"))))();
  const path = join(dir, "picture.png");
  try {
    await (deps.run ?? runOsascript)([
      "-e",
      `set f to open for access POSIX file "${path}" with write permission`,
      "-e",
      "try",
      "-e",
      "write (the clipboard as «class PNGf») to f",
      "-e",
      "close access f",
      "-e",
      "on error",
      "-e",
      "close access f",
      "-e",
      "error number -128",
      "-e",
      "end try",
    ]);
    return { path, dir };
  } catch {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return null;
  }
}
