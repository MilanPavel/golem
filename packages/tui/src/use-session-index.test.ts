import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createElement } from "react";
import { render, Text } from "ink";
import type { GolemClient, SessionSummary } from "@golem/client";
import { dropMirrored, useSessionIndex } from "./use-session-index.ts";

function row(id: string, mirrored: boolean): SessionSummary {
  return {
    session_id: id,
    model_profile: "remote",
    title: null,
    status: "idle",
    created_at: "2026-11-01T10:00:00+00:00",
    updated_at: "2026-11-01T10:00:00+00:00",
    last_seq: 1,
    ...(mirrored ? { external: { tool: "claude-code", source_id: id, transcript_path: "/t.jsonl", live: "idle", read_only: true } } : {}),
  } as SessionSummary;
}

test("dropMirrored keeps only the rows with no external", () => {
  const list = [row("a", false), row("b", true), row("c", false)];
  assert.deepEqual(dropMirrored(list).map((s) => s.session_id), ["a", "c"]);
  const plain = [row("a", false)];
  assert.equal(dropMirrored(plain), plain);
});

class Out extends EventEmitter {
  columns = 100;
  rows = 30;
  isTTY = true;
  write(): boolean {
    return true;
  }
}

class In extends EventEmitter {
  isTTY = true;
  setRawMode(): this {
    return this;
  }
  setEncoding(): this {
    return this;
  }
  resume(): this {
    return this;
  }
  pause(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  read(): null {
    return null;
  }
}

test("show_sessions off drops the mirrored rows at once, and on watches again so they come back", async () => {
  let push: (summary: SessionSummary) => void = () => {};
  let watches = 0;
  const client = {
    onSessionSummary: (listener: (summary: SessionSummary) => void) => {
      push = listener;
      return () => {};
    },
    watchSessions: async () => {
      watches += 1;
      return [];
    },
  } as unknown as GolemClient;
  let seen: readonly SessionSummary[] = [];
  function Probe({ show }: { show: boolean }) {
    seen = useSessionIndex(client, true, show);
    return createElement(Text, null, "x");
  }
  const options = {
    stdout: new Out() as unknown as NodeJS.WriteStream,
    stdin: new In() as unknown as NodeJS.ReadStream,
    stderr: new Out() as unknown as NodeJS.WriteStream,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  };
  const instance = render(createElement(Probe, { show: true }), options);
  const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
  try {
    await wait();
    push(row("mine", false));
    push(row("claude-1", true));
    await wait();
    assert.deepEqual(seen.map((s) => s.session_id).sort(), ["claude-1", "mine"]);
    assert.equal(watches, 1);
    instance.rerender(createElement(Probe, { show: false }));
    await wait();
    assert.deepEqual(seen.map((s) => s.session_id), ["mine"]);
    assert.equal(watches, 1);
    instance.rerender(createElement(Probe, { show: true }));
    await wait();
    assert.equal(watches, 2);
    push(row("claude-1", true));
    await wait();
    assert.deepEqual(seen.map((s) => s.session_id).sort(), ["claude-1", "mine"]);
  } finally {
    instance.unmount();
    instance.cleanup();
  }
});
