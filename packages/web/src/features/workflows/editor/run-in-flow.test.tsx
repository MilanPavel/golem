import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import { outlineStepOf } from "../last-run.tsx";
import { SAMPLE_FLOW_RUN_DONE, SAMPLE_FLOW_RUN_FAILED, SAMPLE_FLOW_RUN_RETRY, SAMPLE_FLOW_RUN_RUNNING, type SampleFollowedRun } from "../run-sample.ts";
import { SAMPLE_DRAFT_STORIES, SAMPLE_DRAFT_STORIES_CODE, SAMPLE_DRAFT_STORIES_HASH, SAMPLE_DRAFT_STORIES_STEPS, WORKFLOWS_NOW } from "../sample.ts";
import { WorkflowDetail } from "../workflow-detail.tsx";
import { matchSteps, nowWords } from "./run-follow.ts";

function page(followed: SampleFollowedRun | null, props: Partial<ComponentProps<typeof WorkflowDetail>> = {}) {
  return (
    <WorkflowDetail
      workflow={SAMPLE_DRAFT_STORIES}
      steps={SAMPLE_DRAFT_STORIES_STEPS}
      code={SAMPLE_DRAFT_STORIES_CODE}
      codeHash={SAMPLE_DRAFT_STORIES_HASH}
      runs={[]}
      now={WORKFLOWS_NOW}
      onNavigate={() => {}}
      onStart={() => Promise.resolve()}
      onClear={() => {}}
      followed={followed}
      initialEditor={{ problems: [], view: "outline" }}
      {...props}
    />
  );
}

const row = (name: RegExp) => screen.getByRole("button", { name }).closest("li")!;

test("the steps of a run are matched to the outline, a step the code renames on a later try too", () => {
  const draft = SAMPLE_DRAFT_STORIES_STEPS.find((step) => step.id === "stories")!;
  expect(outlineStepOf(SAMPLE_DRAFT_STORIES_STEPS, { key: "stories_again", title: "Draft the stories again", kind: "llm" })).toBe(draft);
  const matches = matchSteps(SAMPLE_DRAFT_STORIES_STEPS, SAMPLE_FLOW_RUN_DONE.steps);
  expect(matches.get("stories")?.map((one) => one.key)).toEqual(["stories", "stories_again"]);
  expect(matches.get("code-2")?.map((one) => one.key)).toEqual(["check", "check_2"]);
  expect(nowWords(SAMPLE_DRAFT_STORIES_STEPS, SAMPLE_FLOW_RUN_RETRY.steps)).toBe("Draft the stories again · try 2 of 2");
});

test("at rest the page shows no run line, no result, and Run…", () => {
  render(page(null));
  expect(screen.queryByRole("group", { name: "The run on the path" })).toBeNull();
  expect(screen.queryByRole("group", { name: "The run" })).toBeNull();
  expect(screen.getByRole("button", { name: "Run…" })).toBeTruthy();
});

