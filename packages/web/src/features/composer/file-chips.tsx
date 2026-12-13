import type { DraftFile } from "../../store/drafts.ts";
import { CloseIcon } from "../../ui/icons.tsx";

/** "290 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function percentOf(file: DraftFile): number | null {
  return file.total > 0 ? Math.min(100, Math.floor((file.sent / file.total) * 100)) : null;
}

/** What the tooltip says: the name, and what is known of the picture. */
function tip(file: DraftFile): string {
  if (file.status === "failed") return `${file.name}, failed, ${file.reason ?? "could not upload"}`;
  return [file.name, file.dimensions, sizeText(file.size)].filter((part) => part !== null).join(" · ");
}

const ROUND_BUTTON = "outline-offset-2 outline-clay focus-visible:outline-2";

/** A tile is 96 px square, whatever is in it, so the box does not jump when one is added. */
function Tile({ file, onRemove, onRetry }: { file: DraftFile; onRemove: () => void; onRetry: () => void }) {
  const failed = file.status === "failed";
  const uploading = file.status === "uploading";
  const percent = percentOf(file);
  const reason = file.reason ?? "could not upload";
  return (
    <li data-file={file.status} title={tip(file)} aria-label={failed ? `${file.name}, failed, ${reason}` : file.name} className={`flex flex-none flex-col ${failed ? "w-32" : "w-24"}`}>
      <div className={`relative size-24 flex-none overflow-hidden rounded-xl border ${failed ? "border-deny bg-deny-soft" : "border-line-strong bg-sunken"}`}>
        {failed ? (
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center pb-3 text-2xl font-semibold text-deny opacity-75">
            !
          </span>
        ) : file.preview !== null ? (
          <img src={file.preview} alt="" className={`size-full object-cover ${uploading ? "opacity-45" : ""}`} />
        ) : uploading ? null : (
          // Not a picture the page can draw: a compact tile with its name.
          <span data-file-name className="absolute inset-0 grid place-items-center p-2 text-center text-xs wrap-anywhere text-ink-soft">
            <span className="flex flex-col gap-0.5">
              <span className="line-clamp-3">{file.name}</span>
              <span className="text-muted">{sizeText(file.size)}</span>
            </span>
          </span>
        )}
        <button
          type="button"
          aria-label={`Remove ${file.name}`}
          onClick={onRemove}
          className={`absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-lightbox/75 text-lightbox-ink hover:bg-lightbox ${ROUND_BUTTON}`}
        >
          <CloseIcon className="size-3" />
        </button>
        {uploading ? (
          <span
            role="progressbar"
            aria-label={`Uploading ${file.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="absolute right-0 bottom-0 left-0 h-0.75 bg-line"
          >
            <i className={`block h-full bg-clay ${percent === null ? "w-1/3 motion-safe:animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} />
          </span>
        ) : null}
      </div>
      {failed ? (
        <span className="mt-1 flex flex-col text-xs leading-tight">
          <span className="truncate text-ink-soft">{file.name}</span>
          <span className="text-deny">{reason}</span>
          <button type="button" onClick={onRetry} className={`mt-1 self-start rounded-md border border-deny px-2 py-0.5 text-xs text-deny hover:brightness-95 ${ROUND_BUTTON}`}>
            Retry
          </button>
        </span>
      ) : null}
    </li>
  );
}

/** The pictures and files of a draft, as a row of tiles above the text. A long row scrolls sideways, so the box stays as it is. */
export function FileChips({ files, onRemove, onRetry }: { files: readonly DraftFile[]; onRemove: (id: string) => void; onRetry: (id: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Pictures and files" className="flex list-none flex-nowrap items-start gap-2.5 overflow-x-auto p-0.5 pb-1">
      {files.map((file) => (
        <Tile key={file.id} file={file} onRemove={() => onRemove(file.id)} onRetry={() => onRetry(file.id)} />
      ))}
    </ul>
  );
}
