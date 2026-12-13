import { bytesText, fileCaption, type ChatMessage } from "@golem/view";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePageActionsOrNull } from "../../store/page-context.tsx";
import { FileMark, MiddleName, fileKind, isPastedName } from "../../ui/file-kind.tsx";
import { PastedFace } from "../../ui/pasted-tile.tsx";
import { TextDialog, type TextState } from "../../ui/text-dialog.tsx";
import { AddFileAsSource, isTableFile } from "../data/add-file-as-source.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog.tsx";
import { isDrawable, pictures, type PictureHold, type PictureState } from "./picture-cache.ts";

type MessageFile = NonNullable<ChatMessage["files"]>[number];
type MessageFileForm = NonNullable<ChatMessage["fileForms"]>[string];
type Fetch = (fileId: string) => Promise<Uint8Array>;

const LOADING: PictureState = { kind: "loading" };
const THUMB_MAX = { width: 240, height: 160 };

/** The size the small picture takes before its bytes arrive, so the row does not jump. */
function thumbSize(file: MessageFile): { width: number; height: number } {
  const w = file.width ?? 0;
  const h = file.height ?? 0;
  if (w <= 0 || h <= 0) return { width: THUMB_MAX.width, height: 150 };
  const scale = Math.min(THUMB_MAX.width / w, THUMB_MAX.height / h, 1);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** `1,568 × 1,176 · 290 KB`, or just the size when the picture has no dimensions. */
export function fileDetail(file: MessageFile): string {
  const size = bytesText(file.size);
  return file.width && file.height ? `${file.width.toLocaleString("en-US")} × ${file.height.toLocaleString("en-US")} · ${size}` : size;
}

/**
 * "Look again" for the pictures of a transcript. `ask` has golem send the picture in full with the next message.
 * `asked` holds the form each asked picture had then, so the line says so until a call gives the picture a new form.
 */
export type LookAgain = { ask: (fileId: string, form: MessageFileForm) => Promise<void>; asked: ReadonlyMap<string, MessageFileForm> };
export const LookAgainContext = createContext<LookAgain | null>(null);

/** What to put in `LookAgainContext`, given the call that asks the daemon. */
export function useLookAgain(send: (fileId: string) => Promise<void>): LookAgain {
  const [asked, setAsked] = useState<ReadonlyMap<string, MessageFileForm>>(new Map());
  const ask = useCallback(
    async (fileId: string, form: MessageFileForm) => {
      await send(fileId);
      setAsked((before) => new Map(before).set(fileId, form));
    },
    [send],
  );
  return useMemo(() => ({ ask, asked }), [ask, asked]);
}

/** Why a text file went as a note, as the daemon says it in `by`. */
const NOTE_WHY: Record<string, string> = {
  pages: "too long to send whole; the model reads it in pages",
  table: "the model got the columns and the first 20 rows; it reads the rest in pages",
  "not-text": "could not be read as text",
  gone: "no longer available",
  "transcript-pages": "the model got a transcript of the sound; it reads the rest in pages",
  "no-speech-tool": "the model could not hear it: install whisper.cpp to read sound files, and set whisper_model under [files] in the config",
  "no-speech-model": "the model could not hear it: set whisper_model under [files] in the config to a whisper model file",
  "no-ffmpeg": "the model could not hear it: install ffmpeg to read this kind of sound file",
  "sound-failed": "the model could not hear it: the speech tool failed or found no words",
};

/** What the model got of a file. A text file that went as a note says why; the picture words do not fit it. */
function captionOf(file: MessageFile, form: MessageFileForm | undefined): string | null {
  if (form?.form === "text" && form.by === "transcript") return "transcript by whisper";
  if (form?.form === "note" && !file.mime.startsWith("image/") && form.aged !== true) return NOTE_WHY[form.by ?? ""] ?? "the model got a note, not the text";
  return fileCaption(form);
}

/** The pictures and files of a user message: a small picture for each one the page may draw, a name for the rest. */
export function MessageFiles({ files, forms }: { files: readonly MessageFile[]; forms?: ChatMessage["fileForms"] }) {
  const fetchFile = usePageActionsOrNull()?.fetchFile ?? null;
  const look = useContext(LookAgainContext);
  // Pictures first, then the other files; each group keeps the order it was sent in.
  const ordered = [...files.filter((file) => isDrawable(file.mime)), ...files.filter((file) => !isDrawable(file.mime))];
  return (
    <ul aria-label="Pictures and files" className="flex max-w-full list-none flex-col items-end gap-2 p-0">
      {ordered.map((file) => {
        const form = forms?.[file.id];
        const aged = form?.aged === true && look !== null;
        const asked = aged && look.asked.get(file.id) === form;
        const caption = asked ? "will be sent in full with your next message" : captionOf(file, form);
        const action = aged && !asked && form !== undefined ? <LookButton fileId={file.id} form={form} look={look} /> : null;
        return (
          <li key={file.id} className="max-w-full">
            {isDrawable(file.mime) ? (
              <Picture file={file} fetchFile={fetchFile} caption={caption} action={action} />
            ) : (
              <TextOrFile file={file} fetchFile={fetchFile} caption={caption} action={action} readable={isReadableText(file, form)} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A sent file whose text a dialog can show: text by its type, and the daemon did not say it is gone or not text. */
function isReadableText(file: MessageFile, form: MessageFileForm | undefined): boolean {
  if (form?.form === "note" && (form.by === "gone" || form.by === "not-text")) return false;
  return file.mime.startsWith("text/") || /json|yaml|toml|xml|javascript/.test(file.mime);
}

/** The text of a sent file, fetched when the dialog opens. A failure is said calmly, and nothing is fetched until then. */
function FileTextDialog({ file, title, fetchFile, onClose }: { file: MessageFile; title: string; fetchFile: Fetch; onClose: () => void }) {
  const [state, setState] = useState<TextState>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    fetchFile(file.id).then(
      (bytes) => {
        if (current) setState({ kind: "ready", text: new TextDecoder("utf-8").decode(bytes) });
      },
      () => {
        if (current) setState({ kind: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [file.id, fetchFile]);
  return <TextDialog title={title} bytes={file.size} state={state} onClose={onClose} />;
}

/** A sent file that is not a picture: a pasted text is a small tile, any other file a card. A readable text opens in a dialog on a click. */
function TextOrFile({ file, fetchFile, caption, action, readable }: { file: MessageFile; fetchFile: Fetch | null; caption: string | null; action: ReactNode; readable: boolean }) {
  const [open, setOpen] = useState(false);
  const opens = readable && fetchFile !== null;
  const pasted = readable && isPastedName(file.name);
  const dialog = open && fetchFile !== null ? <FileTextDialog file={file} title={pasted ? "Pasted text" : file.name} fetchFile={fetchFile} onClose={() => setOpen(false)} /> : null;
  if (pasted) {
    return (
      <div className="flex max-w-full flex-col items-end gap-1">
        <PastedFace preview={null} name={file.name} detail={bytesText(file.size)}>
          {opens ? (
            <button
              type="button"
              aria-label={`Open ${file.name}, pasted text, ${bytesText(file.size)}`}
              onClick={() => setOpen(true)}
              className="absolute inset-0 rounded-xl outline-offset-2 outline-clay focus-visible:outline-2"
            />
          ) : null}
        </PastedFace>
        {caption === null ? null : <span className="text-meta text-muted">{caption}</span>}
        {dialog}
      </div>
    );
  }
  return (
    <>
      <FileRow file={file} caption={caption} action={action} onOpen={opens ? () => setOpen(true) : undefined} />
      {dialog}
    </>
  );
}

/** A quiet text button after the caption of an older picture: the next message sends it in full. A failure is said, not hidden. */
function LookButton({ fileId, form, look }: { fileId: string; form: MessageFileForm; look: LookAgain }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <button
        type="button"
        disabled={state === "busy"}
        onClick={() => {
          setState("busy");
          look.ask(fileId, form).then(
            () => {
              setState("idle");
            },
            () => {
              setState("failed");
            },
          );
        }}
        className="text-meta text-clay-ink outline-offset-2 outline-clay hover:underline focus-visible:outline-2"
      >
        Look again
      </button>
      {state === "failed" ? <span className="text-meta text-muted">could not ask golem, try again</span> : null}
    </span>
  );
}

/** "Rust code · 1 KB": the kind and the size of a sent file. The protocol carries no lines or pages, so none are said. */
export function fileRowDetail(file: MessageFile): string {
  return `${fileKind(file.name).kind} · ${bytesText(file.size)}`;
}

/** A sent file that is not a picture: a compact card with its kind mark, name, kind and size, and what the model got of it. */
function FileRow({ file, caption, action, onOpen }: { file: MessageFile; caption: string | null; action: ReactNode; onOpen?: (() => void) | undefined }) {
  const detail = fileRowDetail(file);
  return (
    <div role="group" aria-label={`${file.name}, ${detail}`} title={file.name} className="relative flex w-72 max-w-full items-center gap-3 rounded-xl border border-line-strong bg-surface px-3 py-2">
      {onOpen === undefined ? null : <button type="button" aria-label={`Open ${file.name}`} onClick={onOpen} className="absolute inset-0 rounded-xl outline-offset-2 outline-clay focus-visible:outline-2" />}
      <FileMark name={file.name} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <MiddleName name={file.name} className="text-sm text-ink" />
        <span className="truncate text-meta text-muted">{detail}</span>
        {caption === null && action === null && !isTableFile(file.name) ? null : (
          <span className="relative flex flex-wrap items-baseline gap-x-1.5 text-meta text-muted">
            {caption === null ? null : <span>{caption}</span>}
            {action}
            <AddFileAsSource name={file.name} />
          </span>
        )}
      </div>
    </div>
  );
}

/** A file's name and size as plain text. A name is untrusted: it is only ever drawn as text. */
function FileLine({ file, note, caption = null, action = null }: { file: MessageFile; note: string | null; caption?: string | null; action?: ReactNode }) {
  return (
    <p className="flex max-w-full flex-wrap items-baseline justify-end gap-x-1.5 text-meta text-muted">
      <span className="min-w-0 text-ink-soft wrap-anywhere">{file.name}</span>
      <span aria-hidden="true">·</span>
      {/* What the model got of the file, once a call has ended; until then the size. */}
      <span>{note ?? caption ?? bytesText(file.size)}</span>
      {action === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          {action}
        </>
      )}
    </p>
  );
}

/** Holds the picture while `shown`, and lets go of it when the row goes away. */
function usePicture(file: Pick<MessageFile, "id" | "mime">,fetchFile: Fetch | null, shown: boolean): PictureState {
  const store = useMemo(() => {
    // At most one hold, while subscribed.
    const holds = new Map<"now", PictureHold>();
    return {
      subscribe(listener: () => void) {
        if (!shown || fetchFile === null) return () => undefined;
        const hold = pictures.acquire({ id: file.id, mime: file.mime }, fetchFile);
        holds.set("now", hold);
        const off = hold.subscribe(listener);
        listener();
        return () => {
          off();
          hold.release();
          holds.delete("now");
        };
      },
      get: () => holds.get("now")?.get() ?? LOADING,
    };
  }, [file.id, file.mime, fetchFile, shown]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Whether the element has been near the screen. Where the browser cannot tell, it counts as seen. */
function useSeen(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const node = ref.current;
    if (seen || node === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [seen]);
  return [ref, seen];
}

/**
 * A very small picture of a file, for a list row. Draws nothing for a file the page does not draw, one
 * that is gone or not loaded yet, so the row reads the same by its name alone.
 */
export function FileThumb({ file }: { file: Pick<MessageFile, "id" | "mime" | "name"> }) {
  const fetchFile = usePageActionsOrNull()?.fetchFile ?? null;
  const [ref, seen] = useSeen();
  const state = usePicture(file, fetchFile, seen && isDrawable(file.mime));
  return (
    <div ref={ref} className="size-8 shrink-0 overflow-hidden rounded-sm border border-line bg-sunken">
      {state.kind === "ready" ? <img src={state.url} alt="" className="size-full object-cover" /> : null}
    </div>
  );
}

function Picture({ file, fetchFile, caption, action }: { file: MessageFile; fetchFile: Fetch | null; caption: string | null; action: ReactNode }) {
  const [ref, seen] = useSeen();
  const state = usePicture(file, fetchFile, seen);
  const [open, setOpen] = useState(false);
  const size = thumbSize(file);

  if (fetchFile === null) return <FileLine file={file} note={null} caption={caption} action={action} />;
  if (state.kind === "gone") return <FileLine file={file} note="no longer kept" />;
  if (state.kind === "failed") return <FileLine file={file} note="could not be loaded" />;

  return (
    <div ref={ref} className="flex max-w-full flex-col items-end gap-1">
      {state.kind === "ready" ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <button
            type="button"
            aria-label={`Open ${file.name}`}
            onClick={() => {
              setOpen(true);
            }}
            className="block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-line-strong bg-sunken outline-offset-2 outline-clay focus-visible:outline-2"
          >
            <img src={state.url} alt={file.name} width={size.width} height={size.height} className="block h-auto max-w-full" style={{ width: size.width }} />
          </button>
          <LargeView file={file} url={state.url} />
        </Dialog>
      ) : (
        <div
          role="img"
          aria-label={`${file.name}, loading`}
          aria-busy="true"
          className="max-w-full rounded-xl border border-line-strong bg-sunken"
          style={{ width: size.width, height: size.height }}
        />
      )}
      <FileLine file={file} note={null} caption={caption} action={action} />
    </div>
  );
}

/** The picture large, on a dark ground. Esc and Close shut it. */
function LargeView({ file, url }: { file: MessageFile; url: string }) {
  return (
    <DialogContent className="flex max-h-screen w-auto max-w-5xl flex-col gap-3 border-transparent bg-lightbox p-4 text-lightbox-ink">
      <div className="flex items-center gap-3 text-meta">
        <DialogTitle className="min-w-0 text-meta font-semibold wrap-anywhere">{file.name}</DialogTitle>
        <DialogDescription className="mt-0 text-meta text-lightbox-muted">{fileDetail(file)}</DialogDescription>
        <span className="flex-1" />
        <a
          href={url}
          download={file.name}
          className="rounded-md border border-lightbox-line bg-lightbox-raised px-3 py-1 text-meta outline-offset-2 outline-clay focus-visible:outline-2"
        >
          Download
        </a>
        <DialogClose className="rounded-md border border-lightbox-line bg-lightbox-raised px-3 py-1 text-meta outline-offset-2 outline-clay focus-visible:outline-2">
          Close
        </DialogClose>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center">
        <img src={url} alt={file.name} className="max-w-full rounded-md object-contain" style={{ maxHeight: "75vh" }} />
      </div>
    </DialogContent>
  );
}
