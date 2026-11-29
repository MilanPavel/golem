/**
 * The words of a snapshot: a copy of some tables of a Postgres or MySQL source, kept as Parquet files.
 * Pure, so the web and the terminal say the same thing.
 */

import { bytesText, stampWords } from "./data-url.ts";

/** What the page and the terminal need to know of a snapshot. */
export interface SnapshotLike {
  on?: boolean | undefined;
  taken_at?: string | null | undefined;
  tables?: readonly string[] | undefined;
  bytes?: number | undefined;
  taking_done?: number | null | undefined;
  taking_total?: number | null | undefined;
  taking_table?: string | null | undefined;
  error?: string | null | undefined;
}

/** The part of a source the snapshot words need. */
export interface SnapshotSourceLike {
  kind: string;
  refresh?: string | null | undefined;
  snapshot?: SnapshotLike | null | undefined;
}

/** One line of the plan: a table with the estimate the daemon made. */
export interface SnapshotTableLike {
  name: string;
  rows?: number | null | undefined;
  bytes?: number | null | undefined;
  fits: boolean;
  reason?: string | null | undefined;
}

export type SnapshotReading = "live" | "snapshot";

/** The Live / Snapshot switch of Settings. */
export const SNAPSHOT_READING: readonly { value: SnapshotReading; label: string }[] = [
  { value: "live", label: "Live" },
  { value: "snapshot", label: "Snapshot" },
];

/** How often a snapshot is taken again. The words say what the first choice is, since a snapshot has no Refresh. */
export const SNAPSHOT_REFRESH_CHOICES: readonly { value: "manual" | "daily" | "weekly"; label: string }[] = [
  { value: "manual", label: "Only when I press Take again" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
];

/** What the section is for, said once at the top of it. */
export const SNAPSHOT_INTRO =
  "For a database that is slow, far away or only reachable on the VPN. golem copies the tables you pick into Parquet files on this Mac, and the source reads the copy until you switch back to Live.";

export const SNAPSHOT_PRIVACY_NOTE = "A snapshot keeps the source's privacy level. The files stay on this Mac, in ~/.golem/data/snapshots/, and are deleted with the source.";

export const SNAPSHOT_LIVE_NOTE = "Tables that are not in the snapshot are still read live while Snapshot is on, and the Columns tab marks them live. A query that joins a copied table with a live one works.";

/** Said when the server cannot be reached with Snapshot on. */
export const SNAPSHOT_OFFLINE_NOTE = "The tables in the snapshot still work without the server.";

/** The word shown on a table that is read from the server while its source reads a snapshot. */
export const LIVE_WORD = "live";

/** `2100000` as `2.1 M`, `48000` as `48 k`, `310` as `310`. */
export function shortCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")} k`;
  return String(n);
}

/** `2.1 M rows` for a table in the checklist. A server that gave no estimate says so. */
export function snapshotRows(table: SnapshotTableLike): string {
  return table.rows === null || table.rows === undefined ? "rows not known" : `${shortCount(table.rows)} rows`;
}

/** The note after a row of the checklist: its rows, and why it cannot be ticked when it is too big. */
export function snapshotTableNote(table: SnapshotTableLike): string {
  const rows = snapshotRows(table);
  return table.fits || table.reason === null || table.reason === undefined ? rows : `${rows} · ${table.reason}`;
}

/** `about 140 MB` for the ticked tables, or what is known when the server gave no row count for one. */
export function snapshotEstimate(tables: readonly SnapshotTableLike[], ticked: ReadonlySet<string>): string {
  const chosen = tables.filter((table) => ticked.has(table.name));
  if (chosen.length === 0) return "no table ticked";
  const known = chosen.filter((table) => table.bytes !== null && table.bytes !== undefined);
  const sum = known.reduce((total, table) => total + (table.bytes ?? 0), 0);
  if (known.length === 0) return "size not known";
  const text = `about ${bytesText(sum)}`;
  return known.length === chosen.length ? text : `${text} and more (${chosen.length - known.length} not known)`;
}

/** `2 tables`. */
function tablesText(n: number): string {
  return n === 1 ? "1 table" : `${n} tables`;
}

/** `taken today 14:02 · 2 tables · 138 MB`, or null when there is no snapshot. */
export function snapshotSummary(snapshot: SnapshotLike | null | undefined, now: Date = new Date()): string | null {
  if (snapshot === null || snapshot === undefined || snapshot.taken_at === null || snapshot.taken_at === undefined) return null;
  return [`taken ${stampWords(snapshot.taken_at, now)}`, tablesText(snapshot.tables?.length ?? 0), bytesText(snapshot.bytes ?? 0)].join(" · ");
}

/** Whether the source reads its snapshot. */
export function readsSnapshot(source: SnapshotSourceLike): boolean {
  return source.snapshot?.on === true && source.snapshot.taken_at !== null && source.snapshot.taken_at !== undefined;
}

/** `refreshes every day`, or what happens when it is by hand. */
function takeWords(refresh: string | null | undefined): string {
  if (refresh === "daily") return "taken again every day";
  if (refresh === "weekly") return "taken again every week";
  return "taken again when you press Take again";
}

/**
 * The line under the header of a source that reads a snapshot:
 * `▣ Snapshot taken today 14:02 · 2 tables · 138 MB · taken again every day`. Null for any other source.
 */
export function snapshotLine(source: SnapshotSourceLike, now: Date = new Date()): string | null {
  if (!readsSnapshot(source)) return null;
  const summary = snapshotSummary(source.snapshot, now);
  if (summary === null) return null;
  return `▣ Snapshot ${summary} · ${takeWords(source.refresh)}`;
}

/** How far a snapshot is, or null when none is being taken: `orders · 1 of 3 tables`, with the fraction for a bar. */
export function snapshotProgress(snapshot: SnapshotLike | null | undefined): { text: string; fraction: number } | null {
  if (snapshot === null || snapshot === undefined || snapshot.taking_total === null || snapshot.taking_total === undefined) return null;
  const total = snapshot.taking_total;
  const done = Math.min(snapshot.taking_done ?? 0, total);
  const at = snapshot.taking_table === null || snapshot.taking_table === undefined ? "" : `${snapshot.taking_table} · `;
  return { text: `${at}${done} of ${tablesText(total)}`, fraction: total === 0 ? 0 : done / total };
}

/** The words for the Delete button's one question. */
export function snapshotDeleteQuestion(source: { name: string }): string {
  return `Delete the snapshot of ${source.name}? The files go and the source reads the server again. You can take a new one at any time.`;
}
