import assert from "node:assert/strict";
import { test } from "node:test";

import { insertText } from "./edit.ts";
import {
  addEntry,
  clipboardPicture,
  replaceMentions,
  deleteFileToken,
  fileRow,
  filesHint,
  fileToken,
  liveEntries,
  mentionedPaths,
  noFiles,
  pastedPaths,
  shellWords,
  updateEntry,
  uploadPath,
  withoutTokens,
  type FileEntry,
  type UploadClient,
} from "./files.ts";

const HOME = "/Users/me";
const EXISTING = new Set(["/Users/me/shot.png", "/Users/me/my notes.txt", "/Users/me/my pic.png", "/Users/me/a.txt", "/work/b.md"]);
const deps = { isFile: (path: string) => EXISTING.has(path), home: HOME };

test("a file is one token named after it, numbered when the name is taken", () => {
  const first = addEntry(noFiles, "/Users/me/shot.png");
  assert.equal(first.entry.token, "[shot.png]");
  assert.equal(first.entry.picture, true);
  const second = addEntry(first.files, "/other/shot.png");
  assert.equal(second.entry.token, "[shot.png #2]");
  assert.equal(fileToken(noFiles, "a[1].txt"), "[a_1_.txt]");
  assert.equal(addEntry(noFiles, "/Users/me/a.txt").entry.picture, false);
});

test("backspace right after a file token removes all of it, and elsewhere does nothing special", () => {
  const { files } = addEntry(noFiles, "/Users/me/shot.png");
  const draft = insertText(insertText({ text: "see ", cursor: 4 }, "[shot.png] "), "why");
  assert.equal(deleteFileToken(draft, files), null);
  assert.deepEqual(deleteFileToken({ text: draft.text, cursor: 14 }, files), { text: "see  why", cursor: 4 });
  assert.equal(deleteFileToken({ text: "see", cursor: 3 }, files), null);
});

test("several tokens stand in order, and one deleted from the text is not live", () => {
  let files = addEntry(noFiles, "/Users/me/shot.png").files;
  files = addEntry(files, "/Users/me/a.txt").files;
  const text = "[a.txt] and [shot.png] why";
  assert.deepEqual(liveEntries(text, files).map((entry) => entry.name), ["a.txt", "shot.png"]);
  assert.deepEqual(liveEntries("[a.txt] only", files).map((entry) => entry.name), ["a.txt"]);
  assert.equal(withoutTokens(text, files), "and why");
  assert.equal(withoutTokens("[shot.png]", files), "");
});

test("a dropped picture path is found plain, quoted, with escaped spaces, as a URL, and with ~", () => {
  const pic = ["/Users/me/my pic.png"];
  assert.deepEqual(pastedPaths("/Users/me/shot.png", deps), ["/Users/me/shot.png"]);
  assert.deepEqual(pastedPaths("/Users/me/shot.png\n", deps), ["/Users/me/shot.png"]);
  assert.deepEqual(pastedPaths("'/Users/me/my pic.png'", deps), pic);
  assert.deepEqual(pastedPaths('"/Users/me/my pic.png"', deps), pic);
  assert.deepEqual(pastedPaths("/Users/me/my\\ pic.png", deps), pic);
  assert.deepEqual(pastedPaths("/Users/me/my pic.png", deps), pic);
  assert.deepEqual(pastedPaths("file:///Users/me/my%20pic.png", deps), pic);
  assert.deepEqual(pastedPaths("~/shot.png", deps), ["/Users/me/shot.png"]);
  assert.deepEqual(pastedPaths("/Users/me/shot.png /Users/me/my\\ pic.png", deps), ["/Users/me/shot.png", ...pic]);
});

test("the path of a code or text file stays text, alone or mixed with a picture", () => {
  assert.equal(pastedPaths("/work/b.md", deps), null);
  assert.equal(pastedPaths("/Users/me/a.txt", deps), null);
  assert.equal(pastedPaths("'/Users/me/my notes.txt'", deps), null);
  assert.equal(pastedPaths("/Users/me/shot.png /work/b.md", deps), null);
  assert.equal(pastedPaths("/work/b.md\n/Users/me/shot.png", deps), null);
});

test("text that is not a file stays text", () => {
  assert.equal(pastedPaths("hello there", deps), null);
  assert.equal(pastedPaths("", deps), null);
  assert.equal(pastedPaths("/Users/me/missing.png", deps), null);
  assert.equal(pastedPaths("look at /Users/me/shot.png please", deps), null);
  assert.equal(pastedPaths("/Users/me/shot.png /Users/me/missing.png", deps), null);
  assert.equal(pastedPaths("relative/shot.png", deps), null);
  assert.equal(pastedPaths("'/Users/me/shot.png", deps), null);
  assert.deepEqual(shellWords("a 'b c' d\\ e"), ["a", "b c", "d e"]);
});

test("an @path that names a file becomes a mention; a plain @name or a missing file does not", () => {
  const text = "check @/Users/me/shot.png and @./a.txt then @data and @/nope.png";
  const found = mentionedPaths(text, "/Users/me", deps);
  assert.deepEqual(found.map((mention) => mention.path), ["/Users/me/shot.png", "/Users/me/a.txt"]);
  assert.equal(replaceMentions(text, found), "check /Users/me/shot.png and /Users/me/a.txt then @data and @/nope.png");
  assert.deepEqual(mentionedPaths("@~/shot.png", "/work", deps).map((mention) => mention.path), ["/Users/me/shot.png"]);
  assert.deepEqual(mentionedPaths("@../b.md x", "/work/sub", deps).map((mention) => mention.path), ["/work/b.md"]);
  assert.deepEqual(mentionedPaths("@/Users/me/my\\ notes.txt", "/", deps).map((mention) => mention.path), ["/Users/me/my notes.txt"]);
  assert.deepEqual(mentionedPaths("mail me@/Users/me/shot.png", "/", deps), []);
});

