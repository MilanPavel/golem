import { LIVE_OUTPUT_CHARS, type ChatMessage, type ToolBlock } from "@golem/view";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ToolLine, TranscriptColumn, TranscriptMessages, waitingLine } from "./transcript.tsx";
import type { PullsSnapshot } from "../../store/pulls.ts";
import { NOTICE_CHAT, SAMPLE_CHAT } from "./sample.ts";
import { detailStore } from "./detail.ts";
import { footerStore } from "./chat-choices.ts";
import { readThinkingMode, setThinkingMode, thinkingModeStore } from "./thinking-shown.ts";

const noContrast = { rules: { "color-contrast": { enabled: false } } };
const chat = (messages: ChatMessage[], extra: { error?: string | null; notice?: string | null } = {}) => ({
  messages,
  error: extra.error ?? null,
  notice: extra.notice ?? null,
});
const answer = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: "a", role: "assistant", text: "Hi", streaming: false, ...over });
const golemState = (container: HTMLElement) => container.querySelector("svg[data-state]")?.getAttribute("data-state");

test("a run with tool steps is one golem and one footer: the last time and every tool", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([
        answer({ id: "s1", text: "", durationMs: 1000, tools: [{ callId: "1", name: "grep", args: {}, status: "done" }] }),
        answer({ id: "s2", text: "", durationMs: 2000, tools: [{ callId: "2", name: "grep", args: {}, status: "done" }] }),
        answer({ id: "s3", text: "Done", durationMs: 3000 }),
      ])}
    />,
  );
  expect(screen.getAllByRole("article", { name: "golem" })).toHaveLength(1);
  expect(container.querySelectorAll("svg[data-state]")).toHaveLength(1);
  expect(screen.getAllByText("3.0s · 2 steps")).toHaveLength(1);
  expect(screen.queryByText(/0m 01\.0s/)).toBeNull();
});

test("a file being written shows a row that updates and goes when the tool is requested", () => {
  const step = (over: Partial<ChatMessage>) => chat([answer({ id: "w", text: "", streaming: true, ...over })]);
  const { container, rerender } = render(
    <TranscriptMessages chat={step({ writing: { name: "write_file", path: null, lines: 0, chars: 0 } })} />,
  );
  const row = () => container.querySelector("[data-writing]");
  expect(row()?.textContent).toBe("writing a file · 0 lines · 0 s");
  expect(row()?.getAttribute("aria-live")).toBe("off");
  rerender(<TranscriptMessages chat={step({ writing: { name: "write_file", path: "tests/a.py", lines: 14, chars: 300 } })} />);
  expect(row()?.textContent).toBe("writing tests/a.py · 14 lines · 0 s");
  rerender(<TranscriptMessages chat={step({ tools: [{ callId: "1", name: "write_file", args: { path: "tests/a.py" }, status: "requested" }] })} />);
  expect(row()).toBeNull();
});

test("a streaming last step shows no footer", () => {
  render(
    <TranscriptMessages
      chat={chat([
        answer({ id: "s1", text: "", durationMs: 1000, tools: [{ callId: "1", name: "grep", args: {}, status: "done" }] }),
        answer({ id: "s2", text: "Wri", streaming: true }),
      ])}
    />,
  );
  expect(screen.queryByText(/ steps?$/, { selector: "p" })).toBeNull();
});

test("two user turns make two golems", () => {
  const u = (id: string): ChatMessage => ({ id, role: "user", text: "q", streaming: false });
  render(<TranscriptMessages chat={chat([u("u1"), answer({ id: "a1" }), u("u2"), answer({ id: "a2" })])} />);
  expect(screen.getAllByRole("article", { name: "golem" })).toHaveLength(2);
});

test("an empty session says so", () => {
  render(<TranscriptMessages chat={chat([])} />);
  expect(screen.getByText("No messages yet.")).toBeTruthy();
});

test("a user message is a slip with the time and, for a skill, a chip", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([{ id: "u", role: "user", text: "Hello there", streaming: false, at: "2026-11-01T14:02:00", skill: { name: "ship" } }])}
    />,
  );
  const you = screen.getByRole("article", { name: "You" });
  expect(within(you).getByText("Hello there")).toBeTruthy();
  expect(within(you).getByText("ship")).toBeTruthy();
  expect(within(you).getByText("14:02")).toBeTruthy();
  expect(container.querySelector(".bg-slip")).toBeTruthy();
});

