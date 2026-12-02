import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { SAMPLE_NIGHTLY_SCOUT, SAMPLE_NIGHTLY_SCOUT_CODE, SAMPLE_NIGHTLY_SCOUT_HASH, SAMPLE_NIGHTLY_SCOUT_STEPS, SAMPLE_PREP_PACK, SAMPLE_PREP_PACK_CODE, SAMPLE_PREP_PACK_HASH, SAMPLE_PREP_PACK_STEPS } from "../sample-flow.ts";
import { dedent } from "./code-peek.tsx";
import { smallRuns, stops } from "./fold.ts";
import { WorkflowEditor, type WorkflowEditorProps } from "./workflow-editor.tsx";

function scout(props: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_NIGHTLY_SCOUT} steps={SAMPLE_NIGHTLY_SCOUT_STEPS} code={SAMPLE_NIGHTLY_SCOUT_CODE} codeHash={SAMPLE_NIGHTLY_SCOUT_HASH} onSave={() => Promise.reject(new Error("no"))} {...props} initial={{ problems: [], view: "outline", ...props.initial }} />;
}

function prep(props: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_PREP_PACK} steps={SAMPLE_PREP_PACK_STEPS} code={SAMPLE_PREP_PACK_CODE} codeHash={SAMPLE_PREP_PACK_HASH} {...props} initial={{ problems: [], view: "outline", ...props.initial }} />;
}

test("the sample steps sit on the lines they say", () => {
  const lines = SAMPLE_PREP_PACK_CODE.split("\n");
  const first = (id: string) => lines[(SAMPLE_PREP_PACK_STEPS.find((step) => step.id === id)!.lines[0] as number) - 1]!.trim();
  expect(first("code-2")).toBe("research = given.research");
  expect(first("research")).toContain("run.agent(");
  expect(first("pack")).toContain("run.agent(");
  expect(first("end:finish")).toBe("return {");
});

test("a run of small steps is one line, and the code is not a step's name", () => {
  render(scout());
  const flow = screen.getByRole("list", { name: "Outline" });
  const folds = within(flow).getAllByRole("button", { name: /1 small step of Python/ });
  expect(folds).toHaveLength(2);
  expect(folds[0]!.getAttribute("aria-expanded")).toBe("false");
  expect(flow.textContent).not.toContain("sorted(");
  expect(flow.textContent).not.toContain("model_validate(got)");
  // Only the steps with words are rows.
  expect(within(flow).getAllByRole("button", { name: /^(Take the inputs|Write the brief|Finish)/ })).toHaveLength(3);
  expect(within(flow).queryByRole("button", { name: /^Give up/ })).toBeNull();
});

test("two small steps next to each other fold into one line that counts them", async () => {
  const user = userEvent.setup();
  render(prep());
  const flow = screen.getByRole("list", { name: "Outline" });
  expect(within(flow).getByRole("button", { name: /2 small steps of Python/ })).toBeTruthy();
  expect(within(flow).getByRole("button", { name: /1 small step of Python/ })).toBeTruthy();
  expect(within(flow).queryByText("research = tidy(research)")).toBeNull();
  await user.click(within(flow).getByRole("button", { name: /2 small steps of Python/ }));
  const open = within(flow).getByRole("list", { name: "2 small steps of Python" });
  const lines = within(open).getAllByRole("button");
  expect(lines).toHaveLength(2);
  // No words of their own: the line of code is shown as a literal.
  expect(lines[0]!.querySelector("code")?.textContent).toBe('research = got["answer"]');
  expect(lines[1]!.querySelector("code")?.textContent).toBe("research = tidy(research)");
});

test("a small step with words of its own shows them, and a click opens it like a step", async () => {
  const user = userEvent.setup();
  const steps = SAMPLE_PREP_PACK_STEPS.map((step) => (step.id === "code-3" ? { ...step, does: "Keeps the answer of the researcher." } : step));
  render(prep({ steps }));
  await user.click(screen.getByRole("button", { name: /2 small steps of Python/ }));
  const line = screen.getByRole("button", { name: "Keeps the answer of the researcher." });
  expect(line.querySelector("code")).toBeNull();
  await user.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(within(screen.getByRole("group", { name: "Selected step" })).getByText("Runs only when")).toBeTruthy();
  // Picked again: it closes, and the fold stays open.
  await user.click(line);
  expect(screen.queryByRole("group", { name: "Selected step" })).toBeNull();
  expect(screen.getByRole("button", { name: /2 small steps of Python/ }).getAttribute("aria-expanded")).toBe("true");
});

