import type { ChatMessage } from "@golem/view";
import { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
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
const TEXT_FILES = [
  draft("t1", { name: "server.log", size: 48_200, dimensions: null, preview: null }),
  draft("t2", { name: "main.rs", size: 1_240, dimensions: null, preview: null }),
  draft("t3", { name: "archive.zip", size: 3_100, dimensions: null, preview: null, status: "failed", reason: "golem reads pictures and text files; this is neither" }),
];
const MANY = Array.from({ length: 9 }, (_, index) => draft(`m${index}`, { name: `picture-${index + 1}.png` }));

const TEXT_ID = "file_gallery_text";
const BIG_ID = "file_gallery_big";
const TEXT_FILES_SENT: NonNullable<ChatMessage["files"]> = [
  { id: TEXT_ID, name: "main.rs", mime: "text/plain", size: 1_240 },
  { id: BIG_ID, name: "server.log", mime: "text/plain", size: 480_200 },
];
const TEXT_FORMS: NonNullable<ChatMessage["fileForms"]> = {
  [TEXT_ID]: { form: "text", by: null, model: null },
  [BIG_ID]: { form: "note", by: "pages", model: null },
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

/** The picture tiles of the message box, and the picture in the transcript. */
export function PicturesGallery({ theme }: { theme: string }) {
  const page = useStubPage();
  const boxes = [
    ["One tile", ONE],
    ["A ready, an uploading and a failed tile", THREE],
    ["Text and code files, one failed", TEXT_FILES],
    ["Many tiles, the row scrolls", MANY],
  ] as const;
  return (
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
  );
}
