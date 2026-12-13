import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PROTOCOL_MAJOR } from "../../protocol/gen/version.ts";
import { connectGolem, type ChatEvent, type ConnectionState, type SessionSummary } from "./node.ts";
import { mergeSummary } from "./session-index.ts";
import { listenEndpoint } from "./test-endpoint.ts";
import { formatWireLine } from "./wire.ts";

interface FakeOptions {
  answerPing?: boolean;
  mismatch?: boolean;
  localUi?: boolean;
  onHello?: (socket: Socket) => void;
  onStatus?: boolean;
  eventBeforeStatus?: boolean;
  eventBeforePing?: boolean;
  statusExtra?: Record<string, unknown>;
  onAttach?: (socket: Socket, params: AttachParams, id: number) => void;
  results?: Record<string, unknown>;
  onRequest?: (socket: Socket, method: string, params: Record<string, unknown>) => void;
}

interface AttachParams {
  session_id: string;
  after_seq: number;
}

function deltaEvent(seq = 1): unknown {
  return {
    jsonrpc: "2.0",
    method: "event",
    params: {
      seq,
      session_id: "s_test",
      run_id: "r_test",
      ts: "2026-10-07T10:00:00+00:00",
      type: "message.delta",
      data: { message_id: "m_test", text: "H" },
    },
  };
}

function attach(socket: Socket, options: FakeOptions): void {
  let buffer = "";
  socket.on("error", () => {
    // The client may close while a reply is still being written.
  });
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const message = JSON.parse(line) as {
        id: number;
        method: string;
        params?: { nonce?: string } & Partial<AttachParams>;
      };
      options.onRequest?.(socket, message.method, message.params ?? {});
      if (message.method === "hello" && options.mismatch === true) {
        write(socket, {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32001, message: "protocol major mismatch: client 1, daemon 9" },
        });
      } else if (message.method === "hello") {
        write(socket, {
          jsonrpc: "2.0",
          id: message.id,
          result: { protocol_major: PROTOCOL_MAJOR, protocol_minor: 0, daemon_version: "0.0.0", ...(options.localUi === undefined ? {} : { local_ui: options.localUi }) },
        });
        options.onHello?.(socket);
      } else if (message.method === "ping" && options.answerPing === true) {
        if (options.eventBeforePing === true) {
          write(socket, deltaEvent());
        }
        write(socket, {
          jsonrpc: "2.0",
          id: message.id,
          result: { type: "system.ping", nonce: message.params?.nonce },
        });
      } else if (message.method === "session.attach" && options.onAttach !== undefined) {
        options.onAttach(
          socket,
          { session_id: message.params?.session_id ?? "", after_seq: message.params?.after_seq ?? 0 },
          message.id,
        );
      } else if (options.results?.[message.method] !== undefined) {
        write(socket, { jsonrpc: "2.0", id: message.id, result: options.results[message.method] });
      } else if (message.method === "daemon.status") {
        if (options.eventBeforeStatus === true) {
          write(socket, deltaEvent());
        }
        write(socket, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            pid: 7,
            version: "0.0.0",
            protocol_major: PROTOCOL_MAJOR,
            protocol_minor: 0,
            uptime_seconds: 3,
            state: "running",
            ...options.statusExtra,
          },
        });
      }
      newline = buffer.indexOf("\n");
    }
  });
}

function write(socket: Socket, body: unknown): void {
  socket.write(`${JSON.stringify(body)}\n`);
}

// sockaddr_un is 104 bytes on macOS, including the NUL. The longest path built under the
// directory is "/c-XXXXXX/s.sock"; keep margin. A long repo path (a git worktree) falls
// back to a short temp dir.
function makeSocketDir(repoRoot: string): string {
  // Windows has no sockaddr_un limit here: the "socket" is a connection file for loopback TCP.
  if (process.platform === "win32") return mkdtempSync(path.join(tmpdir(), "golem-c-"));
  const root = path.join(repoRoot, ".test-socks");
  if (Buffer.byteLength(root) + 40 <= 103) {
    mkdirSync(root, { recursive: true });
    return mkdtempSync(path.join(root, "c-"));
  }
  return mkdtempSync("/var/tmp/gt");
}

async function listen(
  handler: (socket: Socket) => void,
): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const dir = makeSocketDir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."));
  const socketPath = path.join(dir, "s.sock");
  const server = await listenEndpoint(socketPath, handler);
  return {
    socketPath,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("timed out waiting");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function statuses(states: ConnectionState[]): string[] {
  return states.map((state) => state.status);
}

test("reconnects after the daemon drops the socket", async () => {
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    const mine = connections;
    attach(socket, {
      onHello: () => {
        if (mine === 1) {
          socket.end();
        }
      },
    });
  });
  const seen: ConnectionState[] = [];
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
  });
  client.onState((state) => seen.push(state));
  try {
    await client.ready;
    await waitFor(() => statuses(seen).includes("reconnecting") && connections >= 2);
    await waitFor(() => client.state.status === "connected");
    assert.ok(statuses(seen).includes("connected"));
    assert.ok(statuses(seen).includes("reconnecting"));
    const reconnecting = seen.find((state) => state.status === "reconnecting");
    assert.ok(reconnecting && !("closeCode" in reconnecting));
  } finally {
    client.close();
    await server.close();
  }
});

test("protocol mismatch does not retry", async () => {
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    attach(socket, { mismatch: true });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
  });
  try {
    await assert.rejects(client.ready, /protocol major mismatch/);
    assert.equal(client.state.status, "rejected");
    if (client.state.status === "rejected") {
      assert.match(client.state.reason, /protocol major mismatch/);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(connections, 1);
  } finally {
    client.close();
    await server.close();
  }
});

test("heartbeat timeout reconnects", async () => {
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    attach(socket, { answerPing: connections > 1 });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 30,
    heartbeatTimeoutMs: 40,
  });
  try {
    await client.ready;
    await waitFor(() => connections >= 2 && client.state.status === "connected");
  } finally {
    client.close();
    await server.close();
  }
});

test("checkNow pings at once when the link is open, and not before", async () => {
  let pings = 0;
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      onRequest: (_socket, method) => {
        if (method === "ping") {
          pings += 1;
        }
      },
    });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "web",
    reconnect: false,
    heartbeatMs: 60_000,
    heartbeatTimeoutMs: 60,
  });
  try {
    client.checkNow();
    await client.ready;
    assert.equal(pings, 0);
    client.checkNow();
    await waitFor(() => pings === 1);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(client.state.status, "connected");
  } finally {
    client.close();
    await server.close();
  }
});

test("checkNow on a silent daemon drops the link after the timeout", async () => {
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    attach(socket, { answerPing: connections > 1 });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "web",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
    heartbeatTimeoutMs: 60,
  });
  try {
    await client.ready;
    client.checkNow();
    await waitFor(() => connections >= 2 && client.state.status === "connected");
  } finally {
    client.close();
    await server.close();
  }
});

test("an event line does not settle a pending ping", async () => {
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    attach(socket, { answerPing: true, eventBeforePing: true });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 30,
    heartbeatTimeoutMs: 80,
  });
  const events: ChatEvent[] = [];
  client.onEvent((event) => {
    events.push(event);
  });
  try {
    await client.ready;
    await waitFor(() => events.some((event) => event.type === "message.delta"));
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(connections, 1);
    assert.equal(client.state.status, "connected");
  } finally {
    client.close();
    await server.close();
  }
});

test("an event line does not settle a pending status call", async () => {
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, eventBeforeStatus: true });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  const events: ChatEvent[] = [];
  client.onEvent((event) => {
    events.push(event);
  });
  try {
    const status = await client.status();
    assert.equal(status.pid, 7);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, "message.delta");
    if (events[0]?.type === "message.delta") {
      assert.equal(events[0].data.text, "H");
    }
  } finally {
    client.close();
    await server.close();
  }
});

test("status accepts a model name and rejects a blank one", async () => {
  const named = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      statusExtra: {
        model_profile: "remote",
        model_provider: "openai_compat",
        model_name: "qwen3.5:4b",
      },
    });
  });
  const client = connectGolem({
    socketPath: named.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  try {
    const status = await client.status();
    assert.equal(status.model_profile, "remote");
    assert.equal(status.model_provider, "openai_compat");
    assert.equal(status.model_name, "qwen3.5:4b");
  } finally {
    client.close();
    await named.close();
  }

  const blank = await listen((socket) => {
    attach(socket, { answerPing: true, statusExtra: { model_name: "" } });
  });
  const refused = connectGolem({
    socketPath: blank.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  try {
    await assert.rejects(() => refused.status(), /invalid daemon.status result/);
  } finally {
    refused.close();
    await blank.close();
  }
});

test("the wire log records commands and token fragments", async () => {
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, eventBeforeStatus: true });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  let latest: string[] = [];
  client.onWire((lines) => {
    latest = lines.map(formatWireLine);
  });
  try {
    await client.status();
    assert.ok(latest.some((line) => line.includes("hello")));
    assert.ok(latest.some((line) => line.includes("daemon.status")));
    assert.ok(latest.some((line) => line.includes("message.delta")));
  } finally {
    client.close();
    await server.close();
  }
});

test("status reads daemon.status once hello succeeds", async () => {
  const server = await listen((socket) => {
    attach(socket, { answerPing: true });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "cli",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  try {
    const status = await client.status();
    assert.equal(status.pid, 7);
    assert.equal(status.state, "running");
    assert.equal(status.protocol_major, PROTOCOL_MAJOR);
  } finally {
    client.close();
    await server.close();
  }
});

test("reattaches after a reconnect from the last seq and drops replayed events", async () => {
  const afterSeqs: number[] = [];
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    const mine = connections;
    attach(socket, {
      answerPing: true,
      onAttach: (current, params, id) => {
        afterSeqs.push(params.after_seq);
        const replay = mine === 1 ? [1, 2] : [2, 3];
        for (const seq of replay) {
          write(current, deltaEvent(seq));
        }
        write(current, { jsonrpc: "2.0", id, result: { session_id: params.session_id, last_seq: 3 } });
        if (mine === 1) {
          current.end();
        }
      },
    });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
  });
  const seqs: number[] = [];
  client.onEvent((event) => seqs.push(event.seq));
  try {
    await client.attachSession("s_test");
    await waitFor(() => connections >= 2 && client.state.status === "connected");
    assert.deepEqual(afterSeqs, [0, 2]);
    assert.deepEqual(seqs, [1, 2, 3]);
  } finally {
    client.close();
    await server.close();
  }
});

test("a detach while the link is down forgets the seq, so the next attach replays from the start", async () => {
  const attaches: Array<{ connection: number; afterSeq: number }> = [];
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    const mine = connections;
    attach(socket, {
      answerPing: true,
      onAttach: (current, params, id) => {
        attaches.push({ connection: mine, afterSeq: params.after_seq });
        write(current, deltaEvent(1));
        write(current, deltaEvent(2));
        write(current, { jsonrpc: "2.0", id, result: { session_id: params.session_id, last_seq: 2 } });
        if (mine === 1) {
          current.end();
        }
      },
    });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "web",
    reconnect: true,
    backoff: () => 300,
    heartbeatMs: 60_000,
  });
  try {
    await client.attachSession("s_test");
    await waitFor(() => client.state.status !== "connected");
    await assert.rejects(client.detachSession("s_test"));
    await waitFor(() => connections >= 2 && client.state.status === "connected");
    await client.attachSession("s_test");
    assert.deepEqual(attaches, [
      { connection: 1, afterSeq: 0 },
      { connection: 2, afterSeq: 0 },
    ]);
  } finally {
    client.close();
    await server.close();
  }
});

test("a session gone after a reconnect is no longer followed", async () => {
  const attaches: number[] = [];
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    const mine = connections;
    attach(socket, {
      answerPing: true,
      onAttach: (current, params, id) => {
        attaches.push(mine);
        if (mine === 1) {
          write(current, { jsonrpc: "2.0", id, result: { session_id: params.session_id, last_seq: 0 } });
        } else {
          write(current, { jsonrpc: "2.0", id, error: { code: -32003, message: "session not found" } });
        }
        current.end();
      },
    });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
  });
  try {
    await client.attachSession("s_test");
    await waitFor(() => connections >= 3 && client.state.status === "connected");
    assert.deepEqual(attaches, [1, 2]);
  } finally {
    client.close();
    await server.close();
  }
});

test("cancelRun reads the run.cancel result", async () => {
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "run.cancel": { cancelled: true } } });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  try {
    assert.deepEqual(await client.cancelRun("r_test"), { cancelled: true });
  } finally {
    client.close();
    await server.close();
  }
});

