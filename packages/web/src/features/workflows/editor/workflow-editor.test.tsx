import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, expect, test, vi } from "vitest";
import { ASK_CANCELLED_CODE, rpcError } from "../../../store/test-support.ts";
import type { WorkflowCheckResult, WorkflowEditStepResult, WorkflowSaveResult } from "../../../store/workflows.ts";
import { SAMPLE_PR_DIGEST, SAMPLE_PR_DIGEST_CODE, SAMPLE_PR_DIGEST_ANSWER, SAMPLE_PR_DIGEST_EDITED_STEPS, SAMPLE_PR_DIGEST_HASH, SAMPLE_PR_DIGEST_PROBLEMS, SAMPLE_PR_DIGEST_PROPOSAL, SAMPLE_PR_DIGEST_PROPOSAL_PROBLEM, SAMPLE_PR_DIGEST_STEPS, SAMPLE_UNTRUSTED, WORKFLOWS_NOW, SAMPLE_UPGRADE, SAMPLE_UPGRADE_AGENTS, SAMPLE_UPGRADE_CODE, SAMPLE_UPGRADE_STEPS } from "../sample.ts";
import { WorkflowDetail } from "../workflow-detail.tsx";
import { AskLiveContext, type AskLive } from "./ask-live.tsx";
import { WorkflowEditor, type WorkflowEditorProps } from "./workflow-editor.tsx";
import type { WorkflowProposeProgressEvent } from "../../../store/workflows.ts";

type CheckFn = (code: string) => Promise<WorkflowCheckResult>;
type SaveFn = (code: string, base: string) => Promise<WorkflowSaveResult>;
const noContrast = { rules: { "color-contrast": { enabled: false } } };
const WAIT = { timeout: 4000 };

afterEach(() => vi.restoreAllMocks());

function editor(props: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_PR_DIGEST} steps={SAMPLE_PR_DIGEST_STEPS} code={SAMPLE_PR_DIGEST_CODE} codeHash={SAMPLE_PR_DIGEST_HASH} {...props} />;
}

const saved = (code_hash: string, extra: Partial<WorkflowSaveResult> = {}): WorkflowSaveResult => ({ code_hash, problems: [], steps: SAMPLE_PR_DIGEST_STEPS, workflow: SAMPLE_PR_DIGEST, ...extra });

test("the flow is read from the code, with for each and if, and has no step numbers", () => {
  render(editor());
  const items = within(screen.getByRole("list", { name: "Outline" })).getAllByRole("listitem");
  expect(items).toHaveLength(4);
  expect(items[1]!.textContent).toContain("Summarise each pull request");
  expect(items[1]!.textContent).not.toContain("2Summarise");
  expect(items[1]!.textContent).toContain("Once for each pulls");
  // A condition is not said under the name: the mark is dashed and says "Runs only sometimes".
  expect(items[3]!.textContent).not.toContain("reject");
  expect(items[3]!.querySelector("[data-maybe]")?.getAttribute("title")).toBe("Runs only sometimes");
  expect(items[0]!.querySelector("[data-maybe]")).toBeNull();
});

test("a step shows its item after the title, and a group reads its title or At the same time", () => {
  const steps = [
    { id: "a", kind: "step", title: "Check folder", lines: [12, 12] as [number, number], item: "golem", group: "parallel-1", group_title: "Both folders" },
    { id: "b", kind: "step", title: "Check folder", lines: [13, 13] as [number, number], item: "web", group: "parallel-1", group_title: "Both folders" },
    { id: "c", kind: "llm", title: "Ask the model", lines: [15, 15] as [number, number], group: "parallel-2" },
    { id: "d", kind: "step", title: "Tidy", lines: [17, 17] as [number, number], for_each: "for each f in folders" },
  ];
  render(editor({ steps }));
  const list = within(screen.getByRole("list", { name: "Outline" }));
  const items = list.getAllByRole("listitem");
  expect(items[0]!.textContent).toContain("Both folders");
  expect(items[0]!.textContent).toContain("Check foldergolem");
  expect(items[1]!.textContent).not.toContain("Both folders");
  expect(items[2]!.textContent).toContain("At the same time");
  expect(items[3]!.textContent).toContain("Once for each f in folders");
  expect(items[3]!.textContent).not.toContain("for each for each");
});

test("a step opens in place with its facts, and a second click closes it", async () => {
  const user = userEvent.setup();
  const { container } = render(editor());
  expect(screen.queryByRole("group", { name: "Selected step" })).toBeNull();
  expect(screen.queryByText(/Pick a step in the outline/)).toBeNull();
  const row = screen.getByRole("button", { name: /Summarise each pull request/ });
  expect(row.getAttribute("aria-expanded")).toBe("false");
  await user.click(row);
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(pane.getByText("Saved")).toBeTruthy();
  // The step's own code is not repeated in the facts: the code pane shows it, with a band.
  expect(pane.queryByLabelText("Lines of the step")).toBeNull();
  expect(container.querySelectorAll(".code-editor-band[data-kind='step']")).toHaveLength(1);
  expect(row.getAttribute("aria-current")).toBe("step");
  expect(row.getAttribute("aria-expanded")).toBe("true");
  // It needs the step before it, by name, as a link that opens that step.
  expect(pane.getByText("Needs")).toBeTruthy();
  await user.click(pane.getByRole("button", { name: "List the pull requests" }));
  expect(screen.getByRole("button", { name: /List the pull requests/, expanded: true })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /List the pull requests/ }));
  expect(screen.queryByRole("group", { name: "Selected step" })).toBeNull();
  expect(container.querySelectorAll(".code-editor-band[data-kind='step']")).toHaveLength(0);
});