test("a run that goes: one line says what it does, Run reads Stop, the rail fills, the working step is lit and holds the golem, nothing is dimmed", () => {
  const { container } = render(page(SAMPLE_FLOW_RUN_RUNNING, { onStop: () => Promise.resolve(), stats: { runs: [], steps: [], usual: { duration_ms: 420000, cost_usd: 0.3, of: 4 } } }));
  const line = screen.getByRole("group", { name: "The run on the path" });
  expect(line.textContent).toContain("A run is on.");
  expect(line.textContent).toContain("about 7 min as a rule");
  expect(screen.queryByRole("progressbar", { name: "Steps done" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Run…" })).toBeNull();
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(within(line).queryByRole("button", { name: "Clear" })).toBeNull();
  expect(row(/^Draft the stories/).querySelector("[data-lit]")).not.toBeNull();
  // The working step holds the small golem in place of its icon; the one before it has a tick; the rail below it is clay.
  const working = row(/^Draft the stories/).querySelector('[data-path="working"]')!;
  expect(working.querySelector('svg[data-state="thinking"]')).not.toBeNull();
  expect(row(/^Take the inputs/).querySelector('[data-path="done"]')).not.toBeNull();
  expect(row(/^Take the inputs/).querySelector('[data-rail="live"]')).not.toBeNull();
  expect(container.querySelector(".opacity-60")).toBeNull();
  expect(row(/^Check the answer/).textContent).not.toContain("Not reached");
  // The model's box says which try, which model, and the end of the text so far, in a polite live region.
  const box = screen.getByRole("group", { name: "Try 1 · claude-haiku-5-5 is writing" });
  expect(within(box).getByLabelText("The text so far").getAttribute("aria-live")).toBe("polite");
  expect(box.textContent).toContain("Cut the nightly build from 40 to 12 minutes");
});

test("a second try keeps one line for the first and a box for the second, and the loop's head shows the try", () => {
  render(page(SAMPLE_FLOW_RUN_RETRY));
  expect(screen.getByRole("group", { name: "The run on the path" }).textContent).toContain("A run is on.");
  expect(screen.getByRole("img", { name: "Try 2 of 2" })).toBeTruthy();
  const draft = screen.getByRole("list", { name: "What the run did in Draft the stories" });
  expect(within(draft).getAllByRole("listitem")).toHaveLength(1);
  expect(draft.textContent).toContain("Try 1");
  expect(draft.textContent).toContain("4 stories");
  expect(draft.textContent).toContain("$0.002");
  expect(screen.getByRole("group", { name: "Try 2 · claude-haiku-5-5 is writing" })).toBeTruthy();
  const check = screen.getByRole("list", { name: "What the run did in Check the answer" });
  expect(check.textContent).toContain("Try 1 · 1 problem");
});

test("a run that is done says what it took and cost, shows the result under the flow, and has Open the run, Run again and Clear", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const onClear = vi.fn();
  render(page(SAMPLE_FLOW_RUN_DONE, { onNavigate, onClear }));
  const line = screen.getByRole("status", { name: "The run on the path" });
  expect(line.textContent).toContain("This run");
  expect(line.textContent).toContain("finished");
  expect(line.textContent).toContain("4 new stories, 6 asks");
  expect(line.textContent).toContain("$0.004");
  // One line for each try of a step that ran twice, not one row each.
  expect(within(screen.getByRole("list", { name: "What the run did in Draft the stories" })).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /^Draft the stories/ })).toHaveLength(1);
  expect(row(/^Finish/).textContent).not.toContain("Not reached");
  expect(row(/^Give up/).textContent).toContain("Not reached");
  expect(row(/^Draft the stories/).querySelector('[data-path="done"]')).not.toBeNull();
  const result = screen.getByRole("region", { name: "Result of the run" });
  await user.click(within(result).getByRole("button", { name: "Open the run ↗" }));
  expect(onNavigate).toHaveBeenCalledWith("/runs/wr_stories");
  await user.click(within(result).getByRole("button", { name: "Run again" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(within(line).getByRole("button", { name: "Clear" }));
  expect(onClear).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Run…" })).toBeTruthy();
});

test("a run that failed says it failed with the first line of the error, and the step says why in one line", () => {
  render(page(SAMPLE_FLOW_RUN_FAILED));
  const line = screen.getByRole("status", { name: "The run on the path" });
  expect(line.textContent).toContain("failed");
  expect(line.textContent).toContain("the model did not answer in time");
  const draft = screen.getByRole("list", { name: "What the run did in Draft the stories" });
  expect(draft.textContent).toContain("Try 2 · the model did not answer in time");
  expect(draft.textContent).not.toContain("Ask again");
  expect(row(/^Draft the stories/).querySelector('[data-tone="fail"]')).not.toBeNull();
  expect(screen.queryByRole("region", { name: "Result of the run" })).toBeNull();
});

test("Stop calls the stop, and says why when it did not work", async () => {
  const user = userEvent.setup();
  const onStop = vi.fn(() => Promise.reject(new Error("The daemon did not answer.")));
  render(page(SAMPLE_FLOW_RUN_RUNNING, { onStop }));
  await user.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(onStop).toHaveBeenCalled());
  expect((await screen.findByRole("alert")).textContent).toContain("The daemon did not answer.");
});
