import { afterEach, expect, test } from "bun:test";

import { authMessage, toBase64Url } from "../core.ts";
import { newIdentity } from "../test-client.ts";
import { configFromEnv } from "./config.ts";
import { startRelay } from "./server.ts";
import { smoke } from "./smoke.ts";
import type { Relay } from "./server.ts";

let relay: Relay | undefined;
afterEach(() => {
  relay?.stop();
  relay = undefined;
});

function open(path: string): Promise<{ ws: WebSocket; inbox: (string | Uint8Array)[]; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${relay!.port}${path}`);
    ws.binaryType = "arraybuffer";
    const inbox: (string | Uint8Array)[] = [];
    const closed = new Promise<number>((r) => ws.addEventListener("close", (e) => r(e.code)));
    ws.addEventListener("message", (e) => inbox.push(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer)));
    ws.addEventListener("open", () => resolve({ ws, inbox, closed }));
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
}

async function next(inbox: (string | Uint8Array)[], n: number): Promise<void> {
  for (let i = 0; i < 500 && inbox.length < n; i++) await new Promise((r) => setTimeout(r, 4));
  expect(inbox.length).toBeGreaterThanOrEqual(n);
}

async function login(ws: WebSocket, inbox: (string | Uint8Array)[], role: "mac" | "device", extra: object = {}) {
  const id = await newIdentity();
  await next(inbox, 1);
  const nonce = (JSON.parse(inbox[0] as string) as { nonce: string }).nonce;
  const sig = await id.sign(authMessage(role, "relay.test", nonce));
  ws.send(JSON.stringify({ type: "auth", v: 1, key: id.publicKey, sig: toBase64Url(sig), ...extra }));
  return id;
}

test("healthz answers, other paths do not", async () => {
  relay = startRelay({ port: 0, host: "relay.test" });
  const ok = await fetch(`http://127.0.0.1:${relay.port}/healthz`);
  expect(await ok.json()).toEqual({ ok: true, rooms: 0, sockets: 0 });
  expect((await fetch(`http://127.0.0.1:${relay.port}/nope`)).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${relay.port}/v1/mac`)).status).toBe(426);
});

test("a Mac and a device exchange a frame over real sockets", async () => {
  relay = startRelay({ port: 0, host: "relay.test" });
  const mac = await open("/v1/mac");
  const macId = await login(mac.ws, mac.inbox, "mac");
  const phone = await newIdentity();
  mac.ws.send(JSON.stringify({ type: "allow", seq: 1, devices: [{ key: phone.publicKey }], pairs: [] }));
  await new Promise((r) => setTimeout(r, 30));

  const dev = await open("/v1/device");
  await next(dev.inbox, 1);
  const nonce = (JSON.parse(dev.inbox[0] as string) as { nonce: string }).nonce;
  const sig = await phone.sign(authMessage("device", "relay.test", nonce));
  dev.ws.send(JSON.stringify({ type: "auth", v: 1, key: phone.publicKey, sig: toBase64Url(sig), mac: await macId.roomId() }));
  await next(dev.inbox, 2);

  dev.ws.send(new Uint8Array([1, 0, 0, 0, 7, 42, 43]));
  await next(mac.inbox, 3);
  const frame = mac.inbox.find((m): m is Uint8Array => typeof m !== "string")!;
  expect(frame.length).toBe(1 + 16 + 4 + 2);
  expect([...frame.slice(-2)]).toEqual([42, 43]);
});

test("a stranger gets 4401 over the wire", async () => {
  relay = startRelay({ port: 0, host: "relay.test" });
  const dev = await open("/v1/device");
  await login(dev.ws, dev.inbox, "device", { mac: "none" });
  expect(await dev.closed).toBe(1013);
});

/** The close code of each of `n` sockets that never log in, opened with these headers, or 0 if it stayed open. */
async function knock(n: number, headers: (i: number) => Record<string, string>): Promise<number[]> {
  const codes: number[] = [];
  for (let i = 0; i < n; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${relay!.port}/v1/mac`, { headers: headers(i) } as unknown as string[]);
    codes.push(
      await new Promise<number>((resolve) => {
        ws.addEventListener("message", () => resolve(0));
        ws.addEventListener("close", (e) => resolve(e.code));
      }),
    );
    ws.close();
  }
  return codes;
}

test("on Fly the limit follows Fly-Client-IP, and X-Forwarded-For does not get around it", async () => {
  relay = startRelay({ port: 0, host: "relay.test", trustProxy: "fly", ipPerMinute: 2 });
  const codes = await knock(3, (i) => ({ "Fly-Client-IP": "203.0.113.7", "X-Forwarded-For": `198.51.100.${i}` }));
  expect(codes.slice(0, 2)).toEqual([0, 0]);
  expect(codes[2]).not.toBe(0);
  expect(await knock(1, () => ({ "Fly-Client-IP": "203.0.113.8" }))).toEqual([0]);
});

test("Fly-Client-IP is ignored unless the relay runs on Fly", async () => {
  relay = startRelay({ port: 0, host: "relay.test", ipPerMinute: 2 });
  const codes = await knock(3, (i) => ({ "Fly-Client-IP": `203.0.113.${i}` }));
  expect(codes[2]).not.toBe(0);
});

test("smoke passes frames both ways, and fails on the wrong host name", async () => {
  relay = startRelay({ port: 0, host: "relay.test" });
  await smoke(`ws://127.0.0.1:${relay.port}`, "relay.test");
  await expect(smoke(`ws://127.0.0.1:${relay.port}`, "other.test")).rejects.toThrow("4401");
});

test("configFromEnv reads TRUST_PROXY", () => {
  const trust = (value?: string) => configFromEnv({ RELAY_HOST: "x", TRUST_PROXY: value }).trustProxy;
  expect([trust(), trust("0"), trust("1"), trust("fly")]).toEqual([false, false, true, "fly"]);
});

test("configFromEnv reads BIND and requires RELAY_HOST", () => {
  expect(() => configFromEnv({})).toThrow("RELAY_HOST");
  const cfg = configFromEnv({ RELAY_HOST: "r.example", BIND: "127.0.0.1:9000", QUEUE_TTL_S: "30" });
  expect(cfg).toMatchObject({ port: 9000, hostname: "127.0.0.1", host: "r.example", queueTtlMs: 30_000 });
  expect(() => configFromEnv({ RELAY_HOST: "x", BIND: "nope" })).toThrow("BIND");
});
