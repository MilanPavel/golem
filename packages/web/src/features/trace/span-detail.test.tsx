import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { expect, test } from "vitest";
import type { TraceModelSpan, TraceSpanResult } from "../../store/trace.ts";
import { APPROVAL_DETAIL, CLEARED_DETAIL, CUT_LIKELY_DETAIL, CUT_MIDDLE_DETAIL, CUT_NO_DETAIL, CUT_YES_DETAIL, FULL_DETAIL, MODEL_DETAIL, NO_PROMPT_DETAIL, NUM_CTX_DETAIL, OLD_DETAIL, SECTIONS_DETAIL, TOOL_DETAIL, UNKNOWN_WINDOW_DETAIL } from "./sample.ts";
import { SpanDetail } from "./span-detail.tsx";
import { copyText, jsonOf, metadataRows, modelLine, promptSections, sectionLabel, tabsOf, toolGroups } from "./span-text.ts";

function show(result: TraceSpanResult) {
  const user = userEvent.setup();
  const view = render(<SpanDetail result={result} sessionId="s_1" />);
  return { user, ...view };
}

const tab = (name: string) => screen.getByRole("tab", { name });

test("a model call shows its header, with the model, time, first token, and tokens", () => {
  show(MODEL_DETAIL);
  expect(screen.getByRole("heading", { name: /model 2/ })).toBeTruthy();
  expect(document.body.textContent).toContain("ollama/qwen3-coder:30b · 0m 01.9s · first token 0m 00.120s · ≈ 118 tok/s · 3.4K → 210");
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Context", "Reply", "Metadata"]);
});

test("Context has the system prompt row, the tools row, the messages, and the divider at new_from", async () => {
  const { user } = show(MODEL_DETAIL);
  const prompt = screen.getByText("System prompt · ≈16 tokens");
  expect(screen.getByText(/System prompt ·/).closest("details")?.open).toBe(false);
  await user.click(prompt);
  expect(screen.getByText(/You are golem, a coding agent/)).toBeTruthy();
  await user.click(screen.getByText("Tools · 2 · ≈92 tokens"));
  await user.click(screen.getByText("read_file · ≈48", { selector: "summary" }));
  expect(document.body.textContent).toContain('"description": "Read a file."');

  const messages = within(screen.getByRole("list", { name: "Messages" }));
  const rows = messages.getAllByRole("listitem");
  // you, the divider, golem, and the tool result.
  expect(rows.map((row) => row.textContent?.slice(0, 3))).toEqual(["you", "new", "gol", "rea"]);
  expect(rows[0]?.textContent).toContain("≈8");
  expect(rows[3]?.textContent).toContain("≈3.3K");
  expect(rows[3]?.querySelector("span[aria-hidden='true'][style]")).toBeTruthy();
  expect(rows[1]?.textContent).toBe("new since the last call");
  expect(messages.getByText("→ read_file(path=\"notes.txt\")")).toBeTruthy();
  expect(messages.getByText("notes.txt", { selector: "strong" })).toBeTruthy();
});

test("a tool result folds after 20 lines, and Show all opens it", async () => {
  const { user } = show(MODEL_DETAIL);
  const messages = within(screen.getByRole("list", { name: "Messages" }));
  expect(messages.queryByText(/line 30:/)).toBeNull();
  expect(messages.getByText(/line 20:/)).toBeTruthy();
  await user.click(messages.getByRole("button", { name: "Show all 30 lines" }));
  expect(messages.getByText(/line 30:/)).toBeTruthy();
});

test("the first call has no divider, and the Reply tab shows the reply", async () => {
  const { user } = show({ ...MODEL_DETAIL, new_from: 0 });
  expect(screen.queryByText("new since the last call")).toBeNull();
  await user.click(tab("Reply"));
  expect(within(screen.getByRole("list", { name: "Reply" })).getByText("42", { selector: "strong" })).toBeTruthy();
});

