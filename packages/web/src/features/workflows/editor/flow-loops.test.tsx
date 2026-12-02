import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { SAMPLE_DRAFT_STORIES, SAMPLE_DRAFT_STORIES_CODE, SAMPLE_DRAFT_STORIES_HASH, SAMPLE_DRAFT_STORIES_STEPS } from "../sample.ts";
import { WorkflowEditor, type WorkflowEditorProps } from "./workflow-editor.tsx";

function editor(props: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_DRAFT_STORIES} steps={SAMPLE_DRAFT_STORIES_STEPS} code={SAMPLE_DRAFT_STORIES_CODE} codeHash={SAMPLE_DRAFT_STORIES_HASH} {...props} />;
}

test("the sample steps start on the lines of the sample code", () => {
  const lines = SAMPLE_DRAFT_STORIES_CODE.split("\n");
  const at = (id: string) => lines[(SAMPLE_DRAFT_STORIES_STEPS.find((step) => step.id === id)!.lines[0] as number) - 1]!.trim();
  expect(at("code-1")).toContain("Input.model_validate");
  expect(at("stories")).toContain("run.llm(");
  expect(at("code-2")).toContain("wrong = problems");
  expect(at("end:finish")).toContain("return Output");
  expect(at("end:give-up")).toContain("raise ValueError");
});

test("steps that share a loop sit in one frame with its title, and no step says once for each attempt", () => {
  render(editor({ initial: { view: "outline" } }));
  const frame = screen.getByRole("list", { name: "Up to 2 tries" });
  expect(within(frame).getAllByRole("listitem")).toHaveLength(2);
  expect(within(frame).getByRole("button", { name: /Draft the stories/ })).toBeTruthy();
  expect(within(frame).getByRole("button", { name: /Check the answer/ })).toBeTruthy();
  expect(within(frame).queryByRole("button", { name: /^Finish/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Up to 2 tries" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Outline" }).textContent).not.toContain("Once for each attempt");
});

test("Finish says Result, Give up says Error and what it says, and each mark has its tint", () => {
  render(editor({ initial: { view: "outline" } }));
  const finish = screen.getByRole("button", { name: /^Finish/ });
  // An end says nothing at the right of its row: the mark and the name are enough.
  expect(finish.textContent).not.toContain("Result");
  expect(finish.querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("finish");
  const giveUp = screen.getByRole("button", { name: /^Give up/ });
  expect(giveUp.textContent).not.toContain("Error");
  expect(giveUp.textContent).toContain("the stories do not fit the schema");
  expect(giveUp.querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("fail");
  expect(screen.getByRole("button", { name: /Draft the stories/ }).querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("model");
  expect(screen.getByRole("button", { name: /Take the inputs/ }).querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("plain");
  expect(screen.getByRole("button", { name: /Take the inputs/ }).querySelector("svg")).not.toBeNull();
});

test("what happens next reads as quiet lines under a step", () => {
  render(editor({ initial: { view: "outline" } }));
  const check = screen.getByRole("button", { name: /Check the answer/ });
  expect(check.textContent).toContain("not wrong → Finish");
  expect(check.textContent).toContain("Otherwise → next try");
  expect(screen.getByRole("button", { name: /Draft the stories/ }).textContent).toContain("An error → next try");
});

test("an open step with a later title says what it is then called", () => {
  render(editor({ initial: { view: "outline", selected: "stories" } }));
  const pane = screen.getByRole("group", { name: "Selected step" });
  expect(within(pane).getByText("On a later try")).toBeTruthy();
  expect(pane.textContent).toContain("The step is then called “Draft the stories again”.");
});

test("a click on the loop's head bands its lines in the code, and a second click lets go", async () => {
  const user = userEvent.setup();
  render(editor({ initial: { view: "both" } }));
  expect(screen.queryAllByTestId("code-editor-bands")[0]!.children).toHaveLength(0);
  const head = screen.getByRole("button", { name: "Up to 2 tries" });
  await user.click(head);
  expect(head.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("code-editor-bands").children).toHaveLength(1);
  await user.click(head);
  expect(screen.getByTestId("code-editor-bands").children).toHaveLength(0);
});

test("Code only names each step beside its line, typing still works, and a click on a name opens the step in both", async () => {
  const user = userEvent.setup();
  render(editor({ initial: { view: "code" }, onSave: () => Promise.reject(new Error("not here")) }));
  const names = screen.getAllByRole("button", { name: /^Step / });
  expect(names.map((name) => name.textContent)).toEqual(["Take the inputs · Code", "Draft the stories · Model call", "Check the answer · Code", "Finish · Result", "Give up · Error"]);
  const box = screen.getByRole("textbox", { name: "Code of draft_stories" }) as HTMLTextAreaElement;
  expect(box.value).toBe(SAMPLE_DRAFT_STORIES_CODE);
  await user.type(box, "x");
  expect(box.value).toHaveLength(SAMPLE_DRAFT_STORIES_CODE.length + 1);
  expect(box.value).toContain("x");
  await user.click(screen.getByRole("button", { name: /^Step Check the answer/ }));
  expect(screen.getByRole("button", { name: /^Check the answer/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryAllByRole("button", { name: /^Step / })).toHaveLength(0);
});
