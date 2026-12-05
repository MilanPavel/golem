import { readFileSync } from "node:fs";
import net from "node:net";

/** What a Windows daemon writes in `run/golem.sock`: a loopback port and the token that opens it (ADR-067). */
export type ConnectionFile = { host: string; port: number; token: string };

/** Parse a connection file, or null when it is missing or not one. */
export function readConnectionFile(file: string): ConnectionFile | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { host, port, token } = raw as Record<string, unknown>;
    if (typeof host !== "string" || typeof port !== "number" || typeof token !== "string") return null;
    return { host, port, token };
  } catch {
    return null;
  }
}

/**
 * Open a socket to the daemon at `address` (what `resolveEndpoint` returns). On Windows the
 * address is a connection file: connect to its port and send the token as the first line. Elsewhere
 * it is a Unix socket path. A missing connection file connects to the path itself, which fails the
 * way a missing socket does.
 */
export function connectEndpoint(address: string, platform: NodeJS.Platform = process.platform): net.Socket {
  if (platform === "win32") {
    const info = readConnectionFile(address);
    if (info !== null) {
      const socket = net.createConnection({ host: info.host, port: info.port });
      socket.write(`${info.token}\n`);
      return socket;
    }
  }
  return net.createConnection(address);
}