test("a finished answer: idle golem, markdown, duration and tool count, no cursor", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([
        answer({
          text: "Some **bold** text",
          durationMs: 4200,
          tools: [{ callId: "t", name: "grep", args: { pattern: "x" }, status: "done", summary: "2 matches" }],
        }),
      ])}
    />,
  );
  expect(container.querySelector(".prose strong")?.textContent).toBe("bold");
  expect(golemState(container)).toBe("idle");
  expect(container.querySelector("[data-cursor]")).toBeNull();
  expect(screen.getByText("4.2s · 1 step")).toBeTruthy();
});

test("the duration line has no step count when there are no tools, and says 1m 03s", () => {
  render(<TranscriptMessages chat={chat([answer({ durationMs: 63_000 })])} />);
  expect(screen.getByText("1m 03s")).toBeTruthy();
});

test("a streaming answer has the cursor, a thinking golem, and no footer", () => {
  const { container } = render(<TranscriptMessages chat={chat([answer({ streaming: true, text: "Typing", durationMs: 100 })])} />);
  expect(container.querySelector("[data-cursor]")).toBeTruthy();
  expect(golemState(container)).toBe("thinking");
  expect(screen.queryByText("0.1s")).toBeNull();
});

test("an answer with a tool waiting has the waiting golem", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([answer({ streaming: true, tools: [{ callId: "t", name: "run", args: {}, status: "waiting" }] })])}
    />,
  );
  expect(golemState(container)).toBe("waiting");
});

test("an interrupted answer ends with stopped", () => {
  render(<TranscriptMessages chat={chat([answer({ interrupted: true })])} />);
  expect(screen.getByText("stopped")).toBeTruthy();
});

test("each tool status reads its own way, and long arguments keep their full text in the title", () => {
  const long = "x".repeat(300);
  render(
    <TranscriptMessages
      chat={chat([
        answer({
          tools: [
            { callId: "1", name: "read_file", args: { path: long }, status: "done", summary: "41 lines" },
            { callId: "2", name: "run", args: { command: "ls" }, status: "waiting" },
            { callId: "3", name: "run", args: { command: "ls" }, status: "running" },
            { callId: "4", name: "run", args: { command: "ls" }, status: "requested" },
            { callId: "5", name: "write_file", args: { path: "a" }, status: "failed", error: "denied" },
          ],
        }),
      ])}
    />,
  );
  // A tool waits, so the steps are open.
  const items = screen.getAllByRole("listitem");
  expect(items.map((i) => i.getAttribute("data-tool-status"))).toEqual(["done", "waiting", "running", "requested", "failed"]);
  expect(items[0]?.textContent).toContain("✓ 41 lines");
  expect(items[0]?.querySelector('[title^="xxxx"]')?.getAttribute("title")).toBe(long);
  expect(items[1]?.textContent).toContain("waiting for you");
  expect(items[2]?.textContent).toContain("running…");
  expect(items[4]?.textContent).toContain("✗ denied");
  expect(screen.getAllByRole("button")).toHaveLength(6);
});

test("the chat's error and notice close the transcript", () => {
  render(<TranscriptMessages chat={chat([answer()], { error: "It broke", notice: "Saved" })} />);
  expect(screen.getByRole("alert").textContent).toBe("It broke");
  expect(screen.getByRole("status").textContent).toBe("Saved");
});

test("a tool call the model wrote as text shows the notice with the Tune tab", () => {
  render(<TranscriptMessages chat={{ ...chat([answer()]), unreadCall: true }} />);
  expect(screen.getByRole("status").textContent).toBe(
    "The model wrote a tool call as text, and golem couldn't read it. Ask again, or try the Tune tab → precise (a lower temperature makes this rarer).",
  );
});

function setScroll(el: HTMLElement, values: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: values.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: values.clientHeight });
  el.scrollTop = values.scrollTop ?? 0;
}

