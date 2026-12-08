import { SAMPLE_EDIT_DIFF } from "../diff/sample.ts";
import type { ChatMessage, ChatNotice, ChatState, ToolBlock, RouteState, SessionModelRef } from "@golem/view";

const CODE = ["```ts", "export function clamp(n: number, lo: number, hi: number): number {", "  // keep n inside the range", '  return Math.min(Math.max(n, lo), hi);', "}", "```"].join("\n");

const ANSWER = [
  "## What changed",
  "",
  "I moved the range check into `clamp`, so every caller shares it:",
  "",
  "- the socket client uses it for the retry delay",
  "- the meter uses it for the percentage",
  "",
  CODE,
  "",
  "| File | Change |",
  "| --- | --- |",
  "| `socket.ts` | uses `clamp` |",
  "| `meter.ts` | uses `clamp` |",
  "",
  "The [design notes](https://example.com/notes) say why.",
].join("\n");

/** One tool call in each status, for the gallery and the tests. */
export const SAMPLE_TOOLS: ToolBlock[] = [
  { callId: "t1", name: "read_file", args: { path: "src/socket.ts" }, status: "done", summary: "41 lines", preview: 'import { clamp } from "./clamp";\n\nexport function connect(url: string) {\n  // ...' },
  { callId: "t2", name: "grep", args: { pattern: "Math.min", path: "src" }, status: "done", summary: "2 matches" },
  { callId: "t3", name: "run", args: { command: "pnpm test --filter @golem/client" }, status: "waiting" },
  { callId: "t4", name: "run", args: { command: "just check" }, status: "running", output: "$ just check\nlint ok\ntypes ok\nrunning tests..." },
  { callId: "t5", name: "write_file", args: { path: "/etc/hosts" }, status: "failed", error: "denied" },
  {
    callId: "t6",
    name: "run_shell",
    args: { command: "pnpm test" },
    status: "done",
    summary: "exit 0",
    preview: "> @golem/web test\n 40 tests passed",
    truncated: true,
    artifactId: "art_7f3a",
  },
  {
    callId: "t7",
    name: "edit_file",
    args: { path: "src/socket.ts" },
    status: "done",
    summary: "edited",
    diff: SAMPLE_EDIT_DIFF,
  },
];

const LONG_THINKING = Array.from(
  { length: 40 },
  (_, step) => `Step ${step + 1}: check whether the retry delay can reuse the clamp, then compare it with the meter.`,
).join("\n");

/** A local model's reply that stopped at the length limit, for the gallery. */
export const CUT_REPLY: ChatMessage = {
  id: "cut1",
  role: "assistant",
  text: "The three steps are: first, read the config; second, check the model name; third, restart the",
  streaming: false,
  cut: true,
};

/** Answers with the cost under them, for the gallery: local, hosted, and a price golem does not know. */
export const COST_CASES: { label: string; message: ChatMessage }[] = [
  {
    label: "local",
    message: { id: "q1", role: "assistant", text: "It is set in `socket.ts`.", streaming: false, durationMs: 8400, call: { model: "qwen3:27b", tier: "local", tokens: 4100, costUsd: 0, done: true } },
  },
  {
    label: "hosted",
    message: { id: "q2", role: "assistant", text: "It is set in `socket.ts`.", streaming: false, durationMs: 8400, call: { model: "deepseek-chat", tier: "budget", tokens: 12400, costUsd: 0.31, done: true } },
  },
  {
    label: "unknown cost",
    message: { id: "q3", role: "assistant", text: "It is set in `socket.ts`.", streaming: false, durationMs: 8400, call: { model: "my-model", tier: null, tokens: 3200, costUsd: null, done: true } },
  },
];

/** The model the routed answers below are measured against. */
export const ROUTED_SESSION: SessionModelRef = { profile: "local", provider: "ollama", name: "qwen3:27b", tier: "local" };

const routedAnswer = (id: string, model: string, tier: "local" | "budget" | "frontier"): ChatMessage => ({
  id,
  role: "assistant",
  text: "It is set in `socket.ts`.",
  streaming: false,
  durationMs: 8400,
  runId: id,
  call: { model, tier, tokens: 12400, costUsd: tier === "local" ? 0 : 0.01, done: true },
});

