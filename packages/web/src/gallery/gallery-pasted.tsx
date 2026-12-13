import type { ChatMessage } from "@golem/view";
import { QueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { FileChips } from "../features/composer/file-chips.tsx";
import { MessageFiles } from "../features/chat/message-files.tsx";
import type { DraftFile } from "../store/drafts.ts";
import type { Page } from "../store/page.ts";
import { PageProvider } from "../store/page-context.tsx";
import { TextDialog } from "../ui/text-dialog.tsx";

const SERVER_LOG = Array.from({ length: 2_023 }, (_, index) => `2026-12-13T09:${String(index % 60).padStart(2, "0")}:12Z INFO  request ${index + 1} handled in ${(index * 7) % 90} ms`).join("\n");
const SNIPPET = ['import { createServer } from "node:http";', "", "const server = createServer((request, response) => {", '  response.writeHead(200, { "content-type": "text/plain" });', '  response.end("hello");', "});", "", "server.listen(8080);"].join("\n");

function pasted(id: string, patch: Partial<DraftFile> = {}): DraftFile {
  return { id, name: "pasted.txt", size: 84_400, dimensions: null, status: "done", sent: 1, total: 1, fileId: `file_${id}`, reason: null, preview: null, isFile: true, pasted: true, lines: 2_023, text: SERVER_LOG, ...patch };
}

const BOXES: readonly (readonly [string, readonly DraftFile[]])[] = [
  ["A pasted text", [pasted("a")]],
  [
    "A pasted code, an uploading one and a refused one",
    [
      pasted("b", { name: "pasted.ts", size: 2_100, lines: 140, text: SNIPPET, fence: "typescript" }),
      pasted("c", { name: "pasted-2.txt", status: "uploading", sent: 40, total: 100 }),
      pasted("d", { name: "pasted-3.txt", status: "failed", reason: "larger than 20 MB", size: 24_000_000 }),
    ],
  ],
  [
    "A pasted text with a picture and a file",
    [pasted("e"), { id: "f", name: "main.rs", size: 1_240, dimensions: null, status: "done", sent: 1, total: 1, fileId: "file_f", reason: null, preview: null, isFile: true, lines: 42, text: SNIPPET }],
  ],
];

const SENT_ID = "file_gallery_pasted";
const SENT: NonNullable<ChatMessage["files"]> = [{ id: SENT_ID, name: "pasted.txt", mime: "text/plain", size: 84_400 }];
const noop = () => undefined;

/** The gallery has no daemon: this page only answers the one thing the transcript asks of it, the bytes of a file. */
function useStubPage(): Page {
  return useMemo(
    () =>
      ({
        actions: { fetchFile: () => Promise.resolve(new TextEncoder().encode(SERVER_LOG)) },
        queryClient: new QueryClient(),
        connection: { subscribe: () => () => undefined, getSnapshot: () => ({}) },
      }) as unknown as Page,
    [],
  );
}

/** The tile of a large paste in the message box, its dialog, and the tile in the transcript. */
export function PastedGallery({ theme }: { theme: string }) {
  const page = useStubPage();
  // `#pasted-text-dialog` opens the dialog at once, so a screenshot can show it.
  const [open, setOpen] = useState(() => typeof window !== "undefined" && window.location.hash === "#pasted-text-dialog");
  return (
    <section className="mt-6" id={`${theme === "kiln" ? "kiln-" : ""}pasted-text`}>
      <h3 className="mb-2 font-mono text-xs text-faint">Pasted text</h3>
      <div className="flex max-w-xl flex-col gap-4">
        {BOXES.map(([label, files]) => (
          <div key={label} role="region" aria-label={`${label}, ${theme}`} className="rounded-xl border border-line-strong bg-surface p-3 pl-4">
            <FileChips files={files} onRemove={noop} onRetry={noop} onEditText={noop} />
            <p className="mt-2 text-chat text-ink">Why do these requests slow down?</p>
          </div>
        ))}
        <div role="region" aria-label={`Pasted text in the transcript, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
          <PageProvider page={page}>
            <article aria-label="You" className="flex flex-col items-end gap-1">
              <MessageFiles files={SENT} forms={{ [SENT_ID]: { form: "note", by: "pages", model: null } }} />
              <div className="min-w-0 rounded-lg rounded-br-xs bg-slip px-3.5 py-2.5 text-chat">Why do these requests slow down?</div>
            </article>
          </PageProvider>
        </div>
        <div role="region" aria-label={`Pasted text dialog, ${theme}`} className="rounded-lg border border-line bg-bg p-4">
          <button type="button" onClick={() => setOpen(true)} className="rounded-md border border-line-strong px-3 py-1 text-meta text-ink outline-offset-2 outline-clay focus-visible:outline-2">
            Open the pasted text
          </button>
          {open ? <TextDialog title="Pasted text" bytes={84_400} state={{ kind: "ready", text: SERVER_LOG }} onClose={() => setOpen(false)} /> : null}
        </div>
      </div>
    </section>
  );
}
