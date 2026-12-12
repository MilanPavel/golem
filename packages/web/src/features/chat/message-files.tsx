import { bytesText, fileCaption, type ChatMessage } from "@golem/view";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePageActionsOrNull } from "../../store/page-context.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog.tsx";
import { isDrawable, pictures, type PictureHold, type PictureState } from "./picture-cache.ts";

type MessageFile = NonNullable<ChatMessage["files"]>[number];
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

/** The pictures and files of a user message: a small picture for each one the page may draw, a name for the rest. */
export function MessageFiles({ files, forms }: { files: readonly MessageFile[]; forms?: ChatMessage["fileForms"] }) {
  const fetchFile = usePageActionsOrNull()?.fetchFile ?? null;
  return (
    <ul aria-label="Pictures and files" className="flex max-w-full list-none flex-col items-end gap-2 p-0">
      {files.map((file) => (
        <li key={file.id} className="max-w-full">
          {isDrawable(file.mime) ? <Picture file={file} fetchFile={fetchFile} caption={fileCaption(forms?.[file.id])} /> : <FileLine file={file} note={null} caption={fileCaption(forms?.[file.id])} />}
        </li>
      ))}
    </ul>
  );
}

/** A file's name and size as plain text. A name is untrusted: it is only ever drawn as text. */
function FileLine({ file, note, caption = null }: { file: MessageFile; note: string | null; caption?: string | null }) {
  return (
    <p className="flex max-w-full flex-wrap items-baseline justify-end gap-x-1.5 text-meta text-muted">
      <span className="min-w-0 text-ink-soft wrap-anywhere">{file.name}</span>
      <span aria-hidden="true">·</span>
      {/* What the model got of the file, once a call has ended; until then the size. */}
      <span>{note ?? caption ?? bytesText(file.size)}</span>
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

function Picture({ file, fetchFile, caption }: { file: MessageFile; fetchFile: Fetch | null; caption: string | null }) {
  const [ref, seen] = useSeen();
  const state = usePicture(file, fetchFile, seen);
  const [open, setOpen] = useState(false);
  const size = thumbSize(file);

  if (fetchFile === null) return <FileLine file={file} note={null} caption={caption} />;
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
      <FileLine file={file} note={null} caption={caption} />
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
