import type { DraftFile } from "../../store/drafts.ts";
import { CloseIcon } from "../../ui/icons.tsx";

/** "290 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function detail(file: DraftFile): string {
  if (file.status === "failed") return `failed · ${file.reason ?? "could not upload"}`;
  if (file.status === "uploading") {
    const percent = file.total > 0 ? Math.min(100, Math.floor((file.sent / file.total) * 100)) : 0;
    return `Uploading… ${percent}%`;
  }
  return [file.dimensions, sizeText(file.size)].filter((part) => part !== null).join(" · ");
}

function Chip({ file, onRemove, onRetry }: { file: DraftFile; onRemove: () => void; onRetry: () => void }) {
  const failed = file.status === "failed";
  const uploading = file.status === "uploading";
  const percent = file.total > 0 ? Math.min(100, Math.floor((file.sent / file.total) * 100)) : 0;
  return (
    <li
      data-file={file.status}
      className={`relative flex max-w-62 flex-none items-center gap-2 rounded-lg border py-1 pr-1.5 pl-1 ${failed ? "border-deny bg-deny-soft" : "border-line-strong bg-bg"}`}
    >
      <span className="relative grid size-9 flex-none place-items-center overflow-hidden rounded-md bg-sunken">
        {file.preview === null ? null : <img src={file.preview} alt="" className="size-full object-cover" />}
        {uploading ? <span className="absolute inset-0 bg-bg/55" /> : null}
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-sm text-ink">{file.name}</span>
        <span className={`truncate text-xs ${failed ? "text-deny" : uploading ? "text-clay-ink" : "text-faint"}`}>{detail(file)}</span>
      </span>
      {failed ? (
        <button type="button" onClick={onRetry} className="flex-none rounded-md border border-deny px-2 py-0.5 text-xs text-deny outline-offset-2 outline-clay hover:brightness-95 focus-visible:outline-2">
          Retry
        </button>
      ) : null}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
        className="grid size-5.5 flex-none place-items-center rounded-md text-faint outline-offset-2 outline-clay hover:bg-sunken hover:text-ink focus-visible:outline-2"
      >
        <CloseIcon className="size-3" />
      </button>
      {uploading ? (
        <span role="progressbar" aria-label={`Uploading ${file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="absolute right-1.5 -bottom-px left-1.5 h-0.5 overflow-hidden rounded-full bg-line">
          <i className="block h-full bg-clay" style={{ width: `${percent}%` }} />
        </span>
      ) : null}
    </li>
  );
}

/** The pictures of a draft, in a row above the text. A long row is cut at the edge, so the box stays as it is. */
export function FileChips({ files, onRemove, onRetry }: { files: readonly DraftFile[]; onRemove: (id: string) => void; onRetry: (id: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Pictures" className="-ml-1 flex flex-nowrap gap-2 overflow-hidden pb-0.5">
      {files.map((file) => (
        <Chip key={file.id} file={file} onRemove={() => onRemove(file.id)} onRetry={() => onRetry(file.id)} />
      ))}
    </ul>
  );
}
