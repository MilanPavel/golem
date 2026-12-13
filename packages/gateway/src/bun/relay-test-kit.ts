// Shared by the relay tests: a fake daemon, a relay that records its frames, and a scripted phone.
import { expect } from "bun:test";
import net from "node:net";
import path from "node:path";

import { createHub } from "../../../relay/src/core.ts";
import type { Conn, Handler, Hub, HubOptions, Role } from "../../../relay/src/core.ts";
import { authMessage, roomIdOf, toBase64Url, fromBase64Url } from "../../../relay/src/protocol.ts";
import { newIdentity } from "../../../relay/src/test-client.ts";
import type { Identity } from "../../../relay/src/test-client.ts";
import { createInitiator, generateKeyPair, x25519 } from "../noise.ts";
import type { KeyPair, Transport } from "../noise.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const none = new Uint8Array(0);
export const enc = new TextEncoder();
export const dec = new TextDecoder();

export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

// ---- a daemon that keeps the keys and the registry ------------------------------------------------

interface Registered {
  key: string;
  revoked: boolean;
}

export interface FakeDaemon {
  socketPath: string;
  mac: Identity;
  noise: KeyPair;
  url: string | null;
  seq: number;
  registry: Map<string, Registered>;
  /** Devices `device.sync` lists. Default: the registry's, minus the revoked. */
  listed: (() => { id: string; key: string }[]) | null;
  /** Every protocol line a connection that identified a device sent, as `device|line`. */
  lines: string[];
  identified: string[];
  syncs: number;
  /** The pair slots `device.sync` lists. */
  pairs: { slot: string; exp: number }[];
  /** The code of the open pairing, or null. A right code is spent by `device.pair.request`. */
  pairCode: Uint8Array | null;
  /** The params of every `device.pair.request` the gateway made. */
  requests: Record<string, unknown>[];
  /** Tell every connection how the pairing went, as `device.pair.changed`. */
  pairChanged(params: Record<string, unknown>): void;
  /** Answers for methods the fake does not know. Return the whole reply, `{ result }` or `{ error }`. */
  methods: Map<string, (params: Record<string, unknown>, device: string | null) => unknown>;
  /** Called with the id of the pairing a request opened, before the reply. */
  onRequest: ((pair: string) => void) | null;
  changed(): void;
  close(): Promise<void>;
}

