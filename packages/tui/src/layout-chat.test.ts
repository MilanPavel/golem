import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage, ToolBlock } from "@golem/view";
import {
  diffParseCount,
  gutterColumn,
  INTERRUPTED_MARK,
  layoutMessages,
  layoutTranscript,
  SKILL_MARK,
  toolLabel,
  toolLines,
  type Span,
} from "./layout-chat.ts";

function textOf(spans: readonly Span[]): string {
  return spans.map((span) => span.text).join("");
}

function message(id: string, role: ChatMessage["role"], text: string, streaming = false): ChatMessage {
  return { id, role, text, streaming };
}

test("a short transcript is kept whole and has no gutter", () => {
  const fitted = layoutTranscript([message("1", "user", "hello")], 40, 12, 0);
  assert.equal(fitted.overflow, false);
  assert.equal(fitted.offsetFromBottom, 0);
  assert.equal(fitted.gutter, null);
  assert.match(fitted.lines.map((line) => textOf(line.spans)).join("\n"), /hello/);
});

test("overflow keeps the tail until the offset moves toward the start", () => {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 8; index += 1) {
    messages.push(message(String(index), "user", `line ${index}`));
  }
  const tail = layoutTranscript(messages, 40, 4, 0);
  assert.equal(tail.lines.length + (tail.pinned === null ? 0 : 1), 4);
  assert.equal(tail.gutter?.length, 4);
  assert.equal(tail.overflow, true);
  assert.ok(tail.gutter);
  const rendered = tail.lines.map((line) => textOf(line.spans)).join("\n");
  assert.match(rendered, /line 7/);
  assert.doesNotMatch(rendered, /line 0/);
  assert.equal(tail.gutter.at(-1), "█");

  const head = layoutTranscript(messages, 40, 4, 1_000);
  assert.equal(head.offsetFromBottom > 0, true);
  assert.match(head.lines.map((line) => textOf(line.spans)).join("\n"), /line 0/);
  assert.equal(head.gutter?.[0], "█");
});

function answer(lines: number): string {
  return Array.from({ length: lines }, (_, index) => `answer ${index}`).join("\n\n");
}

test("a question scrolled off the top is pinned above its answer", () => {
  const messages = [message("q", "user", "what is infinity?\nmore detail"), message("a", "assistant", answer(20))];
  const view = layoutTranscript(messages, 40, 6, 0);
  assert.ok(view.pinned);
  assert.equal(textOf(view.pinned.line.spans).trimEnd(), "you  what is infinity?");
  assert.equal(view.pinned.line.role, "user");
  assert.equal(view.lines.length, 5);
  assert.equal(view.gutter?.length, 6);
  assert.match(textOf(view.lines.at(-1)?.spans ?? []), /answer 19/);

  const top = layoutTranscript(messages, 40, 6, view.pinned.offset);
  assert.equal(top.pinned, null);
  assert.equal(textOf(top.lines[0]?.spans ?? []).trimEnd(), "you");
});

test("the newest question above the window is the one pinned", () => {
  const messages = [
    message("q1", "user", "first"),
    message("a1", "assistant", answer(10)),
    message("q2", "user", "second"),
    message("a2", "assistant", answer(10)),
  ];
  const view = layoutTranscript(messages, 40, 4, 0);
  assert.match(textOf(view.pinned?.line.spans ?? []), /^you {2}second/);
});

test("nothing is pinned while the question's own row is in view, or with no question", () => {
  const short = [message("q", "user", "hi"), message("a", "assistant", answer(2))];
  assert.equal(layoutTranscript(short, 40, 20, 0).pinned, null);
  const lone = [message("a", "assistant", answer(20))];
  assert.equal(layoutTranscript(lone, 40, 4, 0).pinned, null);
});

test("a long question is cut to one row", () => {
  const messages = [message("q", "user", "x".repeat(100)), message("a", "assistant", answer(20))];
  const pinned = layoutTranscript(messages, 30, 4, 0).pinned;
  assert.ok(pinned);
  const text = textOf(pinned.line.spans);
  assert.equal(text.length, 29);
  assert.match(text, /…$/);
});