/** Answers whose model was picked by the route, for the gallery and the tests. */
export const ROUTED_CASES: { label: string; message: ChatMessage; route: Pick<RouteState, "routed"> }[] = [
  {
    label: "a higher tier",
    message: routedAnswer("p1", "deepseek-chat", "budget"),
    route: {
      routed: {
        p1: {
          model_profile: "deepseek/deepseek-chat",
          provider: "deepseek",
          model: "deepseek-chat",
          tier: "budget",
          reason: "fit",
          detail: "did not fit in 32K on ollama/qwen3:27b",
          rejected: [{ ref: "ollama/qwen3:27b", tier: "local", why: "does not fit: 41.5K of 32K" }],
        },
      },
    },
  },
  {
    label: "another local model",
    message: routedAnswer("p2", "qwen3:8b", "local"),
    route: {
      routed: {
        p2: {
          model_profile: "ollama/qwen3:8b",
          provider: "ollama",
          model: "qwen3:8b",
          tier: "local",
          reason: "budget",
          detail: "the daily budget is spent",
          rejected: [],
        },
      },
    },
  },
  {
    label: "the chat's own model",
    message: routedAnswer("p3", "qwen3:27b", "local"),
    route: {
      routed: {
        p3: {
          model_profile: "local",
          provider: "ollama",
          model: "qwen3:27b",
          tier: "local",
          reason: "cheapest",
          detail: "the cheapest model that fits",
          rejected: [],
        },
      },
    },
  },
];

/** Replies with thinking, for the gallery and the tests: streaming, done, none, and a long text. */
export const THINKING_CASES: { label: string; message: ChatMessage; shown?: boolean }[] = [
  {
    label: "streaming",
    message: { id: "k1", role: "assistant", text: "", streaming: true, thinking: "The user wants 17 times 23. I can split it as 17 times 20 plus 17 times 3." },
  },
  {
    label: "done",
    message: {
      id: "k2",
      role: "assistant",
      text: "17 * 23 = 391.",
      streaming: false,
      thinking: "The user wants 17 times 23.\n17 times 20 is 340. 17 times 3 is 51.\n340 plus 51 is 391.",
      thinkingMs: 12_400,
    },
  },
  { label: "no thinking", message: { id: "k3", role: "assistant", text: "The answer is 391.", streaming: false } },
  {
    label: "hidden",
    shown: false,
    message: { id: "k5", role: "assistant", text: "17 * 23 = 391.", streaming: false, thinking: "17 times 20 is 340. 17 times 3 is 51.", thinkingMs: 12_400 },
  },
  {
    label: "long thinking",
    message: { id: "k4", role: "assistant", text: "Done.", streaming: false, thinking: LONG_THINKING, thinkingMs: 95_000 },
  },
];

/** A transcript that shows every kind of message, for the gallery and the tests. */
export const SAMPLE_CHAT: Pick<ChatState, "messages" | "error" | "notice"> = {
  messages: [
    { id: "u1", role: "user", text: "Share the range check between the socket client and the meter.", streaming: false, at: "2026-11-01T14:02:00" },
    {
      id: "a1",
      role: "assistant",
      text: ANSWER,
      streaming: false,
      at: "2026-11-01T14:02:09",
      durationMs: 8400,
      tools: SAMPLE_TOOLS,
    },
    { id: "u2", role: "user", text: "Now the same for the retry delay.", streaming: false, at: "2026-11-01T14:03:00", skill: { name: "ship" } },
    { id: "a2", role: "assistant", text: "Looking at the retry delay now, which lives in", streaming: true, at: "2026-11-01T14:03:02" },
    { id: "u3", role: "user", text: "Stop.", streaming: false, at: "2026-11-01T14:04:00" },
    { id: "a3", role: "assistant", text: "I had started on the delay when", streaming: false, interrupted: true, at: "2026-11-01T14:04:02", durationMs: 63000 },
  ] satisfies ChatMessage[],
  error: "The model server did not answer.",
  notice: null,
};