test("an open step leaves out a row that has nothing to say", async () => {
  const user = userEvent.setup();
  render(editor());
  await user.click(screen.getByRole("button", { name: /List the pull requests/ }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(pane.queryByText("Needs")).toBeNull();
  expect(pane.queryByText(/Uses nothing/)).toBeNull();
  expect(pane.queryByText("Sends")).toBeNull();
  expect(pane.queryByText("Gets back")).toBeNull();
  expect(pane.queryByRole("checkbox")).toBeNull();
});

test("the line range of a row is a link that shows the lines in the code, even from the Flow view", async () => {
  const user = userEvent.setup();
  render(editor({ initial: { view: "outline" } }));
  expect(screen.queryByRole("textbox", { name: "Code of pr_digest" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show lines 15–17 in the code" }));
  const box = screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement;
  expect(box.scrollTop).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Both" }).getAttribute("aria-pressed")).toBe("true");
});

test("the margin has a dot where a step starts and no step number", () => {
  const { container } = render(editor());
  const gutter = container.querySelector(".code-editor-layer")?.textContent ?? "";
  expect(gutter.match(/●/g)).toHaveLength(4);
  expect(gutter).toContain("●12");
  expect(gutter).not.toContain("1 ●");
});

test("picking a step scrolls the code to its first line, and the focus stays on the step", async () => {
  const user = userEvent.setup();
  const { container } = render(editor());
  const box = screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement;
  const card = screen.getByRole("button", { name: /Summarise each pull request/ });
  expect(box.scrollTop).toBe(0);
  await user.click(card);
  const first = box.scrollTop;
  expect(first).toBeGreaterThan(0);
  expect(document.activeElement).toBe(card);
  expect(box.selectionStart).toBe(0);
  // The selected step's band moves with the text, so it stays on the step's lines.
  expect(container.querySelector<HTMLElement>("[data-testid='code-editor-bands']")?.style.transform).toBe(`translateY(${-first}px)`);
  // A later step is further down.
  await user.click(screen.getByRole("button", { name: /Tell you/ }));
  expect(box.scrollTop).toBeGreaterThan(first);
});

test("the caret in a step's lines selects that step", async () => {
  render(editor());
  const box = screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement;
  const at = SAMPLE_PR_DIGEST_CODE.indexOf("run.review");
  box.focus();
  box.setSelectionRange(at, at);
  box.setSelectionRange(at, at);
  fireEvent.keyUp(box);
  await waitFor(() => expect(screen.getByRole("button", { name: /Check the digest/ }).getAttribute("aria-current")).toBe("step"));
  expect(screen.getByRole("group", { name: "Selected step" })).toBeTruthy();
});

test("the view switch says Flow, Both and Code, opens on Both, and hides the code or the flow", async () => {
  const user = userEvent.setup();
  render(editor());
  expect(screen.getByRole("button", { name: "Both" }).getAttribute("aria-pressed")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Flow" }));
  expect(screen.queryByRole("textbox", { name: "Code of pr_digest" })).toBeNull();
  expect(screen.getByRole("list", { name: "Outline" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Code" }));
  expect(screen.getByRole("textbox", { name: "Code of pr_digest" })).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Outline" })).toBeNull();
});

test("after a pause the code is checked, and an edit that removes a step redraws the outline", async () => {
  const user = userEvent.setup();
  const onCheck = vi.fn<CheckFn>(async () => ({ problems: [], steps: SAMPLE_PR_DIGEST_EDITED_STEPS }));
  render(editor({ onCheck, onSave: async () => saved("h2") }));
  await waitFor(() => expect(screen.getByText("✓ Checks pass")).toBeTruthy(), WAIT);
  expect(screen.getAllByText(/Checks pass/i)).toHaveLength(1);
  onCheck.mockClear();
  await user.type(screen.getByRole("textbox", { name: "Code of pr_digest" }), "#");
  expect(screen.getByText("1 change not saved")).toBeTruthy();
  await waitFor(() => expect(onCheck).toHaveBeenCalledTimes(1), WAIT);
  expect(onCheck.mock.calls[0]![0]).toContain("#");
  await waitFor(() => expect(within(screen.getByRole("list", { name: "Outline" })).getAllByRole("listitem")).toHaveLength(3));
});

test("problems show in a bar, on the step and as marks in the code", async () => {
  const user = userEvent.setup();
  const onCheck = vi.fn<CheckFn>(async () => ({ problems: SAMPLE_PR_DIGEST_PROBLEMS, steps: SAMPLE_PR_DIGEST_STEPS }));
  const { container } = render(editor({ onCheck, onSave: async () => saved("h2") }));
  await user.type(screen.getByRole("textbox", { name: "Code of pr_digest" }), " ");
  await waitFor(() => expect(screen.getByText("✕ 2 problems, 1 warning")).toBeTruthy(), WAIT);
  const list = within(screen.getByRole("list", { name: "Problems" }));
  expect(list.getAllByRole("listitem")).toHaveLength(3);
  expect(list.getByText(/no agent "upgrader"/)).toBeTruthy();
  expect(list.getByText("line 15 · step 2")).toBeTruthy();
  // On the step it belongs to.
  expect(screen.getByRole("button", { name: /Summarise each pull request/ }).textContent).toContain('no agent "upgrader"');
  expect(container.querySelectorAll(".code-editor-band[data-kind='problem']")).toHaveLength(2);
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("Save writes the code against the hash it started from, and ⌘S does the same", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<SaveFn>(async () => saved("h2"));
  render(editor({ onSave }));
  const box = screen.getByRole("textbox", { name: "Code of pr_digest" });
  await user.type(box, "#");
  expect(screen.queryByRole("button", { name: "Save" })).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
  expect(screen.getAllByText("Saved").length).toBeGreaterThan(0);
  expect(onSave).toHaveBeenLastCalledWith(expect.stringContaining("#"), SAMPLE_PR_DIGEST_HASH);
  expect(screen.queryByText("1 change not saved")).toBeNull();
  // Nothing changed, so ⌘S writes nothing. The next save starts from the new hash.
  await user.keyboard("{Meta>}s{/Meta}");
  expect(onSave).toHaveBeenCalledTimes(1);
  await user.type(box, "!");
  await user.keyboard("{Meta>}s{/Meta}");
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave.mock.calls[1]![1]).toBe("h2");
});

test("a refused save shows the daemon's words as an error and keeps the edit", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(async () => {
    throw new Error("the file changed on disk since you opened it");
  });
  render(editor({ onSave }));
  await user.type(screen.getByRole("textbox", { name: "Code of pr_digest" }), "#");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not saved. the file changed on disk since you opened it");
  expect(screen.getByText("1 change not saved")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Revert" }));
  expect(screen.queryByText("1 change not saved")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an untrusted workflow's code is read only, with no Save", () => {
  render(editor({ workflow: SAMPLE_UNTRUSTED, onSave: async () => saved("h2") }));
  expect((screen.getByRole("textbox", { name: "Code of deploy" }) as HTMLTextAreaElement).readOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.getByText(/The project is not trusted/)).toBeTruthy();
});

test("leaving with code not saved asks first", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(
    <WorkflowDetail
      workflow={SAMPLE_PR_DIGEST}
      steps={SAMPLE_PR_DIGEST_STEPS}
      code={SAMPLE_PR_DIGEST_CODE}
      codeHash={SAMPLE_PR_DIGEST_HASH}
      runs={[]}
      now={WORKFLOWS_NOW}
      onNavigate={onNavigate}
      onSave={async () => saved("h2")}
    />,
  );
  await user.type(screen.getByRole("textbox", { name: "Code of pr_digest" }), "#");
  const add = () => screen.getByRole("link", { name: /Add a routine/ });
  await user.click(add());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(onNavigate).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(add());
  expect(onNavigate).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement).value.endsWith("#")).toBe(true);
});

type ProposeFn = NonNullable<WorkflowEditorProps["onPropose"]>;

test("asking golem shows the proposal as new steps and a diff, and writes nothing", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<SaveFn>(async () => saved("h2"));
  const onPropose = vi.fn<ProposeFn>(async () => SAMPLE_PR_DIGEST_PROPOSAL);
  render(editor({ onPropose, onSave }));
  await user.type(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }), "make it cheaper");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await screen.findByRole("group", { name: "Proposal" });
  expect(onPropose).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_CODE, "make it cheaper", undefined, expect.stringMatching(/^ask_/));
  const proposal = within(screen.getByRole("group", { name: "Proposal" }));
  expect(proposal.getByText(/lines? changed, shown in the editor · the checks pass/)).toBeTruthy();
  expect(proposal.getByText(/capped each summary/)).toBeTruthy();
  const items = within(screen.getByRole("list", { name: "Outline" })).getAllByRole("listitem");
  expect(items).toHaveLength(5);
  expect(items[1]!.textContent).toContain("Leave out drafts");
  expect(items[1]!.textContent).toContain("new");
  expect(items[2]!.textContent).toContain("changed");
  const diff = within(screen.getByRole("list", { name: "Diff" }));
  expect(diff.getByText(/Leave out drafts/).closest("li")!.textContent).toContain("+");
  expect(screen.getByText(/Nothing is written to the file until you keep it and save/)).toBeTruthy();
  expect(screen.getByText("✓ Checks pass on the proposal")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Code of pr_digest" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
});

test("a suggested question asks at once", async () => {
  const onPropose = vi.fn<ProposeFn>(async () => SAMPLE_PR_DIGEST_PROPOSAL);
  render(editor({ onPropose, onSave: async () => saved("h2") }));
  const user = userEvent.setup();
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  await user.click(screen.getByRole("button", { name: "Explain this workflow" }));
  expect(onPropose).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_CODE, "explain this workflow", undefined, expect.stringMatching(/^ask_/));
});

test("there are no suggestions on the page until the ask box has focus", async () => {
  const user = userEvent.setup();
  render(editor({ onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, onSave: async () => saved("h2") }));
  expect(screen.queryByRole("button", { name: "Explain this workflow" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Suggestions" })).toBeNull();
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  const chips = within(screen.getByRole("group", { name: "Suggestions" }));
  for (const name of ["Explain this workflow", "Make it cheaper", "What can go wrong?"]) expect(chips.getByRole("button", { name })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "Suggestions" })).toBeNull();
});

test("Keep puts the proposal into the editor as an unsaved edit, and Save writes it", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<SaveFn>(async () => saved("h2"));
  render(editor({ onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, onSave, initial: { problems: [], ask: "drop drafts" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await user.click(await screen.findByRole("button", { name: "Keep" }));
  const box = screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement;
  expect(box.value).toBe(SAMPLE_PR_DIGEST_PROPOSAL.code);
  expect(screen.getByText(/changes? not saved/)).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Proposal" })).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_PROPOSAL.code, SAMPLE_PR_DIGEST_HASH));
});

test("Undo leaves the code as it was", async () => {
  const user = userEvent.setup();
  render(editor({ onSave: async () => saved("h2"), onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, initial: { problems: [], proposal: SAMPLE_PR_DIGEST_PROPOSAL } }));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect((screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement).value).toBe(SAMPLE_PR_DIGEST_CODE);
  expect(screen.queryByText(/changes? not saved/)).toBeNull();
  expect(within(screen.getByRole("list", { name: "Outline" })).getAllByRole("listitem")).toHaveLength(4);
});

test("Refine sends one more sentence with the proposal and its note", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(async () => ({ ...SAMPLE_PR_DIGEST_PROPOSAL, note: "Also skipped bots." }));
  render(editor({ onSave: async () => saved("h2"), onPropose, initial: { problems: [], proposal: SAMPLE_PR_DIGEST_PROPOSAL } }));
  await user.click(screen.getByRole("button", { name: "Change it…" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "One more sentence on the proposal" }));
  await user.type(screen.getByRole("textbox", { name: "One more sentence on the proposal" }), "skip bots");
  await user.click(screen.getByRole("button", { name: "Refine" }));
  await screen.findByText(/Also skipped bots/);
  expect(onPropose).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_CODE, "skip bots", { code: SAMPLE_PR_DIGEST_PROPOSAL.code, note: SAMPLE_PR_DIGEST_PROPOSAL.note }, expect.stringMatching(/^ask_/));
});

test("while golem works there is a Stop, and a stopped answer is dropped", async () => {
  const user = userEvent.setup();
  let answer: (result: typeof SAMPLE_PR_DIGEST_PROPOSAL) => void = () => undefined;
  const onPropose = vi.fn<ProposeFn>(() => new Promise((resolve) => (answer = resolve)));
  render(editor({ onSave: async () => saved("h2"), onPropose, initial: { problems: [], ask: "x" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect(screen.getByRole("group", { name: "golem is working" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }).getAttribute("placeholder")).toBe("golem is working…");
  await user.click(screen.getByRole("button", { name: "Stop" }));
  answer(SAMPLE_PR_DIGEST_PROPOSAL);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("group", { name: "Proposal" })).toBeNull();
  expect(screen.queryByRole("group", { name: "golem is working" })).toBeNull();
});

/** A page that tells the ask box what golem is doing, and notes the stop. */
function liveAsk() {
  let listener: ((event: WorkflowProposeProgressEvent) => void) | undefined;
  const cancel = vi.fn<(askId: string) => void>();
  const live: AskLive = {
    subscribe: (next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    cancel,
  };
  const send = (event: WorkflowProposeProgressEvent) => act(() => listener?.(event));
  const wrap = (children: React.ReactNode) => <AskLiveContext.Provider value={live}>{children}</AskLiveContext.Provider>;
  return { cancel, send, wrap };
}

test("while golem works the sheet shows the stages with their times and the text as it comes", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(() => new Promise(() => undefined));
  const { send, wrap } = liveAsk();
  render(wrap(editor({ onPropose, onSave: async () => saved("h2"), initial: { problems: [], ask: "explain this workflow" } })));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  const askId = onPropose.mock.calls[0]![3]!;
  const stages = () => within(screen.getByRole("list", { name: "Stages" })).getAllByRole("listitem");
  // Nothing has come back yet: golem is reading.
  expect(stages().map((item) => item.textContent)).toEqual(["Reading the workflow…", "Thinking it through", "Writing the reply"]);
  await send({ ask_id: askId, stage: "thinking", text: "", done: false });
  await send({ ask_id: askId, stage: "writing", text: "This workflow lists", done: false });
  expect(stages()[0]!.textContent).toMatch(/Reading the workflow\d/);
  expect(stages()[1]!.textContent).toMatch(/Thinking it through\d/);
  expect(stages()[2]!.getAttribute("aria-current")).toBe("step");
  const said = screen.getByRole("status", { name: "The reply so far" });
  expect(said.textContent).toContain("This workflow lists");
  await send({ ask_id: askId, stage: "writing", text: "This workflow lists pull requests.", done: false });
  expect(said.textContent).toContain("This workflow lists pull requests.");
  // The checks show up only once golem gets there. Another ask's notice is ignored.
  expect(stages()).toHaveLength(3);
  await send({ ask_id: "ask_other", stage: "checking", text: "", done: false });
  expect(stages()).toHaveLength(3);
  await send({ ask_id: askId, stage: "checking", text: "", done: false });
  expect(stages().map((item) => item.textContent?.replace(/\d.*$/, ""))).toEqual(["Reading the workflow", "Thinking it through", "Writing the reply", "Running the checks…"]);
});

test("Stop stops the model call and shows no error, and the stopped request is not an error", async () => {
  const user = userEvent.setup();
  let reject: (reason: unknown) => void = () => undefined;
  const onPropose = vi.fn<ProposeFn>(() => new Promise((_, no) => (reject = no)));
  const { cancel, wrap } = liveAsk();
  render(wrap(editor({ onPropose, onSave: async () => saved("h2"), initial: { problems: [], ask: "explain this workflow" } })));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  const askId = onPropose.mock.calls[0]![3]!;
  await user.click(screen.getByRole("button", { name: "Stop asking" }));
  expect(cancel).toHaveBeenCalledWith(askId);
  expect(screen.queryByRole("group", { name: "golem is working" })).toBeNull();
  reject(rpcError(ASK_CANCELLED_CODE, "cancelled"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("alert")).toBeNull();
  // The box is ready again.
  expect(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }).hasAttribute("disabled")).toBe(false);
});

test("a request the daemon cancelled by itself shows no error either", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(() => Promise.reject(rpcError(ASK_CANCELLED_CODE, "cancelled")));
  render(editor({ onPropose, onSave: async () => saved("h2"), initial: { problems: [], ask: "x" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "golem is working" })).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the sheet's three states: working, an answer and a change", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>().mockResolvedValueOnce(SAMPLE_PR_DIGEST_ANSWER).mockResolvedValueOnce(SAMPLE_PR_DIGEST_PROPOSAL);
  render(editor({ onPropose, onSave: async () => saved("h2"), initial: { problems: [] } }));
  const box = screen.getByRole("textbox", { name: "Ask golem to change this workflow" });
  await user.type(box, "what does it do?");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  // An answer: the text, the model and the time, and Done.
  const answer = within(await screen.findByRole("group", { name: "Answer" }));
  expect(answer.getByText(/asks a model to summarise each one/)).toBeTruthy();
  expect(answer.getByText(new RegExp(SAMPLE_PR_DIGEST_ANSWER.model))).toBeTruthy();
  expect(answer.queryByRole("button", { name: "Keep" })).toBeNull();
  await user.click(answer.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("group", { name: "Answer" })).toBeNull();
  // A change: in words, with Keep, Undo and Change it….
  await user.type(box, "make it cheaper");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  const change = within(await screen.findByRole("group", { name: "Proposal" }));
  for (const name of ["Keep", "Undo", "Change it…"]) expect(change.getByRole("button", { name })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Diff" })).toBeTruthy();
});

test("a step that is picked is a tag in the ask box, and the cross asks about the whole workflow", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(async () => SAMPLE_PR_DIGEST_ANSWER);
  render(editor({ onPropose, onSave: async () => saved("h2"), initial: { problems: [], selected: "s3" } }));
  const title = SAMPLE_PR_DIGEST_STEPS[2]!.title;
  expect(screen.getByRole("button", { name: "Ask about the whole workflow" }).closest("span")!.textContent).toContain(title);
  await user.type(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }), "why?");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect(onPropose.mock.calls[0]![1]).toBe(`About step 3, "${title}": why?`);
  await user.click(await screen.findByRole("button", { name: "Done" }));
  await user.click(screen.getByRole("button", { name: "Ask about the whole workflow" }));
  expect(screen.queryByRole("button", { name: "Ask about the whole workflow" })).toBeNull();
  await user.type(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }), "and now?");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect(onPropose.mock.calls[1]![1]).toBe("and now?");
});

test("a proposal with a problem shows the problem", async () => {
  const user = userEvent.setup();
  const { container } = render(editor({ onSave: async () => saved("h2"), onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL_PROBLEM, initial: { problems: [], ask: "x" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await screen.findByRole("group", { name: "Proposal" });
  expect(screen.getByRole("list", { name: "Problems" }).textContent).toContain('no agent "upgrader"');
  expect(screen.getByText("✕ 1 problem")).toBeTruthy();
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("a proposal that leaves the file as it is is shown as an answer", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(async () => ({ code: SAMPLE_PR_DIGEST_CODE, note: "It lists pull requests and sends a digest.", steps: SAMPLE_PR_DIGEST_STEPS, problems: [], model: "m" }));
  render(editor({ onSave: async () => saved("h2"), onPropose, initial: { problems: [], ask: "explain this workflow" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  const answer = await screen.findByRole("group", { name: "Answer" });
  expect(answer.textContent).toContain("It lists pull requests");
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  await user.click(within(answer).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("group", { name: "Answer" })).toBeNull();
});

test("an answer is marked as changing nothing, has no Apply, and a step number selects the step", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<SaveFn>(async () => saved("h2"));
  const onPropose = vi.fn<ProposeFn>(async () => SAMPLE_PR_DIGEST_ANSWER);
  render(editor({ onSave, onPropose, initial: { problems: [] } }));
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  await user.click(screen.getByRole("button", { name: "Explain this workflow" }));
  const answer = within(await screen.findByRole("group", { name: "Answer" }));
  expect(answer.getByText("Explain this workflow")).toBeTruthy();
  expect(answer.getByText("Answer · nothing is changed")).toBeTruthy();
  expect(answer.getByText(/asks a model to summarise each one/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  // The file is still in the editor, and no step is selected until a number is clicked.
  expect((screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement).value).toBe(SAMPLE_PR_DIGEST_CODE);
  expect(within(screen.getByRole("list", { name: "Outline" })).queryByRole("button", { current: "step" })).toBeNull();
  await user.click(answer.getAllByRole("button", { name: "step 2" })[0]!);
  expect(screen.getByRole("button", { name: /Summarise each pull request/ }).getAttribute("aria-current")).toBe("step");
  // The step is now selected, so it can be explained, and the answer can be closed.
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  expect(screen.getByRole("button", { name: "Ask about the whole workflow" })).toBeTruthy();
  await user.click(answer.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("group", { name: "Answer" })).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
});

test("a change names the new and changed steps, and Undo drops it", async () => {
  const user = userEvent.setup();
  render(editor({ onSave: async () => saved("h2"), onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, initial: { problems: [], ask: "make it cheaper" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  const change = within(await screen.findByRole("group", { name: "Proposal" }));
  expect(change.getByText("Change · not saved yet")).toBeTruthy();
  expect(change.getByText("make it cheaper")).toBeTruthy();
  const listed = within(change.getByRole("list", { name: "What changes" })).getAllByRole("listitem");
  expect(listed.map((item) => item.textContent)).toEqual(["New · Leave out drafts", "Changed · Summarise each pull request"]);
  for (const name of ["Keep", "Undo", "Change it…"]) expect(change.getByRole("button", { name })).toBeTruthy();
  await user.click(change.getByRole("button", { name: "Undo" }));
  expect(screen.queryByRole("group", { name: "Proposal" })).toBeNull();
  expect((screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement).value).toBe(SAMPLE_PR_DIGEST_CODE);
});

test("a change is shown in the code area, even when the flow was all that showed", async () => {
  const user = userEvent.setup();
  render(editor({ onSave: async () => saved("h2"), onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, initial: { problems: [], ask: "make it cheaper", view: "outline" } }));
  expect(screen.queryByRole("list", { name: "Diff" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect(await screen.findByRole("list", { name: "Diff" })).toBeTruthy();
});

test("the suggestions follow the selected step, and there is one change to ask for", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn<ProposeFn>(async () => SAMPLE_PR_DIGEST_ANSWER);
  render(editor({ onSave: async () => saved("h2"), onPropose, initial: { problems: [], selected: "s3" } }));
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  for (const name of ["Explain this step", "Make it cheaper", "What can go wrong?"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }).getAttribute("placeholder")).toBe("Ask about this step, or say what to change");
  await user.click(screen.getByRole("button", { name: "Explain this step" }));
  expect(onPropose).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_CODE, "explain step 3", undefined, expect.stringMatching(/^ask_/));
});

test("a refused ask shows the daemon's words", async () => {
  const user = userEvent.setup();
  render(editor({ onSave: async () => saved("h2"), onPropose: () => Promise.reject(new Error("No model is available for this folder.")), initial: { problems: [], ask: "x" } }));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect((await screen.findByRole("alert")).textContent).toBe("No model is available for this folder.");
});

test("an untrusted folder has no ask box", () => {
  render(editor({ workflow: SAMPLE_UNTRUSTED, onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL, onSave: async () => saved("h2") }));
  expect(screen.queryByRole("textbox", { name: "Ask golem to change this workflow" })).toBeNull();
});

test("⌘K focuses the ask box", async () => {
  const user = userEvent.setup();
  render(editor({ onSave: async () => saved("h2"), onPropose: async () => SAMPLE_PR_DIGEST_PROPOSAL,  }));
  await user.click(screen.getByRole("textbox", { name: "Code of pr_digest" }));
  await user.keyboard("{Meta>}k{/Meta}");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
});

type EditFn = (code: string, stepId: string, name: string, value: string | null) => Promise<WorkflowEditStepResult>;

function fieldsEditor(onEditStep: EditFn, extra: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_UPGRADE} steps={SAMPLE_UPGRADE_STEPS} code={SAMPLE_UPGRADE_CODE} codeHash={SAMPLE_PR_DIGEST_HASH} onEditStep={onEditStep} onSave={async () => saved("h2")} agents={SAMPLE_UPGRADE_AGENTS} initial={{ selected: "agent:worker", problems: [] }} {...extra} />;
}

test("a field writes one argument: the daemon's text becomes an unsaved edit and the outline follows", async () => {
  const user = userEvent.setup();
  const edited = SAMPLE_UPGRADE_CODE.replace("Upgrade httpx. Fix what breaks.", "Upgrade httpx.");
  const steps = SAMPLE_UPGRADE_STEPS.map((step) => (step.id === "agent:worker" ? { ...step, title: "worker: Upgrade httpx." } : step));
  const onEditStep = vi.fn<EditFn>(async () => ({ code: edited, steps, problems: [] }));
  render(fieldsEditor(onEditStep));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  const brief = pane.getByLabelText("Brief");
  await user.clear(brief);
  await user.type(brief, "Upgrade httpx.");
  await user.tab();
  await waitFor(() => expect(onEditStep).toHaveBeenCalledTimes(1));
  expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "brief", "Upgrade httpx.");
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Code of upgrade" }) as HTMLTextAreaElement).value).toBe(edited));
  expect(screen.getByText("1 change not saved")).toBeTruthy();
  expect(screen.getByRole("button", { name: /worker: Upgrade httpx\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
});

test("the agent and the model are selects, and a change is sent at once", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn<EditFn>(async (code) => ({ code, steps: SAMPLE_UPGRADE_STEPS, problems: [] }));
  const onOpenAgent = vi.fn();
  render(fieldsEditor(onEditStep, { onOpenAgent, models: ["qwen3.5:9b", "deepseek/chat"] }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(within(pane.getByLabelText("Agent")).getAllByRole("option").map((option) => option.textContent)).toEqual([...SAMPLE_UPGRADE_AGENTS]);
  // The models you have set up are offered; the old wish word the file has stays, marked, and no other is offered.
  expect(within(pane.getByLabelText("Model")).getAllByRole("option").map((option) => option.textContent)).toEqual(["The workflow's model", "cheapest (old word)", "qwen3.5:9b", "deepseek/chat"]);
  await user.selectOptions(pane.getByLabelText("Model"), "deepseek/chat");
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "model", "deepseek/chat"));
  await user.selectOptions(pane.getByLabelText("Agent"), "reviewer");
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "type", "reviewer"));
  await user.click(pane.getByRole("button", { name: "agents/worker.md ↗" }));
  expect(onOpenAgent).toHaveBeenCalledWith("worker");
});

test("a field that was not changed writes nothing, and a missing one is added when set", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn<EditFn>(async (code) => ({ code, steps: SAMPLE_UPGRADE_STEPS, problems: [] }));
  render(fieldsEditor(onEditStep));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  await user.click(pane.getByLabelText("Brief"));
  await user.tab();
  expect(onEditStep).not.toHaveBeenCalled();
  expect(pane.getByText("No")).toBeTruthy();
  await user.click(pane.getByRole("button", { name: /Save this answer/ }));
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "key", "worker-upgrade-httpx-fix"));
});

function keyedSteps(literal: boolean) {
  const key = literal ? { name: "key", source: '"worker-upgrade"', literal: true, value: "worker-upgrade", line: 7, col: 10, end_line: 7, end_col: 26 } : { name: "key", source: 'f"upgrade-{n}"', literal: false, line: 7, col: 10, end_line: 7, end_col: 24 };
  return SAMPLE_UPGRADE_STEPS.map((step) => (step.id === "agent:worker" ? { ...step, key: key.source, args: [...(step.args ?? []), key] } : step));
}

test("a written key reads Yes with what it means, and Stop saving it sends a null value that takes key out", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn<EditFn>(async (code) => ({ code, steps: SAMPLE_UPGRADE_STEPS, problems: [] }));
  render(fieldsEditor(onEditStep, { steps: keyedSteps(true) }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(pane.getByText("Yes")).toBeTruthy();
  expect(pane.getByText("If the run stops and starts again, golem uses the saved answer and does not pay for this call a second time.")).toBeTruthy();
  expect(pane.queryByRole("checkbox")).toBeNull();
  await user.click(pane.getByRole("button", { name: /Stop saving it/ }));
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "key", null));
});

test("a key the code computes reads Yes and Set in code, with a link to its line and nothing greyed", async () => {
  const user = userEvent.setup();
  render(fieldsEditor(vi.fn<EditFn>(), { steps: keyedSteps(false) }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(pane.getByText("Yes")).toBeTruthy();
  expect(pane.queryByRole("checkbox")).toBeNull();
  expect(pane.queryByRole("button", { name: /Stop saving it/ })).toBeNull();
  await user.click(pane.getByRole("button", { name: "Set in code, line 7" }));
});

test("a value the code computes is shown as source, set in code, and jumps to its line", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn<EditFn>(async (code) => ({ code, steps: SAMPLE_UPGRADE_STEPS, problems: [] }));
  render(fieldsEditor(onEditStep, { initial: { selected: "agent:reviewer", problems: [] } }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(pane.queryByLabelText("Brief")).toBeNull();
  expect(pane.getByText(`f"Check {fix['answer']}"`)).toBeTruthy();
  await user.click(pane.getByRole("button", { name: "Set brief in code, line 8" }));
  expect(onEditStep).not.toHaveBeenCalled();
});

test("a refused field shows the daemon's reason and the text stays", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn<EditFn>(async () => {
    throw new Error("budget must be more than $0");
  });
  render(fieldsEditor(onEditStep));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  const budget = pane.getByLabelText("Budget");
  await user.clear(budget);
  await user.type(budget, "$0{enter}");
  expect((await pane.findByRole("alert")).textContent).toContain("budget must be more than $0");
  expect((screen.getByRole("textbox", { name: "Code of upgrade" }) as HTMLTextAreaElement).value).toBe(SAMPLE_UPGRADE_CODE);
  expect(screen.queryByText("1 change not saved")).toBeNull();
});

test("a code step has no fields, and without onEditStep the fields are not offered", () => {
  const { unmount } = render(fieldsEditor(vi.fn<EditFn>(), { initial: { selected: "code-1", problems: [] } }));
  const code = within(screen.getByRole("group", { name: "Selected step" }));
  expect(code.getByText("Runs")).toBeTruthy();
  expect(code.getByText(/plain Python, no model, free/)).toBeTruthy();
  expect(code.queryByText("Saved")).toBeNull();
  expect(screen.queryByLabelText("Brief")).toBeNull();
  unmount();
  render(fieldsEditor(vi.fn<EditFn>(), { onEditStep: undefined }));
  expect(screen.queryByLabelText("Brief")).toBeNull();
  expect(screen.getByRole("group", { name: "Selected step" }).textContent).toContain("Read only");
});

test("a step card says its kind in words, its repeat and its condition, and a group is a box with its count", () => {
  const steps = [
    { id: "a", kind: "step", title: "Check folder", lines: [12, 12] as [number, number], item: "golem", group: "parallel-1", group_title: "Both folders" },
    { id: "b", kind: "step", title: "Check folder", lines: [13, 13] as [number, number], item: "web", group: "parallel-1", group_title: "Both folders" },
    { id: "c", kind: "notify", title: "Tell me", lines: [17, 17] as [number, number], for_each: "f in folders", condition: "found", maybe: true },
  ];
  render(editor({ steps }));
  const items = within(screen.getByRole("list", { name: "Outline" })).getAllByRole("listitem");
  expect(items[0]!.textContent).toContain("these 2 run at the same time");
  expect(items[1]!.textContent).not.toContain("run at the same time");
  // Plain Python says no kind; the others say theirs, at the right.
  expect(items[0]!.textContent).not.toContain("Python");
  expect(items[2]!.textContent).toContain("Inbox");
  expect(items[2]!.textContent).not.toContain("found");
  expect(items[2]!.querySelector("[data-maybe]")).not.toBeNull();
  expect(items[2]!.textContent).toContain("↻ Once for each f in folders");
  expect(items[2]!.textContent).not.toContain("kind");
});

test("a row says what a step does and what it repeats, and an open one names the steps it needs as links", async () => {
  const user = userEvent.setup();
  const steps = [
    { id: "a", kind: "step", title: "Read the list", lines: [12, 12] as [number, number], does: "Reads the list." },
    { id: "b", kind: "step", title: "Save it", lines: [13, 14] as [number, number], does: "Saves each item.", for_each: "item in items", after: ["a"] },
  ];
  render(editor({ steps, initial: { selected: "b", view: "outline" } }));
  const row = screen.getByRole("button", { name: /Save it/ });
  expect(row.textContent).toContain("Saves each item.");
  expect(row.textContent).toContain("↻ Once for each item in items");
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  expect(screen.queryByRole("textbox", { name: "Code of pr_digest" })).toBeNull();
  await user.click(pane.getByRole("button", { name: "Read the list" }));
  expect(screen.getByRole("button", { name: /Read the list/ }).getAttribute("aria-expanded")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Show line 12 in the code" }));
  expect(screen.getByRole("textbox", { name: "Code of pr_digest" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Both" }).getAttribute("aria-pressed")).toBe("true");
});

test("Ask golem in an open step puts the cursor in the ask box", async () => {
  const user = userEvent.setup();
  render(editor({ onPropose: vi.fn<ProposeFn>(), onSave: async () => saved("h2"), initial: { selected: "s2", problems: [] } }));
  await user.click(within(screen.getByRole("group", { name: "Selected step" })).getByRole("button", { name: "Ask golem" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
});

const MINE = { model: null, now: "qwen3.5:9b", ready: true, note: null } as const;

test("the header says the workflow's model, and picking one writes it into @workflow as an unsaved edit", async () => {
  const user = userEvent.setup();
  const edited = SAMPLE_UPGRADE_CODE.replace("@workflow(", '@workflow(model="deepseek/chat", ');
  const onEditStep = vi.fn<EditFn>(async () => ({ code: edited, steps: SAMPLE_UPGRADE_STEPS, problems: [], workflow_model: { model: "deepseek/chat", now: "deepseek/chat", ready: true, note: null } }));
  render(fieldsEditor(onEditStep, { models: ["qwen3.5:9b", "deepseek/chat"], workflowModel: MINE }));
  const pill = screen.getByRole("button", { name: "Model of this workflow" });
  // The model is said once, by its short name, and "default" because the file writes none.
  expect(pill.textContent).toContain("Qwen3.5 9b");
  expect(pill.textContent).toContain("default");
  expect(pill.getAttribute("title")).toBe("qwen3.5:9b");
  await user.click(pill);
  expect(screen.getByText(/No model is written in the file/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "deepseek/chat" }));
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "@workflow", "model", "deepseek/chat"));
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Code of upgrade" }) as HTMLTextAreaElement).value).toBe(edited));
  const after = screen.getByRole("button", { name: "Model of this workflow" });
  expect(after.textContent).toContain("Chat");
  expect(after.textContent).not.toContain("default");
  expect(after.getAttribute("title")).toBe("deepseek/chat");
  expect(screen.getByText("1 change not saved")).toBeTruthy();
});

test("a model that is not set up here is said beside the pill and in the step's field", () => {
  const steps = SAMPLE_UPGRADE_STEPS.map((step) => (step.id === "agent:worker" ? { ...step, model: "gone/model", model_now: "gone/model", model_ready: false } : step));
  render(fieldsEditor(vi.fn<EditFn>(), { steps, workflowModel: { model: "gone/model", now: "gone/model", ready: false, note: "gone/model is not set up on this machine" } }));
  expect(screen.getByRole("button", { name: "Model of this workflow" }).textContent).toContain("not set up here");
  expect(screen.getByText(/gone\/model is not set up on this machine, so this step would stop/)).toBeTruthy();
});

test("choosing the workflow's model on a step removes its model=, and choosing the default in the header removes the decorator's", async () => {
  const user = userEvent.setup();
  const written = { model: "qwen3.5:9b", now: "qwen3.5:9b", ready: true, note: null };
  const onEditStep = vi.fn<EditFn>(async (code) => ({ code, steps: SAMPLE_UPGRADE_STEPS, problems: [], workflow_model: written }));
  render(fieldsEditor(onEditStep, { models: ["qwen3.5:9b"], workflowModel: written }));
  const pane = within(screen.getByRole("group", { name: "Selected step" }));
  const field = pane.getByLabelText("Model") as HTMLSelectElement;
  expect(Array.from(field.options)[0]?.textContent).toBe("The workflow's model");
  await user.selectOptions(field, "");
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "agent:worker", "model", null));
  await user.click(screen.getByRole("button", { name: "Model of this workflow" }));
  await user.click(screen.getByRole("button", { name: /golem's default model/ }));
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_UPGRADE_CODE, "@workflow", "model", null));
});
