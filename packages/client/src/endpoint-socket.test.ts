import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connectEndpoint, readConnectionFile } from "./endpoint-socket.ts";
import { resolveEndpoint } from "./socket-path.ts";

test("the Windows endpoint is a connection file, and the others a socket", () => {
  assert.equal(resolveEndpoint("/h", "win32").kind, "tcp");
  assert.equal(resolveEndpoint("/h", "darwin").kind, "unix");
  assert.equal(resolveEndpoint("/h", "linux").kind, "unix");
  assert.equal(path.basename(resolveEndpoint("/h", "win32").address), "golem.sock");
});

test("a connection file is read, and anything else is null", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "golem-conn-"));
  try {
    const file = path.join(dir, "golem.sock");
    assert.equal(readConnectionFile(file), null);
    writeFileSync(file, "not json");
    assert.equal(readConnectionFile(file), null);
    writeFileSync(file, JSON.stringify({ host: "127.0.0.1" }));
    assert.equal(readConnectionFile(file), null);
    writeFileSync(file, JSON.stringify({ host: "127.0.0.1", port: 9, token: "t" }));
    assert.deepEqual(readConnectionFile(file), { host: "127.0.0.1", port: 9, token: "t" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on Windows the token is the first line the daemon reads", async () => {
  const received = new Promise<string>((resolve) => {
    const server = net.createServer((socket) => {
      socket.once("data", (chunk) => {
        resolve(chunk.toString("utf8"));
        socket.destroy();
        server.close();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      const dir = mkdtempSync(path.join(os.tmpdir(), "golem-conn-"));
      const file = path.join(dir, "golem.sock");
      writeFileSync(file, JSON.stringify({ host: "127.0.0.1", port, token: "secret" }));
      const socket = connectEndpoint(file, "win32");
      socket.on("close", () => rmSync(dir, { recursive: true, force: true }));
      socket.on("error", () => undefined);
    });
  });
  assert.equal(await received, "secret\n");
});
