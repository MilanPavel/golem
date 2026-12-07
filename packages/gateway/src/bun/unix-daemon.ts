import { Socket } from "node:net";

import { connectEndpoint } from "@golem/client/node";

import type { DaemonHandlers, DaemonSocket, OpenDaemon } from "../daemon-rpc.ts";

/** Open a connection to the daemon for the relay link: its Unix socket, or on Windows its connection file (ADR-067). */
export function unixDaemon(address: string): OpenDaemon {
  return (handlers: DaemonHandlers): DaemonSocket => {
    let socket: Socket;
    let failed = false;
    try {
      socket = connectEndpoint(address);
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
