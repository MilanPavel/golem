// Ticket 27.22: a 20 MB file over the relay. A real hub, the real gateway, a fake daemon that keeps uploads
// the way the real one does (in one book, not tied to a connection), and a scripted phone that sends
// 256 KiB chunks cut into relay frames. "Scaled" tests give the relay a faster limit than the default
// (ADR-051: 100 frames and 1 MiB a second) so that 20 MB takes seconds instead of half a minute; the
// phone then keeps to the same share of whatever limit the relay has.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CLOSE_RATE_LIMITED, CLOSE_TOO_BIG, MAX_FRAME_BYTES } from "../../../relay/src/protocol.ts";
import type { Identity } from "../../../relay/src/test-client.ts";
import { newIdentity } from "../../../relay/src/test-client.ts";
import { Phone, fakeDaemon, hex, recordingRelay, rpc, sleep, until } from "./relay-test-kit.ts";
import type { FakeDaemon, RecordingRelay, RelayShape } from "./relay-test-kit.ts";
import { startGateway } from "./server.ts";
import type { Gateway } from "./server.ts";

const CHUNK = 256 * 1024;
const MIB = 1024 * 1024;
/** The relay's own pieces: a Noise message carries 30 000 bytes of line at most. */
const PIECE = 30_000;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function sample(size: number): Uint8Array {
  // Not random, so a failure prints the same bytes; every chunk differs so a swap shows.
  const out = new Uint8Array(size);
  let x = 123456789;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

// ---- a daemon that keeps uploads in one book, as golem/server/uploads.py does ------------------------

interface Upload {
  size: number;
  seqs: number[];
  parts: Buffer[];
}

interface Book {
  uploads: Map<string, Upload>;
  files: Map<string, Buffer>;
  /** The seq of every chunk accepted, in the order accepted. */
  accepted: number[];
}

function keepUploads(daemon: FakeDaemon): Book {
  const book: Book = { uploads: new Map(), files: new Map(), accepted: [] };
  let n = 0;
  const bad = (reason: string, code: string) => ({ error: { code: -32602, message: reason, data: { reason: "upload", code } } });
  daemon.methods.set("file.begin", (p) => {
    const id = `u${(n += 1)}`;
    book.uploads.set(id, { size: Number(p["size"]), seqs: [], parts: [] });
    return { result: { upload_id: id } };
  });
  daemon.methods.set("file.chunk", (p) => {
    const up = book.uploads.get(String(p["upload_id"]));
    if (!up) return bad("there is no such upload; it may have timed out", "unknown");
    const seq = Number(p["seq"]);
    if (seq !== up.seqs.length) return bad(`chunk ${seq} is out of order; the next chunk is ${up.seqs.length}`, "order");
    up.seqs.push(seq);
    up.parts.push(Buffer.from(String(p["data"]), "base64"));
    book.accepted.push(seq);
    return { result: { received: up.parts.reduce((a, b) => a + b.length, 0) } };
  });
  daemon.methods.set("file.commit", (p) => {
    const id = String(p["upload_id"]);
    const up = book.uploads.get(id);
    if (!up) return bad("there is no such upload; it may have timed out", "unknown");
    book.uploads.delete(id);
    const whole = Buffer.concat(up.parts);
    if (whole.length !== up.size) return bad(`${whole.length} bytes arrived and file.begin named ${up.size}`, "size");
    const fileId = `f${(n += 1)}`;
    book.files.set(fileId, whole);
    return { result: { file: { id: fileId, size: whole.length, sha256: sha(whole) } } };
  });
  daemon.methods.set("file.fetch", (p) => {
    const whole = book.files.get(String(p["file_id"]));
    if (!whole) return bad("no such file", "unknown");
    const offset = Number(p["offset"]);
    const piece = whole.subarray(offset, offset + Number(p["length"]));
    return { result: { data: piece.toString("base64"), eof: offset + piece.length >= whole.length } };
  });
  return book;
}

// ---- the setup -------------------------------------------------------------------------------------

let dir: string;
let daemon: FakeDaemon;
let book: Book;
let relay: RecordingRelay;
let gateway: Gateway;
let identity: Identity;
let deviceId: string;
const phones: Phone[] = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "golem-rf-"));
  daemon = await fakeDaemon(dir);
  book = keepUploads(daemon);
  identity = await newIdentity();
  deviceId = hex(await identity.deviceId());
  daemon.registry.set(deviceId, { key: identity.publicKey, revoked: false });
});