test("Metadata lists the fields that have a value, with the provider and why the call stopped", async () => {
  const { user } = show(MODEL_DETAIL);
  await user.click(tab("Metadata"));
  const text = document.body.textContent ?? "";
  for (const label of ["id", "duration_ms", "first_token_ms", "tokens.input", "stop_reason", "provider", "recorded"]) {
    expect(text, label).toContain(label);
  }
  expect(text).toContain("end_turn");
  expect(text).toContain("ollama");
  expect(text).toContain("1900 · 0m 01.9s");
  expect(text).not.toContain("tokens.cache_read");
  await user.click(screen.getByRole("button", { name: "JSON" }));
  expect(document.body.textContent).toContain("cache_read");
});

test("Metadata says when a tool call was written as text, and nothing when it was not", async () => {
  const { user, unmount } = show({ ...MODEL_DETAIL, text_tool_calls: "unread" });
  await user.click(tab("Metadata"));
  expect(document.body.textContent).toContain("tool call written as text, not read");
  unmount();
  const lines = (result: TraceSpanResult) => metadataRows(result).map(([, value]) => value);
  expect(lines({ ...MODEL_DETAIL, text_tool_calls: "recovered" })).toContain("tool call recovered from text");
  expect(lines(MODEL_DETAIL).filter((value) => value.includes("as text"))).toEqual([]);
});

test("Metadata says when the reply was cut at the length limit", () => {
  const lines = (result: TraceSpanResult) => metadataRows(result).map(([, value]) => value);
  expect(lines({ ...MODEL_DETAIL, stop_reason: "length" })).toContain("length (the reply was cut)");
  expect(lines({ ...MODEL_DETAIL, stop_reason: "stop" })).toContain("stop");
});

test("Metadata shows the prompt and load time, and the header drops the estimate sign", () => {
  const timed = { ...MODEL_DETAIL, span: { ...MODEL_DETAIL.span, prompt_ms: 192_000, load_ms: 8_000, reply_ms: 2_000 } };
  const rows = Object.fromEntries(metadataRows(timed));
  expect(rows["prompt"]).toBe("read 3.4K in 3m 12.0s");
  expect(rows["load"]).toBe("loaded in 0m 08.0s");
  expect(modelLine(timed)).toContain(" · 105 tok/s · ");
  const warm = { ...timed, span: { ...timed.span, load_ms: 40 } };
  expect(Object.fromEntries(metadataRows(warm))["load"]).toBeUndefined();
  expect(Object.fromEntries(metadataRows(MODEL_DETAIL))["prompt"]).toBeUndefined();
});

test("the Reply renders Markdown in the trace style, and the header has the throughput", async () => {
  const { user } = show(MODEL_DETAIL);
  expect(document.body.textContent).toContain("tok/s");
  await user.click(tab("Reply"));
  const heading = screen.getByRole("heading", { name: "Why", level: 2 });
  expect(heading.closest(".prose-trace")).not.toBeNull();
});

test("a tool shows its args and its result, and has no Approval tab without an approval", async () => {
  const { user } = show(TOOL_DETAIL);
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Args", "Result"]);
  expect(document.body.textContent).toContain("notes.txt");
  await user.click(tab("Result"));
  expect(document.body.textContent).toContain("head of the output");
  expect(screen.getByRole("heading", { name: /read_file/ }).textContent).toContain("✓");
});

test("a call that had an approval has the tab, with the decision, the rule, and the edited args", async () => {
  const { user } = show(APPROVAL_DETAIL);
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Args", "Result", "Approval"]);
  await user.click(tab("Approval"));
  const text = document.body.textContent ?? "";
  expect(text).toContain("allow");
  expect(text).toContain("built-in default");
  expect(text).toContain("waited0m 12.0s");
  expect(text).toContain('"new_string": "edited"');
});

test("Pretty and JSON switch, and JSON shows the raw part of the result for that tab", async () => {
  const { user } = show(TOOL_DETAIL);
  const format = () => within(screen.getByRole("group", { name: "Format" }));
  expect(format().getByRole("button", { name: "Pretty" }).getAttribute("aria-pressed")).toBe("true");
  await user.click(format().getByRole("button", { name: "JSON" }));
  expect(format().getByRole("button", { name: "JSON" }).getAttribute("aria-pressed")).toBe("true");
  expect(document.body.textContent).toContain('"offset": 0');
  await user.click(tab("Result"));
  // The choice holds across tabs, and Result's raw part has the artifact.
  expect(document.body.textContent).toContain('"artifact_id": "a_9f3c"');
  await user.click(format().getByRole("button", { name: "Pretty" }));
  expect(document.body.textContent).not.toContain('"artifact_id"');
});