export async function fakeDaemon(dir: string): Promise<FakeDaemon> {
  const mac = await newIdentity();
  const noise = generateKeyPair();
  const controls = new Set<net.Socket>();
  const sockets = new Set<net.Socket>();
  const daemon: FakeDaemon = {
    socketPath: path.join(dir, "d.sock"),
    mac,
    noise,
    url: null,
    seq: 1,
    registry: new Map(),
    listed: null,
    lines: [],
    identified: [],
    syncs: 0,
    pairs: [],
    pairCode: null,
    requests: [],
    onRequest: null,
    methods: new Map(),
    pairChanged(params) {
      for (const s of controls) s.write(`${JSON.stringify({ jsonrpc: "2.0", method: "device.pair.changed", params })}\n`);
    },
    changed() {
      daemon.seq += 1;
      for (const s of controls) s.write(`${JSON.stringify({ jsonrpc: "2.0", method: "device.changed", params: {} })}\n`);
    },
    close: () => new Promise((resolve) => (sockets.forEach((s) => s.destroy()), server.close(() => resolve()))),
  };

  async function answer(sock: net.Socket, state: { device: string | null }, req: { id: unknown; method: string; params?: Record<string, unknown> }): Promise<unknown> {
    const p = req.params ?? {};
    switch (req.method) {
      case "hello":
        controls.add(sock);
        return { result: { protocol_major: 2, protocol_minor: 0, daemon_version: "test" } };
      case "relay.sign": {
        const message = fromBase64Url(String(p["message"])) ?? none;
        if (!dec.decode(message).startsWith("golem-relay-v1\0")) return { error: { code: -32602, message: "invalid params" } };
        return { result: { sig: toBase64Url(await mac.sign(message)) } };
      }
      case "relay.dh": {
        const pub = fromBase64Url(String(p["public_key"])) ?? none;
        return { result: { shared: toBase64Url(x25519(noise.privateKey, pub)) } };
      }
      case "device.sync": {
        daemon.syncs += 1;
        const devices = daemon.listed
          ? daemon.listed()
          : [...daemon.registry].filter(([, d]) => !d.revoked).map(([id, d]) => ({ id, key: d.key }));
        return {
          result: {
            url: daemon.url,
            room: await mac.roomId(),
            mac_key: mac.publicKey,
            noise_key: toBase64Url(noise.publicKey),
            seq: daemon.seq,
            devices,
            pairs: daemon.pairs,
          },
        };
      }
      case "device.pair.request": {
        daemon.requests.push(p);
        const code = fromBase64Url(String(p["code"])) ?? none;
        if (daemon.pairCode === null || toBase64Url(code) !== toBase64Url(daemon.pairCode)) {
          return { error: { code: -32021, message: "wrong", data: { reason: daemon.pairCode === null ? "pair_expired" : "pair_wrong_code" } } };
        }
        daemon.pairCode = null; // spent by the first handshake that presents it
        daemon.pairs = [];
        daemon.changed();
        daemon.onRequest?.("pair-1");
        return { result: { pair: "pair-1" } };
      }
      case "connection.identify": {
        const id = String(p["device"]);
        const row = daemon.registry.get(id);
        if (!row) return { error: { code: -32021, message: "unknown device", data: { reason: "unknown_device" } } };
        if (row.revoked) return { error: { code: -32021, message: "device revoked", data: { reason: "revoked" } } };
        state.device = id;
        daemon.identified.push(id);
        return { result: {} };
      }
      case "model.list":
        return { result: { text: "m".repeat(100_000) } };
      default: {
        const custom = daemon.methods.get(req.method);
        if (custom) return custom(p, state.device);
        return { result: { method: req.method, sessions: [] } };
      }
    }
  }

  const server = net.createServer((sock) => {
    sockets.add(sock);
    const state = { device: null as string | null };
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      for (let at = buf.indexOf("\n"); at >= 0; at = buf.indexOf("\n")) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 1);
        const req = JSON.parse(line) as { id: unknown; method: string; params?: Record<string, unknown> };
        if (state.device !== null) daemon.lines.push(`${state.device}|${line}`);
        void answer(sock, state, req).then((reply) => sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, ...(reply as object) })}\n`));
      }
    });
    sock.on("error", () => undefined);
    sock.on("close", () => {
      sockets.delete(sock);
      controls.delete(sock);
    });
  });
  await new Promise<void>((resolve) => server.listen(daemon.socketPath, () => resolve()));
  return daemon;
}

// ---- a relay that writes down every frame ----------------------------------------------------------

export interface RelayShape {
  /** The hub's limits, as `HubOptions` names them. */
  hub?: Partial<HubOptions>;
  /** Hold every message from a client this long before the hub sees it, in order: a slow link. */
  delayMs?: number;
}

export interface RecordingRelay {
  port: number;
  /** Everything that crossed it, both ways: text as a string, frames as bytes. */
  seen: (string | Uint8Array)[];
  /** Forget the room and every socket, as a restart does. The clients are told 1013. */
  restart(): void;
  stop(): void;
}

export function recordingRelay(shape: RelayShape = {}): RecordingRelay {
  const seen: (string | Uint8Array)[] = [];
  let hub: Hub = createHub({ host: "127.0.0.1", ...shape.hub });
  interface Data {
    role: Role;
    handler?: Handler;
  }
  const server = Bun.serve<Data>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const p = new URL(req.url).pathname;
      const role: Role | null = p === "/v1/mac" ? "mac" : p === "/v1/device" ? "device" : null;
      if (role === null) return new Response("no", { status: 404 });
      return srv.upgrade(req, { data: { role } }) ? undefined : new Response("no", { status: 426 });
    },
    websocket: {
      open(ws) {
        const conn: Conn = {
          send(data) {
            seen.push(data);
            ws.send(data);
          },
          close(code, reason) {
            ws.close(code, reason);
          },
        };
        ws.data.handler = hub.open(conn, ws.data.role, "127.0.0.1");
      },
      message(ws, message) {
        const data = typeof message === "string" ? message : new Uint8Array(message);
        seen.push(data);
        const { handler } = ws.data;
        if (shape.delayMs) setTimeout(() => handler?.message(data), shape.delayMs);
        else handler?.message(data);
      },
      close(ws) {
        ws.data.handler?.close();
      },
    },
  });
  return {
    port: server.port ?? 0,
    seen,
    restart() {
      const old = hub;
      hub = createHub({ host: "127.0.0.1", ...shape.hub });
      old.shutdown();
    },
    stop() {
      hub.shutdown();
      void server.stop(true);
    },
  };
}

// ---- a phone: a P-256 key and a Noise initiator -----------------------------------------------------

export class Phone {
  readonly frames: Uint8Array[] = [];
  readonly texts: Record<string, unknown>[] = [];
  closed: number | null = null;
  private waiting: ((frame: Uint8Array) => void)[] = [];
  readonly sid = globalThis.crypto.getRandomValues(new Uint8Array(4));
  private transport: Transport | null = null;
  h: Uint8Array = none;

  private constructor(
    readonly ws: WebSocket,
    readonly id: Identity,
  ) {}

  static async open(port: number, id: Identity, mac: Identity, pairSlot?: string): Promise<Phone> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/device`);
    ws.binaryType = "arraybuffer";
    const phone = new Phone(ws, id);
    const challenge = new Promise<string>((resolve) => {
      ws.addEventListener("message", (e) => {
        if (typeof e.data === "string") {
          const msg = JSON.parse(e.data) as Record<string, unknown>;
          phone.texts.push(msg);
          if (msg["type"] === "challenge") resolve(String(msg["nonce"]));
        } else {
          const whole = new Uint8Array(e.data as ArrayBuffer);
          // A frame for another session of this device (an old socket's late answer) is not ours.
          if (whole.subarray(1, 5).some((b, i) => b !== phone.sid[i])) return;
          const frame = whole.slice(5); // 0x01 and the sid
          const waiter = phone.waiting.shift();
          if (waiter) waiter(frame);
          else phone.frames.push(frame);
        }
      });
      ws.addEventListener("close", (e) => {
        phone.closed = e.code;
      });
    });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("could not connect")));
    });
    const nonce = await challenge;
    const sig = await id.sign(authMessage("device", "127.0.0.1", nonce));
    ws.send(JSON.stringify({ type: "auth", v: 1, key: id.publicKey, sig: toBase64Url(sig), mac: await mac.roomId(), ...(pairSlot === undefined ? {} : { pair: pairSlot }) }));
    return phone;
  }

  /** What this phone has put on the wire: frames, bytes, and the largest frame. */
  framesSent = 0;
  bytesSent = 0;
  largestFrame = 0;

  frame(noise: Uint8Array): void {
    const out = new Uint8Array(1 + this.sid.length + noise.length);
    out[0] = 0x01;
    out.set(this.sid, 1);
    out.set(noise, 1 + this.sid.length);
    this.framesSent += 1;
    this.bytesSent += out.length;
    this.largestFrame = Math.max(this.largestFrame, out.length);
    this.ws.send(out);
  }

  next(ms = 2000): Promise<Uint8Array> {
    const queued = this.frames.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no frame arrived")), ms);
      this.waiting.push((f) => {
        clearTimeout(timer);
        resolve(f);
      });
    });
  }

  async handshake(mac: Identity, noisePublic: Uint8Array): Promise<void> {
    const room = fromBase64Url(await roomIdOf(mac.raw)) ?? none;
    const initiator = createInitiator({ prologue: new Uint8Array([...enc.encode("golem-noise-v1"), ...room]), remoteStatic: noisePublic });
    this.frame(await initiator.writeMessage1(none));
    const second = await initiator.readMessage2(await this.next());
    this.transport = second.transport;
    this.h = second.transport.handshakeHash;
  }

  async send(type: number, body: Uint8Array | string, flags = 0): Promise<void> {
    const bytes = typeof body === "string" ? enc.encode(body) : body;
    this.frame(await this.transport!.send.encrypt(none, new Uint8Array([type, flags, ...bytes])));
  }

  async auth(sign?: Uint8Array): Promise<void> {
    const message = new Uint8Array([...enc.encode("golem-auth-v1"), ...this.h]);
    const sig = sign ?? (await this.id.sign(message));
    await this.send(1, JSON.stringify({ type: "auth", v: 1, key: toBase64Url(this.id.raw), sig: toBase64Url(sig) }));
  }

  /** The `pair` control message: the code, this phone's key, its name, and its signature over the handshake. */
  async pair(code: Uint8Array, options: { name?: string; sign?: Uint8Array } = {}): Promise<void> {
    const message = new Uint8Array([...enc.encode("golem-pair-v1"), ...this.h]);
    const sig = options.sign ?? (await this.id.sign(message));
    await this.send(1, JSON.stringify({ type: "pair", v: 1, code: toBase64Url(code), key: toBase64Url(this.id.raw), name: options.name ?? "iPhone 16", model: "iPhone17,3", sig: toBase64Url(sig) }));
  }

  async receive(): Promise<{ type: number; flags: number; body: string }> {
    const plain = await this.transport!.receive.decrypt(none, await this.next());
    return { type: plain[0] ?? 0, flags: plain[1] ?? 0, body: dec.decode(plain.subarray(2)) };
  }

  /** The next control message. */
  async control(): Promise<Record<string, unknown>> {
    const m = await this.receive();
    expect(m.type).toBe(1);
    return JSON.parse(m.body) as Record<string, unknown>;
  }

  /** The next protocol line, joined from its pieces. */
  async line(): Promise<string> {
    let out = "";
    for (;;) {
      const m = await this.receive();
      expect(m.type).toBe(0);
      out += m.body;
      if ((m.flags & 1) === 0) return out;
    }
  }

  close(): void {
    this.ws.close();
  }
}


export const rpc = (id: number | string, method: string, params: Record<string, unknown> = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
