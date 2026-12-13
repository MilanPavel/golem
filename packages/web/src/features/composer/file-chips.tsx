import type { DraftFile } from "../../store/drafts.ts";
import { FileMark, MiddleName, fileKind } from "../../ui/file-kind.tsx";
import { CloseIcon } from "../../ui/icons.tsx";
import { AddFileAsSource } from "../data/add-file-as-source.tsx";

/** "290 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function percentOf(file: DraftFile): number | null {
  return file.total > 0 ? Math.min(100, Math.floor((file.sent / file.total) * 100)) : null;
}

/** "Rust code · 1 KB · 42 lines": what is known of a file that is not a picture. */
function fileDetail(file: DraftFile): string {
  const lines = file.lines;
  return [fileKind(file.name).kind, sizeText(file.size), lines === undefined || lines === null ? null : `${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"}`].filter((part) => part !== null).join(" · ");
}

/** What the tooltip says: the name, and what is known of the picture or file. */
function tip(file: DraftFile): string {
  if (file.status === "failed") return `${file.name}, failed, ${file.reason ?? "could not upload"}`;
  if (file.isFile === true) return `${file.name} · ${fileDetail(file)}`;
  return [file.name, file.dimensions, sizeText(file.size)].filter((part) => part !== null).join(" · ");
}

const ROUND_BUTTON = "outline-offset-2 outline-clay focus-visible:outline-2";

/** A tile is 96 px high, whatever is in it, so the box does not jump when one is added. A picture is square; a file is wider, for its name. */
function Tile({ file, onRemove, onRetry }: { file: DraftFile; onRemove: () => void; onRetry: () => void }) {
  const failed = file.status === "failed";
  const uploading = file.status === "uploading";
  const percent = percentOf(file);
  const reason = file.reason ?? "could not upload";
  const wide = file.isFile === true;
  const label = failed ? `${file.name}, failed, ${reason}` : wide ? `${file.name}, ${fileDetail(file)}` : file.name;
  return (
    <li data-file={file.status} data-kind={wide ? "file" : "picture"} title={tip(file)} aria-label={label} className={`flex flex-none flex-col ${wide ? "w-64" : failed ? "w-32" : "w-24"}`}>
      <div className={`relative flex-none overflow-hidden rounded-xl border ${wide ? "h-24 w-64" : "size-24"} ${failed ? "border-deny bg-deny-soft" : "border-line-strong bg-sunken"}`}>
        {wide ? (
          <div className={`flex size-full items-center gap-3 px-3 ${uploading ? "opacity-60" : ""}`}>
            {failed ? (
              <span aria-hidden="true" className="grid size-10 flex-none place-items-center rounded-lg border border-deny text-lg font-semibold text-deny">
                !
              </span>
            ) : (
              <FileMark name={file.name} />
            )}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="pr-5"><MiddleName name={file.name} className="text-sm text-ink" /></span>
              <span className="truncate text-xs text-muted">{failed ? "failed" : fileDetail(file)}</span>
              {failed || uploading ? null : <span className="text-xs"><AddFileAsSource name={file.name} /></span>}
            </span>
          </div>
        ) : failed ? (
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center pb-3 text-2xl font-semibold text-deny opacity-75">
            !
          </span>
        ) : file.preview !== null ? (
          <img src={file.preview} alt="" className={`size-full object-cover ${uploading ? "opacity-45" : ""}`} />
        ) : uploading ? null : (
          // A picture the page cannot draw: a compact tile with its name.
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
          {wide ? null : <span className="truncate text-ink-soft">{file.name}</span>}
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