/** One run with four tool steps and a final answer: the transcript draws it as one golem with one footer. */
export const TURN_CHAT: Pick<ChatState, "messages" | "error" | "notice"> = {
  messages: [
    { id: "tu", role: "user", text: "Find where the retry delay is set.", streaming: false, at: "2026-11-01T15:00:00" },
    { id: "ts1", role: "assistant", text: "Let me search for it.", streaming: false, durationMs: 2100, tools: [{ callId: "c1", name: "grep", args: { pattern: "retryDelay" }, status: "done", summary: "3 matches" }] },
    { id: "ts2", role: "assistant", text: "", streaming: false, durationMs: 4300, tools: [{ callId: "c2", name: "read_file", args: { path: "src/socket.ts" }, status: "done", summary: "41 lines" }] },
    { id: "ts3", role: "assistant", text: "", streaming: false, durationMs: 6900, tools: [{ callId: "c3", name: "mcp__github__get_me", args: {}, status: "done", summary: "1 user", approval: { source: "built-in default", subject: null, answer: { decision: "allow_session", rule: null, edited: false } } }] },
    { id: "ts3b", role: "assistant", text: "", streaming: false, durationMs: 7600, tools: [{ callId: "c4", name: "mcp__github__list_issues", args: { repo: "golem" }, status: "failed", error: "rate limited" }] },
    { id: "ts4", role: "assistant", text: "It is set in `socket.ts`, and `meter.ts` only reads it.", streaming: false, durationMs: 8800 },
  ] satisfies ChatMessage[],
  error: null,
  notice: null,
};

/** A turn where golem cleared old tool results between two steps, and summarised before the next question. */
export const NOTICE_CHAT: Pick<ChatState, "messages" | "error" | "notice" | "notices"> = {
  messages: [
    { id: "nu1", role: "user", text: "Find where the retry delay is set.", streaming: false },
    { id: "ns1", role: "assistant", text: "", streaming: false, durationMs: 2100, tools: [{ callId: "n1", name: "grep", args: { pattern: "retryDelay" }, status: "done", summary: "3 matches" }] },
    { id: "ns2", role: "assistant", text: "It is set in `socket.ts`.", streaming: false, durationMs: 4300 },
    { id: "nu2", role: "user", text: "And the timeout?", streaming: false },
    { id: "ns3", role: "assistant", text: "In `client.ts`.", streaming: false, durationMs: 1800 },
  ] satisfies ChatMessage[],
  notices: [
    { id: "context-4", afterId: "ns1", action: "cleared", text: "golem cleared 12 old tool results · ctx 71% → 38%", at: "2026-11-01T15:00:03" },
    { id: "context-9", afterId: "ns2", action: "summarised", text: "golem summarised 9 earlier turns · ctx 84% → 31%", at: "2026-11-01T15:00:09" },
    { id: "context-12", afterId: "ns3", action: "grew", text: "window grew 32K → 64K · reloaded in 8 s", at: "2026-11-01T15:00:20" },
  ] satisfies ChatNotice[],
  error: null,
  notice: null,
};

/** Claude Code's raw envelopes (a background task, a slash command) and a wordy three-column table. */
export const CLAUDE_ENVELOPE_CHAT: Pick<ChatState, "messages" | "error" | "notice" | "notices"> = {
  messages: [
    { id: "cu1", role: "user", text: "<command-name>/rename</command-name>\n<command-message>rename</command-message>\n<command-args>ui polish</command-args>", streaming: false },
    {
      id: "cs1",
      role: "assistant",
      text: [
        "Two agents are now building the next pair.",
        "",
        "| Ticket | What gets built | Notes |",
        "| --- | --- | --- |",
        "| #2397, daemon | Downloading MLX models through oMLX, with progress, cancel and retry. Also MLX-only search on Hugging Face. | The only PR allowed to change the protocol this round. Tests use a fake oMLX, so nothing is downloaded. |",
        "| #2398, web | In Get models, a \"For: Ollama \\| oMLX\" switch. In the models table, an \"In memory\" column and pins. | It changes only the web app, not the protocol. |",
      ].join("\n"),
      streaming: false,
      durationMs: 3200,
    },
    {
      id: "cu2",
      role: "user",
      text: "<task-notification>\n<task-id>b45o3w29e</task-id>\n<tool-use-id>toolu_016FmKT9yBi9wVzvNr7UvtCa</tool-use-id>\n<output-file>/private/tmp/claude-502/tasks/b45o3w29e.output</output-file>\n<status>completed</status>\n<summary>Background command \"Rerun the Windows job on #2391 and wait\" completed (exit code 0)</summary>\n</task-notification>",
      streaming: false,
    },
    { id: "cs2", role: "assistant", text: "**The rerun passed.** The failure was timing, not a bug.", streaming: false, durationMs: 1500 },
    {
      id: "cu3",
      role: "user",
      text: "<task-notification>\n<status>failed</status>\n<summary>Background command \"just check\" failed (exit code 1)</summary>\n</task-notification>\nWhy did it fail?",
      streaming: false,
    },
  ] satisfies ChatMessage[],
  notices: [],
  error: null,
  notice: null,
};
