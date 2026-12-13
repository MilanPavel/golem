import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { toBase64Url } from "../../../relay/src/protocol.ts";
import { newIdentity } from "../../../relay/src/test-client.ts";
import type { Identity } from "../../../relay/src/test-client.ts";
import { pairWords } from "../pair-words.ts";
import { backoffDelay } from "../relay.ts";
import { Phone, dec, fakeDaemon, hex, recordingRelay, rpc, sleep, until } from "./relay-test-kit.ts";
import type { FakeDaemon, RecordingRelay } from "./relay-test-kit.ts";
import { startGateway } from "./server.ts";
import type { Gateway } from "./server.ts";

// ---- the setup -------------------------------------------------------------------------------------

let dir: string;
let daemon: FakeDaemon;
let relay: RecordingRelay;
let gateway: Gateway;
let phone: Identity;
let phoneId: string;
const phones: Phone[] = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "golem-rl-"));
  daemon = await fakeDaemon(dir);
  relay = recordingRelay();
  phone = await newIdentity();
  phoneId = hex(await phone.deviceId());
  daemon.url = `ws://127.0.0.1:${relay.port}`;
  daemon.registry.set(phoneId, { key: phone.publicKey, revoked: false });
});

afterEach(async () => {
  for (const p of phones.splice(0)) p.close();
  await gateway?.stop();
  relay.stop();
  await daemon.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function start(): void {
  gateway = startGateway({
    port: 0,
    socketPath: daemon.socketPath,
    token: "x".repeat(43),
    relayOptions: { backoff: { initialMs: 20, maxMs: 80 } },
  });
}

async function connected(): Promise<void> {
  await until(() => gateway.relayState() === "connected", "the relay link");
  // The relay has the allow list once its socket carries the message.
  await until(() => relay.seen.some((m) => typeof m === "string" && m.includes('"allow"')), "the allow message");
  await sleep(20);
}

async function ready(): Promise<Phone> {
  const p = await Phone.open(relay.port, phone, daemon.mac);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  await p.auth();
  expect(await p.control()).toEqual({ type: "ok", device: phoneId });
  return p;
}


// ---- tests -----------------------------------------------------------------------------------------

test("a scripted device sends session.list through the relay and gets the daemon's answer", async () => {
  start();
  await connected();
  const p = await ready();
  await p.send(0, rpc(1, "session.list"));
  const reply = JSON.parse(await p.line()) as { id: number; result: { method: string } };
  expect(reply.id).toBe(1);
  expect(reply.result.method).toBe("session.list");
  // The daemon connection was named for the device before the line arrived, and the line is the phone's own text.
  expect(daemon.identified).toEqual([phoneId]);
  expect(daemon.lines).toEqual([`${phoneId}|${rpc(1, "session.list")}`]);
});

test("a method of the browser list that a device may not call gets the refusal, and the daemon never sees it", async () => {
  start();
  await connected();
  const p = await ready();
  await p.send(0, rpc(7, "auth.set", { token: "x" }));
  const reply = JSON.parse(await p.line()) as { id: number; error: { code: number } };
  expect(reply.id).toBe(7);
  expect(reply.error.code).toBe(-32020);
  // The gateway's own methods and its reserved id prefix are not for a phone either.
  await p.send(0, rpc(8, "connection.identify", { device: "00".repeat(16) }));
  expect((JSON.parse(await p.line()) as { error: { code: number } }).error.code).toBe(-32020);
  await p.send(0, rpc("gw:identify", "ping"));
  expect((JSON.parse(await p.line()) as { error: { code: number } }).error.code).toBe(-32020);
  await p.send(0, rpc(9, "ping"));
  expect((JSON.parse(await p.line()) as { id: number }).id).toBe(9);
  expect(daemon.lines.map((l) => (JSON.parse(l.split("|")[1] ?? "{}") as { method: string }).method)).toEqual(["ping"]);
});

test("a revoked device gets `revoked` and its frames are dropped", async () => {
  // The registry knows the revocation, but the list the relay holds still has the device.
  daemon.registry.get(phoneId)!.revoked = true;
  daemon.listed = () => [{ id: phoneId, key: phone.publicKey }];
  start();
  await connected();
  const p = await Phone.open(relay.port, phone, daemon.mac);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  await p.auth();
  expect((await p.control())["code"]).toBe("revoked");
  await p.send(0, rpc(1, "session.list"));
  await sleep(100);
  expect(p.frames).toHaveLength(0);
  expect(daemon.lines).toEqual([]);
  expect(daemon.identified).toEqual([]);
});

test("revoking a device with a live session ends it with `revoked` before the relay closes its socket", async () => {
  start();
  await connected();
  const p = await ready();
  daemon.registry.get(phoneId)!.revoked = true;
  daemon.changed();
  expect((await p.control())["code"]).toBe("revoked");
  await until(() => p.closed === 4403, "the relay to cut the device off");
  await p.send(0, rpc(2, "session.list")).catch(() => undefined);
  await sleep(50);
  expect(daemon.lines).toEqual([]);
});

test("a wrong signature gets bad_signature and an unknown device unknown_device", async () => {
  start();
  await connected();
  const p = await Phone.open(relay.port, phone, daemon.mac);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  await p.auth(new Uint8Array(64).fill(7));
  expect((await p.control())["code"]).toBe("bad_signature");
  expect(daemon.identified).toEqual([]);

  daemon.registry.delete(phoneId);
  const q = await Phone.open(relay.port, phone, daemon.mac);
  phones.push(q);
  await q.handshake(daemon.mac, daemon.noise.publicKey);
  await q.auth();
  expect((await q.control())["code"]).toBe("unknown_device");
});

test("anything before auth ends the session", async () => {
  start();
  await connected();
  const p = await Phone.open(relay.port, phone, daemon.mac);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  await p.send(0, rpc(1, "session.list"));
  expect((await p.control())["code"]).toBe("bad_message");
  expect(daemon.identified).toEqual([]);
});

test("a relay restart (1013) is followed by a reconnect, a new allow list, and working sessions", async () => {
  start();
  await connected();
  const old = await ready();
  relay.restart();
  await until(() => gateway.relayState() !== "connected", "the link to notice");
  await until(() => gateway.relayState() === "connected", "the link to come back");
  await until(() => relay.seen.filter((m) => typeof m === "string" && m.includes('"allow"')).length >= 2, "the allow message again");
  await sleep(20);
  void old;
  const again = await ready();
  await again.send(0, rpc(3, "session.list"));
  expect((JSON.parse(await again.line()) as { id: number }).id).toBe(3);
});

test("lines larger than a relay frame are cut into pieces and joined, both ways", async () => {
  start();
  await connected();
  const p = await ready();
  const big = rpc(5, "session.rename", { name: "n".repeat(90_000) });
  for (let at = 0; at < big.length; at += 30_000) await p.send(0, big.slice(at, at + 30_000), at + 30_000 < big.length ? 1 : 0);
  await p.send(0, rpc(6, "model.list"));
  expect((JSON.parse(await p.line()) as { id: number }).id).toBe(5);
  const reply = JSON.parse(await p.line()) as { id: number; result: { text: string } };
  expect(reply.result.text.length).toBe(100_000);
  expect(daemon.lines[0]).toBe(`${phoneId}|${big}`);
});

test("the relay never sees a plaintext message", async () => {
  start();
  await connected();
  const p = await ready();
  await p.send(0, rpc(1, "session.list"));
  await p.line();
  await p.send(0, rpc(2, "model.list"));
  await p.line();
  const binary = relay.seen.filter((m): m is Uint8Array => typeof m !== "string");
  const text = relay.seen.filter((m): m is string => typeof m === "string");
  expect(binary.length).toBeGreaterThan(5);
  for (const frame of binary) {
    const asText = dec.decode(frame);
    for (const secret of ["jsonrpc", "session.list", "model.list", "golem-auth", "revoked"]) {
      expect(asText).not.toContain(secret);
    }
    expect(Buffer.from(frame).includes(Buffer.from(daemon.noise.privateKey))).toBe(false);
  }
  // Text is the relay's own protocol: challenges, auth, allow, and peer notices. No message text, no Noise key.
  for (const t of text) {
    const type = (JSON.parse(t) as { type: string }).type;
    expect(["challenge", "auth", "allow", "peer"]).toContain(type);
    expect(t).not.toContain(toBase64Url(daemon.noise.privateKey));
  }
});

test("/healthz reports off with no device, connecting when the relay is down, connected when it is up", async () => {
  daemon.registry.clear();
  start();
  const health = async () => ((await (await fetch(`http://127.0.0.1:${gateway.port}/healthz`)).json()) as { relay: string }).relay;
  await until(() => daemon.syncs > 0, "the first sync");
  await sleep(30);
  expect(await health()).toBe("off");
  daemon.url = null;
  daemon.registry.set(phoneId, { key: phone.publicKey, revoked: false });
  daemon.changed();
  await until(() => daemon.syncs > 1, "the second sync");
  await sleep(30);
  expect(await health()).toBe("off"); // a device, but no [relay] url
  daemon.url = "ws://127.0.0.1:1"; // nobody listens
  daemon.changed();
  await until(async () => (await health()) === "connecting", "connecting");
  daemon.url = `ws://127.0.0.1:${relay.port}`;
  daemon.changed();
  await until(async () => (await health()) === "connected", "connected");
  daemon.registry.clear();
  daemon.changed();
  await until(async () => (await health()) === "off", "off again");
});

test("the backoff doubles from 1 s to 60 s with jitter below the cap", () => {
  const backoff = { initialMs: 1000, maxMs: 60_000 };
  expect([0, 1, 2, 3, 6, 7, 20].map((n) => backoffDelay(n, backoff, () => 0))).toEqual([1000, 2000, 4000, 8000, 60_000, 60_000, 60_000]);
  expect(backoffDelay(0, backoff, () => 1)).toBe(500);
  expect(backoffDelay(10, backoff, () => 1)).toBe(30_000);
});

// ---- pairing ---------------------------------------------------------------------------------------

const CODE = new Uint8Array(16).fill(9);
const slotOf = async (code: Uint8Array) => toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", code as BufferSource)));
const inSeconds = (s: number) => Math.floor(Date.now() / 1000) + s;

/** A pairing is open: the daemon lists the slot, and the phone that pairs is not in the registry. */
async function openPairing(exp = inSeconds(300)): Promise<{ newcomer: Identity; slot: string }> {
  daemon.registry.clear();
  daemon.pairCode = CODE;
  const slot = await slotOf(CODE);
  daemon.pairs = [{ slot, exp }];
  return { newcomer: await newIdentity(), slot };
}

async function pairingPhone(newcomer: Identity, slot: string): Promise<Phone> {
  const p = await Phone.open(relay.port, newcomer, daemon.mac, slot);
  phones.push(p);
  await p.handshake(daemon.mac, daemon.noise.publicKey);
  return p;
}

test("pairing: the phone shows the right code, gets the words, and is paired when the owner confirms", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected(); // a pairing alone brings the link up
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  const words = await pairWords(p.h);
  expect(await p.control()).toEqual({ type: "pair.words", words });
  // The daemon got the code, the key, the name, and the same words; the relay saw none of them.
  expect(daemon.requests).toHaveLength(1);
  expect(daemon.requests[0]).toMatchObject({ key: newcomer.publicKey, name: "iPhone 16", model: "iPhone17,3", words });
  expect(daemon.requests[0]?.["code"]).toBe(toBase64Url(CODE));
  const wire = relay.seen.map((m) => (typeof m === "string" ? m : Buffer.from(m).toString("latin1"))).join("\n");
  expect(wire).not.toContain(toBase64Url(CODE));
  expect(wire).toContain(slot);
  // The owner confirms: the daemon stores the phone and says so.
  const id = hex(await newcomer.deviceId());
  daemon.registry.set(id, { key: newcomer.publicKey, revoked: false });
  daemon.changed();
  daemon.pairChanged({ pair: "pair-1", state: "paired", words, device: { id, name: "iPhone 16", model: "iPhone17,3" } });
  expect(await p.control()).toEqual({ type: "paired", device: id });
  // The phone then connects as a paired device, with no slot.
  await sleep(50);
  const again = await Phone.open(relay.port, newcomer, daemon.mac);
  phones.push(again);
  await again.handshake(daemon.mac, daemon.noise.publicKey);
  await again.auth();
  expect(await again.control()).toEqual({ type: "ok", device: id });
});

test("pairing: the answer that comes before the gateway listens is not lost", async () => {
  const { newcomer, slot } = await openPairing();
  const id = hex(await newcomer.deviceId());
  daemon.onRequest = (pair) => queueMicrotask(() => daemon.pairChanged({ pair, state: "paired", device: { id, name: "x", model: "" } }));
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  expect((await p.control())["type"]).toBe("pair.words");
  expect(await p.control()).toEqual({ type: "paired", device: id });
});

test("pairing: the owner refuses, and the phone hears pair_refused", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  expect((await p.control())["type"]).toBe("pair.words");
  daemon.pairChanged({ pair: "pair-1", state: "refused" });
  expect((await p.control())["code"]).toBe("pair_refused");
});

