import { noPastes, type Pastes } from "@golem/view";
import type { StoreSource } from "./create-store.ts";

/** A picture in a draft: being prepared and uploaded, ready to send by `fileId`, or failed with a reason. */
export type DraftFile = {
  id: string;
  name: string;
  /** Bytes, after the picture was shrunk. The size of the original until then. */
  size: number;
  /** "1,568 × 1,176", once the picture was read. */
  dimensions: string | null;
  status: "uploading" | "done" | "failed";
  sent: number;
  total: number;
  /** The daemon's id, once the upload is done. */
  fileId: string | null;
  /** True for a file that is not a picture: it gets a wide chip with a kind mark. */
  isFile?: boolean;
  /** Lines of a small text file, when they were counted. */
  lines?: number | null;
  /** True for a large paste kept as a text file: it gets a tile of its own with the mark PASTED. */
  pasted?: boolean;
  /** The text of a text file, kept in memory for the preview, the dialog and the pencil. */
  text?: string;
  /** The language of a paste from a code editor ("" when it did not say); absent for plain text. The pencil puts such a paste back as a fenced block. */
  fence?: string;
  /** Why the upload failed. */
  reason: string | null;
  /** An object URL of the picture, for the small preview. */
  preview: string | null;
};

/** What the person has typed and not sent, with the long pastes behind its tokens and the pictures it carries. */
export type DraftState = { text: string; pastes: Pastes; files: readonly DraftFile[] };

/** The draft of the empty screen. Sessions use their id. */
export const NEW_DRAFT_KEY = "new";

export const emptyDraft: DraftState = { text: "", pastes: noPastes, files: [] };

export type Drafts = StoreSource<ReadonlyMap<string, DraftState>> & {
  get(key: string): DraftState;
  setText(key: string, text: string): void;
  setPastes(key: string, pastes: Pastes): void;
  setFiles(key: string, files: readonly DraftFile[]): void;
};

/** One draft per key, in memory only. An empty draft takes no room. */
export function createDrafts(): Drafts {
  let drafts: ReadonlyMap<string, DraftState> = new Map();
  const listeners = new Set<() => void>();

  function put(key: string, draft: DraftState): void {
    const next = new Map(drafts);
    if (draft.text === "" && draft.pastes.texts.size === 0 && draft.files.length === 0) {
      next.delete(key);
    } else {
      next.set(key, draft);
    }
    drafts = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  const get = (key: string): DraftState => drafts.get(key) ?? emptyDraft;
  return {
    getSnapshot: () => drafts,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get,
    setText(key, text) {
      const draft = get(key);
      if (draft.text !== text) {
        put(key, { ...draft, text });
      }
    },
    setPastes(key, pastes) {
      const draft = get(key);
      if (draft.pastes !== pastes) {
        put(key, { ...draft, pastes });
      }
    },
    setFiles(key, files) {
      const draft = get(key);
      if (draft.files !== files) {
        put(key, { ...draft, files });
      }
    },
  };
}