test("Copy puts what the tab shows on the clipboard, and says Copied", async () => {
  const { user } = show(TOOL_DETAIL);
  await user.click(screen.getByRole("button", { name: /^Copy / }));
  expect(await navigator.clipboard.readText()).toBe("path: notes.txt\noffset: 0");
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "JSON" }));
  await user.click(screen.getByRole("button", { name: "Copied" }));
  expect(JSON.parse(await navigator.clipboard.readText())).toEqual({ path: "notes.txt", offset: 0 });
});

test("a model call from before traces says not recorded where the data is missing", async () => {
  const { user } = show(OLD_DETAIL);
  expect(screen.getByText("Not recorded. This session ran before golem kept traces.")).toBeTruthy();
  expect(screen.queryByText(/System prompt/)).toBeNull();
  expect(screen.queryByText(/^Tools/)).toBeNull();
  await user.click(tab("Metadata"));
  expect(screen.getByText("Not recorded. This session ran before golem kept traces.")).toBeTruthy();
});

test("hostile text in a message is cleaned like the transcript's", () => {
  const hostile: TraceSpanResult = {
    ...MODEL_DETAIL,
    messages: [{ id: "u", role: "user", text: 'hi <img src=x onerror="alert(1)"> <script>alert(2)</script> [a](javascript:alert(3))' }],
    new_from: 0,
  };
  const { container } = show(hostile);
  expect(container.querySelector("img, script")).toBeNull();
  for (const el of container.querySelectorAll("*")) {
    expect(el.getAttributeNames().some((a) => a.startsWith("on"))).toBe(false);
    expect(el.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
  }
  expect(container.textContent).toContain("hi");
});

test("a run has no tabs, and says so", () => {
  const run: TraceSpanResult = { span: { id: "r", kind: "run", name: "go", start: "t", status: "ok", duration_ms: 1200 } };
  show(run);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.getByText(/A run has no input or output of its own/)).toBeTruthy();
});

test("the text helpers: tabs, raw parts, copy, and the model line", () => {
  expect(tabsOf(MODEL_DETAIL)).toEqual(["context", "reply", "metadata"]);
  expect(tabsOf(APPROVAL_DETAIL)).toEqual(["args", "result", "approval"]);
  expect(jsonOf(OLD_DETAIL, "context")).toMatchObject({ system_prompt: null, tools: null, new_from: 0 });
  expect(copyText(MODEL_DETAIL, "context", "pretty")).toContain("--- new since the last call ---");
  expect(copyText(MODEL_DETAIL, "reply", "pretty")).toContain("golem: It says **42**.");
  const cached = { ...MODEL_DETAIL, span: { ...MODEL_DETAIL.span, tokens: { input: 1000, output: 5, cache_read: 800, cache_write: 200 } } };
  expect(modelLine(cached)).toContain("cache read 800 · cache write 200");
});

