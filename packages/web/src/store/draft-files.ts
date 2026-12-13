import type { PageClient } from "./page.ts";
import type { DraftFile, Drafts } from "./drafts.ts";
import { isPicture, preparePicture, type Prepared } from "./picture.ts";

/** The most files one message takes. */
export const MAX_FILES = 10;

export type DraftFilesStore = {
  /** Reads, shrinks and uploads each picture, with a chip in the draft of `key` all the way. Never rejects: a failure is a failed chip. */
  add(key: string, files: readonly File[]): void;
  /** Keeps each file at a path on this machine with `file.add_path` (the desktop app's drop): a chip all the way, and a refused path is a failed chip with the daemon's reason. Never rejects. */
  addPaths(key: string, paths: readonly string[]): void;
  /** A large paste as a text file: a tile with the text kept for the preview, the dialog and the pencil. `language` is set for a paste from a code editor. It uploads as any file does. */
  addPasted(key: string, text: string, language?: string): void;
  /** Uploads a failed chip again. */
  retry(key: string, id: string): void;
  /** Takes a chip out of the draft and forgets its bytes. */
  remove(key: string, id: string): void;
  /** Takes chips out of the draft, because a send holds them; the previews stay valid for `restore`. */
  setAside(key: string, ids: readonly string[]): void;
  /** Puts chips back in front of the others, after a send failed. */
  restore(key: string, files: readonly DraftFile[]): void;
  /** Forgets the chips of a send that worked. */
  release(files: readonly DraftFile[]): void;
  /** Resolves with the chips of the draft once none is uploading. */
  settled(key: string): Promise<readonly DraftFile[]>;
};

/** Lines of a small file that is text; null for a big one, or one with a zero byte in it. */
export function countLines(data: Uint8Array): number | null {
  if (data.length === 0 || data.length >= 1_000_000 || data.includes(0)) return null;
  let lines = 1;
  for (const byte of data) if (byte === 10) lines += 1;
  return data[data.length - 1] === 10 ? lines - 1 : lines;
}

/** More than this many lines or characters in a paste make a tile instead of text in the box. */
export const PASTE_TILE_LINES = 100;
export const PASTE_TILE_CHARS = 6_000;

/** Whether a pasted text is too large for the message box. Line breaks are normalised first. */
export function isLargePaste(text: string): boolean {
  if (text.length > PASTE_TILE_CHARS) return true;
  let lines = 1;
  for (const char of text.replace(/\n+$/, "")) if (char === "\n") lines += 1;
  return lines > PASTE_TILE_LINES;
}

/** The file extension for the language a code editor named; text for anything else. */
const EXTENSIONS: Record<string, string> = {
  typescript: "ts", ts: "ts", typescriptreact: "tsx", tsx: "tsx", javascript: "js", js: "js", javascriptreact: "jsx", jsx: "jsx",
  python: "py", py: "py", rust: "rs", rs: "rs", go: "go", java: "java", kotlin: "kt", swift: "swift", c: "c", cpp: "cpp", "c++": "cpp",
  csharp: "cs", ruby: "rb", php: "php", bash: "sh", sh: "sh", shell: "sh", shellscript: "sh", zsh: "sh", sql: "sql", html: "html", css: "css",
  json: "json", yaml: "yaml", yml: "yaml", toml: "toml", markdown: "md", md: "md", lua: "lua",
};

/** `pasted.ts`, then `pasted-2.ts`: the first free number among the names in the draft. */
export function pastedName(taken: readonly string[], language: string | undefined): string {
  const ext = (language === undefined ? undefined : EXTENSIONS[language.toLowerCase()]) ?? "txt";
  const used = new Set(taken.map((name) => /^pasted(?:-(\d+))?\./i.exec(name)).flatMap((match) => (match === null ? [] : [Number(match[1] ?? "1")])));
  let n = 1;
  while (used.has(n)) n += 1;
  return n === 1 ? `pasted.${ext}` : `pasted-${n}.${ext}`;
}