test("stopHelper sends helper.stop with the session id and reads stopped; a bad result throws", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "helper.stop": { stopped: true } },
      onRequest: (_socket, method, params) => {
        if (method === "helper.stop") {
          sent.push({ ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.stopHelper("h_1"), { stopped: true });
    assert.deepEqual(sent, [{ session_id: "h_1" }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "helper.stop": { stopped: "yes" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.stopHelper("h_1"), /invalid helper.stop result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("respondHelpers sends helpers.respond with the call and the choice; a bad result throws", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "helpers.respond": { run_id: "r_1" } },
      onRequest: (_socket, method, params) => {
        if (method === "helpers.respond") {
          sent.push({ ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.respondHelpers("s_1", "call_1", false), { run_id: "r_1" });
    assert.deepEqual(sent, [{ session_id: "s_1", call_id: "call_1", run: false }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "helpers.respond": { run_id: 1 } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.respondHelpers("s_1", "call_1", true), /invalid helpers.respond result/);
  } finally {
    other.close();
    await bad.close();
  }
});

function summary(lastSeq: number, title: string | null = null): SessionSummary {
  return {
    session_id: "s_test",
    model_profile: "remote",
    title,
    status: "idle",
    created_at: "2026-10-07T10:00:00+00:00",
    updated_at: "2026-10-07T10:00:00+00:00",
    last_seq: lastSeq,
  };
}

test("watchSessions reports the list, each change, and watches again after a reconnect", async () => {
  const watches: unknown[] = [];
  let connections = 0;
  const server = await listen((socket) => {
    connections += 1;
    const mine = connections;
    attach(socket, {
      answerPing: true,
      results: { "session.list": { sessions: [summary(mine === 1 ? 2 : 4)] } },
      onRequest: (current, method, params) => {
        if (method !== "session.list") {
          return;
        }
        watches.push(params["watch"]);
        if (mine === 1) {
          setImmediate(() => {
            write(current, { jsonrpc: "2.0", method: "session.summary", params: summary(3, "Named") });
            current.end();
          });
        }
      },
    });
  });
  const client = connectGolem({
    socketPath: server.socketPath,
    clientName: "tui",
    reconnect: true,
    backoff: () => 0,
    heartbeatMs: 60_000,
  });
  const seen: [number, string | null | undefined][] = [];
  let merged: readonly SessionSummary[] = [];
  client.onSessionSummary((next) => {
    seen.push([next.last_seq, next.title]);
    merged = mergeSummary(merged, next);
  });
  const events: ChatEvent[] = [];
  client.onEvent((event) => events.push(event));
  try {
    await client.watchSessions();
    await waitFor(() => seen.length >= 3);
    assert.deepEqual(watches, [true, true]);
    assert.deepEqual(
      [...seen].sort((a, b) => a[0] - b[0]),
      [
        [2, null],
        [3, "Named"],
        [4, null],
      ],
    );
    assert.deepEqual(
      merged.map((item) => item.last_seq),
      [4],
    );
    assert.deepEqual(events, []);
  } finally {
    client.close();
    await server.close();
  }
});

test("renameSession sends the title and reads the stored one", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "session.rename": { title: "Plans" } },
      onRequest: (_socket, method, params) => {
        if (method === "session.rename") {
          sent.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.renameSession("s_test", "Plans."), { title: "Plans" });
    assert.deepEqual(sent, [{ session_id: "s_test", title: "Plans." }]);
  } finally {
    client.close();
    await server.close();
  }
});

test("group calls send their params, and group.changed reaches onGroupsChanged unless it is malformed", async () => {
  const group = { id: "g1", name: "Work", position: 0 };
  const sent: Array<[string, Record<string, unknown>]> = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "group.list": { groups: [group] },
        "group.create": { group },
        "group.rename": { group: { ...group, name: "Job" } },
        "group.delete": {},
        "session.move": {},
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "group.changed", params: { groups: "no" } });
        write(current, { jsonrpc: "2.0", method: "group.changed", params: { groups: [group] } });
      },
      onRequest: (_socket, method, params) => {
        sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onGroupsChanged((change) => {
    seen.push(change.groups.map((item) => item.name).join(","));
  });
  try {
    assert.deepEqual(await client.listGroups(), { groups: [group] });
    assert.deepEqual(await client.createGroup("Work"), group);
    assert.equal((await client.renameGroup("g1", "Job")).name, "Job");
    await client.deleteGroup("g1");
    await client.moveSession("s1", null);
    assert.deepEqual(
      sent.filter(([method]) => method.startsWith("group.") || method === "session.move"),
      [
        ["group.list", {}],
        ["group.create", { name: "Work" }],
        ["group.rename", { group_id: "g1", name: "Job" }],
        ["group.delete", { group_id: "g1" }],
        ["session.move", { session_id: "s1", group_id: null }],
      ],
    );
    for (let tries = 0; tries < 50 && seen.length < 1; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["Work"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("setKey sends the key to the daemon and never to the wire log", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "auth.set": { provider: "anthropic" },
        "auth.list": { providers: [{ provider: "anthropic", takes_key: true, needs_key: true, source: "keychain" }] },
      },
      onRequest: (_socket, method, params) => {
        if (method === "auth.set") {
          sent.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  let shown = "";
  const stop = client.onWire((lines) => {
    shown = lines.map(formatWireLine).join("\n");
  });
  try {
    assert.deepEqual(await client.setKey("anthropic", "sk-very-secret"), { provider: "anthropic" });
    assert.deepEqual(sent, [{ provider: "anthropic", key: "sk-very-secret" }]);
    assert.ok(shown.includes("auth.set"));
    assert.ok(shown.includes("[redacted]"));
    assert.ok(!shown.includes("sk-very-secret"));
    const listed = await client.listKeys();
    assert.equal(listed.providers[0]?.source, "keychain");
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("listModels asks for a refresh or show all only when told to, and takes a listing with no default", async () => {
  const sent: Record<string, unknown>[] = [];
  const listed = {
    default: null,
    ram_gb: 36,
    models: [{ ref: "ollama/qwen3:8b", label: "Qwen3 8B", provider: "ollama", source: "installed", status: "ready" }],
    providers: [{ provider: "ollama", status: "ready" }],
    setup: { ollama_installed: true, ollama_running: true, keys: [], default_status: null },
  };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "model.list": listed },
      onRequest: (_socket, method, params) => {
        if (method === "model.list") {
          sent.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.listModels()).models[0]?.ref, "ollama/qwen3:8b");
    await client.listModels(true);
    await client.listModels(false, true);
    assert.deepEqual(sent, [{}, { refresh: true }, { show_all: true }]);
  } finally {
    client.close();
    await server.close();
  }
});

test("loadedModels asks model.loaded with no params and checks the rows", async () => {
  const sent: Record<string, unknown>[] = [];
  const rows = [{ ref: "omlx/Qwen3-8B-4bit", engine: "omlx", bytes: 4_600_000_000, used_at: null, expires_at: null }];
  const results: Record<string, unknown> = { "model.loaded": { models: rows } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "model.loaded") {
          sent.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual((await client.loadedModels()).models, rows);
    assert.deepEqual(sent, [{}]);
    results["model.loaded"] = { models: [{ ref: "ollama/x", engine: "other", bytes: 1 }] };
    await assert.rejects(client.loadedModels(), /invalid model.loaded result/);
  } finally {
    client.close();
    await server.close();
  }
});

test("benchModel sends ref and engine, checks the reply, and the rows reach onBench", async () => {
  const sent: Record<string, unknown>[] = [];
  const row = { shape: "tools", at_once: 2, each: [30.5, 29], total: 59.5, window: 8192 };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "model.bench": { ref: "ollama/qwen3:8b", started: true } },
      onRequest: (current, method, params) => {
        if (method !== "model.bench") return;
        sent.push(params);
        setImmediate(() => {
          write(current, { jsonrpc: "2.0", method: "model.bench.progress", params: { ref: "ollama/qwen3:8b", index: 1, total: 2, row } });
          write(current, { jsonrpc: "2.0", method: "model.bench.progress", params: { ref: "ollama/qwen3:8b" } });
          write(current, { jsonrpc: "2.0", method: "model.bench.done", params: { ref: "ollama/qwen3:8b", ok: true, rows: [row] } });
        });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  const updates: string[] = [];
  const stop = client.onBench((update) => {
    updates.push(update.kind === "progress" ? `progress ${update.progress.row.at_once}` : `done ${update.done.rows?.length}`);
  });
  try {
    assert.deepEqual(await client.benchModel("qwen3:8b", "ollama"), { ref: "ollama/qwen3:8b", started: true });
    await client.benchModel("qwen3:8b");
    for (let tries = 0; tries < 50 && updates.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(sent, [{ ref: "qwen3:8b", engine: "ollama" }, { ref: "qwen3:8b" }]);
    // The malformed progress is dropped; each good event arrives once per start.
    assert.deepEqual(updates.slice(0, 2), ["progress 2", "done 1"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "model.bench": { ref: "x" } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.benchModel("x"), /invalid model.bench result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("download progress and its end reach onPull", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      onHello: (current) => {
        write(current, {
          jsonrpc: "2.0",
          method: "model.pull.progress",
          params: { ref: "ollama/qwen3:8b", status: "pulling aaa", completed: 5, total: 10, progress: 0.5 },
        });
        write(current, { jsonrpc: "2.0", method: "model.pull.done", params: { ref: "ollama/qwen3:8b", ok: true } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const updates: string[] = [];
  const stop = client.onPull((update) => {
    updates.push(update.kind === "progress" ? `progress ${update.progress.progress}` : `done ${update.done.ok}`);
  });
  try {
    await client.ready;
    for (let tries = 0; tries < 50 && updates.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(updates, ["progress 0.5", "done true"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("engine.install, engine.install_cancel and engine.start send the engine and read the answer", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "engine.install": { started: true }, "engine.install_cancel": { cancelled: false }, "engine.start": { running: true } },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.installEngine("omlx"), { started: true });
    assert.deepEqual(await client.installEngine("omlx", "app"), { started: true });
    assert.deepEqual(await client.cancelEngineInstall("omlx"), { cancelled: false });
    assert.deepEqual(await client.startEngine("omlx"), { running: true });
  } finally {
    client.close();
    await server.close();
  }
});

test("setup.status reads the rows, and the Ollama install's output reaches onOllamaInstall", async () => {
  const row = { part: "engine", name: "ollama", state: "warn", detail: "Ollama is not installed", action: "install_ollama" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "setup.status": { rows: [row] }, "ollama.install": { started: true } },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "ollama.install.output", params: { text: "==> Pouring\n" } });
        write(current, { jsonrpc: "2.0", method: "ollama.install.done", params: { outcome: "installed" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const updates: string[] = [];
  const stop = client.onOllamaInstall((update) => {
    updates.push(update.kind === "output" ? update.text : update.done.outcome);
  });
  try {
    assert.deepEqual(await client.setupStatus(), { rows: [row] });
    assert.deepEqual(await client.installOllama(), { started: true });
    await waitFor(() => updates.length >= 2);
    assert.deepEqual(updates, ["==> Pouring\n", "installed"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("ollama.library reads names with sizes, and a malformed result is refused", async () => {
  const library = {
    models: [{ name: "mistral", blurb: "A 7B model", sizes: [{ tag: "7b", size_gb: 4.4, fit: "fits", recommended: true, installed: false }] }],
  };
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "ollama.library": library } });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.ollamaLibrary("mis"), library);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "ollama.library": { models: [{ name: "x" }] } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.ollamaLibrary(""), /invalid ollama.library result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("hf.search and hf.files read repos and sizes, and a malformed result is refused", async () => {
  const repos = { repos: [{ id: "unsloth/Qwen3-GGUF", downloads: 10, likes: 2, updated: null, gated: false }] };
  const files = { repo: "unsloth/Qwen3-GGUF", sizes: [{ quant: "Q4_K_M", size_gb: 16.8, files: 1, fit: "fits", recommended: true }] };
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "hf.search": repos, "hf.files": files } });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.searchHf("qwen"), repos);
    assert.deepEqual(await client.hfFiles("unsloth/Qwen3-GGUF"), files);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "hf.search": { repos: [{ id: 1 }] }, "hf.files": { repo: "a/b" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.searchHf("qwen"), /invalid hf.search result/);
    await assert.rejects(other.hfFiles("a/b"), /invalid hf.files result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("keychain.wait reaches onKeychainWait, and a malformed one is dropped", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "setup.status": { rows: [] } },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "keychain.wait", params: { name: "provider/openai" } });
        write(current, { jsonrpc: "2.0", method: "keychain.wait", params: { name: "provider/openai", provider: "openai", waiting: true } });
        write(current, { jsonrpc: "2.0", method: "keychain.wait", params: { name: "mcp/github", provider: null, waiting: false } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const waits: string[] = [];
  const stop = client.onKeychainWait((wait) => {
    waits.push(`${wait.name}:${String(wait.waiting)}`);
  });
  try {
    await client.setupStatus();
    await waitFor(() => waits.length >= 2);
    assert.deepEqual(waits, ["provider/openai:true", "mcp/github:false"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("mcp.list reads the servers, and mcp.server.status reaches onMcpStatus", async () => {
  const git = { name: "git", state: "running", command: "uvx mcp-server-git", tools: ["mcp__git__git_status"], error: null };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "mcp.list": { servers: [git] },
        "mcp.enable": { session_id: "s_1", mcp_servers: ["git"] },
        "mcp.tools": { name: "git", tools: [{ name: "mcp__git__git_log", description: "Shows the log." }] },
        "mcp.restart": { ...git, state: "starting" },
        "mcp.set_enabled": { ...git, state: "disabled" },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("mcp.")) {
          sent.push({ method, ...params });
        }
      },
      onHello: (current) => {
        write(current, {
          jsonrpc: "2.0",
          method: "mcp.server.status",
          params: { ...git, state: "failed", tools: [], error: "the server exited with code 1" },
        });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onMcpStatus((status) => {
    seen.push(`${status.name} ${status.state}`);
  });
  try {
    assert.deepEqual(await client.listMcp(), { servers: [git] });
    await client.listMcp("s_1");
    assert.deepEqual(await client.enableMcp("s_1", "git"), { session_id: "s_1", mcp_servers: ["git"] });
    assert.equal((await client.mcpTools("git")).tools[0]?.name, "mcp__git__git_log");
    assert.equal((await client.restartMcp("git", "s_1")).state, "starting");
    assert.equal((await client.setMcpEnabled("git", false)).state, "disabled");
    assert.deepEqual(sent, [
      { method: "mcp.list" },
      { method: "mcp.list", session_id: "s_1" },
      { method: "mcp.enable", session_id: "s_1", name: "git" },
      { method: "mcp.tools", name: "git" },
      { method: "mcp.restart", name: "git", session_id: "s_1" },
      { method: "mcp.set_enabled", name: "git", enabled: false },
    ]);
    for (let tries = 0; tries < 50 && seen.length < 1; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["git failed"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("addMcpServer keeps the token off the wire log, and removeMcpServer reports the secret", async () => {
  const sent: Record<string, unknown>[] = [];
  const github = { name: "github", state: "starting", command: "https://example.com/mcp", tools: [] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "mcp.add": github,
        "mcp.remove": { name: "github", secret: true },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("mcp.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  let shown = "";
  const stop = client.onWire((lines) => {
    shown = lines.map(formatWireLine).join("\n");
  });
  try {
    const params = { name: "github", url: "https://example.com/mcp", token: "ghp-very-secret" };
    assert.equal((await client.addMcpServer(params)).state, "starting");
    assert.deepEqual(await client.removeMcpServer("github"), { name: "github", secret: true });
    assert.deepEqual(sent, [{ method: "mcp.add", ...params }, { method: "mcp.remove", name: "github" }]);
    assert.ok(shown.includes("mcp.add"));
    assert.ok(shown.includes("[redacted]"));
    assert.ok(!shown.includes("ghp-very-secret"));
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("mcp.catalog lists the entries, and a catalog add keeps its secrets off the wire log", async () => {
  const sent: Record<string, unknown>[] = [];
  const entry = {
    id: "github",
    name: "github",
    title: "GitHub",
    description: "Repos.",
    category: "code",
    homepage: "https://example.com",
    runtime: "url",
    auth: "token",
    inputs: [{ id: "token", kind: "secret", label: "GitHub token" }],
    available: true,
    added: false,
  };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "mcp.catalog": { entries: [entry] },
        "mcp.add": { name: "github", state: "starting", command: "https://example.com/mcp", tools: [] },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("mcp.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  let shown = "";
  const stop = client.onWire((lines) => {
    shown = lines.map(formatWireLine).join("\n");
  });
  try {
    assert.deepEqual((await client.mcpCatalog()).entries.map((each) => each.id), ["github"]);
    await client.mcpCatalog("s1");
    await client.addMcpServer({ name: "github", catalog_id: "github", inputs: {}, secrets: { token: "ghp-very-secret" } });
    assert.deepEqual(sent[0], { method: "mcp.catalog" });
    assert.deepEqual(sent[1], { method: "mcp.catalog", session_id: "s1" });
    assert.deepEqual(sent[2]?.["secrets"], { token: "ghp-very-secret" });
    assert.ok(shown.includes("[redacted]"));
    assert.ok(!shown.includes("ghp-very-secret"));
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("mcp.get returns one server's config, and a malformed result is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const detail = {
    server: { name: "github", state: "running", command: "npx", tools: [] },
    config: { command: "npx", env: { TOKEN: "keychain:mcp/github" } },
    scope: "user",
    path: "/h/config.toml",
    secrets: [{ ref: "mcp/github", stored: true }],
  };
  const results: Record<string, unknown> = { "mcp.get": detail };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "mcp.get") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.mcpGet("github")).secrets[0]?.ref, "mcp/github");
    await client.mcpGet("github", "s1");
    assert.deepEqual(sent, [{ name: "github" }, { name: "github", session_id: "s1" }]);
    results["mcp.get"] = { ...detail, scope: "team" };
    await assert.rejects(client.mcpGet("github"), /invalid mcp.get result/);
  } finally {
    client.close();
    await server.close();
  }
});

test("mcpCall sends the tool and its arguments, and refuses a result that is not one", async () => {
  const sent: unknown[] = [];
  const results: Record<string, unknown> = { "mcp.call": { text: "hi", is_error: false } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "mcp.call") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.mcpCall({ name: "gh", tool: "get", arguments: { id: 1 }, sessionId: "s1" })).text, "hi");
    await client.mcpCall({ name: "gh", tool: "list" });
    assert.deepEqual(sent, [{ name: "gh", tool: "get", arguments: { id: 1 }, session_id: "s1" }, { name: "gh", tool: "list" }]);
    results["mcp.call"] = { text: 1 };
    await assert.rejects(client.mcpCall({ name: "gh", tool: "list" }), /invalid mcp.call result/);
  } finally {
    client.close();
    await server.close();
  }
});

test("mcp.test streams its steps to the caller and ignores another test's", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "mcp.test": { test_id: "ignored", ok: true, steps: [{ step: "resolve", state: "ok" }] } },
      onRequest: (current, method, params) => {
        if (method !== "mcp.test") return;
        const id = (params as { test_id: string }).test_id;
        write(current, { jsonrpc: "2.0", method: "mcp.test.progress", params: { test_id: "other", step: "spawn", state: "ok" } });
        write(current, { jsonrpc: "2.0", method: "mcp.test.progress", params: { test_id: id, step: "resolve", state: "ok", elapsed_ms: 4 } });
        write(current, { jsonrpc: "2.0", method: "mcp.test.progress", params: { test_id: id, step: "bogus", state: "ok" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const seen: string[] = [];
    const result = await client.mcpTest({ name: "github" }, (progress) => seen.push(`${progress.step}:${progress.state}`));
    assert.equal(result.ok, true);
    assert.deepEqual(seen, ["resolve:ok"]);
  } finally {
    client.close();
    await server.close();
  }
});

test("mcp.logs returns the lines, and new ones reach onMcpLog", async () => {
  const sent: Record<string, unknown>[] = [];
  const line = { ts: 1, kind: "stderr", text: "hello" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "mcp.logs": { name: "git", lines: [line] } },
      onRequest: (current, method, params) => {
        if (method !== "mcp.logs") return;
        sent.push(params);
        write(current, { jsonrpc: "2.0", method: "mcp.server.log", params: { name: "git", lines: [{ ts: 2, kind: "event", text: "restarted" }] } });
        write(current, { jsonrpc: "2.0", method: "mcp.server.log", params: { name: "git", lines: [{ ts: 3, kind: "other", text: "x" }] } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const live: string[] = [];
    const stop = client.onMcpLog((batch) => live.push(...batch.lines.map((each) => each.text)));
    const logs = await client.mcpLogs("git", { limit: 20 });
    assert.deepEqual(logs.lines, [line]);
    assert.deepEqual(sent, [{ name: "git", limit: 20 }]);
    assert.deepEqual(live, ["restarted"]);
    stop();
  } finally {
    client.close();
    await server.close();
  }
});

test("mcp.update sends the whole config and keeps its secrets off the wire log", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "mcp.update": { name: "git", state: "starting", command: "uvx x", tools: [] } },
      onRequest: (_socket, method, params) => {
        if (method === "mcp.update") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  let shown = "";
  client.onWire((lines) => {
    shown = lines.map(formatWireLine).join("\n");
  });
  try {
    const updated = await client.updateMcpServer({
      name: "git",
      config: { command: "uvx", tools: { exclude: ["drop_*"] } },
      secrets: { "mcp/git": "ghp-very-secret" },
    });
    assert.equal(updated.name, "git");
    assert.deepEqual((sent[0]?.["config"] as { tools: unknown }).tools, { exclude: ["drop_*"] });
    assert.ok(!shown.includes("ghp-very-secret"));
  } finally {
    client.close();
    await server.close();
  }
});

test("config.raw reads the text, and the terminal's write is the protected one", async () => {
  const methods: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "config.raw.get": { path: "/h/config.toml", text: "a = 1\n", mtime_ns: 5, version: "abc", exists: true },
        "config.raw.set": { ok: false, errors: [{ line: 2, message: "bad" }] },
        "config.raw.set_protected": { ok: true, restart_needed: ["web"], mtime_ns: 6 },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("config.raw")) {
          methods.push(method);
          bodies.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const got = await client.configRawGet({ scope: "project", sessionId: "s1" });
    assert.equal(got.mtime_ns, 5);
    assert.equal((await client.configRawSet({ text: "x", baseVersion: "abc" })).ok, false);
    const local = await client.configRawSet({ text: "x", baseVersion: "abc", baseMtimeNs: 5, dryRun: true }, { local: true });
    assert.deepEqual(local.restart_needed, ["web"]);
    assert.deepEqual(methods, ["config.raw.get", "config.raw.set", "config.raw.set_protected"]);
    assert.deepEqual(bodies[0], { scope: "project", session_id: "s1" });
    assert.deepEqual(bodies[2], { scope: "user", text: "x", base_version: "abc", base_mtime_ns: 5, dry_run: true });
  } finally {
    client.close();
    await server.close();
  }
});

test("mcp.import scans and applies, and the wire view hides the secrets it is given", async () => {
  const sent: Record<string, unknown>[] = [];
  const candidate = { key: "k", name: "github", original_name: "github", scope: "user", config: { command: "npx" } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "mcp.import.scan": { scan_id: "abc", sources: [{ id: "paste", label: "Pasted text", candidates: [candidate] }] },
        "mcp.import.apply": { added: [{ name: "github", state: "starting", command: "npx", tools: [] }], failed: [] },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("mcp.import")) sent.push({ method, ...params });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  let shown = "";
  client.onWire((lines) => {
    shown = lines.map(formatWireLine).join("\n");
  });
  try {
    const scan = await client.scanMcpImport({ text: "{}", sessionId: "s1" });
    assert.equal(scan.sources[0]?.candidates?.[0]?.name, "github");
    const applied = await client.applyMcpImport({
      scan_id: scan.scan_id,
      picks: [{ key: "k", name: "github" }],
      secrets: { "mcp/github": "ghp-very-secret" },
    });
    assert.equal(applied.added[0]?.name, "github");
    assert.deepEqual(sent[0], { method: "mcp.import.scan", text: "{}", session_id: "s1" });
    assert.ok(!shown.includes("ghp-very-secret"));
  } finally {
    client.close();
    await server.close();
  }
});

test("mcp.test of a catalog entry sends the entry, its inputs, and its secrets", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "mcp.test": { test_id: "x", ok: true, steps: [] } },
      onRequest: (_socket, method, params) => {
        if (method === "mcp.test") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await client.mcpTest({ catalogId: "github", inputs: { a: "b" }, secrets: { token: "t" }, name: "gh" });
    const body = { ...sent[0] };
    delete body["test_id"];
    assert.deepEqual(body, { catalog_id: "github", inputs: { a: "b" }, name: "gh", secrets: { token: "t" } });
  } finally {
    client.close();
    await server.close();
  }
});

test("runtime.install starts, and its output and end reach onRuntimeInstall", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "runtime.install": { name: "node", started: true },
        "runtime.install_cancel": { name: "node", cancelled: false },
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "runtime.install.output", params: { name: "node", text: "==> Pouring\n" } });
        write(current, { jsonrpc: "2.0", method: "runtime.install.output", params: { name: "docker", text: "ignored" } });
        write(current, { jsonrpc: "2.0", method: "runtime.install.done", params: { name: "node", ok: true } });
        write(current, { jsonrpc: "2.0", method: "runtime.install.done", params: { name: "node" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const updates: string[] = [];
  const stop = client.onRuntimeInstall((update) => {
    updates.push(update.kind === "output" ? `${update.name}: ${update.text}` : `${update.done.name} ${update.done.ok}`);
  });
  try {
    assert.deepEqual(await client.installRuntime("node"), { name: "node", started: true });
    assert.deepEqual(await client.cancelRuntimeInstall("node"), { name: "node", cancelled: false });
    await waitFor(() => updates.length >= 2);
    assert.deepEqual(updates, ["node: ==> Pouring\n", "node true"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("model.server.status reaches onModelServer, and a malformed one does not", async () => {
  const base = { provider: "ollama", base_url: "http://127.0.0.1:11434" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "model.server.status", params: { ...base, state: "asleep" } });
        write(current, { jsonrpc: "2.0", method: "model.server.status", params: { ...base, state: "starting" } });
        write(current, { jsonrpc: "2.0", method: "model.server.status", params: { ...base, state: "ready" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onModelServer((status) => {
    seen.push(`${status.provider} ${status.state}`);
  });
  try {
    for (let tries = 0; tries < 50 && seen.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["ollama starting", "ollama ready"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("skill.read, write, create and set_disabled send their params, and local clients use the protected twins", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "skill.read": { path: "/s/ship/SKILL.md", text: "x", mtime_ns: 5, source: "user" },
        "skill.write": { ok: true, written: true, mtime_ns: 6 },
        "skill.write_protected": { ok: true, written: true, mtime_ns: 7 },
        "skill.create": { path: "/s/new/SKILL.md", mtime_ns: 8 },
        "skill.create_protected": { path: "/p/new/SKILL.md", mtime_ns: 9 },
        "skill.set_disabled": { name: "ship", disabled: true },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("skill.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.readSkill("ship", "/repo")).mtime_ns, 5);
    assert.equal((await client.writeSkill({ path: "/s/ship/SKILL.md", text: "y", baseVersion: "abc" })).mtime_ns, 6);
    const local = await client.writeSkill(
      { path: "/s/ship/SKILL.md", text: "y", baseMtimeNs: 5, cwd: "/repo", dryRun: true },
      { local: true },
    );
    assert.equal(local.mtime_ns, 7);
    assert.equal((await client.createSkill({ name: "new", scope: "user", description: "d" })).mtime_ns, 8);
    const project = await client.createSkill(
      { name: "new", scope: "project", description: "d", cwd: "/repo", modelInvocable: false },
      { local: true },
    );
    assert.equal(project.mtime_ns, 9);
    assert.deepEqual(await client.setSkillDisabled("ship", true), { name: "ship", disabled: true });
    assert.deepEqual(sent, [
      { method: "skill.read", name: "ship", cwd: "/repo" },
      { method: "skill.write", path: "/s/ship/SKILL.md", text: "y", base_version: "abc" },
      { method: "skill.write_protected", path: "/s/ship/SKILL.md", text: "y", base_mtime_ns: 5, cwd: "/repo", dry_run: true },
      { method: "skill.create", name: "new", scope: "user", description: "d" },
      { method: "skill.create_protected", name: "new", scope: "project", description: "d", cwd: "/repo", model_invocable: false },
      { method: "skill.set_disabled", name: "ship", disabled: true },
    ]);
  } finally {
    client.close();
    await server.close();
  }
});

test("routine.list, get, run and update send their params", async () => {
  const sent: Record<string, unknown>[] = [];
  const info = { config: { name: "brief", prompt: "p" }, path: "/h/config.toml", source: "user" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "routine.list": { routines: [info] },
        "routine.get": { routine: info, runs: [] },
        "routine.run": { routine_run_id: "r1", session_id: "s1" },
        "routine.update": { routine: info },
        "routine.preview": { next: ["2026-02-09T08:30:00+01:00"] },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("routine.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.listRoutines(["/repo"])).routines.length, 1);
    assert.equal((await client.getRoutine("brief")).routine.config.name, "brief");
    assert.deepEqual(await client.runRoutine("brief", "/repo"), { routine_run_id: "r1", session_id: "s1" });
    await client.updateRoutine("brief", { enabled: false });
    await client.updateRoutine("brief", { prompt: "p" }, { create: true });
    assert.deepEqual(await client.previewRoutine("weekdays 08:30"), { next: ["2026-02-09T08:30:00+01:00"] });
    await client.previewRoutine(null, { workflow: "pr_digest", inputs: { repo: "a/b" }, onWatch: true });
    assert.deepEqual(sent, [
      { method: "routine.list", folders: ["/repo"] },
      { method: "routine.get", name: "brief" },
      { method: "routine.run", name: "brief", folder: "/repo" },
      { method: "routine.update", name: "brief", fields: { enabled: false } },
      { method: "routine.update", name: "brief", fields: { prompt: "p" }, create: true },
      { method: "routine.preview", schedule: "weekdays 08:30" },
      { method: "routine.preview", workflow: "pr_digest", inputs: { repo: "a/b" }, on_watch: true },
    ]);
  } finally {
    client.close();
    await server.close();
  }
});

test("run.list sends its params and refuses a result that is not runs", async () => {
  const sent: Record<string, unknown>[] = [];
  const row = { session_id: "s1", kind: "routine", origin: "routine:brief", status: "waiting", approvals: 1 };
  const results: Record<string, unknown> = { "run.list": { runs: [row] } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "run.list") sent.push({ ...params });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual((await client.listRuns()).runs, [row]);
    await client.listRuns({ limit: 20, sessionId: "s1" });
    assert.deepEqual(sent, [{}, { limit: 20, session_id: "s1" }]);
    results["run.list"] = { runs: [{ ...row, status: "paused" }] };
    await assert.rejects(client.listRuns(), /invalid run.list result/);
  } finally {
    client.close();
    await server.close();
  }
});

test("skill.list reads the skills, and skill.registry.changed reaches onSkillsChanged", async () => {
  const ship = { name: "ship", description: "Ship it.", source: "project", path: "/repo/.agents/skills/ship", usable: true };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "skill.list": { skills: [ship] } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("skill.")) {
          sent.push({ method, ...params });
        }
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "skill.registry.changed", params: { root: "/repo" } });
        write(current, { jsonrpc: "2.0", method: "skill.registry.changed", params: { root: null } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: (string | null)[] = [];
  const stop = client.onSkillsChanged((root) => {
    seen.push(root);
  });
  try {
    assert.deepEqual(await client.listSkills("/repo"), { skills: [ship] });
    await client.listSkills();
    assert.deepEqual(sent, [{ method: "skill.list", cwd: "/repo" }, { method: "skill.list" }]);
    for (let tries = 0; tries < 50 && seen.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["/repo", null]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("agents.list reads the agent types, and agent.registry.changed reaches onAgentsChanged", async () => {
  const scout = { name: "scout", description: "Looks around.", origin: "bundled", wish: "cheapest", used: 3, finished: 2 };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "agents.list": { agents: [scout] } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("agents.")) {
          sent.push({ method, ...params });
        }
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "agent.registry.changed", params: { root: "/repo" } });
        write(current, { jsonrpc: "2.0", method: "agent.registry.changed", params: {} });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: (string | null)[] = [];
  const stop = client.onAgentsChanged((root) => {
    seen.push(root);
  });
  try {
    assert.deepEqual(await client.listAgents("/repo"), { agents: [scout] });
    await client.listAgents();
    assert.deepEqual(sent, [{ method: "agents.list", cwd: "/repo" }, { method: "agents.list" }]);
    for (let tries = 0; tries < 50 && seen.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["/repo", null]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("agents.set_wish sends the name and wish, and a result that is not an agent is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const updated = { name: "scout", description: "Reads.", origin: "user", wish: "stronger", resolves_to: { model: "claude-sonnet", tier: "frontier" } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "agents.set_wish": updated },
      onRequest: (_socket, method, params) => {
        if (method === "agents.set_wish") sent.push({ ...params });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.setAgentWish("scout", "stronger", "/repo"), updated);
    await client.setAgentWish("scout", "stronger");
    assert.deepEqual(sent, [{ name: "scout", wish: "stronger", cwd: "/repo" }, { name: "scout", wish: "stronger" }]);
  } finally {
    client.close();
    await server.close();
  }
});

test("memory.list reads a page, and memory.changed reaches onMemoryChanged unless it is malformed", async () => {
  const note = { id: "mem_1", scope: "you", title: "pnpm", text: "Use pnpm.", author: "you", state: "kept", sources: [] };
  const page = {
    items: [note],
    total: 1,
    counts: { you: 1, project: 0, history: 0, proposed: 0, kept: 1, stale: 0 },
    settings: { you: "chat", projects: "chat", history: "local", auto_keep: [] },
  };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "memory.list": page },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("memory.")) {
          sent.push({ method, ...params });
        }
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "memory.changed", params: { change: "created" } });
        write(current, { jsonrpc: "2.0", method: "memory.changed", params: { id: "mem_1", change: "created", scope: "you", folder: null } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onMemoryChanged((change) => {
    seen.push(`${change.change} ${change.id}`);
  });
  try {
    assert.deepEqual(await client.listMemories({ scope: "you", limit: 20 }), page);
    assert.deepEqual(sent, [{ method: "memory.list", scope: "you", limit: 20 }]);
    for (let tries = 0; tries < 50 && seen.length < 1; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["created mem_1"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("providers.changed reaches onProvidersChanged unless it is malformed", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "providers.changed", params: {} });
        write(current, { jsonrpc: "2.0", method: "providers.changed", params: { provider: "anthropic" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onProvidersChanged((change) => {
    seen.push(change.provider);
  });
  try {
    for (let tries = 0; tries < 50 && seen.length < 1; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["anthropic"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("data.* calls send their params, a password stays out of the wire view, and data.changed reaches onDataChanged unless it is malformed", async () => {
  const source = { name: "bank", kind: "files", scope: "user", location: "~/b/*.csv", privacy: "local", status: "ready" };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "data.list": { sources: [source] },
        "data.add": { source },
        "data.inspect": { kind: "postgres", tables: [], sample: {}, suggested_name: "shop", suggested_privacy: "local", server_version: "PostgreSQL 17.2" },
        "data.describe": { source, tables: [], sample: {} },
        "data.notes.draft": { text: "# bank\n" },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "data.changed", params: { reason: "nope" } });
        write(current, { jsonrpc: "2.0", method: "data.changed", params: { reason: "added", source: "bank" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const seen: string[] = [];
  const stop = client.onDataChanged((change) => {
    seen.push(`${change.reason} ${change.source ?? ""}`);
  });
  try {
    assert.deepEqual((await client.listData()).sources.map((each) => each.name), ["bank"]);
    await client.describeData("bank", "transactions");
    await client.addData({ name: "bank", location: "~/b/*.csv", privacy: "local", scope: "user", password: "s3cret" });
    const found = await client.inspectDatabase({ kind: "postgres", host: "localhost", database: "shop", user: "u", password: "s3cret" });
    assert.equal(found.server_version, "PostgreSQL 17.2");
    assert.equal((await client.draftDataNotes("bank")).text, "# bank\n");
    assert.deepEqual(sent.map((each) => each["method"]), ["data.list", "data.describe", "data.add", "data.inspect", "data.notes.draft"]);
    assert.deepEqual(sent[3], { method: "data.inspect", kind: "postgres", host: "localhost", database: "shop", user: "u", password: "s3cret" });
    assert.deepEqual(sent[1], { method: "data.describe", source: "bank", table: "transactions" });
    for (let tries = 0; tries < 50 && seen.length < 1; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(seen, ["added bank"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("data.extension.install sends the name, and a malformed result is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.extension.install": {} },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await client.installDataExtension("excel");
    assert.deepEqual(sent, [{ method: "data.extension.install", name: "excel" }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.extension.install": "no" } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.installDataExtension("sqlite"), /invalid data.extension.install result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.url.check, data.refresh and data.download.cancel send their params, and a malformed answer is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "data.url.check": { kind: "parquet", size: 184000000, host: "data.example.org" },
        "data.refresh": {},
        "data.download.cancel": {},
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    const found = await client.checkDataUrl("https://data.example.org/trips.parquet");
    assert.deepEqual(found, { kind: "parquet", size: 184000000, host: "data.example.org" });
    await client.refreshData("bikes");
    await client.refreshData("bikes", "/work/shop");
    await client.cancelDataDownload("bikes");
    assert.deepEqual(sent, [
      { method: "data.url.check", url: "https://data.example.org/trips.parquet" },
      { method: "data.refresh", source: "bikes" },
      { method: "data.refresh", source: "bikes", project: "/work/shop" },
      { method: "data.download.cancel", source: "bikes" },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.url.check": { kind: 3 }, "data.refresh": "no", "data.download.cancel": 1 } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.checkDataUrl("https://h.test/a.csv"), /invalid data.url.check result/);
    await assert.rejects(other.refreshData("bikes"), /invalid data.refresh result/);
    await assert.rejects(other.cancelDataDownload("bikes"), /invalid data.download.cancel result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.snapshot.plan, take and delete send their params, and a malformed answer is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const plan = { cap: 2000000000, tables: [{ name: "orders", rows: 2100000, bytes: 134000000, fits: true }, { name: "events", rows: 310000000, bytes: 6200000000, fits: false, reason: "too big for a snapshot at the 2 GB cap" }] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.snapshot.plan": plan, "data.snapshot.take": {}, "data.snapshot.delete": {} },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.snapshot")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.planDataSnapshot("shop"), plan);
    await client.planDataSnapshot("shop", "/work/shop");
    await client.takeDataSnapshot("shop", ["orders", "customers"]);
    await client.takeDataSnapshot("shop");
    await client.takeDataSnapshot("shop", undefined, "/work/shop");
    await client.deleteDataSnapshot("shop");
    await client.deleteDataSnapshot("shop", "/work/shop");
    assert.deepEqual(sent, [
      { method: "data.snapshot.plan", source: "shop" },
      { method: "data.snapshot.plan", source: "shop", project: "/work/shop" },
      { method: "data.snapshot.take", source: "shop", tables: ["orders", "customers"] },
      { method: "data.snapshot.take", source: "shop" },
      { method: "data.snapshot.take", source: "shop", project: "/work/shop" },
      { method: "data.snapshot.delete", source: "shop" },
      { method: "data.snapshot.delete", source: "shop", project: "/work/shop" },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.snapshot.plan": { cap: "big", tables: [] }, "data.snapshot.take": "no", "data.snapshot.delete": 1 } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.planDataSnapshot("shop"), /invalid data.snapshot.plan result/);
    await assert.rejects(other.takeDataSnapshot("shop"), /invalid data.snapshot.take result/);
    await assert.rejects(other.deleteDataSnapshot("shop"), /invalid data.snapshot.delete result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.query sends its params and result_id, data.cancel sends the id, and a malformed query result is refused", async () => {
  const result = {
    result_id: "cli-1",
    source: "golem",
    columns: [{ name: "n", type: "BIGINT" }],
    rows: [[3]],
    total_rows: 3,
    truncated: false,
    elapsed_ms: 12,
  };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.query": result, "data.cancel": {} },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.queryData({ source: "golem", sql: "select 3", limit: 5, result_id: "cli-1" }), result);
    await client.cancelData("cli-1");
    assert.deepEqual(sent, [
      { method: "data.query", source: "golem", sql: "select 3", limit: 5, result_id: "cli-1" },
      { method: "data.cancel", result_id: "cli-1" },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.query": { rows: "no" }, "data.cancel": "no" } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "cli", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.queryData({ source: "golem", sql: "select 1" }), /invalid data.query result/);
    await assert.rejects(other.cancelData("x"), /invalid data.cancel result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.result.page sends the id, offset and limit, and a malformed page is refused", async () => {
  const page = { result_id: "r_1", source: "golem", columns: [{ name: "n", type: "BIGINT" }], rows: [[21], [22]], total_rows: 60, truncated: false, elapsed_ms: 0 };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.result.page": page },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.pageDataResult("r_1", 20, 20), page);
    assert.deepEqual(sent, [{ method: "data.result.page", result_id: "r_1", offset: 20, limit: 20 }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.result.page": { rows: "no" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.pageDataResult("r_1", 0, 5), /invalid data.result.page result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.profile and data.browse send the table and the view, and a malformed answer is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const profile = { source: "bank", table: "t", rows: 2, columns: [{ name: "id", type: "BIGINT", shape: "key", empty: 0, distinct: 2 }] };
  const page = { columns: [{ name: "id", type: "BIGINT" }], rows: [[1], [2]], total_rows: 2, elapsed_ms: 3 };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.profile": profile, "data.browse": page },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.profileData("bank", "t"), profile);
    const view = { source: "bank", table: "t", offset: 200, limit: 200, sort: { column: "id", desc: true }, filters: [{ column: "id", op: "=" as const, value: 1 }], search: "ann" };
    assert.deepEqual(await client.browseData(view), page);
    assert.deepEqual(sent, [
      { method: "data.profile", source: "bank", table: "t" },
      { method: "data.browse", ...view },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.profile": { rows: "no" }, "data.browse": { rows: "no" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.profileData("bank", "t"), /invalid data.profile result/);
    await assert.rejects(other.browseData({ source: "bank", table: "t" }), /invalid data.browse result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("data.export sends the id, path and format, and a malformed answer is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "data.export": { path: "/tmp/a.csv", rows: 9 } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.exportDataResult("r_1", "/tmp/a.csv", "csv"), { path: "/tmp/a.csv", rows: 9 });
    await client.exportDataResult("r_1", "/tmp/b.parquet");
    await client.exportDataResult("r_1", "b.json", "json", "s_1");
    assert.deepEqual(sent, [
      { method: "data.export", result_id: "r_1", path: "/tmp/a.csv", format: "csv" },
      { method: "data.export", result_id: "r_1", path: "/tmp/b.parquet" },
      { method: "data.export", result_id: "r_1", path: "b.json", format: "json", session_id: "s_1" },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.export": { rows: "no" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.exportDataResult("r_1", "/tmp/a.csv"), /invalid data.export result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("device.* calls send their params, and device.pair.changed and device.changed reach their listeners", async () => {
  const phone = { id: "a".repeat(32), name: "iPhone 16", paired_at: "2026-11-21T10:00:00+01:00", last_seen: null, revoked_at: null, rules: 1 };
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "device.list": { devices: [phone] },
        "device.pair.begin": { pair: "p1", uri: "golem://pair?v=1", expires_at: 1763720300 },
        "device.pair.confirm": { device: phone },
        "device.rename": { device: { ...phone, name: "Pocket" } },
        "device.revoke": { device: { ...phone, revoked_at: "2026-11-21T11:00:00+01:00" }, revoked: true, rules: [{ rule: "shell(ls)", at: "2026-11-21T10:30:00+01:00" }] },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("device.")) sent.push({ method, ...params });
      },
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "device.pair.changed", params: { pair: "p1", state: "words", words: ["kiln", "otter", "maple"], device: { id: phone.id, name: "iPhone 16", model: "iPhone17,3" } } });
        write(current, { jsonrpc: "2.0", method: "device.pair.changed", params: { pair: "p1", state: "nonsense" } });
        write(current, { jsonrpc: "2.0", method: "device.changed", params: {} });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  const pairs: string[] = [];
  let changed = 0;
  const stopPairs = client.onDevicePairChanged((change) => pairs.push(`${change.state} ${(change.words ?? []).join(" ")}`));
  const stopChanged = client.onDevicesChanged(() => (changed += 1));
  try {
    assert.deepEqual((await client.deviceList()).devices, [phone]);
    assert.equal((await client.devicePairBegin()).pair, "p1");
    assert.equal((await client.devicePairConfirm("p1")).device?.id, phone.id);
    await client.devicePairConfirm("p1", false);
    assert.equal((await client.deviceRename(phone.id, "Pocket")).device.name, "Pocket");
    assert.deepEqual((await client.deviceRevoke(phone.id)).rules, [{ rule: "shell(ls)", at: "2026-11-21T10:30:00+01:00" }]);
    assert.deepEqual(sent, [
      { method: "device.list" },
      { method: "device.pair.begin" },
      { method: "device.pair.confirm", pair: "p1", accept: true },
      { method: "device.pair.confirm", pair: "p1", accept: false },
      { method: "device.rename", device: phone.id, name: "Pocket" },
      { method: "device.revoke", device: phone.id },
    ]);
    for (let tries = 0; tries < 50 && (pairs.length < 1 || changed < 1); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // The malformed notification is dropped.
    assert.deepEqual(pairs, ["words kiln otter maple"]);
    assert.equal(changed, 1);
  } finally {
    stopPairs();
    stopChanged();
    client.close();
    await server.close();
  }
});

test("forkSession sends the message id and reads the new session", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "session.fork": { session_id: "s_fork" } },
      onRequest: (_socket, method, params) => {
        if (method === "session.fork") {
          sent.push(params);
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.forkSession("s_test", "m_a"), { session_id: "s_fork" });
    assert.deepEqual(sent, [{ session_id: "s_test", at_message_id: "m_a" }]);
  } finally {
    client.close();
    await server.close();
  }
});

test("getCost sends the session id when it has one and checks what comes back", async () => {
  const sent: Record<string, unknown>[] = [];
  const totals = { calls: 1, input: 2, output: 3, cost_usd: 0.5, saved_usd: 0 };
  const result = { today: totals, week: totals, by_model: [], by_day: [] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "cost.get": result },
      onRequest: (_socket, method, params) => {
        if (method === "cost.get") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getCost(), result);
    await client.getCost("s_test");
    assert.deepEqual(sent, [{}, { session_id: "s_test" }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "cost.get": { today: totals } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getCost(), /invalid cost.get result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("evalRouting sends days and the session id and checks what comes back", async () => {
  const sent: Record<string, unknown>[] = [];
  const row = { name: "auto", calls: 1, input: 2, output: 3, cost_usd: 0.5, cuts: 0, clears: 0, summaries: 0 };
  const result = { days: 14, sessions: 1, calls: 1, skipped: 0, scenarios: [row], actual: row, top: [] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "eval.routing": result },
      onRequest: (_socket, method, params) => {
        if (method === "eval.routing") sent.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.evalRouting(), result);
    await client.evalRouting(7, "s_test");
    assert.deepEqual(sent, [{}, { days: 7, session_id: "s_test" }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "eval.routing": { days: 14 } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.evalRouting(), /invalid eval.routing result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("getRouting and setRouting send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const values = {
    routing: { mode: "auto", paid: "ask", budget_max_price: 1.5, local_only: [] },
    ladder: {},
    roles: { titles: "session", summarise: "session", explore: "session" },
    budget: { over: "local" },
    context: { window: "auto", reply_reserve: 4096, clear_at: 0.7, clear_to: 0.4, compact_at: 0.85, keep_results: 4, keep_turns: 4 },
    picked: {},
  };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "routing.get": values, "routing.set": { ok: true, errors: [], values } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("routing.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getRouting(), values);
    const saved = await client.setRouting({ routing: { mode: "local" }, ladder: { local: null } });
    assert.equal(saved.ok, true);
    assert.deepEqual(sent, [
      ["routing.get", {}],
      ["routing.set", { routing: { mode: "local" }, ladder: { local: null } }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "routing.get": { routing: {} }, "routing.set": { errors: [] } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getRouting(), /invalid routing.get result/);
    await assert.rejects(() => refused.setRouting({}), /invalid routing.set result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("agentsKeep sends only the keys it was given and checks what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const result = { ok: true, errors: [], values: { keep_days: 14, keep_problem_days: 30 } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "agents.keep": result },
      onRequest: (_socket, method, params) => {
        if (method === "agents.keep") sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.agentsKeep(), result);
    assert.deepEqual(await client.agentsKeep({ keep_days: 14 }), result);
    assert.deepEqual(sent, [
      ["agents.keep", {}],
      ["agents.keep", { keep_days: 14 }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "agents.keep": { ok: true, values: { keep_days: "7" } } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.agentsKeep(), /invalid agents.keep result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

const EVAL_NUMBERS = [
  { key: "read_share", current: 0.3, proposed: 0.42, measured: true, note: "" },
  { key: "fill_share", current: 0.85, proposed: 0.8, measured: true, note: "" },
  { key: "job_share", current: 0.1, measured: false, note: "not measured" },
  { key: "price_ratio", current: 3, measured: false, note: "not measured" },
];
const EVAL_ARMS = [{ name: "local-32k", model: "ollama/qwen3.8:27b" }];

test("the evals methods send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const measurement = {
    id: "7f3a",
    started_at: "2026-11-23T14:02:00Z",
    ended_at: "2026-11-23T14:36:10Z",
    state: "done",
    arms: EVAL_ARMS,
    runs: [
      { arm: "local-32k", ask: "read-many-files", mode: "on", end: "completed", quality: 0.9, seconds: 191, window_left: 0.7, helpers_started: 3 },
      { arm: "local-32k", ask: "small", mode: "off", end: "not_run" },
    ],
    proposal: { numbers: EVAL_NUMBERS, pairs: 1, wins: 1 },
    in_use: false,
  };
  const plan = {
    arms: [
      { name: "local-32k", label: "Local, 32K window", kind: "local", tier: "local", window: 32768, model: "ollama/qwen3.8:27b", needed_gb: 21.1, ram_gb: 36, free_gb: 24.3, verdict: "tight", reason: "", asks: 10 },
      { name: "budget-cloud", label: "Budget cloud", kind: "cloud", tier: "budget", window: 200000, model: "claude-haiku-5-5", cost_usd: 0.4, asks: 10 },
    ],
    running: null,
  };
  const keep = { ok: true, errors: [], values: { keep_days: 7, keep_problem_days: 30, delegate: { read_share: { value: 0.42, default: 0.3, is_default: false }, fill_share: { value: 0.8, default: 0.85, is_default: false }, job_share: { value: 0.1, default: 0.1, is_default: true }, price_ratio: { value: 3, default: 3, is_default: true } } } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "evals.plan": plan,
        "evals.start": { id: "7f3a" },
        "evals.stop": { stopped: true },
        "evals.resume": { id: "7f3a" },
        "evals.list": { measurements: [{ id: "7f3a", started_at: "t", ended_at: "t", state: "done", arms: EVAL_ARMS, runs_played: 20, runs_total: 20, proposes: 2, in_use: false }] },
        "evals.get": { measurement },
        "evals.apply": keep,
        "evals.delete": { deleted: true },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("evals.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.evalsPlan(), plan);
    assert.deepEqual(await client.evalsPlan(["local-32k"], { "local-32k": "ollama/qwen3:8b" }), plan);
    assert.deepEqual(await client.evalsStart({ arms: ["local-32k"], allow_tight: true }), { id: "7f3a" });
    assert.deepEqual(await client.evalsStop("7f3a"), { stopped: true });
    assert.deepEqual(await client.evalsResume("7f3a"), { id: "7f3a" });
    assert.deepEqual(await client.evalsResume("7f3a", true), { id: "7f3a" });
    assert.deepEqual(await client.evalsResume("7f3a", undefined, true), { id: "7f3a" });
    assert.equal((await client.evalsList()).measurements?.[0]?.runs_played, 20);
    assert.deepEqual((await client.evalsGet("7f3a")).measurement, measurement);
    assert.equal((await client.evalsApply("7f3a")).values?.delegate?.read_share.value, 0.42);
    assert.deepEqual(await client.evalsDelete("7f3a"), { deleted: true });
    assert.deepEqual(sent, [
      ["evals.plan", {}],
      ["evals.plan", { arms: ["local-32k"], models: { "local-32k": "ollama/qwen3:8b" } }],
      ["evals.start", { arms: ["local-32k"], allow_tight: true }],
      ["evals.stop", { id: "7f3a" }],
      ["evals.resume", { id: "7f3a" }],
      ["evals.resume", { id: "7f3a", allow_tight: true }],
      ["evals.resume", { id: "7f3a", own_risk: true }],
      ["evals.list", {}],
      ["evals.get", { id: "7f3a" }],
      ["evals.apply", { id: "7f3a" }],
      ["evals.delete", { id: "7f3a" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "evals.plan": { arms: [{ name: "x" }] },
        "evals.start": {},
        "evals.stop": { stopped: "yes" },
        "evals.resume": { id: "" },
        "evals.list": { measurements: [{ id: "a" }] },
        "evals.get": { measurement: { id: "a", state: "paused" } },
        "evals.apply": { ok: true, values: { keep_days: 7, keep_problem_days: 30, delegate: { read_share: 1 } } },
        "evals.delete": {},
      },
    });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.evalsPlan(), /invalid evals.plan result/);
    await assert.rejects(() => refused.evalsStart({ arms: ["a"] }), /invalid evals.start result/);
    await assert.rejects(() => refused.evalsStop("a"), /invalid evals.stop result/);
    await assert.rejects(() => refused.evalsResume("a"), /invalid evals.resume result/);
    await assert.rejects(() => refused.evalsList(), /invalid evals.list result/);
    await assert.rejects(() => refused.evalsGet("a"), /invalid evals.get result/);
    await assert.rejects(() => refused.evalsApply("a"), /invalid evals.apply result/);
    await assert.rejects(() => refused.evalsDelete("a"), /invalid evals.delete result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("the evals.data methods send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const question = { name: "orders-2025", category: "count and sum", text: "How many orders were placed in 2025?", source: "shop", kind: "number", expected: ["2888"] };
  const measurement = {
    id: "7f3a",
    started_at: "2026-11-29T14:20:00Z",
    ended_at: "2026-11-29T14:31:40Z",
    state: "done",
    arms: EVAL_ARMS,
    who: "both",
    questions: [question],
    runs: [
      { arm: "local-32k", way: "chat", question: "orders-2025", end: "completed", right: true, said: "2 888", seconds: 19, queries: [{ sql: "select 1", rows: 1 }], fixed: 0 },
      { arm: "local-32k", way: "analyst", question: "orders-2025", end: "pending" },
    ],
    scores: [{ arm: "local-32k", way: "chat", right: 1, total: 1 }],
    changes: [{ arm: "local-32k", way: "chat", against: "6c1b", against_at: "t", before_right: 26, before_total: 30, worse: ["a"], better: [] }],
    pinned: false,
  };
  const plan = {
    arms: [{ name: "budget-cloud", label: "Budget cloud", kind: "cloud", tier: "budget", window: 200000, model: "claude-haiku-5-5", cost_usd: 0.18, asks: 30 }],
    running: null,
    questions: [question],
  };
  const summary = { id: "7f3a", started_at: "t", ended_at: "t", state: "done", arms: EVAL_ARMS, who: "chat", runs_played: 30, runs_total: 30, scores: [{ arm: "local-32k", way: "chat", right: 24, total: 30 }], pinned: true };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "evals.data.plan": plan,
        "evals.data.start": { id: "7f3a" },
        "evals.data.list": { measurements: [summary] },
        "evals.data.get": { measurement },
        "evals.data.pin": { pinned: true },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("evals.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.evalsDataPlan(), plan);
    assert.deepEqual(await client.evalsDataPlan(["budget-cloud"], { "budget-cloud": "anthropic/claude-haiku-5-5" }, "both"), plan);
    assert.deepEqual(await client.evalsDataStart({ arms: ["local-32k"], who: "analyst", own_risk: true }), { id: "7f3a" });
    assert.equal((await client.evalsDataList()).measurements?.[0]?.scores?.[0]?.right, 24);
    assert.deepEqual((await client.evalsDataGet("7f3a")).measurement, measurement);
    assert.deepEqual(await client.evalsDataPin("7f3a"), { pinned: true });
    assert.deepEqual(await client.evalsDataPin("7f3a", false), { pinned: true });
    assert.deepEqual(sent, [
      ["evals.data.plan", {}],
      ["evals.data.plan", { arms: ["budget-cloud"], models: { "budget-cloud": "anthropic/claude-haiku-5-5" }, who: "both" }],
      ["evals.data.start", { arms: ["local-32k"], who: "analyst", own_risk: true }],
      ["evals.data.list", {}],
      ["evals.data.get", { id: "7f3a" }],
      ["evals.data.pin", { id: "7f3a" }],
      ["evals.data.pin", { id: "7f3a", pinned: false }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "evals.data.plan": { arms: [{ name: "x" }] },
        "evals.data.start": {},
        "evals.data.list": { measurements: [{ id: "a" }] },
        "evals.data.get": { measurement: { ...measurement, who: "nobody" } },
        "evals.data.pin": { pinned: "yes" },
      },
    });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.evalsDataPlan(), /invalid evals.data.plan result/);
    await assert.rejects(() => refused.evalsDataStart({ arms: ["a"] }), /invalid evals.data.start result/);
    await assert.rejects(() => refused.evalsDataList(), /invalid evals.data.list result/);
    await assert.rejects(() => refused.evalsDataGet("a"), /invalid evals.data.get result/);
    await assert.rejects(() => refused.evalsDataPin("a"), /invalid evals.data.pin result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("eval.started, eval.progress and eval.ended reach onEval; a malformed one is dropped", async () => {
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      onHello: (current) => {
        write(current, { jsonrpc: "2.0", method: "eval.started", params: { id: "7f3a", started_at: "t", arms: EVAL_ARMS, total: 20 } });
        write(current, { jsonrpc: "2.0", method: "eval.progress", params: { id: "7f3a" } });
        write(current, {
          jsonrpc: "2.0",
          method: "eval.progress",
          params: { id: "7f3a", index: 9, total: 20, arm: "local-32k", mode: "on", ask: "read-many-files", state: "running", elapsed: 760, memory_used_gb: 33, memory_total_gb: 36 },
        });
        write(current, { jsonrpc: "2.0", method: "eval.ended", params: { id: "7f3a", state: "stopped", stop_reason: "you stopped it" } });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  const updates: string[] = [];
  const stop = client.onEval((update) => {
    if (update.kind === "started") updates.push(`started ${update.started.total}`);
    else if (update.kind === "progress") updates.push(`progress ${update.progress.index}/${update.progress.total} ${update.progress.memory_used_gb}`);
    else updates.push(`ended ${update.ended.state} ${update.ended.stop_reason}`);
  });
  try {
    await client.ready;
    for (let tries = 0; tries < 50 && updates.length < 3; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(updates, ["started 20", "progress 9/20 33", "ended stopped you stopped it"]);
  } finally {
    stop();
    client.close();
    await server.close();
  }
});

test("saveAgent, copyAgent and deleteAgent send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const agent = { name: "mine", description: "d", origin: "user", wish: "cheapest" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "agents.save": { ok: false, problems: [{ message: "`model` is wrong", line: 3 }] },
        "agents.copy": agent,
        "agents.delete": { agent: null },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("agents.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual((await client.saveAgent("text", "mine")).problems, [{ message: "`model` is wrong", line: 3 }]);
    assert.deepEqual(await client.copyAgent("reviewer"), agent);
    assert.deepEqual(await client.deleteAgent("mine"), { agent: null });
    assert.deepEqual(sent, [
      ["agents.save", { text: "text", name: "mine" }],
      ["agents.copy", { name: "reviewer" }],
      ["agents.delete", { name: "mine" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "agents.save": { ok: "yes" } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.saveAgent("t"), /invalid agents.save result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("the notification calls send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const values = {
    needs_you: true,
    failed: true,
    finished: false,
    open_in: "web",
    terminal_app: "Terminal",
    terminal_apps: ["Terminal", "iTerm", "Ghostty"],
  };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "notifications.get": values,
        "notifications.set": { ok: true, errors: [], values },
        "notify.test": { posted: false, mechanism: "none" },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("notif") || method === "notify.test") sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getNotifications(), values);
    assert.equal((await client.setNotifications({ finished: true })).ok, true);
    assert.deepEqual(await client.notifyTest(), { posted: false, mechanism: "none" });
    assert.deepEqual(sent, [
      ["notifications.get", {}],
      ["notifications.set", { finished: true }],
      ["notify.test", {}],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "notifications.get": {}, "notifications.set": {}, "notify.test": {} } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getNotifications(), /invalid notifications.get result/);
    await assert.rejects(() => refused.setNotifications({}), /invalid notifications.set result/);
    await assert.rejects(() => refused.notifyTest(), /invalid notify.test result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("chat.prompt and chat.draft send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const prompt = { model: "ollama/qwen3", parts: [{ name: "instructions", text: "Be direct.", tokens: 3 }], tools_tokens: 10, total_tokens: 13 };
  const draft = { lines: ["Be direct."], model: "ollama/qwen3" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "chat.prompt": prompt, "chat.draft": draft },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("chat.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getChatPrompt({ instructions: ["Be direct."] }), prompt);
    assert.deepEqual(await client.getChatPrompt(), prompt);
    assert.deepEqual(await client.draftChat("short and friendly"), draft);
    assert.deepEqual(sent, [
      ["chat.prompt", { instructions: ["Be direct."] }],
      ["chat.prompt", {}],
      ["chat.draft", { description: "short and friendly" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "chat.prompt": {}, "chat.draft": {} } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getChatPrompt(), /invalid chat.prompt result/);
    await assert.rejects(() => refused.draftChat("x"), /invalid chat.draft result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("chat.suggestions and chat.suggestion_dismiss send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const suggestions = { suggestions: [{ line: "Keep it short.", reason: "You said “shorter” in 4 chats.", source: "chats" }], updated: "2026-11-22T08:00:00Z", needs_local_model: false };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "chat.suggestions": suggestions, "chat.suggestion_dismiss": { ok: true } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("chat.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getChatSuggestions(), suggestions);
    assert.deepEqual(await client.dismissChatSuggestion("Keep it short."), { ok: true });
    assert.deepEqual(sent, [
      ["chat.suggestions", {}],
      ["chat.suggestion_dismiss", { line: "Keep it short." }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "chat.suggestions": {}, "chat.suggestion_dismiss": {} } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getChatSuggestions(), /invalid chat.suggestions result/);
    await assert.rejects(() => refused.dismissChatSuggestion("x"), /invalid chat.suggestion_dismiss result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("ollama.settings.get and ollama.settings.set send their params and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const values = { start: true, idle_stop_minutes: 30, parallel: "auto", started_by_golem: false, running: true };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "ollama.settings.get": values, "ollama.settings.set": { ok: true, errors: [], values: { ...values, parallel: 2 } } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("ollama.settings.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getOllamaSettings(), values);
    assert.deepEqual((await client.setOllamaSettings({ parallel: 2 })).values?.parallel, 2);
    assert.deepEqual(sent, [
      ["ollama.settings.get", {}],
      ["ollama.settings.set", { parallel: 2 }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "ollama.settings.get": {}, "ollama.settings.set": {} } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getOllamaSettings(), /invalid ollama.settings.get result/);
    await assert.rejects(() => refused.setOllamaSettings({}), /invalid ollama.settings.set result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("getTrace and getTraceSpan send their ids and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const span = { id: "m_1", kind: "model", name: "model 1", start: "t", status: "ok" };
  const trace = {
    session_id: "s_test",
    title: null,
    runs: [{ id: "r_1", kind: "run", name: "hi", start: "t", status: "ok", children: [span] }],
  };
  const detail = { span, messages: [], reply: null, system_prompt: null };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "trace.get": trace, "trace.span": detail },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("trace.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.getTrace("s_test"), trace);
    assert.deepEqual(await client.getTraceSpan("s_test", "m_1"), detail);
    assert.deepEqual(sent, [
      ["trace.get", { session_id: "s_test" }],
      ["trace.span", { session_id: "s_test", span_id: "m_1" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "trace.get": { ...trace, runs: [{ ...trace.runs[0], status: "stuck" }] },
        "trace.span": { ...detail, span: { ...span, kind: "other" } },
      },
    });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.getTrace("s_test"), /invalid trace.get result/);
    await assert.rejects(() => refused.getTraceSpan("s_test", "m_1"), /invalid trace.span result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("changesList and changesDiff send their targets and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const list = { files: [{ path: "a.txt", status: "modified", added: 2, removed: 1, change_ids: ["c_1", "c_2"], stale: false }] };
  const diff = { diff: "--- a/a.txt\n+++ b/a.txt\n", truncated: false };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "changes.list": list, "changes.diff": diff },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("changes.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.changesList("s_test"), list);
    assert.deepEqual(await client.changesDiff("s_test", { path: "a.txt" }), diff);
    assert.deepEqual(await client.changesDiff("s_test", { changeId: "c_1" }), diff);
    assert.deepEqual(sent, [
      ["changes.list", { session_id: "s_test" }],
      ["changes.diff", { session_id: "s_test", path: "a.txt" }],
      ["changes.diff", { session_id: "s_test", change_id: "c_1" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "changes.list": { files: [{ ...list.files[0], status: "moved" }] },
        "changes.diff": { diff: "x" },
      },
    });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.changesList("s_test"), /invalid changes.list result/);
    await assert.rejects(() => refused.changesDiff("s_test", { path: "a.txt" }), /invalid changes.diff result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("changesRevert sends each kind of target and checks what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const reply = { reverted: ["a.txt"], conflicts: [{ path: "b.txt", reason: "changed_on_disk" }] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "changes.revert": reply },
      onRequest: (_socket, method, params) => {
        if (method === "changes.revert") sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.changesRevert("s_test", { kind: "change", changeId: "c_1" }), reply);
    await client.changesRevert("s_test", { kind: "file", path: "a.txt" }, true);
    await client.changesRevert("s_test", { kind: "hunk", path: "a.txt", hunk: 2 });
    await client.changesRevert("s_test", { kind: "run", runId: "r_1" });
    assert.deepEqual(sent, [
      ["changes.revert", { session_id: "s_test", target: { kind: "change", change_id: "c_1" }, force: false }],
      ["changes.revert", { session_id: "s_test", target: { kind: "file", path: "a.txt" }, force: true }],
      ["changes.revert", { session_id: "s_test", target: { kind: "hunk", path: "a.txt", hunk: 2 }, force: false }],
      ["changes.revert", { session_id: "s_test", target: { kind: "run", run_id: "r_1" }, force: false }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "changes.revert": { reverted: ["a.txt"] } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(
      () => refused.changesRevert("s_test", { kind: "file", path: "a.txt" }),
      /invalid changes.revert result/,
    );
  } finally {
    refused.close();
    await bad.close();
  }
});

test("the commit calls send their targets and check what comes back", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const commit = { ok: true, sha: "abc1234", output: "[main abc1234] msg" };
  const info = { repository: true, branch: "main", paths: ["a.txt"] };
  const suggested = { message: "Update a.txt" };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "changes.commit": commit, "changes.commit_info": info, "changes.suggest_message": suggested },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("changes.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.changesCommit("s_test", ["a.txt"], "msg"), commit);
    assert.deepEqual(await client.changesCommitInfo("s_test"), info);
    assert.deepEqual(await client.changesSuggestMessage("s_test", ["a.txt"]), suggested);
    assert.deepEqual(sent, [
      ["changes.commit", { session_id: "s_test", paths: ["a.txt"], message: "msg" }],
      ["changes.commit_info", { session_id: "s_test" }],
      ["changes.suggest_message", { session_id: "s_test", paths: ["a.txt"] }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "changes.commit": { ok: "yes" },
        "changes.commit_info": { repository: true },
        "changes.suggest_message": {},
      },
    });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.changesCommit("s_test", ["a.txt"], "m"), /invalid changes.commit result/);
    await assert.rejects(() => refused.changesCommitInfo("s_test"), /invalid changes.commit_info result/);
    await assert.rejects(() => refused.changesSuggestMessage("s_test", ["a.txt"]), /invalid changes.suggest_message result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("createSession sends the folder and the model only when they are given", async () => {
  const seen: Record<string, unknown>[] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "session.create": { session_id: "s_new" } },
      onRequest: (_socket, method, params) => {
        if (method === "session.create") seen.push(params);
      },
    });
  });
  const client = connectGolem({
    socketPath: daemon.socketPath,
    clientName: "tui",
    reconnect: false,
    heartbeatMs: 60_000,
  });
  try {
    await client.createSession();
    await client.createSession({ cwd: "/repo" });
    await client.createSession({ modelProfile: "local" });
    await client.createSession({ cwd: "/repo", modelProfile: "ollama/qwen3:8b" });
    await client.createSession({ cwd: "/repo", branch: "fix-x" });
    await client.createSession({ cwd: "/repo", branch: "fix-y", createBranch: true });
    assert.deepEqual(seen, [
      {},
      { cwd: "/repo" },
      { model_profile: "local" },
      { cwd: "/repo", model_profile: "ollama/qwen3:8b" },
      { cwd: "/repo", branch: "fix-x" },
      { cwd: "/repo", branch: "fix-y", create_branch: true },
    ]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("gitInfo and gitBranches send the path and check the answer", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "git.info": { repository: true, root: "/repo", branch: "main", detached: false, changed: 3, worktrees: [] },
        "git.branches": { current: "main", branches: [{ name: "main", last_used: null }] },
      },
      onRequest: (_socket, method, params) => {
        seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal((await client.gitInfo("/repo")).changed, 3);
    assert.equal((await client.gitBranches("/repo")).current, "main");
    assert.deepEqual(seen.filter(([method]) => method.startsWith("git.")), [
      ["git.info", { path: "/repo" }],
      ["git.branches", { path: "/repo" }],
    ]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("listDirs sends the path only when given, and rejects a malformed listing", async () => {
  const seen: Record<string, unknown>[] = [];
  const listing = { path: "/home/me", home: "/home/me", parent: null, entries: [{ name: "code", path: "/home/me/code", git: true }], truncated: false };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "fs.list_dirs": listing },
      onRequest: (_socket, method, params) => {
        if (method === "fs.list_dirs") seen.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.listDirs(), listing);
    await client.listDirs("/home/me/code");
    assert.deepEqual(seen, [{}, { path: "/home/me/code" }]);
  } finally {
    client.close();
    await daemon.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "fs.list_dirs": { ...listing, entries: [{ name: "x" }] } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.listDirs(), /invalid fs.list_dirs result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("startWorkflowAgain with only asks for a try of one step", async () => {
  const seen: Record<string, unknown>[] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "workflow.start": { workflow_run_id: "wr_3" } },
      onRequest: (_socket, method, params) => {
        if (method === "workflow.start") seen.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.startWorkflowAgain("wr_1", "summarise", true), { workflow_run_id: "wr_3" });
    assert.deepEqual(seen, [{ from_run: "wr_1", from_key: "summarise", only: true }]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("startWorkflowAgain sends from_run and from_key and nothing else", async () => {
  const seen: Record<string, unknown>[] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "workflow.start": { workflow_run_id: "wr_2" } },
      onRequest: (_socket, method, params) => {
        if (method === "workflow.start") seen.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.startWorkflowAgain("wr_1", "summarise"), { workflow_run_id: "wr_2" });
    assert.deepEqual(seen, [{ from_run: "wr_1", from_key: "summarise" }]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("workflowStats sends the id and checks the result", async () => {
  const seen: Record<string, unknown>[] = [];
  const stats = {
    runs: [{ workflow_run_id: "wr_1", session_id: null, status: "done", started_at: "t", duration_ms: 4000, cost_usd: 0.1 }],
    usual: { duration_ms: 4000, cost_usd: 0.1, of: 1 },
    steps: [{ key: "fetch", title: "fetch", kind: "step", usual_ms: 2000 }],
  };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "workflow.stats": stats },
      onRequest: (_socket, method, params) => {
        if (method === "workflow.stats") seen.push(params);
      },
    });
  });
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "workflow.stats": { runs: "no" } } });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.workflowStats("w1"), stats);
    assert.deepEqual(seen, [{ id: "w1" }]);
    await assert.rejects(() => refused.workflowStats("w1"), /invalid workflow.stats result/);
  } finally {
    client.close();
    refused.close();
    await daemon.close();
    await bad.close();
  }
});

test("an ask with an id sends ask_id, hears its progress, and is stopped by cancelWorkflowAsk", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const reply = { code: "x\n", note: "n", steps: [], problems: [], model: "m", kind: "answer", answer: "a" };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "workflow.propose": reply, "workflow.propose.cancel": { cancelled: true } },
      onRequest: (_socket, method, params) => {
        if (method === "workflow.propose" || method === "workflow.propose.cancel") seen.push([method, params]);
        if (method === "workflow.propose") {
          write(_socket, { jsonrpc: "2.0", method: "workflow.propose.progress", params: { ask_id: "ask_1", stage: "writing", text: "so far", done: false } });
          write(_socket, { jsonrpc: "2.0", method: "workflow.propose.progress", params: { nope: true } });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  const heard: unknown[] = [];
  const stop = client.onWorkflowAskProgress((event) => heard.push(event));
  try {
    await client.proposeWorkflow("w1", "x\n", "explain", undefined, "ask_1");
    await client.proposeWorkflow("w1", "x\n", "explain");
    assert.deepEqual(await client.cancelWorkflowAsk("ask_1"), { cancelled: true });
    assert.equal(seen[0]![1]["ask_id"], "ask_1");
    assert.equal("ask_id" in seen[1]![1], false);
    assert.deepEqual(seen[2], ["workflow.propose.cancel", { ask_id: "ask_1" }]);
    await waitFor(() => heard.length >= 1);
    assert.deepEqual(heard[0], { ask_id: "ask_1", stage: "writing", text: "so far", done: false });
    stop();
  } finally {
    client.close();
    await daemon.close();
  }
});

test("the repo info and the folder dialog send their arguments, localUi follows hello, and a malformed result is rejected", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const info = { repository: true, branch: "main", root: "/r", detached: false, changed: 0, worktrees: [{ path: "/r", branch: "main", main: true, agent: false }] };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      localUi: true,
      results: { "git.info": info, "fs.choose_folder": { path: "/home/me/x" }, "fs.reveal": {} },
      onRequest: (_socket, method, params) => {
        if (method === "git.info" || method === "fs.choose_folder" || method === "fs.reveal") seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.equal(client.localUi, false);
    await client.ready;
    assert.equal(client.localUi, true);
    assert.deepEqual(await client.gitInfo("/r"), info);
    assert.deepEqual(await client.chooseFolder("/home/me"), { path: "/home/me/x" });
    await client.chooseFolder();
    assert.deepEqual(await client.reveal("/home/me/x"), {});
    assert.deepEqual(await client.reveal("/home/me/x/b.md", { workflowRunId: "wr_1", outputIndex: 2 }), {});
    assert.deepEqual(seen, [
      ["git.info", { path: "/r" }],
      ["fs.choose_folder", { start: "/home/me" }],
      ["fs.choose_folder", {}],
      ["fs.reveal", { path: "/home/me/x" }],
      ["fs.reveal", { path: "/home/me/x/b.md", workflow_run_id: "wr_1", output_index: 2 }],
    ]);
  } finally {
    client.close();
    await daemon.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "git.info": { repository: true }, "fs.choose_folder": { path: 3 }, "fs.reveal": 3 } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.gitInfo("/r"), /invalid git.info result/);
    await assert.rejects(() => refused.chooseFolder(), /invalid fs.choose_folder result/);
    await assert.rejects(() => refused.reveal("/r"), /invalid fs.reveal result/);
    assert.equal(refused.localUi, false);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("uploadFile sends 256 KiB chunks in order, reports progress and commits", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const info = { id: "f_1", name: "cat.png", mime: "image/png", size: 614_400, width: 10, height: 10 };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "file.begin": { upload_id: "u_1" },
        "file.chunk": { received: 1 },
        "file.commit": { file: info },
        "file.abort": { aborted: true },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("file.")) seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const bytes = new Uint8Array(614_400).map((_, i) => i % 251);
    const progress: [number, number][] = [];
    const file = await client.uploadFile(bytes, "cat.png", (sent, total) => progress.push([sent, total]));
    assert.deepEqual(file, info);
    assert.deepEqual(progress, [
      [262_144, 614_400],
      [524_288, 614_400],
      [614_400, 614_400],
    ]);
    assert.deepEqual(
      seen.map(([method]) => method),
      ["file.begin", "file.chunk", "file.chunk", "file.chunk", "file.commit"],
    );
    assert.deepEqual(seen[0], ["file.begin", { name: "cat.png", size: 614_400 }]);
    const chunks = seen.filter(([method]) => method === "file.chunk").map(([, params]) => params);
    assert.deepEqual(chunks.map((params) => params["seq"]), [0, 1, 2]);
    const sizes = chunks.map((params) => Buffer.from(String(params["data"]), "base64").length);
    assert.deepEqual(sizes, [262_144, 262_144, 90_112]);
    assert.deepEqual(Buffer.concat(chunks.map((params) => Buffer.from(String(params["data"]), "base64"))), Buffer.from(bytes));
    assert.deepEqual(seen[4], ["file.commit", { upload_id: "u_1" }]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("addFilePath sends the path with file.add_path and returns the kept file", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const info = { id: "f_9", name: "cat.png", mime: "image/png", size: 12 };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "file.add_path": { file: info } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("file.")) seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.addFilePath("/Users/a/cat.png"), info);
    assert.deepEqual(seen, [["file.add_path", { path: "/Users/a/cat.png" }]]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("uploadFile carries on after the link drops: a chunk without an answer is sent again, and one the daemon already holds counts as sent", async () => {
  // The daemon keeps the upload by its id, not by the connection, so a new connection continues it.
  const held: number[] = [];
  const connections: number[] = [];
  const dropAfter = new Set([1, 3]); // chunk 1 is stored, then the link dies; chunk 3 dies before it is stored
  const info = { id: "f_9", name: "big.bin", mime: "application/octet-stream", size: 5 * 262_144, width: 0, height: 0 };
  const daemon = await listen((socket) => {
    connections.push(connections.length);
    let buffer = "";
    socket.on("error", () => undefined);
    socket.on("data", (data: Buffer) => {
      buffer += data.toString("utf8");
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, nl)) as { id: number; method: string; params: Record<string, unknown> };
        buffer = buffer.slice(nl + 1);
        const ok = (result: unknown) => write(socket, { jsonrpc: "2.0", id: message.id, result });
        if (message.method === "hello") {
          ok({ protocol_major: PROTOCOL_MAJOR, protocol_minor: 0, daemon_version: "0.0.0" });
        } else if (message.method === "file.begin") {
          ok({ upload_id: "u_9" });
        } else if (message.method === "file.chunk") {
          const seq = Number(message.params["seq"]);
          if (seq === 1 && !held.includes(1)) {
            held.push(1);
            dropAfter.delete(1);
            socket.destroy();
          } else if (seq === 3 && dropAfter.has(3)) {
            dropAfter.delete(3);
            socket.destroy();
          } else if (seq === held.length) {
            held.push(seq);
            ok({ received: held.length * 262_144 });
          } else {
            write(socket, {
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32602, message: `chunk ${seq} is out of order; the next chunk is ${held.length}`, data: { reason: "upload", code: "order" } },
            });
          }
        } else if (message.method === "file.commit") {
          ok({ file: info });
        }
      }
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: true, backoff: () => 0, heartbeatMs: 60_000 });
  try {
    const progress: number[] = [];
    const file = await client.uploadFile(new Uint8Array(5 * 262_144).map((_, i) => i % 251), "big.bin", (sent) => progress.push(sent));
    assert.deepEqual(file, info);
    assert.deepEqual(held, [0, 1, 2, 3, 4]);
    assert.deepEqual(progress, [1, 2, 3, 4, 5].map((n) => n * 262_144));
    assert.equal(connections.length, 3);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("uploadFile does not resend a chunk the daemon refused, and aborts", async () => {
  let chunks = 0;
  const daemon = await listen((socket) => {
    let buffer = "";
    socket.on("error", () => undefined);
    socket.on("data", (data: Buffer) => {
      buffer += data.toString("utf8");
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, nl)) as { id: number; method: string };
        buffer = buffer.slice(nl + 1);
        if (message.method === "hello") {
          write(socket, { jsonrpc: "2.0", id: message.id, result: { protocol_major: PROTOCOL_MAJOR, protocol_minor: 0, daemon_version: "0.0.0" } });
        } else if (message.method === "file.begin") {
          write(socket, { jsonrpc: "2.0", id: message.id, result: { upload_id: "u_8" } });
        } else if (message.method === "file.chunk") {
          chunks += 1;
          write(socket, { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "the chunks pass the 4 bytes file.begin named", data: { reason: "upload", code: "size" } } });        } else if (message.method === "file.abort") {
          write(socket, { jsonrpc: "2.0", id: message.id, result: { aborted: true } });
        }
      }
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: true, backoff: () => 0, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => client.uploadFile(new Uint8Array(10), "a.bin"), /pass the 4 bytes/);
    assert.equal(chunks, 1);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("uploadFile aborts the upload when a chunk fails, and fetchFile reads the bytes back", async () => {
  const seen: string[] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "file.begin": { upload_id: "u_2" },
        "file.chunk": { wrong: true },
        "file.abort": { aborted: true },
        "file.fetch": { data: Buffer.from("hello").toString("base64"), eof: true },
      },
      onRequest: (_socket, method) => {
        if (method.startsWith("file.")) seen.push(method);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => client.uploadFile(new Uint8Array(10), "a.png"), /invalid file.chunk result/);
    assert.deepEqual(seen, ["file.begin", "file.chunk", "file.abort"]);
    assert.equal(Buffer.from(await client.fetchFile("f_1")).toString(), "hello");
  } finally {
    client.close();
    await daemon.close();
  }
});

test("fileUsage reads file.usage, and a malformed answer is rejected", async () => {
  const results: Record<string, unknown> = { "file.usage": { bytes: 222_000_000, files: 340 } };
  const daemon = await listen((socket) => {
    attach(socket, { answerPing: true, results });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.fileUsage(), { bytes: 222_000_000, files: 340 });
    results["file.usage"] = { bytes: "many" };
    await assert.rejects(() => client.fileUsage(), /invalid file.usage result/);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("outlookFiles and a send with a model pass their arguments, and a malformed outlook is rejected", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const results: Record<string, unknown> = {
    "message.send": { run_id: "r_1" },
    "file.outlook": { model: "ollama/qwen3:8b", sees: false, reader: "ollama/gemma3:12b", files: [{ file_id: "f_1", name: "a.png", form: "description", by: "ollama/gemma3:12b" }] },
  };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "file.outlook" || method === "message.send") seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const got = await client.outlookFiles("s_1", ["f_1"], "/work");
    assert.equal(got.model, "ollama/qwen3:8b");
    await client.sendMessage("s_1", "look", { files: ["f_1"], model: "ollama/gemma3:12b" });
    assert.deepEqual(seen, [
      ["file.outlook", { session_id: "s_1", files: ["f_1"], cwd: "/work" }],
      ["message.send", { session_id: "s_1", text: "look", files: ["f_1"], model: "ollama/gemma3:12b" }],
    ]);
    results["file.outlook"] = { sees: true };
    await assert.rejects(() => client.outlookFiles("s_1", ["f_1"]), /invalid file.outlook result/);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("addFilePath sends file.add_path with the path and the session, and a malformed result is rejected", async () => {
  const seen: Record<string, unknown>[] = [];
  const results: Record<string, unknown> = {
    "file.add_path": { file: { id: "f_1", name: "a.png", mime: "image/png", size: 10, width: 2, height: 2 } },
  };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results,
      onRequest: (_socket, method, params) => {
        if (method === "file.add_path") seen.push(params);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const got = await client.addFilePath("/work/a.png", "s_1");
    assert.equal(got.id, "f_1");
    await client.addFilePath("/work/a.png");
    assert.deepEqual(seen, [{ path: "/work/a.png", session_id: "s_1" }, { path: "/work/a.png" }]);
    results["file.add_path"] = { nope: 1 };
    await assert.rejects(() => client.addFilePath("/work/a.png"), /invalid file.add_path result/);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("lookAgain sends file.look with the session and the file", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "file.look": {} },
      onRequest: (_socket, method, params) => {
        if (method === "file.look") seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await client.lookAgain("s_1", "f_1");
    assert.deepEqual(seen, [["file.look", { session_id: "s_1", file_id: "f_1" }]]);
  } finally {
    client.close();
    await daemon.close();
  }
});

test("readFile and listFiles send their arguments and reject a malformed result", async () => {
  const seen: [string, Record<string, unknown>][] = [];
  const read = { path: "a.txt", text: "hi", truncated: false, lines: 1 };
  const daemon = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "file.read": read, "file.list": { paths: ["a.txt"], more: false } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("file.")) seen.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: daemon.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.readFile("s_1", "a.txt"), read);
    assert.deepEqual(await client.listFiles("s_1"), { paths: ["a.txt"], more: false });
    await client.listFiles("s_1", "a", 5, true);
    assert.deepEqual(seen, [
      ["file.read", { session_id: "s_1", path: "a.txt" }],
      ["file.list", { session_id: "s_1" }],
      ["file.list", { session_id: "s_1", query: "a", limit: 5, hidden: true }],
    ]);
  } finally {
    client.close();
    await daemon.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "file.read": { path: "a" }, "file.list": { paths: [1] } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.readFile("s_1", "a"), /invalid file.read result/);
    await assert.rejects(() => refused.listFiles("s_1"), /invalid file.list result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("agents.set_limits sends the keys to set and to clear, and a result that is not an agent is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const updated = { name: "worker", description: "Works.", origin: "bundled", wish: "cheapest", limits: { max_calls: 5 }, limits_from_config: ["max_calls"] };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "agents.set_limits": updated },
      onRequest: (_socket, method, params) => {
        if (method === "agents.set_limits") sent.push({ ...params });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.setAgentLimits("worker", { max_calls: 5, clear: ["max_tokens"] }, "/repo"), updated);
    await client.setAgentLimits("worker", { max_cost: 0.5 });
    assert.deepEqual(sent, [
      { name: "worker", max_calls: 5, clear: ["max_tokens"], cwd: "/repo" },
      { name: "worker", max_cost: 0.5 },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "agents.set_limits": { name: "worker", limits_from_config: [1] } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.setAgentLimits("worker", {}), /invalid agents.set_limits result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("agents.set_default_limits sends the keys it was given and checks what comes back", async () => {
  const sent: Record<string, unknown>[] = [];
  const result = { ok: true, errors: [], values: { keep_days: 7, keep_problem_days: 30, max_calls: 8, max_tokens: null } };
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "agents.set_default_limits": result },
      onRequest: (_socket, method, params) => {
        if (method === "agents.set_default_limits") sent.push({ ...params });
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.setDefaultAgentLimits({ max_calls: 8, clear: ["max_tokens"] }), result);
    assert.deepEqual(sent, [{ max_calls: 8, clear: ["max_tokens"] }]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "agents.set_default_limits": { ok: "yes" } } });
  });
  const refused = connectGolem({ socketPath: bad.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(() => refused.setDefaultAgentLimits({}), /invalid agents.set_default_limits result/);
  } finally {
    refused.close();
    await bad.close();
  }
});

test("model.pull_cleanup reads the freed size, and a malformed result is refused", async () => {
  const server = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "model.pull_cleanup": { ref: "ollama/a:1b", freed_gb: 16.2 } } });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.cleanupPull("ollama/a:1b"), { ref: "ollama/a:1b", freed_gb: 16.2 });
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "model.pull_cleanup": { ref: "ollama/a:1b" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.cleanupPull("ollama/a:1b"), /invalid model.pull_cleanup result/);
  } finally {
    other.close();
    await bad.close();
  }
});

test("applyHelper, discardHelper and retryHelper send helper.apply, helper.discard and helper.retry", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: { "helper.apply": { change_ids: ["c_1"] }, "helper.discard": {}, "helper.retry": { helper_id: "h_2" } },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("helper.")) sent.push([method, params]);
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "web", reconnect: false, heartbeatMs: 60_000 });
  try {
    assert.deepEqual(await client.applyHelper("s_test", "h_1"), { change_ids: ["c_1"] });
    await client.discardHelper("s_test", "h_1");
    assert.deepEqual(await client.retryHelper("s_test", "h_1"), { helper_id: "h_2" });
    assert.deepEqual(sent, [
      ["helper.apply", { session_id: "s_test", helper_id: "h_1" }],
      ["helper.discard", { session_id: "s_test", helper_id: "h_1" }],
      ["helper.retry", { session_id: "s_test", helper_id: "h_1", model: "stronger" }],
    ]);
  } finally {
    client.close();
    await server.close();
  }
});

test("data.browse.keep sends the view with no paging, a project goes along where asked, and a malformed answer is refused", async () => {
  const sent: Record<string, unknown>[] = [];
  const server = await listen((socket) => {
    attach(socket, {
      answerPing: true,
      results: {
        "data.browse.keep": { result_id: "res_1", rows: 3, truncated: true },
        "data.list": { sources: [] },
        "data.notes.get": { text: null, path: "/p/.golem/data/mine/DATA.md" },
      },
      onRequest: (_socket, method, params) => {
        if (method.startsWith("data.")) {
          sent.push({ method, ...params });
        }
      },
    });
  });
  const client = connectGolem({ socketPath: server.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    const view = { source: "bank", table: "t", sort: { column: "id", desc: true }, filters: [{ column: "id", op: "=" as const, value: 1 }], search: "ann", project: "/p" };
    assert.deepEqual(await client.browseDataKeep(view), { result_id: "res_1", rows: 3, truncated: true });
    await client.listData("/p");
    await client.getDataNotes("mine", "/p");
    await client.listData();
    assert.deepEqual(sent, [
      { method: "data.browse.keep", ...view },
      { method: "data.list", project: "/p" },
      { method: "data.notes.get", source: "mine", project: "/p" },
      { method: "data.list" },
    ]);
  } finally {
    client.close();
    await server.close();
  }
  const bad = await listen((socket) => {
    attach(socket, { answerPing: true, results: { "data.browse.keep": { rows: "no" } } });
  });
  const other = connectGolem({ socketPath: bad.socketPath, clientName: "tui", reconnect: false, heartbeatMs: 60_000 });
  try {
    await assert.rejects(other.browseDataKeep({ source: "bank", table: "t" }), /invalid data.browse.keep result/);
  } finally {
    other.close();
    await bad.close();
  }
});
