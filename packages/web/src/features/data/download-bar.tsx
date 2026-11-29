import { downloadProgress } from "@golem/view";
import { Button } from "../../ui/button.tsx";
import type { DataSource } from "../../store/data.ts";

/** How far the download of a URL source is, as a bar and the bytes so far, with Cancel. Nothing when no download runs. */
export function DownloadBar({ source, onCancel }: { source: DataSource; onCancel?: (() => void) | undefined }) {
  const progress = downloadProgress(source);
  if (progress === null) return null;
  const percent = progress.fraction === null ? null : Math.round(progress.fraction * 100);
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <div
        role="progressbar"
        aria-label={`Download of ${source.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === null ? {} : { "aria-valuenow": percent })}
        aria-valuetext={progress.text}
        className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-line"
      >
        <div className="h-full rounded-full bg-clay" style={{ width: `${percent ?? 8}%` }} />
      </div>
      <span className="shrink-0 tabular-nums">{progress.text}</span>
      {onCancel === undefined ? null : (
        <Button size="sm" kind="ghost" onClick={onCancel} aria-label={`Cancel the download of ${source.name}`}>
          Cancel
        </Button>
      )}
    </div>
  );
}
