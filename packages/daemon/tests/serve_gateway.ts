// The real serve listener of the gateway, in front of a daemon socket: what `golem serve` starts,
// without the CLI. `test_serve_chat_sdk.py` runs it with `bun` and talks to it with the OpenAI SDK.
//   bun serve_gateway.ts <daemon socket> <port>

import { startServeListener, unixAppDaemon, v1Routes } from "../../gateway/src/bun/serve.ts";

const [socketPath, port] = process.argv.slice(2);
if (socketPath === undefined || port === undefined) throw new Error("usage: serve_gateway.ts <socket> <port>");

startServeListener({
  host: "127.0.0.1",
  port: Number(port),
  ready: async () => ({ ok: true }),
  routes: [v1Routes({ daemon: unixAppDaemon(socketPath) })],
});
console.log("ready");
