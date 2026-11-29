/**
 * The words of a URL source: a data file on the web that golem downloads, and the copy it reads.
 * Pure, so the web and the terminal say the same thing.
 */

export type UrlRefresh = "manual" | "daily" | "weekly";

/** How often a URL source is downloaded again, as the add dialog and Settings offer it. */
export const URL_REFRESH_CHOICES: readonly { value: UrlRefresh; label: string }[] = [
  { value: "manual", label: "Only when I press Refresh" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
];

/** What the daemon says about an address, before anything is downloaded. */
export interface UrlCheckLike {
  kind: string;
  size?: number | null | undefined;
  host: string;
}

/** The part of a source the download words need. */
export interface DownloadLike {
  kind: string;
  status: string;
  refresh?: string | null | undefined;
  downloaded_at?: string | null | undefined;
  download_bytes?: number | null | undefined;
  download_done?: number | null | undefined;
  download_total?: number | null | undefined;
  warning?: string | null | undefined;
}

const UNITS = ["B", "kB", "MB", "GB", "TB"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function scaled(bytes: number, unit: number): string {
  const value = bytes / 1000 ** unit;
  return unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
}

function unitOf(bytes: number): number {
  let unit = 0;
  let value = bytes;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return unit;
}

/** `184000000` as `184 MB`. */
export function bytesText(bytes: number): string {
  const unit = unitOf(bytes);
  return `${scaled(bytes, unit)} ${UNITS[unit] ?? "B"}`;
}

const KINDS: Record<string, string> = { parquet: "Parquet", csv: "CSV", tsv: "TSV", json: "JSON", jsonl: "JSON lines", zip: "Zip archive" };

/** `parquet` as `Parquet`. */
export function urlKindWord(kind: string): string {
  return KINDS[kind] ?? kind;
}

/** What Check found: `Parquet · 184 MB · data.example.org`. */
export function urlCheckText(found: UrlCheckLike): string {
  const parts = [urlKindWord(found.kind)];
  if (found.size !== null && found.size !== undefined) parts.push(bytesText(found.size));
  parts.push(found.host);
  return parts.join(" · ");
}

/** The sentence under the address: where the copy is kept, and the size limit. */
export function urlSavedNote(name: string): string {
  return `It's saved to ~/.golem/data/downloads/${name}/, and the source reads that copy. Files over 2 GB need a higher [data] max_download.`;
}

/** What the data engine may reach, said once in the add dialog. */
export const URL_ENGINE_NOTE = "golem downloads the file itself, under the same rules as web pages: https only, public addresses only, and the same host if it redirects. The data engine never goes on the network.";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** A time in a person's words: `today 06:00`, `yesterday 06:00`, `27 Nov 06:00`. Local time. */
export function stampWords(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return `today ${clock}`;
  if (days === 1) return `yesterday ${clock}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()] ?? ""} ${clock}`;
}

/** `refreshes every day`, or what happens when it is by hand. */
export function refreshWords(refresh: string | null | undefined): string {
  if (refresh === "daily") return "refreshes every day";
  if (refresh === "weekly") return "refreshes every week";
  return "refreshes when you press Refresh";
}

/** Whether the source is a file on the web that golem downloads. */
export function isUrlSource(source: { kind: string }): boolean {
  return source.kind === "url";
}

/** The line under the header of a URL source: `⤓ Downloaded today 06:00 · 184 MB · refreshes every day`. Null for any other source, or one that has no copy yet. */
export function downloadLine(source: DownloadLike, now: Date = new Date()): string | null {
  if (!isUrlSource(source) || source.downloaded_at === null || source.downloaded_at === undefined) return null;
  const parts = [`Downloaded ${stampWords(source.downloaded_at, now)}`];
  if (source.download_bytes !== null && source.download_bytes !== undefined) parts.push(bytesText(source.download_bytes));
  parts.push(refreshWords(source.refresh));
  return `⤓ ${parts.join(" · ")}`;
}

/** How far a download is, or null when none is running: `92 of 184 MB`, and the fraction for a bar (null when the size is not known). */
export function downloadProgress(source: DownloadLike): { text: string; fraction: number | null } | null {
  if (source.download_done === null || source.download_done === undefined) return null;
  const done = source.download_done;
  const total = source.download_total;
  if (total === null || total === undefined || total <= 0) return { text: `${bytesText(done)} so far`, fraction: null };
  const unit = unitOf(total);
  return { text: `${scaled(done, unit)} of ${scaled(total, unit)} ${UNITS[unit] ?? "B"}`, fraction: Math.min(1, done / total) };
}
