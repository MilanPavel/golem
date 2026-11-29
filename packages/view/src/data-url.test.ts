import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesText, downloadLine, downloadProgress, refreshWords, urlCheckText, stampWords } from "./data-url.ts";

const NOW = new Date(2026, 10, 29, 9, 30);

test("a size is said in decimal units", () => {
  assert.equal(bytesText(184_000_000), "184 MB");
  assert.equal(bytesText(1_500), "1.5 kB");
  assert.equal(bytesText(2_000_000_000), "2 GB");
  assert.equal(bytesText(12), "12 B");
});

test("Check says the type, the size and the host", () => {
  assert.equal(urlCheckText({ kind: "parquet", size: 184_000_000, host: "data.example.org" }), "Parquet · 184 MB · data.example.org");
  assert.equal(urlCheckText({ kind: "csv", size: null, host: "h.test" }), "CSV · h.test");
});

test("a time is said as today, yesterday or a date", () => {
  assert.equal(stampWords(new Date(2026, 10, 29, 6, 0).toISOString(), NOW), "today 06:00");
  assert.equal(stampWords(new Date(2026, 10, 28, 6, 0).toISOString(), NOW), "yesterday 06:00");
  assert.equal(stampWords(new Date(2026, 10, 27, 6, 0).toISOString(), NOW), "27 Nov 06:00");
});

test("the download line has the age, the size and the refresh, and only for a url source", () => {
  const source = { kind: "url", status: "ready", downloaded_at: new Date(2026, 10, 29, 6, 0).toISOString(), download_bytes: 184_000_000, refresh: "daily" };
  assert.equal(downloadLine(source, NOW), "⤓ Downloaded today 06:00 · 184 MB · refreshes every day");
  assert.equal(downloadLine({ ...source, refresh: null }, NOW), "⤓ Downloaded today 06:00 · 184 MB · refreshes when you press Refresh");
  assert.equal(downloadLine({ ...source, kind: "files" }, NOW), null);
  assert.equal(downloadLine({ ...source, downloaded_at: null }, NOW), null);
  assert.equal(refreshWords("weekly"), "refreshes every week");
});

test("progress says how far, with a fraction when the size is known", () => {
  assert.deepEqual(downloadProgress({ kind: "url", status: "reading", download_done: 92_000_000, download_total: 184_000_000 }), { text: "92 of 184 MB", fraction: 0.5 });
  assert.deepEqual(downloadProgress({ kind: "url", status: "reading", download_done: 5_000, download_total: null }), { text: "5 kB so far", fraction: null });
  assert.equal(downloadProgress({ kind: "url", status: "ready" }), null);
});