test("a shorter window keeps the same line at the bottom", () => {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 8; index += 1) {
    messages.push(message(String(index), "user", `line ${index}`));
  }
  const tail = layoutTranscript(messages, 40, 6, 0);
  const squeezed = layoutTranscript(messages, 40, 4, 0);
  assert.equal(squeezed.offsetFromBottom, 0);
  assert.equal(textOf(squeezed.lines.at(-1)?.spans ?? []), textOf(tail.lines.at(-1)?.spans ?? []));

  const scrolled = layoutTranscript(messages, 40, 6, 5);
  const still = layoutTranscript(messages, 40, 4, scrolled.offsetFromBottom);
  assert.equal(still.offsetFromBottom, scrolled.offsetFromBottom);
  assert.equal(textOf(still.lines.at(-1)?.spans ?? []), textOf(scrolled.lines.at(-1)?.spans ?? []));
});

test("user lines fill the content width and assistant lines do not", () => {
  const lines = layoutMessages(
    [message("u", "user", "hi"), message("a", "assistant", "ok")],
    10,
  );
  const user = lines.filter((line) => line.role === "user");
  const assistant = lines.filter((line) => line.role === "assistant");
  assert.ok(user.length > 0);
  assert.ok(user.every((line) => textOf(line.spans).length === 10));
  assert.ok(assistant.every((line) => textOf(line.spans).length < 10));
});

test("the gutter column is subtracted only when the transcript overflows", () => {
  const messages = [message("u", "user", "hi"), message("a", "assistant", "there")];
  const fitted = layoutTranscript(messages, 20, 1, 0);
  assert.equal(fitted.overflow, true);
  assert.ok(fitted.lines.every((line) => textOf(line.spans).length <= 19));
});

test("completed messages render markdown and streaming stays plain", () => {
  const completed = layoutMessages(
    [message("a", "assistant", "Hello **world**\n\n- one\n\n```\ncode\n```")],
    80,
  );
  const spans = completed.flatMap((line) => line.spans);
  assert.ok(spans.some((span) => span.text === "world" && span.bold === true));
  assert.ok(spans.some((span) => span.text === "code" && span.code === true));
  assert.ok(completed.some((line) => line.spans[0]?.text === "- "));

  const streaming = layoutMessages([message("a", "assistant", "**bold**", true)], 80);
  assert.equal(streaming[1]?.spans[0]?.text, "**bold**");
  assert.equal(streaming[1]?.spans[0]?.bold, undefined);
});

test("the thumb sits on the last row when the view follows the tail", () => {
  const gutter = gutterColumn(10, 4, 0);
  assert.deepEqual(gutter, ["│", "│", "│", "█"]);
  assert.equal(gutterColumn(10, 4, 6)[0], "█");
});

test("an interrupted reply ends with a mark", () => {
  const lines = layoutMessages([{ ...message("a", "assistant", "Hel"), interrupted: true }], 80);
  const last = lines.at(-1);
  assert.equal(last?.spans[0]?.text.trimEnd(), INTERRUPTED_MARK);
  assert.equal(last?.spans[0]?.italic, true);
});

test("a reply cut at the length limit says so, dim, under the answer", () => {
  const lines = layoutMessages([{ ...message("a", "assistant", "Half an ans"), cut: true }], 80);
  const last = lines.at(-1);
  assert.equal(last?.spans[0]?.text.trimEnd(), "The reply stopped at the length limit.");
  assert.equal(last?.spans[0]?.dim, true);
  const whole = layoutMessages([message("a", "assistant", "Whole")], 80);
  assert.ok(!whole.some((line) => line.spans.some((span) => span.text.includes("length limit"))));
});

