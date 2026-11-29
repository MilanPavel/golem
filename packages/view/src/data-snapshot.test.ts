import assert from "node:assert/strict";
import { test } from "node:test";
import { readsSnapshot, shortCount, snapshotEstimate, snapshotLine, snapshotProgress, snapshotRows, snapshotSummary, snapshotTableNote } from "./data-snapshot.ts";

const NOW = new Date(2026, 10, 29, 16, 0);
const TAKEN = new Date(2026, 10, 29, 14, 2).toISOString();
const SNAPSHOT = { on: true, taken_at: TAKEN, tables: ["orders", "customers"], bytes: 138_000_000 };

test("a row count is said short", () => {
  assert.equal(shortCount(310), "310");
  assert.equal(shortCount(48_000), "48 k");
  assert.equal(shortCount(1_500), "1.5 k");
  assert.equal(shortCount(2_100_000), "2.1 M");
  assert.equal(shortCount(310_000_000), "310 M");
  assert.equal(snapshotRows({ name: "a", rows: 2_100_000, fits: true }), "2.1 M rows");
  assert.equal(snapshotRows({ name: "a", fits: true }), "rows not known");
});

test("a table over the cap says why in the checklist, and one that fits says only its rows", () => {
  const big = { name: "events", rows: 310_000_000, fits: false, reason: "too big for a snapshot at the 2 GB cap" };
  assert.equal(snapshotTableNote(big), "310 M rows · too big for a snapshot at the 2 GB cap");
  assert.equal(snapshotTableNote({ name: "orders", rows: 2_100_000, fits: true }), "2.1 M rows");
});

test("the estimate adds the ticked tables, and says what it does not know", () => {
  const tables = [
    { name: "orders", rows: 2_100_000, bytes: 134_000_000, fits: true },
    { name: "customers", rows: 48_000, bytes: 4_000_000, fits: true },
    { name: "audit", fits: true },
  ];
  assert.equal(snapshotEstimate(tables, new Set(["orders", "customers"])), "about 138 MB");
  assert.equal(snapshotEstimate(tables, new Set()), "no table ticked");
  assert.equal(snapshotEstimate(tables, new Set(["audit"])), "size not known");
  assert.equal(snapshotEstimate(tables, new Set(["orders", "audit"])), "about 134 MB and more (1 not known)");
});

test("the summary has the age, the tables and the size, and the line says the snapshot is read", () => {
  assert.equal(snapshotSummary(SNAPSHOT, NOW), "taken today 14:02 · 2 tables · 138 MB");
  assert.equal(snapshotSummary(null, NOW), null);
  assert.equal(snapshotSummary({ on: false, tables: [], bytes: 0 }, NOW), null);
  const source = { kind: "postgres", refresh: "daily", snapshot: SNAPSHOT };
  assert.equal(snapshotLine(source, NOW), "▣ Snapshot taken today 14:02 · 2 tables · 138 MB · taken again every day");
  assert.equal(snapshotLine({ ...source, refresh: null }, NOW), "▣ Snapshot taken today 14:02 · 2 tables · 138 MB · taken again when you press Take again");
  assert.equal(snapshotLine({ ...source, snapshot: { ...SNAPSHOT, on: false } }, NOW), null);
  assert.equal(readsSnapshot({ kind: "postgres", snapshot: { ...SNAPSHOT, on: false } }), false);
  assert.equal(readsSnapshot({ kind: "files" }), false);
});

test("progress names the table and how many are done, and is null when nothing is taken", () => {
  assert.deepEqual(snapshotProgress({ taking_done: 1, taking_total: 3, taking_table: "customers" }), { text: "customers · 1 of 3 tables", fraction: 1 / 3 });
  assert.deepEqual(snapshotProgress({ taking_done: 0, taking_total: 1 }), { text: "0 of 1 table", fraction: 0 });
  assert.equal(snapshotProgress({ on: true, taken_at: TAKEN }), null);
  assert.equal(snapshotProgress(null), null);
});