test("a fold opens and closes by its line, and a step picked inside it opens it", async () => {
  const user = userEvent.setup();
  const { unmount } = render(prep());
  const fold = screen.getByRole("button", { name: /2 small steps of Python/ });
  await user.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  await user.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  unmount();
  render(prep({ initial: { selected: "code-3b" } }));
  expect(screen.getByRole("button", { name: /2 small steps of Python/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /research = tidy/ }).getAttribute("aria-expanded")).toBe("true");
});

test("an early stop is a red line under its step with its words and Give up, and there is no Give up row", () => {
  render(scout());
  const take = screen.getByRole("button", { name: /^Take the inputs/ });
  const stop = take.querySelector("[data-stop]")!;
  expect(stop.textContent).toBe("✕No posting could be scored → Give up");
  expect(stop.className).toContain("text-deny");
  expect(screen.queryByRole("button", { name: /^Give up/ })).toBeNull();
});

test("a stop that leaves a loop sits at the foot of the loop's frame, not under its step", () => {
  render(prep());
  const frame = screen.getByRole("list", { name: "Up to 2 tries" }).closest("[data-loop]")!;
  const pack = within(frame as HTMLElement).getByRole("button", { name: /^Write the pack/ });
  expect(pack.textContent).toContain("The pack does not fit its shape → next try");
  expect(pack.querySelector("[data-stop]")).toBeNull();
  const stop = frame.querySelector("[data-stop]")!;
  expect(stop.textContent).toBe("✕No good pack after 2 tries → Give up");
  // After the steps of the frame, not inside the list of them.
  expect(screen.getByRole("list", { name: "Up to 2 tries" }).contains(stop)).toBe(false);
  expect(stops(SAMPLE_PREP_PACK_STEPS.find((step) => step.id === "pack")!, "loop")).toHaveLength(1);
  expect(stops(SAMPLE_PREP_PACK_STEPS.find((step) => step.id === "pack")!, "step")).toHaveLength(0);
});

test("the first step shows what it takes and Finish what it gives, as small pills", () => {
  render(scout());
  const takes = within(screen.getByRole("list", { name: "Takes" })).getAllByRole("listitem");
  expect(takes.map((one) => one.textContent)).toEqual(["profile", "postings", "top"]);
  const gives = within(screen.getByRole("list", { name: "Gives back" })).getAllByRole("listitem");
  expect(gives.map((one) => one.textContent)).toEqual(["scores", "brief"]);
  // Finish is the last row of the flow.
  const rows = [...screen.getByRole("list", { name: "Outline" }).children];
  expect(rows[rows.length - 1]!.textContent).toContain("Gives back");
  expect(rows[rows.length - 1]!.textContent).toContain("Finish");
});

test("a step that runs only sometimes has the dashed mark by `maybe`, not by its condition", () => {
  const steps = SAMPLE_NIGHTLY_SCOUT_STEPS.map((step) => (step.id === "brief" ? { ...step, maybe: false } : step));
  const { unmount } = render(scout({ steps }));
  expect(screen.getByRole("button", { name: /^Write the brief/ }).querySelector("[data-maybe]")).toBeNull();
  unmount();
  render(scout());
  expect(screen.getByRole("button", { name: /^Write the brief/ }).querySelector("[data-maybe]")).not.toBeNull();
});

test("an open step ends with its lines of code, read only, under a head with the lines and Edit", async () => {
  const user = userEvent.setup();
  render(scout({ initial: { selected: "brief" } }));
  const peek = screen.getByRole("group", { name: "Lines 29–34 of the code" });
  expect(peek.textContent).toContain("Lines 29–34");
  expect(peek.textContent).toContain('title="Write the brief"');
  expect(peek.textContent).not.toContain("return {");
  expect(within(peek).queryByRole("textbox")).toBeNull();
  expect(within(peek).getByRole("button", { name: "Edit lines 29–34 in the code" })).toBeTruthy();
  // The peek is the last thing of the open step but the buttons.
  expect(screen.getByRole("group", { name: "Selected step" }).contains(peek)).toBe(true);
  await user.click(within(peek).getByRole("button", { name: "Edit lines 29–34 in the code" }));
  // Edit goes to Both with the step picked: the code is there, on the step's first line.
  expect(screen.getByRole("textbox", { name: "Code of nightly_scout" })).toBeTruthy();
  expect(screen.getByText("line 29")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Write the brief/ }).getAttribute("aria-expanded")).toBe("true");
  // In Both the code pane shows the lines, so the peek is left out.
  expect(screen.queryByRole("group", { name: /of the code$/ })).toBeNull();
});