test("the column follows new text while at the bottom, stays put after scrolling up, and offers a way back", () => {
  const view = render(<TranscriptColumn chat={chat([answer({ text: "one" })])} />);
  const scroller = view.container.querySelector("[data-transcript-scroller]") as HTMLElement;
  setScroll(scroller, { scrollHeight: 1000, clientHeight: 400 });

  // At the bottom (the default): new text scrolls to the end.
  view.rerender(<TranscriptColumn chat={chat([answer({ text: "one two" })])} />);
  expect(scroller.scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

  // Scroll up: it no longer jumps.
  act(() => {
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);
  });
  setScroll(scroller, { scrollHeight: 1200, clientHeight: 400, scrollTop: 100 });
  view.rerender(<TranscriptColumn chat={chat([answer({ text: "one two three" })])} />);
  expect(scroller.scrollTop).toBe(100);

  // The button brings it back and re-pins it.
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
  expect(scroller.scrollTop).toBe(1200);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

for (const theme of ["slip", "kiln"] as const) {
  test(`the sample transcript has no accessibility violations in ${theme}`, async () => {
    const { container } = render(
      <section data-theme={theme} aria-label={theme}>
        <TranscriptMessages chat={SAMPLE_CHAT} />
      </section>,
    );
    expect((await axe.run(container, noContrast)).violations).toEqual([]);
  });
}

const tool = (over: Partial<ToolBlock> = {}): ToolBlock => ({ callId: "t", name: "run_shell", args: { command: "ls -la" }, status: "running", ...over });
const renderTool = (block: ToolBlock) => render(<ul><ToolLine tool={block} /></ul>);
const line = () => screen.getByRole("button");

test("each status shows its result, the done one in allow", () => {
  const view = renderTool(tool({ status: "done", summary: "41 lines" }));
  expect(line().textContent).toContain("✓ 41 lines");
  expect(line().querySelector(".text-allow")?.textContent).toContain("41 lines");
  view.unmount();
  renderTool(tool({ status: "waiting" }));
  expect(line().textContent).toContain("waiting for you");
  expect(line().querySelector(".text-wait")).toBeTruthy();
});

test("a failed line shows the error cut to fit, in deny", () => {
  renderTool(tool({ status: "failed", error: "denied" }));
  expect(line().textContent).toContain("✗ denied");
  expect(line().querySelector(".truncate.text-deny")).toBeTruthy();
});

test("the line opens and closes its tablet by click and by Enter", () => {
  renderTool(tool({ status: "waiting", args: { command: "ls", all: true } }));
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText(/"all": true/)).toBeNull();
  fireEvent.click(line());
  expect(line().getAttribute("aria-expanded")).toBe("true");
  const tablet = document.getElementById(line().getAttribute("aria-controls") ?? "");
  expect(tablet?.textContent).toContain('"all": true');
  expect(tablet?.textContent).not.toContain("output");
  fireEvent.click(line());
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(document.getElementById(tablet?.id ?? "")).toBeNull();
});

test("Enter on the focused line toggles it", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  renderTool(tool());
  line().focus();
  await user.keyboard("{Enter}");
  expect(line().getAttribute("aria-expanded")).toBe("true");
  await user.keyboard(" ");
  expect(line().getAttribute("aria-expanded")).toBe("false");
});

test("running output updates live, says when there is none, and notes cut output", () => {
  const view = renderTool(tool());
  fireEvent.click(line());
  expect(screen.getByText("no output yet")).toBeTruthy();
  view.rerender(<ul><ToolLine tool={tool({ output: "one" })} /></ul>);
  expect(screen.getByText("one")).toBeTruthy();
  expect(screen.queryByText(/Earlier output/)).toBeNull();
  view.rerender(<ul><ToolLine tool={tool({ output: "one\ntwo" })} /></ul>);
  expect(screen.getByText(/one\s+two/)).toBeTruthy();
  view.rerender(<ul><ToolLine tool={tool({ output: "x".repeat(LIVE_OUTPUT_CHARS) })} /></ul>);
  expect(screen.getByText(/Earlier output is not shown/)).toBeTruthy();
});

test("a done tool shows its preview, and the cut and artifact notes", () => {
  renderTool(tool({ status: "done", summary: "ok", preview: "hello", truncated: true, artifactId: "art_1" }));
  fireEvent.click(line());
  expect(screen.getByText("hello")).toBeTruthy();
  expect(screen.getByText("The output was cut.")).toBeTruthy();
  expect(screen.getByText("The whole output is saved as artifact art_1.")).toBeTruthy();
});