function decode(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

type Prepare = (file: File) => Promise<Prepared>;

/** The pictures of the drafts: they upload while the person types, and the upload goes on when they leave the page of the draft. */
export function createDraftFiles(client: Pick<PageClient, "uploadFile" | "addFilePath">, drafts: Drafts, prepare: Prepare = preparePicture): DraftFilesStore {
  let counter = 0;
  const bytes = new Map<string, { name: string; data: Uint8Array }>();
  const paths = new Map<string, string>();

  function files(key: string): readonly DraftFile[] {
    return drafts.get(key).files;
  }
  function change(key: string, id: string, patch: Partial<DraftFile>): void {
    // A chip removed while it worked stays removed.
    if (!files(key).some((file) => file.id === id)) return;
    drafts.setFiles(key, files(key).map((file) => (file.id === id ? { ...file, ...patch } : file)));
  }
  function forget(file: DraftFile): void {
    bytes.delete(file.id);
    paths.delete(file.id);
    if (file.preview !== null && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(file.preview);
  }
  function fail(key: string, id: string, error: unknown): void {
    change(key, id, { status: "failed", reason: error instanceof Error && error.message !== "" ? error.message : "could not upload" });
  }

  async function upload(key: string, id: string): Promise<void> {
    const held = bytes.get(id);
    if (held === undefined) return;
    change(key, id, { status: "uploading", sent: 0, total: held.data.length, reason: null });
    try {
      const info = await client.uploadFile(held.data, held.name, (sent, total) => change(key, id, { sent, total }));
      change(key, id, { status: "done", fileId: info.id, sent: held.data.length });
    } catch (error) {
      fail(key, id, error);
    }
  }

  /** The last part of a path, whichever slash it uses. */
  function baseName(path: string): string {
    return path.split(/[\\/]/).filter((part) => part !== "").pop() ?? "file";
  }

  async function keepPath(key: string, id: string): Promise<void> {
    const path = paths.get(id);
    if (path === undefined) return;
    change(key, id, { status: "uploading", reason: null });
    try {
      const info = await client.addFilePath(path);
      const picture = info.mime.startsWith("image/");
      const dimensions = info.width != null && info.height != null ? `${info.width.toLocaleString("en-US")} × ${info.height.toLocaleString("en-US")}` : null;
      change(key, id, { status: "done", fileId: info.id, name: info.name, size: info.size, sent: info.size, total: info.size, dimensions, isFile: !picture });
    } catch (error) {
      fail(key, id, error);
    }
  }

  function startPath(key: string, path: string): void {
    counter += 1;
    const id = `f${counter}`;
    const chip: DraftFile = { id, name: baseName(path), size: 0, dimensions: null, status: "uploading", sent: 0, total: 0, fileId: null, reason: null, preview: null, isFile: true };
    if (files(key).length >= MAX_FILES) {
      drafts.setFiles(key, [...files(key), { ...chip, status: "failed", reason: `at most ${MAX_FILES} files in one message` }]);
      return;
    }
    drafts.setFiles(key, [...files(key), chip]);
    paths.set(id, path);
    void keepPath(key, id);
  }

  async function start(key: string, file: File, extra: Partial<DraftFile> = {}): Promise<void> {
    counter += 1;
    const id = `f${counter}`;
    const chip: DraftFile = { id, name: file.name === "" ? (isPicture(file) ? "image" : "file") : file.name, size: file.size, dimensions: null, status: "uploading", sent: 0, total: file.size, fileId: null, reason: null, preview: null, isFile: !isPicture(file), ...extra };
    if (files(key).length >= MAX_FILES) {
      drafts.setFiles(key, [...files(key), { ...chip, status: "failed", reason: `at most ${MAX_FILES} files in one message` }]);
      return;
    }
    drafts.setFiles(key, [...files(key), chip]);
    if (!isPicture(file)) {
      // A text or code file goes up as it is: the daemon reads it, or says why it cannot.
      let data: Uint8Array;
      try {
        data = new Uint8Array(await file.arrayBuffer());
      } catch (error) {
        fail(key, id, error);
        return;
      }
      if (!files(key).some((item) => item.id === id)) return;
      bytes.set(id, { name: chip.name, data });
      const lines = extra.lines !== undefined ? extra.lines : countLines(data);
      // A small text file keeps its text, so the tile can show it in a dialog without a fetch.
      const text = extra.text ?? (lines === null ? undefined : decode(data));
      change(key, id, { size: data.length, total: data.length, lines, ...(text === undefined ? {} : { text }) });
      await upload(key, id);
      return;
    }
    let ready: Prepared;
    try {
      ready = await prepare(file);
    } catch (error) {
      fail(key, id, error);
      return;
    }
    if (!files(key).some((item) => item.id === id)) {
      if (ready.preview !== null && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(ready.preview);
      return;
    }
    bytes.set(id, { name: ready.name, data: ready.bytes });
    const size = `${ready.width.toLocaleString("en-US")} × ${ready.height.toLocaleString("en-US")}`;
    change(key, id, { name: ready.name, size: ready.bytes.length, total: ready.bytes.length, dimensions: size, preview: ready.preview });
    await upload(key, id);
  }

  return {
    add(key, picked) {
      for (const file of picked) void start(key, file);
    },
    addPaths(key, picked) {
      for (const path of picked) startPath(key, path);
    },
    addPasted(key, text, language) {
      const name = pastedName(files(key).map((item) => item.name), language);
      const lines = text.replace(/\n+$/, "").split("\n").length;
      void start(key, new File([text], name, { type: "text/plain" }), { pasted: true, text, lines, ...(language === undefined ? {} : { fence: language }) });
    },
    retry(key, id) {
      const chip = files(key).find((file) => file.id === id);
      if (chip === undefined || chip.status !== "failed") return;
      if (paths.has(id)) {
        void keepPath(key, id);
        return;
      }
      if (bytes.has(id)) {
        void upload(key, id);
      } else {
        // The picture itself could not be read, so there is nothing to upload again.
        change(key, id, { status: "failed" });
      }
    },
    remove(key, id) {
      const chip = files(key).find((file) => file.id === id);
      if (chip === undefined) return;
      drafts.setFiles(key, files(key).filter((file) => file.id !== id));
      forget(chip);
    },
    setAside(key, ids) {
      drafts.setFiles(key, files(key).filter((file) => !ids.includes(file.id)));
    },
    restore(key, back) {
      drafts.setFiles(key, [...back, ...files(key)]);
    },
    release(sent) {
      for (const file of sent) forget(file);
    },
    settled(key) {
      const waiting = () => files(key).some((file) => file.status === "uploading");
      if (!waiting()) return Promise.resolve(files(key));
      return new Promise((resolve) => {
        const stop = drafts.subscribe(() => {
          if (waiting()) return;
          stop();
          resolve(files(key));
        });
      });
    },
  };
}
