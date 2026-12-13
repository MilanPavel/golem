import type { ChatMessage } from "@golem/view";
import { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { AddDialog, nameFromLocation } from "../features/data/add-dialog.tsx";
import { SourceOfferContext, type SourceOffer } from "../features/data/add-file-as-source.tsx";
import { FileChips } from "../features/composer/file-chips.tsx";
import { LookAgainContext, MessageFiles, type LookAgain } from "../features/chat/message-files.tsx";
import type { DraftFile } from "../store/drafts.ts";
import type { Page } from "../store/page.ts";
import { PageProvider } from "../store/page-context.tsx";
import { SAMPLE_PICTURE_BASE64 } from "./sample-picture.ts";

const PREVIEW = `data:image/png;base64,${SAMPLE_PICTURE_BASE64}`;

function draft(id: string, patch: Partial<DraftFile> = {}): DraftFile {
  return { id, name: "image.png", size: 290_000, dimensions: "192 × 144", status: "done", sent: 1, total: 1, fileId: `file_${id}`, reason: null, preview: PREVIEW, ...patch };
}

const ONE = [draft("a")];
const THREE = [
  draft("a"),
  draft("b", { name: "screenshot-2.png", status: "uploading", sent: 40, total: 100 }),
  draft("c", { name: "photo-large-final-version.png", status: "failed", reason: "larger than 20 MB", preview: null }),
];
const file = (id: string, name: string, size: number, patch: Partial<DraftFile> = {}) => draft(id, { name, size, dimensions: null, preview: null, isFile: true, ...patch });
const TEXT_FILES = [
  file("t1", "main.rs", 1_240, { lines: 42 }),
  file("t2", "server.log", 48_200, { lines: 1_204 }),
  file("t3", "rows.csv", 9_800, { lines: 310 }),
];
const FILE_STATES = [
  file("s1", "analysis.py", 3_100, { lines: 96, status: "uploading", sent: 40, total: 100 }),
  file("s2", "archive.zip", 3_100, { status: "failed", reason: "golem reads pictures and text files; this is neither" }),
  file("s3", "a-really-long-name-for-a-configuration-file-that-goes-on.production.yaml", 2_400, { lines: 80 }),
];
const MIXED = [draft("m1"), file("m2", "main.rs", 1_240, { lines: 42 }), draft("m3", { name: "screenshot-2.png" }), file("m4", "notes.md", 800, { lines: 12 }), file("m5", "config.json", 2_000, { lines: 60 })];
const MANY = Array.from({ length: 9 }, (_, index) => draft(`m${index}`, { name: `picture-${index + 1}.png` }));

const TEXT_ID = "file_gallery_text";
const BIG_ID = "file_gallery_big";
const TEXT_FILES_SENT: NonNullable<ChatMessage["files"]> = [
  { id: TEXT_ID, name: "main.rs", mime: "text/plain", size: 1_240 },
  { id: BIG_ID, name: "server.log", mime: "text/plain", size: 480_200 },
  { id: "file_gallery_csv", name: "rows.csv", mime: "text/csv", size: 9_800 },
  { id: "file_gallery_zip", name: "a-really-long-name-for-a-configuration-file-that-goes-on.production.yaml", mime: "text/plain", size: 2_400 },
  { id: "file_gallery_gone", name: "old-notes.md", mime: "text/plain", size: 800 },
];
const TEXT_FORMS: NonNullable<ChatMessage["fileForms"]> = {
  [TEXT_ID]: { form: "text", by: null, model: null },
  [BIG_ID]: { form: "note", by: "pages", model: null },
  file_gallery_csv: { form: "note", by: "table", model: null },
  file_gallery_gone: { form: "note", by: "gone", model: null },
};

const FILE_ID = "file_gallery_1";
const FILES: NonNullable<ChatMessage["files"]> = [{ id: FILE_ID, name: "image.png", mime: "image/png", size: 290_000, width: 1568, height: 1176 }];

type Form = NonNullable<ChatMessage["fileForms"]>[string];
/** An older picture the model could see, sent as words so the prompt fits. */
const AGED: Form = { form: "description", by: "gemma3:12b", model: "claude-sonnet-4-5", aged: true };
const ASK: LookAgain = { ask: () => Promise.resolve(), asked: new Map() };
const ASKED: LookAgain = { ask: () => Promise.resolve(), asked: new Map([[FILE_ID, AGED]]) };

function bytes(): Uint8Array {
  return Uint8Array.from(atob(SAMPLE_PICTURE_BASE64), (char) => char.charCodeAt(0));
}

/** The gallery has no daemon: this page only answers the one thing the transcript asks of it, the bytes of a picture. */
function useStubPage(): Page {
  return useMemo(
    () =>
      ({
        actions: { fetchFile: () => Promise.resolve(bytes()) },
        queryClient: new QueryClient(),
        connection: { subscribe: () => () => undefined, getSnapshot: () => ({}) },
      }) as unknown as Page,
    [],
  );
}

const noop = () => undefined;

/** The gallery has no daemon: the offer opens the real dialog, whose Add says there is no daemon. */
const OFFER: SourceOffer = {
  go: noop,
  Dialog: ({ open, fileName, onClose, onAdded }) => (
    <AddDialog
      open={open}
      folder={null}
      initial={{ kind: "files", step: "where", name: nameFromLocation(fileName) }}
      pathNote={`golem keeps its own copy of ${fileName}, which a source cannot read in place. Type where the file is on this computer.`}
      onInspect={() => Promise.reject(new Error("The gallery has no daemon."))}
      onAdd={() => Promise.reject(new Error("The gallery has no daemon."))}
      onAdded={onAdded}
      onCancel={onClose}
      onOpenMcp={noop}
    />
  ),
};

/** The picture tiles of the message box, and the picture in the transcript. */
export function PicturesGallery({ theme }: { theme: string }) {
  const page = useStubPage();
  const boxes = [
    ["One tile", ONE],
    ["A ready, an uploading and a failed tile", THREE],
    ["Code, log and table files", TEXT_FILES],
    ["A table, with Add as a data source", [file("t4", "bank-2025.csv", 9_800, { lines: 310 })]],
    ["A file uploading, one failed, one with a long name", FILE_STATES],
    ["Pictures and files in one row, it scrolls", MIXED],
    ["Many tiles, the row scrolls", MANY],
  ] as const;
  return (
    <SourceOfferContext.Provider value={OFFER}>
    <section className="mt-6" id={`${theme === "kiln" ? "kiln-" : ""}pictures`}>
      <h3 className="mb-2 font-mono text-xs text-faint">Pictures</h3>
      <div className="flex max-w-xl flex-col gap-4">
        {boxes.map(([label, files]) => (
          <div key={label} role="region" aria-label={`${label}, ${theme}`} className="rounded-xl border border-line-strong bg-bg p-3">
            <FileChips files={files} onRemove={noop} onRetry={noop} />
            <p className="mt-2 text-chat text-ink">What is on the picture?</p>
          </div>
        ))}
        <div role="region" aria-label={`Picture in the transcript, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
          <PageProvider page={page}>
            <article aria-label="You" className="flex flex-col items-end gap-1">
              <MessageFiles files={FILES} />
              <div className="min-w-0 rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">What is on the picture?</div>
            </article>
          </PageProvider>
        </div>
        <div role="region" aria-label={`Files in the transcript, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
          <PageProvider page={page}>
            <article aria-label="You" className="flex flex-col items-end gap-1">
              <MessageFiles files={TEXT_FILES_SENT} forms={TEXT_FORMS} />
              <div className="min-w-0 rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">Why does it crash?</div>
            </article>
          </PageProvider>
        </div>
        <div role="region" aria-label={`Pictures and files together in the transcript, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
          <PageProvider page={page}>
            <article aria-label="You" className="flex flex-col items-end gap-1">
              <MessageFiles files={[...TEXT_FILES_SENT.slice(0, 2), ...FILES]} forms={TEXT_FORMS} />
              <div className="min-w-0 rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">Does the log match the screenshot?</div>
            </article>
          </PageProvider>
        </div>
        {(
          [
            ["Older picture sent as words", ASK],
            ["Older picture asked to look again", ASKED],
          ] as const
        ).map(([label, look]) => (
          <div key={label} role="region" aria-label={`${label}, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
            <PageProvider page={page}>
              <LookAgainContext.Provider value={look}>
                <article aria-label="You" className="flex flex-col items-end gap-1">
                  <MessageFiles files={FILES} forms={{ [FILE_ID]: AGED }} />
                  <div className="min-w-0 rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">And what about the first one?</div>
                </article>
              </LookAgainContext.Provider>
            </PageProvider>
          </div>
        ))}
      </div>
    </section>
    </SourceOfferContext.Provider>
  );
}