test("a small step whose line is its code says the code once: no peek, no code in Runs, a Line and Edit action", async () => {
  const user = userEvent.setup();
  render(prep({ initial: { selected: "code-2" } }));
  const open = screen.getByRole("group", { name: "Selected step" });
  expect(screen.queryByRole("group", { name: /of the code$/ })).toBeNull();
  expect(within(open).getByText("Plain Python, no model, free")).toBeTruthy();
  // The code shows once: in the line of the fold.
  expect(screen.getAllByText("research = given.research")).toHaveLength(1);
  expect(open.textContent).toContain("Line 20 ·");
  await user.click(within(open).getByRole("button", { name: "Edit line 20 in the code" }));
  expect(screen.getByRole("textbox", { name: "Code of prep_pack" })).toBeTruthy();
  expect(screen.getByText("line 20")).toBeTruthy();
});

test("a small step with a sentence keeps the peek, and its Runs row does not repeat the code", () => {
  const steps = SAMPLE_PREP_PACK_STEPS.map((step) => (step.id === "code-2" ? { ...step, does: "Starts from the research you gave." } : step));
  render(prep({ steps, initial: { selected: "code-2" } }));
  const open = screen.getByRole("group", { name: "Selected step" });
  expect(within(open).getByRole("group", { name: "Line 20 of the code" })).toBeTruthy();
  expect(within(open).getByText("Plain Python, no model, free")).toBeTruthy();
  expect(open.querySelectorAll("code")).toHaveLength(0);
});

test("the peek drops the whitespace all its lines share and keeps the rest", () => {
  expect(dedent(["        got = f(", "            a,", "", "        )"])).toEqual(["got = f(", "    a,", "", ")"]);
  render(scout({ initial: { selected: "brief" } }));
  const pre = screen.getByLabelText("Lines 29–34, read only");
  expect(pre.textContent!.startsWith("got = await run.llm(")).toBe(true);
  expect(pre.textContent).toContain("\n    brief_prompt(given, best),");
});

test("the fold's caret is a pair that flips, in the size of the words", async () => {
  const user = userEvent.setup();
  render(prep());
  const fold = screen.getByRole("button", { name: /2 small steps of Python/ });
  const caret = () => fold.querySelector("[data-caret]")!;
  expect(caret().textContent).toBe("▸");
  expect(caret().className).toContain("text-meta");
  await user.click(fold);
  expect(caret().textContent).toBe("▾");
});

test("keys: arrows move between the rows, Enter opens, R opens the Run dialog", async () => {
  const user = userEvent.setup();
  const onRun = vi.fn();
  render(scout({ onRun }));
  const flow = screen.getByRole("list", { name: "Outline" });
  const rows = within(flow).getAllByRole("button", { name: /^(Take the inputs|1 small step|Write the brief|Finish)/ });
  rows[0]!.focus();
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(rows[1]);
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
  expect(document.activeElement).toBe(rows[2]);
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  expect(document.activeElement).toBe(rows[4]);
  rows[2]!.focus();
  await user.keyboard("{Enter}");
  expect(rows[2]!.getAttribute("aria-expanded")).toBe("true");
  await user.keyboard("r");
  expect(onRun).toHaveBeenCalledTimes(1);
});

test("a key typed in a field of an open step is left alone", async () => {
  const user = userEvent.setup();
  const onRun = vi.fn();
  render(prep({ onRun, onEditStep: () => Promise.reject(new Error("no")), onSave: () => Promise.reject(new Error("no")), initial: { selected: "research" } }));
  const field = within(screen.getByRole("group", { name: "Selected step" })).getByLabelText("Budget");
  await user.click(field);
  await user.keyboard("r");
  expect((field as HTMLInputElement).value).toContain("r");
  expect(onRun).not.toHaveBeenCalled();
});

test("a quiet line of hints names the keys, and R and ⌘K only when they do something", () => {
  const { unmount } = render(scout());
  const plain = screen.getByLabelText("Keys in the flow").textContent;
  expect(plain).toContain("move");
  expect(plain).toContain("open");
  expect(plain).not.toContain("run");
  expect(plain).not.toContain("ask golem");
  unmount();
  render(scout({ onRun: () => undefined, onPropose: () => Promise.reject(new Error("no")) }));
  const hints = screen.getByLabelText("Keys in the flow").textContent;
  expect(hints).toContain("R");
  expect(hints).toContain("run");
  expect(hints).toContain("⌘K");
  expect(hints).toContain("ask golem");
});

test("smallRuns joins only small steps that sit together in one loop and no group", () => {
  const step = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "code", title: id, lines: [1, 1] as [number, number], small: true, ...extra });
  const steps = [step("a"), step("b"), step("c", { small: false }), step("d"), step("e", { loop: { id: "l", title: "3 times", lines: [1, 2] as [number, number] } }), step("f", { loop: { id: "l", title: "3 times", lines: [1, 2] as [number, number] } }), step("g", { group: "p" })];
  expect(smallRuns(steps)).toEqual([
    [0, 1],
    [3, 3],
    [4, 5],
  ]);
});
