import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import type { WorkflowOutlineStep, WorkflowStepInfo } from "../../../store/workflows.ts";
import { SAMPLE_FLOW_RUN_DONE } from "../run-sample.ts";
import { SAMPLE_DRAFT_STORIES, SAMPLE_DRAFT_STORIES_CODE, SAMPLE_DRAFT_STORIES_HASH, SAMPLE_DRAFT_STORIES_STEPS, WORKFLOWS_NOW } from "../sample.ts";
import { WorkflowDetail } from "../workflow-detail.tsx";
import { CHANGED_WORDS, NO_RUN_WORDS, OUTSIDE_WORDS } from "./try-step.tsx";

const SEND: WorkflowOutlineStep = { ...SAMPLE_DRAFT_STORIES_STEPS.find((step) => step.id === "stories")!, id: "send", kind: "tool", title: "Send the mail", key: "send:1", title_later: [], key_later: [], loop: null, next: [] };
const SENT: WorkflowStepInfo = { key: "send:1", kind: "tool", title: "Send the mail", status: "done", attempts: 1 };

function page(props: Partial<ComponentProps<typeof WorkflowDetail>> = {}) {
  return (
    <WorkflowDetail
      workflow={SAMPLE_DRAFT_STORIES}
      steps={[...SAMPLE_DRAFT_STORIES_STEPS, SEND]}
      code={SAMPLE_DRAFT_STORIES_CODE}
      codeHash={SAMPLE_DRAFT_STORIES_HASH}
      runs={[]}
      now={WORKFLOWS_NOW}
      onNavigate={() => {}}
      onStart={() => Promise.resolve()}
      initialEditor={{ problems: [], view: "outline" }}
      {...props}
    />
  );
}

const open = async (name: RegExp) => userEvent.click(screen.getByRole("button", { name }));

test("with an earlier run, Try this step starts the try of that step, by its key in that run", async () => {
  const onTry = vi.fn(() => Promise.resolve());
  render(page({ tryRun: { steps: SAMPLE_FLOW_RUN_DONE.steps, onTry } }));
  await open(/^Draft the stories/);
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  expect(onTry).toHaveBeenCalledTimes(1);
  expect(onTry).toHaveBeenCalledWith("stories");
  expect(screen.queryByText(NO_RUN_WORDS)).toBeNull();
});

test("a code step has no Try this step", async () => {
  render(page({ tryRun: { steps: SAMPLE_FLOW_RUN_DONE.steps, onTry: () => Promise.resolve() } }));
  await open(/^Check the answer/);
  expect(screen.queryByRole("button", { name: "Try this step" })).toBeNull();
});

test("with no earlier run the button is there, says why a try cannot start, and offers Run", async () => {
  const onTry = vi.fn(() => Promise.resolve());
  render(page({ tryRun: { steps: null, onTry } }));
  await open(/^Draft the stories/);
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  expect(onTry).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toContain(NO_RUN_WORDS);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("a step with an effect outside golem asks first, and only the answer starts the try", async () => {
  const onTry = vi.fn(() => Promise.resolve());
  render(page({ tryRun: { steps: [...SAMPLE_FLOW_RUN_DONE.steps, SENT], onTry } }));
  await open(/^Send the mail/);
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  expect(screen.getByRole("alertdialog").textContent).toContain(OUTSIDE_WORDS);
  expect(onTry).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onTry).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  await userEvent.click(screen.getByRole("button", { name: "Do it again" }));
  expect(onTry).toHaveBeenCalledWith("send:1");
});

test("a model step with a key= is not asked: the key only names it", async () => {
  const onTry = vi.fn(() => Promise.resolve());
  render(page({ tryRun: { steps: SAMPLE_FLOW_RUN_DONE.steps, onTry } }));
  await open(/^Draft the stories/);
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(onTry).toHaveBeenCalled();
});

test("the daemon's reason is shown when the try is refused", async () => {
  const onTry = vi.fn(() => Promise.reject(new Error("the code before Draft the stories changed since that run (above line 17)")));
  render(page({ tryRun: { steps: SAMPLE_FLOW_RUN_DONE.steps, onTry } }));
  await open(/^Draft the stories/);
  await userEvent.click(screen.getByRole("button", { name: "Try this step" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("the code before Draft the stories changed since that run"));
});

test("a try that started on changed code says so on the followed run, and nothing blocks it", () => {
  const changed = { ...SAMPLE_FLOW_RUN_DONE, run: { ...SAMPLE_FLOW_RUN_DONE.run, only_step: true, from_run: { workflow_run_id: "wr_old", step_key: "stories", step_title: "Draft the stories", step_number: 2, file_changed: true } } };
  const { unmount } = render(page({ followed: changed }));
  expect(screen.getByText(CHANGED_WORDS)).toBeTruthy();
  unmount();
  render(page({ followed: { ...changed, run: { ...changed.run, from_run: { ...changed.run.from_run, file_changed: false } } } }));
  expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
});
