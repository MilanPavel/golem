import { writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

/**
 * Listen the way the daemon does on this system, for tests with a fake daemon. Elsewhere that is a
 * Unix socket at `address`. On Windows a file path cannot be listened on (EACCES), and the client
 * dials loopback TCP from a connection file at `address` (ADR-067), so the fake does the same: it
 * listens on a free loopback port, writes that file, and reads the token line off each new
 * connection before `handler` sees the socket.
 */
export async function listenEndpoint(
  address: string,
  handler: (socket: Socket) => void,
  platform: NodeJS.Platform = process.platform,
): Promise<Server> {
  if (platform !== "win32") {
    const server = destroyOnClose(createServer(handler));
    await new Promise<void>((resolve) => server.listen(address, resolve));
    return server;
  }
  const token = "test-token";
  const server = destroyOnClose(createServer((socket) => {
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const newline = head.indexOf("\n");
      if (newline < 0) return;
      socket.off("data", onData);
      socket.pause();
      if (head.subarray(0, newline).toString("utf8") !== token) {
        socket.destroy();
        return;
      }
      const rest = head.subarray(newline + 1);
      // pause() pins the stream as "paused by hand", and a handler that adds a "data" listener
      // later would never get it flowing. Put the stream back in the state of a socket nobody has
      // read from, which is what a Unix handler is given: the first "data" listener starts it.
      (socket as unknown as { _readableState: { flowing: boolean | null } })._readableState.flowing = null;
      handler(socket);
      // Bytes that came in the same chunk as the token reach the handler on the next turn of the
      // loop, as a Unix peer's would: a test that attaches its line reader after `accept` is
      // not too late.
      if (rest.length > 0) setImmediate(() => socket.unshift(rest));
    };
    socket.on("data", onData);
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  writeFileSync(address, JSON.stringify({ host: "127.0.0.1", port, token }));
  return server;
}

/** `close()` also destroys every accepted socket, so a test that fails halfway cannot keep the process alive. */
function destroyOnClose(server: Server): Server {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  const close = server.close.bind(server);
  server.close = (callback?: (error?: Error) => void) => {
    for (const socket of sockets) socket.destroy();
    return close(callback);
  };
  return server;
}