afterEach(async () => {
  for (const p of phones.splice(0)) p.close();
  await gateway?.stop();
  relay?.stop();
  await daemon.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function startAll(shape: RelayShape = {}): Promise<void> {
  relay = recordingRelay(shape);
  daemon.url = `ws://127.0.0.1:${relay.port}`;
  gateway = startGateway({ port: 0, socketPath: daemon.socketPath, token: "x".repeat(43), relayOptions: { backoff: { initialMs: 20, maxMs: 80 } } });
  await until(() => gateway.relayState() === "connected", "the relay link");
  await until(() => relay.seen.some((m) => typeof m === "string" && m.includes('"allow"')), "the allow message");
  await sleep(20);
}

async function openPhone(): Promise<Phone> {
  const p = await Phone.open(relay.port, identity, daemon.mac);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  await p.auth();
  expect(await p.control()).toEqual({ type: "ok", device: deviceId });
  return p;
}

/** Keeps a sender at `bytesPerSecond` of wire bytes: it sleeps when it is ahead and never saves up credit. */
function pace(bytesPerSecond: number | null, phone: Phone): () => Promise<void> {
  let due = Date.now();
  let counted = 0;
  return async () => {
    if (bytesPerSecond === null) return;
    due = Math.max(due, Date.now()) + ((phone.bytesSent - counted) / bytesPerSecond) * 1000;
    counted = phone.bytesSent;
    const wait = due - Date.now();
    if (wait > 1) await sleep(wait);
  };
}

let nextId = 1;

/** One protocol line as pieces of at most 30 000 bytes, the last without the "more" flag. */
async function sendLine(p: Phone, line: string, after: () => Promise<void>): Promise<void> {
  for (let at = 0; at === 0 || at < line.length; at += PIECE) {
    await p.send(0, line.slice(at, at + PIECE), at + PIECE < line.length ? 1 : 0);
    await after();
  }
}

interface Reply {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: { code?: string } };
}

async function call(p: Phone, method: string, params: Record<string, unknown>, after: () => Promise<void>): Promise<Reply> {
  const id = (nextId += 1);
  await sendLine(p, rpc(id, method, params), after);
  const reply = JSON.parse(await p.line()) as Reply;
  expect(reply.id).toBe(id);
  return reply;
}

async function begin(p: Phone, size: number, after: () => Promise<void>): Promise<string> {
  const reply = await call(p, "file.begin", { name: "big.bin", size }, after);
  return String(reply.result?.["upload_id"]);
}

async function chunk(p: Phone, uploadId: string, bytes: Uint8Array, seq: number, after: () => Promise<void>): Promise<Reply> {
  const data = Buffer.from(bytes.subarray(seq * CHUNK, (seq + 1) * CHUNK)).toString("base64");
  return call(p, "file.chunk", { upload_id: uploadId, seq, data }, after);
}

const chunksOf = (size: number) => Math.ceil(size / CHUNK);

/** The scaled link: the relay allows `factor` times the default, and the phone keeps to 90% of that. */
function scaled(factor: number): { shape: RelayShape; rate: number } {
  return {
    shape: { hub: { bytesPerSecond: factor * MIB, framesPerSecond: factor * 100, frameBurst: factor * 200 } },
    rate: 0.9 * factor * MIB,
  };
}

// ---- tests -----------------------------------------------------------------------------------------

test("20 MB goes through the relay in 256 KiB chunks, in order, with the same sha256 (numbers go to the log)", async () => {
  await startAll({ hub: { bytesPerSecond: 1024 * MIB, framesPerSecond: 1_000_000, frameBurst: 1_000_000 } });
  const bytes = sample(20 * MIB);
  const p = await openPhone();
  const none = async () => undefined;
  const rssBefore = process.memoryUsage().rss;
  let peak = rssBefore;
  const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
  const started = performance.now();
  const id = await begin(p, bytes.length, none);
  for (let seq = 0; seq < chunksOf(bytes.length); seq++) expect((await chunk(p, id, bytes, seq, none)).result?.["received"]).toBe(Math.min((seq + 1) * CHUNK, bytes.length));
  const done = await call(p, "file.commit", { upload_id: id }, none);
  const seconds = (performance.now() - started) / 1000;
  clearInterval(watch);
  const file = done.result?.["file"] as { id: string; sha256: string };
  expect(book.accepted).toEqual(Array.from({ length: 80 }, (_, i) => i));
  expect(file.sha256).toBe(sha(bytes));
  expect(sha(book.files.get(file.id) ?? new Uint8Array(0))).toBe(sha(bytes));
  expect(p.closed).toBeNull();
  const frames = relay.seen.filter((m): m is Uint8Array => typeof m !== "string");
  const largest = Math.max(...frames.map((f) => f.length));
  expect(largest).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  console.log(
    `relay 20 MB upload: ${seconds.toFixed(2)} s, ${(bytes.length / MIB / seconds).toFixed(1)} MiB/s of file, ` +
      `${p.framesSent} frames from the phone (${(p.bytesSent / MIB).toFixed(1)} MiB on the wire), ${frames.length} frames across the relay both ways, ` +
      `largest frame ${largest} of ${MAX_FRAME_BYTES} bytes, rss ${(rssBefore / MIB).toFixed(0)} to ${(peak / MIB).toFixed(0)} MiB`,
  );
}, 60_000);

test("a slow link: 20 MB with a delay on every message and a relay limit the phone keeps under, nothing is cut", async () => {
  const { shape, rate } = scaled(8);
  await startAll({ ...shape, delayMs: 8 });
  const bytes = sample(20 * MIB);
  const p = await openPhone();
  const after = pace(rate, p);
  const id = await begin(p, bytes.length, after);
  for (let seq = 0; seq < chunksOf(bytes.length); seq++) await chunk(p, id, bytes, seq, after);
  const done = await call(p, "file.commit", { upload_id: id }, after);
  expect((done.result?.["file"] as { sha256: string }).sha256).toBe(sha(bytes));
  expect(p.closed).toBeNull();
  expect(relay.seen.some((m) => typeof m === "string" && m.includes("rate"))).toBe(false);
}, 60_000);

test("at the relay's default limits a phone that keeps under them sends 2 MiB, and the limits are the documented ones", async () => {
  await startAll();
  const bytes = sample(2 * MIB);
  const p = await openPhone();
  const after = pace(0.9 * MIB, p);
  const id = await begin(p, bytes.length, after);
  for (let seq = 0; seq < chunksOf(bytes.length); seq++) await chunk(p, id, bytes, seq, after);
  const done = await call(p, "file.commit", { upload_id: id }, after);
  expect((done.result?.["file"] as { sha256: string }).sha256).toBe(sha(bytes));
  expect(p.closed).toBeNull();
  // One chunk is ~350 KB of base64 in 12 pieces; each piece is a frame under the cap.
  expect(p.largestFrame).toBeLessThanOrEqual(MAX_FRAME_BYTES);
}, 60_000);

test("a phone that sends faster than 1 MiB a second is closed with 4429", async () => {
  await startAll();
  const bytes = sample(4 * MIB);
  const p = await openPhone();
  const none = async () => undefined;
  const id = await begin(p, bytes.length, none);
  // No pacing: 16 chunks in a row, 5.6 MB at once, against a 1 MiB budget.
  for (let seq = 0; seq < chunksOf(bytes.length) && p.closed === null; seq++) {
    const data = Buffer.from(bytes.subarray(seq * CHUNK, (seq + 1) * CHUNK)).toString("base64");
    await sendLine(p, rpc(1000 + seq, "file.chunk", { upload_id: id, seq, data }), none);
  }
  await until(() => p.closed !== null, "the relay to close the socket");
  expect(p.closed).toBe(CLOSE_RATE_LIMITED);
  expect(book.accepted.length).toBeLessThan(chunksOf(bytes.length));
}, 60_000);

test("a frame over 32 KiB is closed with 4413", async () => {
  await startAll();
  const p = await openPhone();
  p.frame(new Uint8Array(MAX_FRAME_BYTES - 5 + 1)); // 1 + 4 + payload = 32 769 bytes
  await until(() => p.closed !== null, "the relay to close the socket");
  expect(p.closed).toBe(CLOSE_TOO_BIG);
});

test("a download: file.fetch hands 1 MiB back in 256 KiB pieces through the gateway's pacing, sha256 equal", async () => {
  await startAll();
  const bytes = sample(MIB);
  const p = await openPhone();
  const none = async () => undefined;
  const after = pace(0.9 * MIB, p);
  const id = await begin(p, bytes.length, after);
  for (let seq = 0; seq < chunksOf(bytes.length); seq++) await chunk(p, id, bytes, seq, after);
  const fileId = ((await call(p, "file.commit", { upload_id: id }, after)).result?.["file"] as { id: string }).id;
  const got: Buffer[] = [];
  for (let offset = 0; ; ) {
    const r = (await call(p, "file.fetch", { file_id: fileId, offset, length: CHUNK }, none)).result as { data: string; eof: boolean };
    const piece = Buffer.from(r.data, "base64");
    got.push(piece);
    offset += piece.length;
    if (r.eof) break;
  }
  expect(sha(Buffer.concat(got))).toBe(sha(bytes));
  expect(p.closed).toBeNull();
}, 60_000);

test("resume: the link drops after chunk 20, the phone reconnects and continues at chunk 21, and one chunk lost in flight is not sent twice", async () => {
  const { shape, rate } = scaled(8);
  await startAll(shape);
  const bytes = sample(8 * MIB);
  const total = chunksOf(bytes.length);
  let p = await openPhone();
  let after = pace(rate, p);
  const id = await begin(p, bytes.length, after);
  for (let seq = 0; seq <= 20; seq++) await chunk(p, id, bytes, seq, after);
  // Chunk 21 goes out and the link dies before the answer is read: the phone cannot know if it arrived.
  const lost = Buffer.from(bytes.subarray(21 * CHUNK, 22 * CHUNK)).toString("base64");
  await sendLine(p, rpc(900, "file.chunk", { upload_id: id, seq: 21, data: lost }), after);
  p.ws.close();
  await sleep(100);
  p = await openPhone();
  after = pace(rate, p);
  // The daemon keeps the upload, so the phone tries chunk 21 again. If the daemon has it, the answer is "order, next is 22".
  const again = await chunk(p, id, bytes, 21, after);
  const next = /next chunk is (\d+)/.exec(again.error?.message ?? "")?.[1];
  expect(again.result !== undefined || (again.error?.data?.code === "order" && next === "22")).toBe(true);
  for (let seq = 22; seq < total; seq++) expect((await chunk(p, id, bytes, seq, after)).error).toBeUndefined();
  const done = await call(p, "file.commit", { upload_id: id }, after);
  expect((done.result?.["file"] as { sha256: string }).sha256).toBe(sha(bytes));
  expect(book.accepted).toEqual(Array.from({ length: total }, (_, i) => i));
}, 60_000);