test("a finished answer shows how long it took, and times sit beside the label", () => {
  const now = new Date(2026, 9, 17, 18, 0, 0).getTime();
  const at = new Date(2026, 9, 17, 14, 2, 0).toISOString();
  const lines = layoutMessages(
    [
      { ...message("u", "user", "hello"), at },
      { ...message("a", "assistant", "ok"), at, durationMs: 12_400 },
      { ...message("s", "assistant", "still", true), at, durationMs: 12_400 },
    ],
    80,
    { times: true, now },
  );
  const user = lines.find((line) => line.role === "user");
  assert.equal(user?.spans[0]?.text, "you");
  assert.equal(user?.spans[1]?.text, "  14:02");
  assert.equal(user?.spans[1]?.dim, true);
  const assistant = lines.filter((line) => line.role === "assistant");
  assert.equal(assistant.some((line) => line.spans[0]?.text === "0m 12.4s" && line.spans[0]?.dim === true), true);
  const streaming = assistant.find((line) => line.spans.some((span) => span.text === "golem"));
  assert.equal(streaming?.spans[1]?.text, "  14:02");
  assert.equal(
    assistant.filter((line) => line.spans[0]?.text === "0m 12.4s").length,
    1,
  );
});

test("tool calls are one line each, with output only while expanded", () => {
  const reply: ChatMessage = {
    ...message("a", "assistant", ""),
    tools: [
      {
        callId: "c1",
        name: "read_file",
        args: { path: "src/a.ts" },
        status: "done",
        summary: "2 lines",
        preview: "     1|one\n     2|two",
      },
      { callId: "c2", name: "grep", args: { pattern: "x" }, status: "failed", error: "bad regex" },
      { callId: "c3", name: "list_dir", args: {}, status: "running" },
      { callId: "c4", name: "shell", args: { command: "true" }, status: "done", summary: "exit 0" },
      {
        callId: "c5",
        name: "shell",
        args: { command: "false" },
        status: "done",
        summary: "exit 1",
        unsuccessful: true,
      },
    ],
  };
  const collapsed = layoutMessages([reply], 60).map((line) => textOf(line.spans));
  assert.deepEqual(collapsed, [
    "golem",
    "read_file src/a.ts ✓  2 lines",
    "grep x ✗  bad regex",
    "list_dir …",
    "shell true ✓  exit 0",
    "shell false ✗  exit 1",
  ]);
  const expanded = layoutMessages([reply], 60, { times: false, now: 0, toolOutput: true }).map((line) =>
    textOf(line.spans),
  );
  assert.deepEqual(expanded.slice(1, 4), ["read_file src/a.ts ✓  2 lines", "  │      1|one", "  │      2|two"]);
});

test("an expanded call whose output was kept says how to open all of it", () => {
  const reply: ChatMessage = {
    ...message("a", "assistant", ""),
    tools: [
      {
        callId: "c1",
        name: "shell",
        args: { command: "pnpm test" },
        status: "done",
        summary: "exit 1",
        preview: "FAIL",
        truncated: true,
        artifactId: "a_1",
      },
    ],
  };
  const expanded = layoutMessages([reply], 60, { times: false, now: 0, toolOutput: true }).map((line) =>
    textOf(line.spans),
  );
  assert.deepEqual(expanded.slice(2), ["  │ FAIL", "  │ …", "  │ all of it: /artifact a_1"]);
});

test("a tool label prefers string arguments and stays short", () => {
  assert.equal(toolLabel({ pattern: "**/*.py", path: "." }), "**/*.py .");
  assert.equal(toolLabel({ offset: 2 }), '{"offset":2}');
  assert.equal(toolLabel({}), "");
  assert.equal(toolLabel({ path: "" }), "");
  assert.equal(toolLabel({ path: "x".repeat(100) }).length, 80);
});

test("replies of one turn share a single golem label", () => {
  const asked: ChatMessage = {
    ...message("a", "assistant", ""),
    tools: [{ callId: "c1", name: "list_dir", args: { path: "" }, status: "done", summary: "3 entries" }],
  };
  const lines = layoutMessages([message("u", "user", "list"), asked, message("b", "assistant", "Three files.")], 40);
  assert.deepEqual(
    lines.map((line) => textOf(line.spans).trimEnd()),
    ["you", "list", "", "golem", "list_dir ✓  3 entries", "Three files."],
  );
});