test("a failed tool shows the whole error in the tablet", () => {
  const error = `${"boom ".repeat(60)}end`;
  renderTool(tool({ status: "failed", error }));
  fireEvent.click(line());
  const pre = document.querySelector("pre.text-deny");
  expect(pre?.textContent).toBe(error);
});

test("hostile output is text, never an element", () => {
  const evil = "<img src=x onerror=alert(1)>";
  renderTool(tool({ status: "done", summary: "ok", preview: evil }));
  fireEvent.click(line());
  expect(screen.getByText(evil)).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

test("a tool with a diff shows the change first, with the switch", () => {
  renderTool({
    callId: "d",
    name: "edit_file",
    args: { path: "a.ts" },
    status: "waiting",
    diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-one\n+two\n",
  });
  fireEvent.click(screen.getByRole("button", { name: /edit_file/ }));
  expect(screen.getByText("change")).toBeTruthy();
  expect(screen.getByRole("table", { name: "Change to a.ts" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Split" })).toBeTruthy();
  const labels = Array.from(document.querySelectorAll(".tool-tablet section > p, .tool-tablet section > div > p")).map((p) => p.textContent);
  expect(labels.indexOf("change")).toBeLessThan(labels.indexOf("arguments"));
});

test("a finished git_diff shows its preview as a diff", () => {
  renderTool({
    callId: "g",
    name: "git_diff",
    args: {},
    status: "done",
    summary: "1 file",
    preview: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-one\n+two\n",
  });
  fireEvent.click(screen.getByRole("button", { name: /git_diff/ }));
  expect(screen.getByRole("table", { name: "Change to a.ts" })).toBeTruthy();
});

test("a tool without a diff shows no change section", () => {
  renderTool({ callId: "r", name: "read_file", args: {}, status: "done", summary: "1 line", preview: "x" });
  fireEvent.click(screen.getByRole("button", { name: /read_file/ }));
  expect(screen.queryByText("change")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
});

test("an answer after thinking has one line that opens to the thinking text and closes again", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([answer({ text: "391", thinking: "17 times 23 is 391.", thinkingMs: 12_400 })])}
    />,
  );
  const control = screen.getByRole("button", { name: /thought for 12s/ });
  expect(control.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("17 times 23 is 391.")).toBeNull();
  fireEvent.click(control);
  expect(control.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("region", { name: "Thinking" }).textContent).toBe("17 times 23 is 391.");
  fireEvent.click(control);
  expect(screen.queryByText("17 times 23 is 391.")).toBeNull();
  // The line comes before the answer text.
  const line = container.querySelector("[data-thinking]");
  const text = container.querySelector(".prose");
  expect(line && text && line.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a hidden thinking line leaves no control, and showing it brings it back", () => {
  const messages = chat([answer({ text: "391", thinking: "hm", thinkingMs: 12_400 })]);
  const view = render(<TranscriptMessages chat={messages} />);
  act(() => setThinkingMode("hidden"));
  expect(view.container.querySelector("[data-thinking]")).toBeNull();
  expect(screen.getByText("391")).toBeTruthy();
  act(() => setThinkingMode("collapsed"));
  expect(screen.getByRole("button", { name: /thought for 12s/ })).toBeTruthy();
  localStorage.clear();
});

test("a streaming reply says thinking, and an answer without thinking has no line", () => {
  render(<TranscriptMessages chat={chat([answer({ streaming: true, text: "", thinking: "hm" })])} />);
  expect(screen.getByRole("button", { name: /thinking…/ })).toBeTruthy();
});

test("no thinking, no thinking line", () => {
  const { container } = render(<TranscriptMessages chat={chat([answer()])} />);
  expect(container.querySelector("[data-thinking]")).toBeNull();
});

test("the thinking control passes axe closed and open", async () => {
  const { container } = render(
    <TranscriptMessages chat={chat([answer({ text: "391", thinking: "step one\nstep two", thinkingMs: 3000 })])} />,
  );
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /thought for 3s/ }));
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

const fourTools: ToolBlock[] = [
  { callId: "1", name: "web_search", args: {}, status: "done", summary: "5 results" },
  { callId: "2", name: "mcp__github__get_me", args: {}, status: "done", summary: "1 user" },
  { callId: "3", name: "mcp__github__list_prs", args: {}, status: "failed", error: "rate limited" },
  { callId: "4", name: "read_file", args: { path: "a.ts" }, status: "done", summary: "3 lines", preview: "line" },
];
const turn = (tools: ToolBlock[], over: Partial<ChatMessage> = {}) => render(<TranscriptMessages chat={chat([answer({ tools, durationMs: 42_100, ...over })])} />);

// The older tests below read the whole footer, so they start with nothing left out. The newer ones set what they test.
beforeEach(() => {
  footerStore.set({ off: [], leaveOutEmpty: false });
});

afterEach(() => {
  detailStore.set("normal");
  thinkingModeStore.set("collapsed");
  footerStore.set({ off: [], leaveOutEmpty: true });
  localStorage.clear();
});

test("the tools fold into one activity line that is closed, with dots and the summary", () => {
  const { container } = turn(fourTools);
  const line = screen.getByRole("button", { name: "searched the web · 2 github calls, 1 failed · read 1 file" });
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("list", { name: "Tool calls" })).toBeNull();
  expect(Array.from(container.querySelectorAll("[data-mark]")).map((dot) => dot.getAttribute("data-mark"))).toEqual(["allow", "allow", "deny", "allow"]);
  expect(screen.getByText("42.1s · 4 steps")).toBeTruthy();
});

test("a click opens the steps in a list named Tool calls, with MCP names shown as server · tool", () => {
  turn(fourTools);
  fireEvent.click(screen.getByRole("button", { name: /searched the web/ }));
  const list = screen.getByRole("list", { name: "Tool calls" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(4);
  expect(within(list).getByText("github · get_me")).toBeTruthy();
  expect(list.textContent).not.toContain("mcp__");
  fireEvent.click(screen.getByRole("button", { name: /searched the web/ }));
  expect(screen.queryByRole("list", { name: "Tool calls" })).toBeNull();
});

test("the activity line comes after the prose and before the footer", () => {
  turn(fourTools, { text: "The answer" });
  const answerEl = screen.getByText("The answer");
  const line = screen.getByRole("button", { name: /searched the web/ });
  const foot = screen.getByText("42.1s · 4 steps");
  expect(answerEl.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a tool that waits for approval keeps the steps open, and a click does not close them", () => {
  turn([...fourTools, { callId: "5", name: "shell", args: { command: "ls" }, status: "waiting" }]);
  const line = screen.getByRole("button", { name: /ran 1 command/ });
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("list", { name: "Tool calls" })).toBeTruthy();
  fireEvent.click(line);
  expect(screen.getByRole("list", { name: "Tool calls" })).toBeTruthy();
  expect(document.querySelector("[data-mark=wait]")).toBeTruthy();
});

test("a failed tool says so in the summary", () => {
  turn([{ callId: "1", name: "shell", args: {}, status: "done", unsuccessful: true, summary: "exit 1" }]);
  expect(screen.getByRole("button", { name: "ran 1 command, 1 failed" })).toBeTruthy();
});

test("while streaming the line names the running tool", () => {
  turn([...fourTools, { callId: "5", name: "mcp__github__search", args: {}, status: "running" }], { streaming: true });
  expect(screen.getByRole("button", { name: "github · search running…" })).toBeTruthy();
});

test("Verbose opens the steps with every row expanded", () => {
  detailStore.set("verbose");
  turn(fourTools);
  expect(screen.getByRole("list", { name: "Tool calls" })).toBeTruthy();
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(4);
  expect(document.querySelectorAll(".tool-tablet")).toHaveLength(4);
  expect(screen.getAllByText("arguments")).toHaveLength(4);
});

test("Quiet says only the step count, and still opens", () => {
  detailStore.set("quiet");
  const { container } = turn(fourTools);
  const line = screen.getByRole("button", { name: "4 steps" });
  expect(container.querySelectorAll("[data-mark]")).toHaveLength(4);
  fireEvent.click(line);
  expect(screen.getByRole("list", { name: "Tool calls" })).toBeTruthy();
});

test("the turn with its line closed and open passes axe", async () => {
  const { container } = turn(fourTools);
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /searched the web/ }));
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

const asked = (callId: string, name: string, verdict?: NonNullable<ToolBlock["approval"]>["answer"], over: Partial<ToolBlock> = {}): ToolBlock => ({
  callId,
  name,
  args: {},
  status: "done",
  approval: verdict === undefined ? { source: "built-in default", subject: null } : { source: "built-in default", subject: null, answer: verdict },
  ...over,
});

test("a tool that had an approval shows a chip after its row, one for each verdict", () => {
  turn([
    asked("1", "mcp__github__get_me", { decision: "allow_session", rule: null, edited: false }),
    asked("2", "mcp__github__list_prs", { decision: "allow_always", rule: null, edited: false }),
    asked("3", "read_file", { decision: "allow", rule: null, edited: false }),
    asked("4", "write_file", { decision: "allow", rule: null, edited: true }),
    asked("5", "shell", { decision: "deny", rule: null, edited: false }, { status: "failed" }),
    asked("6", "run_shell", undefined, { status: "requested" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: /6 approvals/ }));
  const chips = Array.from(document.querySelectorAll("[data-approval-chip]"));
  expect(chips.map((chip) => chip.textContent)).toEqual([
    "✓github · get_me · this chat",
    "✓github · list_prs · always",
    "✓read_file · once",
    "✓write_file · once · edited",
    "✗shell · denied",
    "–run_shell · not answered",
  ]);
});

test("the transcript draws no approval card, and no chip for the call that waits", () => {
  const waiting = asked("1", "shell", undefined, { status: "waiting" });
  render(<TranscriptMessages chat={{ ...chat([answer({ tools: [waiting] })]), approval: { callId: "1", name: "shell", args: {}, source: "built-in default", diff: null } }} />);
  expect(screen.queryByRole("group", { name: "Approval" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Allow/ })).toBeNull();
  expect(document.querySelector("[data-approval-chip]")).toBeNull();
  expect(document.querySelector("[data-mark=wait]")).toBeTruthy();
});

const PULLING: PullsSnapshot = {
  active: new Map([["ollama/gemma4:e4b", { track: { completed: 12, total: 100, samples: [] }, status: "pulling", progress: null }]]),
  failed: new Map(),
};
const MODEL = { profile: "ollama/gemma4:e4b", provider: "ollama", name: "gemma4:e4b" };

test("a message waits with the download's name and share, and only while it downloads", () => {
  expect(waitingLine(true, MODEL, PULLING)).toBe("waiting for gemma4:e4b · 12%");
  expect(waitingLine(false, MODEL, PULLING)).toBeNull();
  expect(waitingLine(true, { ...MODEL, name: "other:1b" }, PULLING)).toBeNull();
  expect(waitingLine(true, null, PULLING)).toBeNull();
  render(<TranscriptMessages chat={chat([answer()])} waiting="waiting for gemma4:e4b · 12%" />);
  expect(screen.getByRole("status").textContent).toBe("waiting for gemma4:e4b · 12%");
});

test("a reply cut at the length limit says so under the answer", () => {
  render(<TranscriptMessages chat={chat([answer({ text: "Half an ans", cut: true })])} />);
  expect(screen.getByText("The reply stopped at the length limit.")).toBeTruthy();
});

test("a reply that was not cut shows no length note", () => {
  render(<TranscriptMessages chat={chat([answer({ text: "Whole" })])} />);
  expect(screen.queryByText("The reply stopped at the length limit.")).toBeNull();
});

test("the footer adds the model, tier, tokens and cost after the time and steps", () => {
  const call = { model: "qwen3:27b", tier: "local" as const, tokens: 4100, costUsd: 0, done: true };
  render(<TranscriptMessages chat={chat([answer({ durationMs: 3000, call })])} />);
  expect(screen.getByText("3.0s · qwen3:27b · local · 4.1K tok · $0.00")).toBeTruthy();
});

test("a hosted answer shows its model and cost, with no tier word", () => {
  const call = { model: "deepseek-chat", tier: "budget" as const, tokens: 900, costUsd: 0.31, done: true };
  render(<TranscriptMessages chat={chat([answer({ durationMs: 3000, call })])} />);
  expect(screen.getByText("3.0s · deepseek-chat · 900 tok · $0.31")).toBeTruthy();
});

test("an old answer with no cost data shows tokens only", () => {
  const call = { model: null, tier: null, tokens: 900, costUsd: null, done: true };
  render(<TranscriptMessages chat={chat([answer({ durationMs: 3000, call })])} />);
  expect(screen.getByText("3.0s · 900 tok")).toBeTruthy();
});

test("notices draw as one muted line after the step they followed, and Quiet hides a clear only", () => {
  const { rerender } = render(<TranscriptMessages chat={NOTICE_CHAT} detail="normal" />);
  expect(screen.getAllByRole("note").map((n) => n.textContent)).toEqual([
    "⊖golem cleared 12 old tool results · ctx 71% → 38%",
    "⊖golem summarised 9 earlier turns · ctx 84% → 31%",
    "⊖window grew 32K → 64K · reloaded in 8 s",
  ]);
  rerender(<TranscriptMessages chat={NOTICE_CHAT} detail="quiet" />);
  expect(screen.getAllByRole("note").map((n) => n.getAttribute("data-notice"))).toEqual(["summarised", "grew"]);
});


const helperRun = (over: Partial<NonNullable<ToolBlock["child"]>> = {}): NonNullable<ToolBlock["child"]> => ({
  helpers: [],
  model: "qwen3:27b",
  modelCalls: 2,
  toolSteps: [
    { callId: "k1", name: "read_file", args: { path: "src/router.py" }, status: "done", summary: "40 lines" },
    { callId: "k2", name: "grep", args: { pattern: "route" }, status: "done", summary: "3 matches" },
  ],
  tokens: 5000,
  costUsd: 0,
  status: "done",
  answerTokens: 620,
  startedAt: null,
  durationMs: 72_000,
  ...over,
});
const delegateTool = (over: Partial<ToolBlock> = {}): ToolBlock => ({
  callId: "d1",
  name: "delegate",
  args: { brief: "look" },
  status: "done",
  preview: "The router is in src/router.py.",
  child: helperRun(),
  ...over,
});

test("a delegate step is one line about its helper, and opens into the helper's steps and answer", () => {
  render(<ul><ToolLine tool={delegateTool()} /></ul>);
  const head = screen.getByRole("button");
  expect(head.textContent).toContain("explorer · qwen3:27b · read 1 file, 1 search · 1m 12s · returned 620 tokens");
  expect(head.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("read_file")).toBeNull();
  fireEvent.click(head);
  expect(head.getAttribute("aria-expanded")).toBe("true");
  const steps = within(screen.getByRole("list", { name: "Helper steps" }));
  expect(steps.getAllByRole("button").map((button) => button.textContent)).toEqual([
    expect.stringContaining("read_file"),
    expect.stringContaining("grep"),
  ]);
  expect(screen.getByText("The router is in src/router.py.")).toBeTruthy();
  fireEvent.click(head);
  expect(screen.queryByRole("list", { name: "Helper steps" })).toBeNull();
});

test("a running helper says what it is reading", () => {
  const running = delegateTool({
    status: "running",
    preview: undefined,
    child: helperRun({ status: "running", toolSteps: [{ callId: "k", name: "read_file", args: { path: "src/router.py" }, status: "running" }] }),
  });
  render(<ul><ToolLine tool={running} /></ul>);
  expect(screen.getByRole("button").textContent).toContain("explorer · qwen3:27b · reading src/router.py…");
});

test("in Quiet a delegate step is only its line", () => {
  render(<ul><ToolLine tool={delegateTool()} detail="quiet" /></ul>);
  const head = screen.getByRole("button");
  expect((head as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(head);
  expect(screen.queryByRole("list", { name: "Helper steps" })).toBeNull();
  expect(head.textContent).toContain("explorer · qwen3:27b");
});

test("the turn's footer counts the helper's tokens and says how many helpers", () => {
  render(<TranscriptMessages chat={chat([answer({ tools: [delegateTool()], durationMs: 42_100, call: { model: "m", tier: "local", tokens: 100, costUsd: 0, done: true } })])} />);
  const footer = document.body.textContent ?? "";
  expect(footer).toContain("5.1K tok");
  expect(footer).toContain("1 helper");
});

const webTurn = (streaming: boolean) =>
  chat([
    answer({
      id: "w1",
      text: "",
      tools: [
        { callId: "1", name: "web_fetch", args: {}, status: "done", sources: [{ url: "https://arxiv.org/abs/1", title: "Paper", snippet: "s", kind: "read" }] },
      ],
    }),
    answer({ id: "w2", text: "It says so [arXiv](https://arxiv.org/abs/1).", streaming }),
  ]);

test("a finished web turn has chips in the answer and a Sources button", () => {
  const { container } = render(<TranscriptMessages chat={webTurn(false)} />);
  expect(container.querySelectorAll(".src-chip")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /1 source/ })).not.toBeNull();
});

test("a turn still streaming has no Sources button yet", () => {
  render(<TranscriptMessages chat={webTurn(true)} />);
  expect(screen.queryByRole("button", { name: /1 source/ })).toBeNull();
});

test("a turn without a web tool keeps its links plain", () => {
  const { container } = render(<TranscriptMessages chat={chat([answer({ text: "See [docs](https://example.com/docs)." })])} />);
  expect(container.querySelectorAll(".src-chip")).toHaveLength(0);
  expect(container.querySelector("a")?.textContent).toBe("docs");
});

const failedStep: ToolBlock = { callId: "f1", name: "run_shell", args: { command: "date +%A" }, status: "done", summary: "exit 1", unsuccessful: true };
const goodStep: ToolBlock = { callId: "g1", name: "read_file", args: { path: "a.ts" }, status: "done", summary: "3 lines" };

test("a failed step does not open the activity line in Quiet or Normal", () => {
  detailStore.set("quiet");
  const { unmount } = turn([goodStep, failedStep]);
  expect(screen.getByRole("button", { name: "2 steps" }).getAttribute("aria-expanded")).toBe("false");
  unmount();
  detailStore.set("normal");
  turn([goodStep, failedStep]);
  expect(screen.getByRole("button", { name: /1 failed/ }).getAttribute("aria-expanded")).toBe("false");
});

test("Verbose opens the activity line, with a failed step or not", () => {
  detailStore.set("verbose");
  turn([goodStep, failedStep]);
  expect(screen.getByRole("list", { name: "Tool calls" })).toBeTruthy();
});

test("a step waiting for approval opens the activity line in Quiet", () => {
  detailStore.set("quiet");
  turn([goodStep, { callId: "w1", name: "run_shell", args: { command: "ls" }, status: "waiting" }]);
  expect(screen.getByRole("button", { name: "2 steps" }).getAttribute("aria-expanded")).toBe("true");
});

test("Thinking Open shows the text under the line without a click, and a click folds it", () => {
  thinkingModeStore.set("open");
  render(<TranscriptMessages chat={chat([answer({ text: "391", thinking: "17 times 23 is 391.", thinkingMs: 3000 })])} />);
  const control = screen.getByRole("button", { name: /thought for 3s/ });
  expect(control.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("region", { name: "Thinking" }).textContent).toBe("17 times 23 is 391.");
  fireEvent.click(control);
  expect(screen.queryByRole("region", { name: "Thinking" })).toBeNull();
});

test("a stored thinking choice of shown reads as Collapsed", () => {
  localStorage.setItem("golem.thinking", "shown");
  expect(readThinkingMode()).toBe("collapsed");
});

test("a part turned off is gone from the footer", () => {
  footerStore.set({ off: ["steps", "model"], leaveOutEmpty: true });
  turn([goodStep], { call: { model: "qwen3:27b", tier: "local", tokens: 4100, costUsd: 0, done: true } });
  expect(screen.getByText("42.1s · local · 4.1K tok")).toBeTruthy();
});

test("Leave out what says nothing drops $0.00 on a local turn, and showing everything brings it back", () => {
  const call = { model: "qwen3:27b", tier: "local" as const, tokens: 4100, costUsd: 0, done: true };
  footerStore.set({ off: [], leaveOutEmpty: true });
  const { unmount } = turn([goodStep], { call });
  expect(screen.queryByText(/\$0\.00/)).toBeNull();
  unmount();
  footerStore.set({ off: [], leaveOutEmpty: false });
  turn([goodStep], { call });
  expect(screen.getByText(/\$0\.00/)).toBeTruthy();
});

test("only the newest turn's golem shows a live state; older ones rest", () => {
  const { container } = render(
    <TranscriptMessages
      chat={chat([
        answer({ id: "old", text: "", tools: [{ callId: "1", name: "run", args: {}, status: "waiting" }] }),
        { id: "u", role: "user", text: "next", streaming: false },
        answer({ id: "new", text: "Working", streaming: true }),
      ])}
    />,
  );
  const states = [...container.querySelectorAll("svg[data-state]")].map((svg) => svg.getAttribute("data-state"));
  expect(states).toEqual(["idle", "thinking"]);
});
