import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { sendKeyStore } from "../chat/chat-choices.ts";
import { codeBlocks, codeFromClipboard, findCodeBlocks } from "./code-blocks.ts";
import { MessageBox } from "./message-box.tsx";
import { SessionDock } from "./session-dock.tsx";
import { Text } from "@codemirror/state";

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  fake.setState({ status: "connected" });
  const tree = (id: string) => (
    <PageProvider page={page}>
      <SessionDock sessionId={id} />
    </PageProvider>
  );
  const view = render(tree("a"));
  return { fake, view, tree, user: userEvent.setup() };
}

const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const lines = () => [...document.querySelectorAll(".cm-codeblock")];
const classes = (el: Element) => el.className;

type Clip = Record<string, string>;
const clipboard = (clip: Clip) => ({ files: [], getData: (type: string) => clip[type] ?? "" });
const paste = (clip: Clip) => fireEvent.paste(box(), { clipboardData: clipboard(clip) });

const CODE = "def f():\n    return 1";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  sendKeyStore.set("enter");
});

test("three backticks and Enter start a block with its closing fence and the caret inside", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("```ts{Enter}");
  expect(box().value).toBe("```ts\n\n```");
  expect(box().selectionStart).toBe(6);
  expect(fake.raw.sendMessage).not.toHaveBeenCalled();
  await user.keyboard("let a = 1");
  expect(box().value).toBe("```ts\nlet a = 1\n```");
});

test("a space and a language before Enter also start a block, and so do tildes", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("``` py{Enter}x");
  expect(box().value).toBe("``` py\nx\n```");
  box().value = "";
  await user.keyboard("~~~{Enter}y");
  expect(box().value).toBe("~~~\ny\n~~~");
});

test("Enter inside a block adds a line, keeps the indent, and does not send", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("```py{Enter}if x:{Enter}  y");
  await user.keyboard("{Enter}");
  expect(box().value).toBe("```py\nif x:\n  y\n  \n```");
  expect(fake.raw.sendMessage).not.toHaveBeenCalled();
});

test("outside a block Enter still sends, and a lone fence in text does not stop it", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("a ``` b{Enter}");
  await wait();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "a ``` b");
});

test("Enter on the empty last line leaves the block, and sending gives the markdown", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}a{Enter}{Enter}");
  expect(box().value).toBe("```\na\n```\n");
  expect(box().selectionStart).toBe(10);
  await user.keyboard("after");
  expect(box().value).toBe("```\na\n```\nafter");
  await user.keyboard("{Enter}");
  await wait();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "```\na\n```\nafter");
});

test("Enter on the only empty line of a block adds a line instead of leaving", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}{Enter}");
  expect(box().value).toBe("```\n\n\n```");
});

test("ArrowDown on the last code line leaves the block, and adds a line at the end of the text", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}a{ArrowDown}");
  expect(box().value).toBe("```\na\n```\n");
  expect(box().selectionStart).toBe(10);
});

test("ArrowDown leaves a block that has text after it, to the line after", async () => {
  const { user } = setup();
  await user.click(box());
  box().value = "```\na\n```\nafter";
  box().setSelectionRange(5, 5);
  await user.keyboard("{ArrowDown}");
  expect(box().value).toBe("```\na\n```\nafter");
  expect(box().selectionStart).toBe(10);
});

test("Backspace at the start of an empty block removes the block", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("hi{Shift>}{Enter}{/Shift}```{Enter}");
  expect(box().value).toBe("hi\n```\n\n```");
  await user.keyboard("{Backspace}");
  expect(box().value).toBe("hi");
  expect(box().selectionStart).toBe(2);
});

test("Backspace removes a block that starts the text", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}{Backspace}");
  expect(box().value).toBe("");
});

test("Backspace in a block with code is a plain Backspace", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}ab{Backspace}");
  expect(box().value).toBe("```\na\n```");
});

test("⌘↵ still sends from inside a block", async () => {
  const { fake, user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}a{Meta>}{Enter}{/Meta}");
  await wait();
  expect(fake.raw.sendMessage).toHaveBeenCalledWith("a", "```\na\n```");
});

test("a block draws as a block while the caret is outside, and shows its fences while it is inside", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("before{Shift>}{Enter}{/Shift}```py{Enter}x = 1");
  // The caret is in the block: fences shown.
  expect(lines().map(classes).filter((c) => c.includes("cm-codeblock-folded"))).toHaveLength(0);
  expect(lines()).toHaveLength(3);
  box().setSelectionRange(0, 0);
  await wait();
  const folded = lines().map(classes);
  expect(folded).toHaveLength(3);
  expect(folded[0]).toContain("cm-codeblock-first");
  expect(folded[0]).toContain("cm-codeblock-folded");
  expect(folded[1]).toContain("cm-codeblock-code");
  expect(folded[2]).toContain("cm-codeblock-last");
  expect(document.querySelector(".cm-codeblock-label")?.textContent).toBe("py");
  // The text is still the plain markdown.
  expect(box().value).toBe("before\n```py\nx = 1\n```");
});