test("a running command shows its newest output line, or more with Ctrl-O", () => {
  const reply: ChatMessage = {
    ...message("a", "assistant", ""),
    tools: [
      { callId: "c1", name: "shell", args: { command: "just check" }, status: "running", output: "one\ntwo\nthree\n" },
    ],
  };
  const collapsed = layoutMessages([reply], 60).map((line) => textOf(line.spans));
  assert.deepEqual(collapsed, ["golem", "shell just check …", "  │ three"]);
  const expanded = layoutMessages([reply], 60, { times: false, now: 0, toolOutput: true }).map((line) =>
    textOf(line.spans),
  );
  assert.deepEqual(expanded.slice(2), ["  │ one", "  │ two", "  │ three"]);
});

test("a skill message shows the typed line, and Ctrl-O shows the filled-in body", () => {
  const sent: ChatMessage = {
    ...message("u", "user", "# Ship\n\nOpen a PR for: fix the mcp restart\n"),
    skill: { name: "ship", args: "fix the mcp restart" },
  };
  const collapsed = layoutMessages([sent], 60).map((line) => textOf(line.spans).trimEnd());
  assert.deepEqual(collapsed, ["you", `/ship fix the mcp restart  ${SKILL_MARK}`]);

  const expanded = layoutMessages([sent], 60, { times: false, now: 0, toolOutput: true }).map((line) =>
    textOf(line.spans).trimEnd(),
  );
  assert.deepEqual(expanded, [
    "you",
    `/ship fix the mcp restart  ${SKILL_MARK}`,
    "  │ # Ship",
    "  │",
    "  │ Open a PR for: fix the mcp restart",
  ]);
});

test("a skill run without arguments shows only its name", () => {
  const sent: ChatMessage = { ...message("u", "user", "Body\n"), skill: { name: "setup", args: "" } };
  const lines = layoutMessages([sent], 60).map((line) => textOf(line.spans).trimEnd());
  assert.deepEqual(lines, ["you", `/setup  ${SKILL_MARK}`]);
});

const thoughtful: ChatMessage = {
  ...message("a", "assistant", "391"),
  thinking: "Let me multiply.\n17 times 23 is 391.",
  thinkingMs: 12_400,
};

test("a reply with thinking shows one dim line above the answer", () => {
  const lines = layoutMessages([thoughtful], 60);
  assert.deepEqual(
    lines.map((line) => textOf(line.spans).trimEnd()),
    ["golem", "thought for 12s", "391"],
  );
  assert.equal(lines[1]?.spans.every((span) => span.dim === true), true);
});

test("a hidden thinking line leaves only the answer, and unset shows it", () => {
  const rows = (thinking: boolean | undefined) =>
    layoutMessages([thoughtful], 60, { times: false, now: 0, toolOutput: true, thinking }).map((line) => textOf(line.spans).trimEnd());
  assert.deepEqual(rows(false), ["golem", "391"]);
  assert.equal(rows(true).includes("thought for 12s"), true);
  assert.equal(rows(undefined).includes("thought for 12s"), true);
});

test("Ctrl-O shows the thinking text, dim, under the line", () => {
  const lines = layoutMessages([thoughtful], 60, { times: false, now: 0, toolOutput: true });
  assert.deepEqual(
    lines.map((line) => textOf(line.spans).trimEnd()),
    ["golem", "thought for 12s", "  │ Let me multiply.", "  │ 17 times 23 is 391.", "391"],
  );
  assert.equal(lines.slice(1, 4).every((line) => line.spans.every((span) => span.dim === true)), true);
});

test("a streaming reply that is still thinking says so, and a reply without thinking has no line", () => {
  const thinking: ChatMessage = { ...message("a", "assistant", "", true), thinking: "hm" };
  assert.deepEqual(
    layoutMessages([thinking], 60).map((line) => textOf(line.spans)),
    ["golem", "thinking…", ""],
  );
  assert.deepEqual(
    layoutMessages([message("a", "assistant", "plain")], 60, { times: false, now: 0, toolOutput: true }).map((line) =>
      textOf(line.spans),
    ),
    ["golem", "plain"],
  );
});

test("every thinking row fits the columns", () => {
  const long: ChatMessage = { ...thoughtful, thinking: "word ".repeat(60) + "x".repeat(70) };
  for (const columns of [10, 20, 33]) {
    const lines = layoutMessages([long], columns, { times: false, now: 0, toolOutput: true });
    for (const line of lines) {
      assert.ok(textOf(line.spans).length <= columns, `${textOf(line.spans)} is wider than ${columns}`);
    }
  }
});

