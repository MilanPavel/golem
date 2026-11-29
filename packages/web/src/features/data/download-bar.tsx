import { downloadProgress, snapshotProgress } from "@golem/view";
import { Button } from "../../ui/button.tsx";
import type { DataSource } from "../../store/data.ts";

/** A bar with the words beside it and, when there is a way to stop the work, Cancel. */
export function ProgressBar({ label, progress, cancelLabel, onCancel }: { label: string; progress: { text: string; fraction: number | null }; cancelLabel: string; onCancel?: (() => void) | undefined }) {
  const percent = progress.fraction === null ? null : Math.round(progress.fraction * 100);
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <div
        role="progressbar"
        aria-label={label}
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
        <Button size="sm" kind="ghost" onClick={onCancel} aria-label={cancelLabel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

/** How far the download of a URL source is, as a bar and the bytes so far, with Cancel. Nothing when no download runs. */
export function DownloadBar({ source, onCancel }: { source: DataSource; onCancel?: (() => void) | undefined }) {
  const progress = downloadProgress(source);
  if (progress === null) return null;
  return <ProgressBar label={`Download of ${source.name}`} progress={progress} cancelLabel={`Cancel the download of ${source.name}`} onCancel={onCancel} />;
}

/** How far the snapshot of a database is, table by table, with Cancel. Nothing when none is being taken. */
export function SnapshotBar({ source, onCancel }: { source: DataSource; onCancel?: (() => void) | undefined }) {
  const progress = snapshotProgress(source.snapshot);
  if (progress === null) return null;
  return <ProgressBar label={`Snapshot of ${source.name}`} progress={progress} cancelLabel={`Cancel the snapshot of ${source.name}`} onCancel={onCancel} />;
}