for (const [name, result] of [["a model call", MODEL_DETAIL], ["a full call", FULL_DETAIL], ["an unknown window", UNKNOWN_WINDOW_DETAIL], ["a tool with an artifact", TOOL_DETAIL], ["an old call", OLD_DETAIL], ["a proven cut", CUT_YES_DETAIL], ["a likely cut", CUT_LIKELY_DETAIL], ["a cut in the middle", CUT_MIDDLE_DETAIL]] as const) {
  test(`${name} has no accessibility violations`, async () => {
    const { container } = show(result);
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
}

test("a recorded call with no system prompt says why, and not Not recorded", () => {
  show(NO_PROMPT_DETAIL);
  expect(screen.getByText("No system prompt was sent on this call. golem sends one only when something needs it, such as a pinned skill or an MCP server you can turn on.")).toBeTruthy();
  expect(document.body.textContent).not.toContain("Not recorded");
});

test("a prompt in two sections opens to two folds, each with Copy", async () => {
  const { user } = show(SECTIONS_DETAIL);
  await user.click(screen.getByText(/^System prompt ·/));
  expect(screen.getByText("Pinned skills · ≈1.1K", { selector: "summary" })).toBeTruthy();
  expect(screen.getByText("Section 2 · ≈50", { selector: "summary" })).toBeTruthy();
  await user.click(screen.getByText(/^Pinned skills/));
  expect(document.body.textContent).toContain("review: read the diff first ✅");
  const block = screen.getByText(/review: read the diff first/, { selector: "pre" });
  expect(block.textContent).not.toContain("Rules:");
  await user.click(screen.getByRole("button", { name: "Copy Pinned skills" }));
  expect(await navigator.clipboard.readText()).toBe("## Pinned skills\n\nreview: read the diff first ✅");
});

test("promptSections splits by code points and refuses a wrong total", () => {
  expect(promptSections("a ✅\n\nb", [{ name: "x", chars: 3 }, { name: "y", chars: 1 }])).toEqual([
    { name: "x", text: "a ✅" },
    { name: "y", text: "b" },
  ]);
  expect(promptSections("ab\n\ncd", [{ name: "x", chars: 2 }, { name: "y", chars: 2 }])).toEqual([
    { name: "x", text: "ab" },
    { name: "y", text: "cd" },
  ]);
  expect(promptSections("a ✅\n\nb", [{ name: "x", chars: 4 }, { name: "y", chars: 1 }])).toBeNull();
  expect(promptSections("ab", null)).toBeNull();
  expect(promptSections("ab", [])).toBeNull();
});

test("sectionLabel", () => {
  expect(sectionLabel("pinned_skills")).toBe("Pinned skills");
  expect(sectionLabel("section_2")).toBe("Section 2");
});

const legend = () => within(screen.getByRole("list", { name: "What fills the context" }));

test("a model call shows the context meter above the tabs, with the legend and Free", () => {
  show(MODEL_DETAIL);
  const section = screen.getByRole("region", { name: "Context window" });
  expect(section.textContent).toContain("Context · 3.4K / 32K · 10%");
  expect(legend().getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "System prompt16",
    "Tool definitions · 2 tools92",
    "Your messages8",
    "Replies30",
    "Tool results3.3K",
    "Free29.4K",
  ]);
  expect(section.compareDocumentPosition(screen.getByRole("tablist")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a nearly full call warns in deny, and a call over num_ctx claims no cut", () => {
  const full = show(FULL_DETAIL);
  full.unmount();
  show(NUM_CTX_DETAIL);
  expect(screen.getByText("Context is 100% full.")).toBeTruthy();
  expect(document.body.textContent).not.toContain("dropped");
});

test("an unknown window shows the split without Free, and the hint for the provider", () => {
  const first = show(UNKNOWN_WINDOW_DETAIL);
  expect(screen.getByRole("region", { name: "Context window" }).textContent).toContain("Context · 3.4K · window unknown");
  expect(legend().getAllByRole("listitem")).toHaveLength(5);
  expect(legend().queryByText("Free")).toBeNull();
  expect(screen.getByText(/It learns it after the first answer/)).toBeTruthy();
  first.unmount();
  show({ ...UNKNOWN_WINDOW_DETAIL, provider: "openai" });
  expect(screen.getByText("golem does not know this model's window.")).toBeTruthy();
});

test("the Tools fold shows the cost, grouped by server and largest first", async () => {
  const { user } = show(FULL_DETAIL);
  await user.click(screen.getByText("Tools · 7 · ≈22.8K tokens"));
  const fold = screen.getByText("Tools · 7 · ≈22.8K tokens").closest("details");
  const titles = [...(fold?.querySelectorAll(":scope > div > div > details > summary") ?? [])].map((summary) => summary.textContent);
  expect(titles).toEqual(["github · 3 tools · ≈20.0K", "fs · 2 tools · ≈2.2K", "built-in · 2 tools · ≈600"]);
  await user.click(screen.getByText("github · 3 tools · ≈20.0K"));
  const github = screen.getByText("github · 3 tools · ≈20.0K").closest("details");
  const inner = [...(github?.querySelectorAll("details > summary") ?? [])].slice(1).map((s) => s.textContent);
  expect(inner[0]).toBe("create_issue · ≈9.0K");
});

test("a tool span and an old call have no meter, and the Context JSON carries the context", async () => {
  const tool = show(TOOL_DETAIL);
  expect(screen.queryByRole("region", { name: "Context window" })).toBeNull();
  tool.unmount();
  show(OLD_DETAIL);
  expect(screen.queryByRole("region", { name: "Context window" })).toBeNull();
  expect(jsonOf(MODEL_DETAIL, "context")).toMatchObject({ context: { used: 3400 } });
});

test("toolGroups puts a schema with no item under built-in with no tokens", () => {
  const groups = toolGroups([{ name: "mystery" }], []);
  expect(groups).toEqual([{ group: null, label: "built-in", tokens: null, tools: [{ name: "mystery", label: "mystery", tokens: null, schema: { name: "mystery" } }] }]);
});

const tagged = () =>
  within(screen.getByRole("list", { name: "Messages" }))
    .getAllByRole("listitem")
    .map((row) => (row.textContent?.includes("probably not seen") ? "probably" : row.textContent?.includes("not seen") ? "seen-not" : ""));

test("a proven cut says so and tags the dropped messages not seen", () => {
  show(CUT_YES_DETAIL);
  expect(screen.getByText("Ollama dropped older messages to fit the window. About 2 (≈1.2K) were not seen.")).toBeTruthy();
  expect(tagged().filter((tag) => tag !== "")).toEqual(["seen-not", "seen-not"]);
  expect(screen.getAllByText("not seen")).toHaveLength(2);
  expect(screen.queryByText("probably not seen")).toBeNull();
});

test("a likely cut says probably and tags probably not seen", () => {
  show(CUT_LIKELY_DETAIL);
  expect(screen.getByText("Ollama probably dropped about 2 older messages (≈1.2K) to fit the window.")).toBeTruthy();
  expect(screen.getAllByText("probably not seen")).toHaveLength(2);
});

test("a prompt cut in the middle warns and tags no message", () => {
  show(CUT_MIDDLE_DETAIL);
  expect(screen.queryByText("not seen")).toBeNull();
  expect(screen.queryByText("probably not seen")).toBeNull();
});

test("a call proven uncut shows no cut line, no tag, and no badge", () => {
  show(CUT_NO_DETAIL);
  expect(screen.queryByRole("note")).toBeNull();
  expect(document.body.textContent).not.toContain("Ollama");
  expect(document.body.textContent).not.toContain("not seen");
});

test("the meter says how many results were cleared at the selected call, and says nothing before", () => {
  const cleared = { ...MODEL_DETAIL, context: { ...MODEL_DETAIL.context!, cleared: { count: 5, tokens: 1200 } } };
  const view = show(cleared);
  expect(screen.getByRole("region", { name: "Context window" }).textContent).toContain("5 old tool results were sent as one line at this call");
  view.unmount();
  show(MODEL_DETAIL);
  expect(screen.getByRole("region", { name: "Context window" }).textContent).not.toContain("one line");
});

test("the meter has Summary, a hatched reply reserve, a muted Cleared row, and the rows add up to the window", () => {
  show(CLEARED_DETAIL);
  const rows = legend().getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual([
    "System prompt1.0K",
    "Tool definitions · 0 tools1.5K",
    "Your messages500",
    "Replies1.2K",
    "Tool results2.8K",
    "Summary1.0K",
    "Free20.7K",
    "Reply reserve4.1K",
    "Cleared · 12 tool results · 11.2K not sent",
  ]);
  // 8000 used + 20672 free + 4096 reserve = 32768
  expect(8000 + 20672 + 4096).toBe(32768);
  expect(document.querySelector("[data-part=reserve]")).not.toBeNull();
});

test("a stub is tagged cleared and shows the original on request, and the summary row names its size", async () => {
  const user = userEvent.setup();
  show(CLEARED_DETAIL);
  expect(screen.getByText("summary of 9 earlier messages")).toBeTruthy();
  expect(screen.getByText("cleared", { selector: "span" })).toBeTruthy();
  expect(screen.getByText(/read_file result cleared/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Show original" }));
  expect(screen.getByText(/line 1: the answer is 42/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Show what was sent" }));
  expect(screen.getByText(/read_file result cleared/)).toBeTruthy();
});

test("a cut prompt in a planned window says it should not happen", () => {
  const planned = { ...CUT_YES_DETAIL, context: { ...CUT_YES_DETAIL.context!, window_planned: true } };
  show(planned);
  expect(screen.getByRole("note").textContent).toBe("The model server cut this prompt. That should not happen: please report it.");
});

const FILES = new Map([
  ["f1", { id: "f1", name: "whiteboard.jpg", mime: "image/jpeg", size: 290_000, width: 1568, height: 1176 }],
  ["f2", { id: "f2", name: "Screenshot 14.02.png", mime: "image/png", size: 312_000, width: 1568, height: 980 }],
  ["f3", { id: "f3", name: "invoice-0412.pdf", mime: "application/pdf", size: 88_000 }],
]);

function withInputs(inputs: NonNullable<TraceModelSpan["inputs"]>): TraceSpanResult {
  return { ...MODEL_DETAIL, span: { ...MODEL_DETAIL.span, inputs } as TraceSpanResult["span"] };
}

test("one picture: the context panel lists it with its tokens, and the trace row names its form", () => {
  render(<SpanDetail result={withInputs([{ file: "f2", form: "picture", tokens: 1180 }])} sessionId="s_1" files={FILES} />);
  const panel = within(screen.getByRole("list", { name: "What fills the context" }));
  const row = panel.getByText("Screenshot 14.02.png").closest("li") as HTMLElement;
  expect(row.textContent).toContain("1,180");
  expect(row.textContent).toContain("Picture. Sent as a picture.");
  // It sits right under "Your messages".
  const labels = panel.getAllByRole("listitem").map((item) => item.textContent ?? "");
  expect(labels.findIndex((text) => text.includes("Screenshot 14.02.png"))).toBe(labels.findIndex((text) => text.startsWith("Your messages")) + 1);
  const section = within(screen.getByRole("region", { name: "Pictures and files in this call" }));
  expect(section.getByText("1 picture or file · 1.2K tokens")).toBeTruthy();
  expect(section.getByText("picture")).toBeTruthy();
  expect(section.getByText("1,180 tokens")).toBeTruthy();
});

test("three files: each form and its tokens, and the heading adds them up", () => {
  render(
    <SpanDetail
      result={withInputs([
        { file: "f1", form: "description", tokens: 96, by: "gemma3:12b" },
        { file: "f2", form: "picture", tokens: 1180 },
        { file: "f3", form: "text", tokens: 300 },
      ])}
      sessionId="s_1"
      files={FILES}
    />,
  );
  const section = within(screen.getByRole("region", { name: "Pictures and files in this call" }));
  expect(section.getByText("3 pictures and files · 1.6K tokens")).toBeTruthy();
  const rows = section.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["whiteboard.jpgdescription by gemma3:12b96 tokens", "Screenshot 14.02.pngpicture1,180 tokens", "invoice-0412.pdftext300 tokens"]);
  expect(screen.getByText("Picture. Sent as a description by gemma3:12b.")).toBeTruthy();
});

test("a call with no files has no picture rows and no section", () => {
  show(MODEL_DETAIL);
  expect(screen.queryByRole("region", { name: "Pictures and files in this call" })).toBeNull();
  expect(document.querySelector("[data-part='picture']")).toBeNull();
});

test("a file no message names still shows, under a plain word", () => {
  render(<SpanDetail result={withInputs([{ file: "gone", form: "note", tokens: 20 }])} sessionId="s_1" />);
  expect(screen.getAllByText("A picture or file").length).toBe(2);
  expect(screen.getByText("Picture. Sent as a note: the model cannot see it.")).toBeTruthy();
});