function edit(overrides: Partial<ToolBlock> = {}): ChatMessage {
  const rows = Array.from({ length: 14 }, (_, index) => `+new line ${index}`).join("\n");
  const diff = `--- a/src/fetch.py\n+++ b/src/fetch.py\n@@ -1,3 +1,16 @@\n keep\n-old\n${rows}\n tail\n`;
  const tool: ToolBlock = {
    callId: "e1",
    name: "edit_file",
    args: { path: "src/fetch.py", old_string: "old", new_string: "new" },
    status: "done",
    summary: "edited",
    diff,
    ...overrides,
  };
  return { ...message("a", "assistant", ""), tools: [tool] };
}

const rowsOf = (lines: readonly { spans: readonly Span[] }[]): string[] => lines.map((line) => textOf(line.spans));

test("an edit shows the first ten diff rows with their tone, and a row for the rest", () => {
  const lines = layoutMessages([edit()], 80);
  const rows = rowsOf(lines);
  assert.equal(rows[1], "● edit src/fetch.py +14 −1");
  assert.equal(rows.length, 1 + 1 + 10 + 1);
  assert.equal(rows[2]?.trimEnd(), "   keep");
  assert.equal(lines[3]?.spans[0]?.tone, "del");
  assert.equal(lines[4]?.spans[0]?.tone, "add");
  assert.equal(rows[11]?.trimEnd(), "  +new line 7");
  assert.equal(rows[12], "  … 7 more lines · ctrl+o");
  for (const line of rows) {
    assert.ok(line.length <= 79);
  }
});

test("at 40 columns every diff row leaves the last column empty", () => {
  const rows = rowsOf(layoutMessages([edit()], 40));
  assert.ok(rows.length > 4);
  for (const row of rows) {
    assert.ok(row.length <= 39, row);
  }
});

test("a new file says new and counts only additions", () => {
  const diff = "--- /dev/null\n+++ b/t.py\n@@ -0,0 +1,2 @@\n+a\n+b\n";
  const rows = rowsOf(layoutMessages([edit({ name: "write_file", args: { path: "t.py" }, diff })], 80));
  assert.deepEqual(
    rows.map((row) => row.trimEnd()),
    ["golem", "● new t.py +2", "  +a", "  +b"],
  );
});

test("quiet shows the one line, verbose shows thirty rows", () => {
  const quiet = rowsOf(layoutMessages([edit()], 80, { times: false, now: 0, detail: "quiet" }));
  assert.deepEqual(quiet, ["golem", "● edit src/fetch.py +14 −1"]);
  const verbose = rowsOf(layoutMessages([edit()], 80, { times: false, now: 0, detail: "verbose" }));
  assert.equal(verbose.length, 1 + 1 + 17);
  assert.ok(!verbose.some((row) => row.includes("more line")));
});

test("Ctrl-O shows the whole diff and no more row", () => {
  const rows = rowsOf(layoutMessages([edit()], 80, { times: false, now: 0, toolOutput: true }));
  assert.equal(rows.length, 1 + 1 + 1 + 17);
  assert.ok(rows.some((row) => row.startsWith("  @@")));
  assert.ok(!rows.some((row) => row.includes("ctrl+o")));
  assert.ok(rows.at(-1)?.trimEnd().endsWith("tail"));
});

test("a failed or unsuccessful edit shows no diff", () => {
  const failed = rowsOf(layoutMessages([edit({ status: "failed", error: "no match" })], 80));
  assert.deepEqual(failed, ["golem", "edit_file src/fetch.py old new ✗  no match"]);
  const unsuccessful = rowsOf(layoutMessages([edit({ unsuccessful: true })], 80));
  assert.ok(!unsuccessful.some((row) => row.includes("+new line")));
});