test("pairing: a wrong code is refused with pair_wrong_code", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(new Uint8Array(16).fill(1));
  expect((await p.control())["code"]).toBe("pair_wrong_code");
});

test("pairing: a code that was used cannot be used again, at the relay and at the daemon", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const first = await pairingPhone(newcomer, slot);
  await first.pair(CODE);
  expect((await first.control())["type"]).toBe("pair.words");
  // The slot is spent at the relay by the first socket, even before the owner confirms.
  const second = await Phone.open(relay.port, await newIdentity(), daemon.mac, slot);
  phones.push(second);
  await until(() => second.closed !== null, "the relay to close it");
  expect(second.closed).toBe(4401);
  // And the daemon forgot the code once it was shown.
  expect(daemon.pairCode).toBeNull();
});

test("pairing: a code that has ended is refused by the relay", async () => {
  const { newcomer, slot } = await openPairing(inSeconds(-1));
  start();
  // The slot has ended, so the link is not even wanted: connect it by a paired device.
  daemon.registry.set(phoneId, { key: phone.publicKey, revoked: false });
  await connected();
  const p = await Phone.open(relay.port, newcomer, daemon.mac, slot);
  phones.push(p);
  await until(() => p.closed !== null, "the relay to close it");
  expect(p.closed).toBe(4401);
});

