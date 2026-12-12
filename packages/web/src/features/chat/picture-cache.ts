/** The types a picture is drawn from. SVG is not here: it can hold script, so it is never drawn. */
const DRAWABLE: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Whether the type the daemon sniffed is one this page draws. Exact match: no parameters, no guessing. */
export function isDrawable(mime: string): boolean {
  return DRAWABLE.has(mime);
}

export type PictureState =
  | { kind: "loading" }
  | { kind: "ready"; url: string }
  /** The session data of the file was removed. */
  | { kind: "gone" }
  | { kind: "failed" };

export type PictureFile = { id: string; mime: string };

/** One held picture: its state now, a way to watch it, and `release` when the row goes away. */
export type PictureHold = {
  get(): PictureState;
  subscribe(listener: () => void): () => void;
  release(): void;
};

type Entry = { state: PictureState; refs: number; listeners: Set<() => void> };

/** The daemon answers an unknown or removed file with invalid params. */
const INVALID_PARAMS = -32602;

export type PictureCache = {
  acquire(file: PictureFile, fetchFile: (id: string) => Promise<Uint8Array>): PictureHold;
  /** How many pictures are held, with or without a row showing them. */
  size(): number;
};

/**
 * Pictures kept in memory by file id, so a row that scrolls away and back does not read the bytes again.
 * A picture nobody shows is kept until `keep` others are, then the oldest goes and its object URL is revoked.
 */
export function createPictureCache(keep = 32): PictureCache {
  const entries = new Map<string, Entry>();
  // Entries with no row showing them, oldest first.
  const idle = new Set<string>();

  const drop = (id: string) => {
    const entry = entries.get(id);
    idle.delete(id);
    entries.delete(id);
    if (entry?.state.kind === "ready") URL.revokeObjectURL(entry.state.url);
  };
  const set = (entry: Entry, state: PictureState) => {
    entry.state = state;
    for (const listener of [...entry.listeners]) listener();
  };

  return {
    size: () => entries.size,
    acquire(file, fetchFile) {
      let entry = entries.get(file.id);
      if (entry === undefined) {
        const fresh: Entry = { state: { kind: "loading" }, refs: 0, listeners: new Set() };
        entry = fresh;
        entries.set(file.id, fresh);
        fetchFile(file.id).then(
          (bytes) => {
            // Dropped while the bytes were on the way: nobody wants them.
            if (entries.get(file.id) !== fresh) return;
            // The exact type the daemon sniffed, never one the file name or the bytes claim.
            const blob = new Blob([bytes as BlobPart], { type: file.mime });
            set(fresh, { kind: "ready", url: URL.createObjectURL(blob) });
          },
          (error: unknown) => {
            if (entries.get(file.id) !== fresh) return;
            const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
            set(fresh, { kind: code === INVALID_PARAMS ? "gone" : "failed" });
          },
        );
      }
      idle.delete(file.id);
      entry.refs += 1;
      const held = entry;
      let released = false;
      return {
        get: () => held.state,
        subscribe(listener) {
          held.listeners.add(listener);
          return () => {
            held.listeners.delete(listener);
          };
        },
        release() {
          if (released) return;
          released = true;
          held.refs -= 1;
          if (held.refs > 0 || entries.get(file.id) !== held) return;
          // A failure is not worth keeping: the next row tries again.
          if (held.state.kind === "failed" || held.state.kind === "gone") {
            drop(file.id);
            return;
          }
          idle.add(file.id);
          for (const id of idle) {
            if (idle.size <= keep) break;
            drop(id);
          }
        },
      };
    },
  };
}

/** The one cache of the page. */
export const pictures = createPictureCache();