test("laying out the same edit again does not parse its diff again", () => {
  const reply = edit({ callId: "parse-once" });
  const before = diffParseCount();
  layoutMessages([reply], 80);
  layoutMessages([reply], 40);
  layoutMessages([reply], 80, { times: false, now: 0, toolOutput: true });
  layoutMessages([reply], 80, { times: false, now: 0, detail: "verbose" });
  assert.equal(diffParseCount(), before + 1);
});

test("a file being written is a yellow row that updates and goes when the tool is requested", () => {
  const rows = (message: ChatMessage, seconds = 0) =>
    layoutMessages([message], 80, { times: false, now: 0, writingSeconds: () => seconds }).map((line) => line.spans.map((span) => span.text).join(""));
  const reply: ChatMessage = { id: "a", role: "assistant", text: "", streaming: true, writing: { name: "write_file", path: null, lines: 0, chars: 0 } };
  assert.ok(rows(reply).includes("◐ writing a file · 0 lines · 0 s"));
  const next: ChatMessage = { ...reply, writing: { name: "write_file", path: "tests/a.py", lines: 14, chars: 300 } };
  assert.ok(rows(next, 38).includes("◐ writing tests/a.py · 14 lines · 38 s"));
  const row = layoutMessages([next], 80, { times: false, now: 0 }).find((line) => line.spans[0]?.text.startsWith("◐"));
  assert.equal(row?.spans[0]?.warn, true);
  const requested: ChatMessage = { id: "a", role: "assistant", text: "", streaming: true, tools: [{ callId: "1", name: "write_file", args: { path: "tests/a.py" }, status: "requested" }] };
  assert.ok(!rows(requested).some((text) => text.startsWith("◐")));
});

test("an answer's footer adds the model, tier, tokens and cost of the whole run", () => {
  const call = (tokens: number, costUsd: number) => ({ model: "qwen3:27b", tier: "local" as const, tokens, costUsd, done: true });
  const lines = layoutMessages(
    [
      message("u", "user", "hello"),
      { ...message("s", "assistant", ""), tools: [{ callId: "c", name: "grep", args: {}, status: "done" }], call: call(1000, 0) },
      { ...message("a", "assistant", "ok"), durationMs: 12_400, call: call(3100, 0) },
    ],
    80,
  );
  const footers = lines.filter((line) => textOf(line.spans).startsWith("0m 12.4s"));
  assert.equal(footers.length, 1);
  assert.equal(textOf(footers[0]?.spans ?? []), "0m 12.4s · qwen3:27b · local · 4.1K tok · $0.00");
});

test("an answer from an old session with no call data shows its time only", () => {
  const lines = layoutMessages([{ ...message("a", "assistant", "ok"), durationMs: 12_400 }], 80);
  assert.ok(lines.some((line) => textOf(line.spans) === "0m 12.4s"));
});

test("a notice is one dim row after the message it followed, and the messages are unchanged", () => {
  const messages = [message("u", "user", "hi"), message("a", "assistant", "ok")];
  const notices = [
    { id: "context-1", afterId: "u", action: "cleared" as const, text: "golem cleared 12 old tool results · ctx 71% → 38%", at: "t" },
  ];
  const lines = layoutMessages(messages, 80, { times: false, now: 0, notices });
  const rows = lines.map((line) => textOf(line.spans));
  const at = rows.findIndex((row) => row.includes("golem cleared 12 old tool results"));
  assert.ok(at > rows.findIndex((row) => row.includes("hi")));
  assert.ok(at < rows.findIndex((row) => row.includes("ok")));
  assert.equal(lines[at]?.spans[0]?.dim, true);
  assert.equal(layoutMessages(messages, 80, { times: false, now: 0 }).length, lines.length - 1);
});

test("an answer's footer puts the routed note before the model", () => {
  const call = { model: "deepseek-chat", tier: "budget" as const, tokens: 1200, costUsd: 0.004, done: true };
  const lines = layoutMessages(
    [message("u", "user", "hello"), { ...message("a", "assistant", "ok"), durationMs: 2_000, call }],
    100,
    { times: false, now: 0, routedNote: () => "\u2191 deepseek-chat \u00b7 did not fit in 32K" },
  );
  const footer = lines.find((line) => textOf(line.spans).includes("did not fit"));
  assert.match(textOf(footer?.spans ?? []), /^0m 02\.0s \u00b7 \u2191 deepseek-chat \u00b7 did not fit in 32K \u00b7 deepseek-chat \u00b7 1\.2K tok \u00b7 \$0\.004$/);
});

