import { Socket, createConnection } from "node:net";

import type { DaemonHandlers, DaemonSocket, OpenDaemon } from "../daemon-rpc.ts";

/** Open a connection to the daemon's Unix socket for the relay link. */
export function unixDaemon(socketPath: string): OpenDaemon {
  return (handlers: DaemonHandlers): DaemonSocket => {
    let socket: Socket;
    let failed = false;
    try {
      socket = createConnection(socketPath);
    } catch {
      // Some bad paths throw at once instead of emitting "error".
      failed = true;
      socket = new Socket();
      queueMicrotask(() => handlers.error());
    }
    socket.on("connect", () => handlers.open());
    socket.on("data", (chunk) => handlers.data(chunk));
    socket.on("close", () => {
      if (!failed) handlers.close();
    });
    socket.on("error", () => handlers.error());
    return {
      write: (line) => void socket.write(line),
      backlog: () => socket.writableLength,
      destroy: () => void socket.destroy(),
      pause: () => void socket.pause(),
      resume: () => void socket.resume(),
    };
  };
}