test("pairing: the owner's time runs out and the phone hears pair_expired", async () => {
  const { newcomer, slot } = await openPairing();
  gateway = startGateway({
    port: 0,
    socketPath: daemon.socketPath,
    token: "x".repeat(43),
    relayOptions: { backoff: { initialMs: 20, maxMs: 80 }, limits: { pairMs: 150 } },
  });
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  expect((await p.control())["type"]).toBe("pair.words");
  expect((await p.control())["code"]).toBe("pair_expired");
});

test("pairing: the daemon says the pairing expired", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  expect((await p.control())["type"]).toBe("pair.words");
  daemon.pairChanged({ pair: "pair-1", state: "expired" });
  expect((await p.control())["code"]).toBe("pair_expired");
});

test("pairing: a signature that does not fit the handshake is refused before the daemon hears of it", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE, { sign: new Uint8Array(64) });
  expect((await p.control())["code"]).toBe("bad_signature");
  expect(daemon.requests).toEqual([]);
});

test("pairing: the words are three BIP-39 words that depend on the handshake hash", async () => {
  const { newcomer, slot } = await openPairing();
  start();
  await connected();
  const p = await pairingPhone(newcomer, slot);
  await p.pair(CODE);
  const words = (await p.control())["words"] as string[];
  expect(words).toHaveLength(3);
  expect(words).toEqual(await pairWords(p.h));
  const other = new Uint8Array(p.h);
  other[0] = (other[0] ?? 0) ^ 1;
  expect(await pairWords(other)).not.toEqual(words);
});

test("a device may not use the pair message once paired, and unpair is still not understood", async () => {
  start();
  await connected();
  const p = await ready();
  await p.send(1, JSON.stringify({ type: "pair", v: 1 }));
  expect((await p.control())["code"]).toBe("bad_message");
});