function delegateBlock(over: Partial<ToolBlock> = {}): ToolBlock {
  const steps: ToolBlock[] = [
    ...Array.from({ length: 14 }, (_, at): ToolBlock => ({ callId: `r${String(at)}`, name: "read_file", args: { path: `f${String(at)}.py` }, status: "done" })),
    ...Array.from({ length: 3 }, (_, at): ToolBlock => ({ callId: `g${String(at)}`, name: "grep", args: { pattern: "x" }, status: "done" })),
  ];
  return {
    callId: "d1",
    name: "delegate",
    args: { brief: "look" },
    status: "done",
    preview: "The router is in src/router.py.",
    child: {
      model: "qwen3:27b",
      helpers: [],
      modelCalls: 3,
      toolSteps: steps,
      tokens: 5000,
      costUsd: 0,
      status: "done",
      answerTokens: 620,
      startedAt: null,
      durationMs: 72_000,
    },
    ...over,
  };
}

test("a delegate call is one line until it is expanded", () => {
  const rows = toolLines(delegateBlock(), 80, false).map(textOf);
  assert.equal(rows.length, 1);
  assert.match(rows[0] ?? "", /^▸ delegate · explorer · qwen3:27b · 1m 12s · \$0\.00 ✓/);
});

test("an expanded delegate call is a tree of its calls by name, what came back, and its steps", () => {
  const rows = toolLines(delegateBlock(), 80, true).map(textOf);
  assert.match(rows[0] ?? "", /^▾ delegate · explorer · qwen3:27b · 1m 12s · \$0\.00/);
  assert.equal(rows[1], "    read_file ×14 · grep ×3");
  assert.equal(rows[2], "    ↳ returned 620 tokens");
  assert.ok(rows.some((row) => row.includes("read_file f0.py")));
  assert.ok(rows.some((row) => row.includes("The router is in src/router.py.")));
});

test("a running delegate call says what its helper does", () => {
  const running = delegateBlock({
    status: "running",
    preview: undefined,
    child: {
      model: "qwen3:27b",
      helpers: [],
      modelCalls: 1,
      toolSteps: [{ callId: "k", name: "read_file", args: { path: "src/router.py" }, status: "running" }],
      tokens: null,
      costUsd: null,
      status: "running",
      answerTokens: null,
      startedAt: null,
      durationMs: null,
    },
  });
  const rows = toolLines(running, 80, true).map(textOf);
  assert.equal(rows[0]?.startsWith("▾ delegate · explorer · qwen3:27b"), true);
  assert.equal(rows[2], "    ↳ reading src/router.py…");
});

test("a question answered in the terminal reads so, dim, and never denied", () => {
  const tool: ToolBlock = {
    callId: "c1",
    name: "Bash",
    args: { command: "git push" },
    status: "done",
    approval: { source: "Claude Code's rules", subject: "git push", answer: { decision: "deny", rule: null, edited: false, elsewhere: true } },
  };
  const spans = toolLines(tool, 80, false).flat();
  const shown = spans.map((span) => span.text).join("");
  assert.match(shown, /Answered in the terminal/);
  assert.doesNotMatch(shown, /denied/i);
  assert.equal(spans.find((span) => span.text.includes("Answered in the terminal"))?.dim, true);
});

test("a user message with files shows each file's mark, name and size under its head", () => {
  const sent: ChatMessage = {
    ...message("u", "user", "why does this overlap?"),
    files: [
      { id: "f_1", name: "shot.png", mime: "image/png", size: 312_000 },
      { id: "f_2", name: "notes.txt", mime: "text/plain", size: 900 },
    ],
  };
  const lines = layoutMessages([sent], 60).map((line) => line.spans.map((span) => span.text).join(""));
  assert.ok(lines.some((line) => line.startsWith("[IMG] shot.png · 312 KB")));
  assert.ok(lines.some((line) => line.startsWith("[TXT] notes.txt · 900 B")));
});