function entry(name: string, change: Partial<FileEntry>): FileEntry {
  return { ...addEntry(noFiles, `/x/${name}`).entry, ...change };
}

test("the hint line counts pictures and files, and names a refused one with its reason", () => {
  assert.equal(filesHint([]), null);
  assert.equal(filesHint([entry("shot.png", { status: "ready" })]), "1 picture");
  assert.equal(
    filesHint([entry("shot.png", { status: "ready" }), entry("a.txt", { status: "ready" }), entry("b.txt", { status: "ready" })]),
    "1 picture, 2 files",
  );
  assert.equal(filesHint([entry("shot.png", { status: "uploading" })]), "1 picture · 1 still going in");
  assert.equal(
    filesHint([entry("big.mov", { status: "refused", reason: "the file is 90 MB, over the limit" }), entry("a.txt", { status: "ready" })]),
    "1 file · big.mov was not taken: the file is 90 MB, over the limit",
  );
  assert.equal(filesHint([entry("big.mov", { status: "refused" })]), "big.mov was not taken: golem could not read it");
});

test("updateEntry changes one entry and leaves the map alone otherwise", () => {
  const { files, entry: added } = addEntry(noFiles, "/Users/me/a.txt");
  const next = updateEntry(files, added.token, { status: "ready" });
  assert.equal(files.get(added.token)?.status, "uploading");
  assert.equal(next.get(added.token)?.status, "ready");
  assert.equal(updateEntry(files, "[nope]", { status: "ready" }), files);
});

test("a transcript row has a kind mark, the name and the size", () => {
  assert.equal(fileRow({ name: "shot.png", mime: "image/png", size: 312_000 }), "[IMG] shot.png · 312 KB");
  assert.equal(fileRow({ name: "main.rs", size: 1_500_000 }), "[RS] main.rs · 1.5 MB");
  assert.equal(fileRow({ name: "Makefile", size: 10 }), "[FILE] Makefile · 10 B");
});

const KEPT = { id: "f_1", name: "shot.png", mime: "image/png", size: 5 };

function refusal(limit: string | null, message: string): Error {
  return Object.assign(new Error(message), { data: limit === null ? null : { limit } });
}

test("upload hands the path to the daemon and gives back the file", async () => {
  const seen: string[] = [];
  const client: UploadClient = {
    addFilePath: async (path) => {
      seen.push(path);
      return KEPT;
    },
  };
  assert.deepEqual(await uploadPath(client, "/a/shot.png", "s_1"), { ok: true, file: KEPT });
  assert.deepEqual(seen, ["/a/shot.png"]);
});

test("a refusal comes back with its reason, and a too large picture is shrunk once on a Mac", async () => {
  const tried: string[] = [];
  const client: UploadClient = {
    addFilePath: async (path) => {
      tried.push(path);
      if (path === "/a/shot.png") throw refusal("max_pixels", "the picture is too big");
      return KEPT;
    },
  };
  const shrink = async () => "/tmp/golem-pic-x/shot.png";
  assert.deepEqual(await uploadPath(client, "/a/shot.png", undefined, { platform: "darwin", shrink }), { ok: true, file: KEPT });
  assert.deepEqual(tried, ["/a/shot.png", "/tmp/golem-pic-x/shot.png"]);
  // Not on a Mac, not a picture, or another limit: no shrinking, the reason is shown.
  assert.deepEqual(await uploadPath(client, "/a/shot.png", undefined, { platform: "linux", shrink }), { ok: false, reason: "the picture is too big" });
  const total: UploadClient = {
    addFilePath: async () => {
      throw refusal("max_total_gb", "the store is full");
    },
  };
  assert.deepEqual(await uploadPath(total, "/a/shot.png", undefined, { platform: "darwin", shrink }), { ok: false, reason: "the store is full" });
  const doc: UploadClient = {
    addFilePath: async () => {
      throw refusal("max_file_mb", "the file is too big");
    },
  };
  assert.deepEqual(await uploadPath(doc, "/a/big.pdf", undefined, { platform: "darwin", shrink }), { ok: false, reason: "the file is too big" });
  assert.deepEqual(await uploadPath(client, "/a/shot.png", undefined, { platform: "darwin", shrink: async () => null }), {
    ok: false,
    reason: "the picture is too big",
  });
});

test("the clipboard picture is written by osascript on a Mac only, and null when there is none", async () => {
  assert.equal(await clipboardPicture({ platform: "linux" }), null);
  const calls: string[][] = [];
  const got = await clipboardPicture({
    platform: "darwin",
    tmp: async () => "/tmp/golem-clip-1",
    run: async (args) => {
      calls.push(args);
    },
  });
  assert.deepEqual(got, { path: "/tmp/golem-clip-1/picture.png", dir: "/tmp/golem-clip-1" });
  assert.ok(calls[0]?.some((arg) => arg.includes("/tmp/golem-clip-1/picture.png")));
  const none = await clipboardPicture({
    platform: "darwin",
    tmp: async () => "/tmp/golem-clip-nope",
    run: async () => {
      throw new Error("no picture");
    },
  });
  assert.equal(none, null);
});
