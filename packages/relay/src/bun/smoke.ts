// Check a running relay from outside: a made-up Mac and phone log in and send each other one frame.
//   bun packages/relay/src/bun/smoke.ts wss://relay.example.com [RELAY_HOST]
// The second argument is for a relay reached by another name than the one its clients sign.
import { authMessage, toBase64Url } from "../core.ts";
import type { Role } from "../core.ts";
import { deviceFrame, macFrame, newIdentity } from "../test-client.ts";
import type { Identity } from "../test-client.ts";

const TIMEOUT_MS = 10_000;

interface Link {
  ws: WebSocket;
  /** The next message that `pick` accepts. Rejects when the relay closes the socket or stays silent. */
  next<T>(what: string, pick: (data: string | Uint8Array) => T | undefined): Promise<T>;
}

function connect(url: string): Link {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const inbox: (string | Uint8Array)[] = [];
  let ended: string | undefined;
  let wake = (): void => undefined;
  ws.addEventListener("message", (e) => {
    inbox.push(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer));
    wake();
  });
  ws.addEventListener("close", (e) => {
    ended = `the relay closed ${url} with ${e.code}`;
    wake();
  });
  return {
    ws,
    async next(what, pick) {
      const deadline = Date.now() + TIMEOUT_MS;
      for (;;) {
        while (inbox.length > 0) {
          const found = pick(inbox.shift()!);
          if (found !== undefined) return found;
        }
        if (ended !== undefined) throw new Error(`${ended}, waiting for ${what}`);
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`no ${what} from ${url} in ${TIMEOUT_MS / 1000} s`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    },
  };
}

function ofType(type: string) {
  return (data: string | Uint8Array): Record<string, unknown> | undefined => {
    if (typeof data !== "string") return undefined;
    const msg = JSON.parse(data) as Record<string, unknown>;
    return msg["type"] === type ? msg : undefined;
  };
}

async function login(link: Link, role: Role, id: Identity, host: string, extra: object = {}): Promise<void> {
  const challenge = await link.next("challenge", ofType("challenge"));
  const sig = await id.sign(authMessage(role, host, String(challenge["nonce"])));
  link.ws.send(JSON.stringify({ type: "auth", v: 1, key: id.publicKey, sig: toBase64Url(sig), ...extra }));
}

/** Resolves when a frame went through the relay at `url` in both directions. */
export async function smoke(url: string, host = new URL(url).hostname): Promise<void> {
  const base = url.replace(/\/+$/, "");
  const [macId, phoneId] = [await newIdentity(), await newIdentity()];
  const mac = connect(`${base}/v1/mac`);
  let phone: Link | undefined;
  try {
    await login(mac, "mac", macId, host);
    mac.ws.send(JSON.stringify({ type: "allow", seq: 1, devices: [{ key: phoneId.publicKey }], pairs: [] }));
    // The relay does not confirm an `allow`. It answers a `push` in order, so the answer means the list is in.
    mac.ws.send(JSON.stringify({ type: "push" }));
    await mac.next("answer after the allow list", ofType("push_result"));

    phone = connect(`${base}/v1/device`);
    await login(phone, "device", phoneId, host, { mac: await macId.roomId() });
    await phone.next("peer state", ofType("peer"));

    const sid = [0, 0, 0, 7];
    const tail = (data: string | Uint8Array) => (typeof data === "string" ? undefined : [...data.slice(-2)].join());
    phone.ws.send(deviceFrame(sid, new Uint8Array([42, 43])));
    if ((await mac.next("frame from the phone", tail)) !== "42,43") throw new Error("the Mac got a different frame");
    mac.ws.send(macFrame(await phoneId.deviceId(), sid, new Uint8Array([44, 45])));
    if ((await phone.next("frame from the Mac", tail)) !== "44,45") throw new Error("the phone got a different frame");
  } finally {
    mac.ws.close();
    phone?.ws.close();
  }
}

if (import.meta.main) {
  const [url, host] = process.argv.slice(2);
  if (!url) {
    console.error("usage: bun packages/relay/src/bun/smoke.ts wss://relay.example.com [RELAY_HOST]");
    process.exit(2);
  }
  try {
    await smoke(url, host);
    console.log(`${url}: two clients reached each other`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