test("a draft with a block comes back as a block", async () => {
  const { user, view, tree } = setup();
  await user.click(box());
  await user.keyboard("```py{Enter}x = 1");
  box().setSelectionRange(0, 0);
  view.rerender(tree("b"));
  expect(lines()).toHaveLength(0);
  view.rerender(tree("a"));
  expect(box().value).toBe("```py\nx = 1\n```");
  expect(lines()).toHaveLength(3);
});

test("a message box given text with blocks draws them, and fences unclosed stay plain", () => {
  const { rerender } = render(
    <MessageBox value={"a\n```js\nx\n```\nb\n~~~\ny\n~~~"} onChange={() => undefined} label="Message" extensions={[codeBlocks()]} />,
  );
  expect(lines()).toHaveLength(6);
  rerender(<MessageBox value={"```js\nx"} onChange={() => undefined} label="Message" extensions={[codeBlocks()]} />);
  expect(lines()).toHaveLength(0);
});

test("pasting from VS Code makes a block with the language", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("see");
  paste({ "text/plain": CODE, "vscode-editor-data": JSON.stringify({ mode: "python", version: 1 }) });
  expect(box().value).toBe(`see\n\`\`\`python\n${CODE}\n\`\`\`\n`);
  expect(box().selectionStart).toBe(box().value.length);
  expect(document.querySelector(".cm-codeblock-label")?.textContent).toBe("python");
});

test("pasting from VS Code in plain text mode makes a block without a language, and a longer fence when needed", async () => {
  setup();
  paste({ "text/plain": "```\nx\n```", "vscode-editor-data": JSON.stringify({ mode: "plaintext" }) });
  expect(box().value).toBe("````\n```\nx\n```\n````\n");
});

test("pasting a block between two lines of text keeps the text around it on its own lines", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("ab");
  box().setSelectionRange(1, 1);
  paste({ "text/plain": "x\ny", "vscode-editor-data": JSON.stringify({ mode: "shellscript" }) });
  expect(box().value).toBe("a\n```bash\nx\ny\n```\nb");
});

test("pasting from JetBrains-style HTML makes a block, a web page with prose does not", async () => {
  setup();
  paste({ "text/plain": "a\nb", "text/html": '<html><body><pre style="font-family:\'JetBrains Mono\'">a\nb</pre></body></html>' });
  expect(box().value).toBe("```\na\nb\n```\n");
});

test("ordinary text, short or long, pastes as text", async () => {
  const { user } = setup();
  await user.click(box());
  paste({ "text/plain": "just words" });
  paste({ "text/plain": "two\nlines" });
  paste({ "text/plain": "x\ny", "text/html": "<p>x</p><p>y</p>" });
  expect(box().value).toBe("just wordstwo\nlinesx\ny");
  expect(lines()).toHaveLength(0);
});

test("a paste from an editor inside a block is plain text", async () => {
  const { user } = setup();
  await user.click(box());
  await user.keyboard("```{Enter}");
  await user.paste("pp");
  expect(box().value).toBe("```\npp\n```");
  paste({ "text/plain": "a\nb", "vscode-editor-data": JSON.stringify({ mode: "python" }) });
  expect(box().value.startsWith("```\npp")).toBe(true);
  expect(box().value).not.toContain("python");
});

test("findCodeBlocks follows the rules of the sent message", () => {
  const doc = Text.of("x\n```py\ncode\n```\ny\n```\nopen".split("\n"));
  expect(findCodeBlocks(doc)).toEqual([{ from: 2, to: 16, language: "py", firstLine: 2, lastLine: 4 }]);
  expect(findCodeBlocks(Text.of("`a`".split("\n")))).toEqual([]);
  expect(findCodeBlocks(Text.of(["~~~", "x", "~~~"]))).toHaveLength(1);
});

test("codeFromClipboard asks for clear signs of code", () => {
  const data = (clip: Clip) => ({ getData: (type: string) => clip[type] ?? "" });
  expect(codeFromClipboard(data({ "text/plain": "a\nb", "vscode-editor-data": '{"mode":"typescript"}' }))).toEqual({ code: "a\nb", language: "typescript" });
  expect(codeFromClipboard(data({ "text/plain": "word", "vscode-editor-data": '{"mode":"typescript"}' }))).toBeNull();
  expect(codeFromClipboard(data({ "text/plain": "a\nb", "vscode-editor-data": "not json" }))).toBeNull();
  expect(codeFromClipboard(data({ "text/plain": "a\nb", "text/html": '<pre class="language-rust">a\nb</pre>' }))).toEqual({ code: "a\nb", language: "rust" });
  expect(codeFromClipboard(data({ "text/plain": "a\nb", "text/html": "<div>a</div><div>b</div>" }))).toBeNull();
  expect(codeFromClipboard(data({ "text/plain": "a\nb", "text/html": "<pre>a</pre><p>more</p>" }))).toBeNull();
  expect(codeFromClipboard(data({ "text/plain": "a\nb\n" }))).toBeNull();
});

test("a block with a known language gets its colours once the text settles", async () => {
  render(<MessageBox value={"```py\ndef f(): return 1\n```\nx"} onChange={() => undefined} label="Message" extensions={[codeBlocks()]} />);
  expect(document.querySelectorAll(".cm-line span[style]")).toHaveLength(0);
  await waitFor(() => expect(document.querySelectorAll(".cm-line span[style*='--shiki']").length).toBeGreaterThan(0), { timeout: 4000 });
});
