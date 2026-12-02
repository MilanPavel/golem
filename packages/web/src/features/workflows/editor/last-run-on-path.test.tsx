import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import type { WorkflowStatsResult } from "../../../store/workflows.ts";
import { SAMPLE_FLOW_RUN_DONE, SAMPLE_FLOW_RUN_FAILED, SAMPLE_FLOW_RUN_RUNNING } from "../run-sample.ts";
import { SAMPLE_DRAFT_STORIES, SAMPLE_DRAFT_STORIES_CODE, SAMPLE_DRAFT_STORIES_HASH, SAMPLE_DRAFT_STORIES_STEPS, WORKFLOWS_NOW } from "../sample.ts";
import { WorkflowDetail } from "../workflow-detail.tsx";
import { pathState, travelled, usualByStep, whenRan } from "./run-path.ts";
import { matchSteps } from "./run-follow.ts";

const stat = (id: string, status: "done" | "failed" | "cancelled", extra: { started_at?: string; duration_ms?: number } = {}) => ({ workflow_run_id: id, status, started_at: new Date(WORKFLOWS_NOW - 3600_000).toISOString(), duration_ms: 60_000, ...extra });

const STATS: WorkflowStatsResult = {
  runs: [stat("wr_1", "done"), stat("wr_2", "cancelled", { duration_ms: 30_000 }), stat("wr_stories", "failed", { duration_ms: 21 * 60_000 })],
  usual: { duration_ms: 420_000, cost_usd: 0.3, of: 1 },
  steps: [
    { key: "stories", kind: "llm", title: "Draft the stories", usual_ms: 180_000 },
    { key: "code-2", kind: "step", title: "Check the answer", usual_ms: null },
  ],
};

function page(props: Partial<ComponentProps<typeof WorkflowDetail>> = {}) {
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
      initialEditor={{ problems: [], view: "outline" }}
      stats={STATS}
      {...props}
    />
  );
}

const row = (name: RegExp) => screen.getByRole("button", { name }).closest("li")!;

test("a workflow whose last run failed shows where and why without a click", () => {
  render(page({ past: SAMPLE_FLOW_RUN_FAILED }));
  const line = screen.getByRole("status", { name: "The run on the path" });
  expect(line.textContent).toContain("On the path: the last run");
  expect(line.textContent).toContain("failed after");
  // The step it got to is red and says the first line of its error; the step before it has a tick; the rail is coloured as far as it got.
  const failed = row(/^Draft the stories/);
  expect(failed.querySelector('[data-tone="fail"]')).not.toBeNull();
  expect(failed.textContent).toContain("the model did not answer in time");
  expect(failed.textContent).not.toContain("Ask again");
  expect(row(/^Take the inputs/).querySelector('[data-path="done"]')).not.toBeNull();
  expect(row(/^Take the inputs/).querySelector('[data-rail="quiet"]')).not.toBeNull();
  expect(failed.querySelector('[data-rail="quiet"]')).toBeNull();
  // A step it did not reach is as it is at rest: not dimmed, no note.
  const todo = row(/^Give up/);
  expect(todo.querySelector("[data-path]")).toBeNull();
  expect(todo.className + todo.innerHTML).not.toContain("opacity-60");
  expect(todo.textContent).not.toContain("Not reached");
  // It is the quiet form: no box of text, no result box, no golem.
  expect(screen.queryByRole("region", { name: "Result of the run" })).toBeNull();
  expect(document.querySelector('[data-path="working"]')).toBeNull();
});

test("the last run finished: ticks, one line of what each step gave with its time, and the rail whole", () => {
  render(page({ past: SAMPLE_FLOW_RUN_DONE }));
  expect(screen.getByRole("status", { name: "The run on the path" }).textContent).toContain("finished in");
  expect(row(/^Draft the stories/).querySelector('[data-path="done"]')).not.toBeNull();
  expect(screen.getByRole("list", { name: "What the run did in Draft the stories" }).textContent).toContain("4 stories");
  expect(screen.queryByRole("region", { name: "Result of the run" })).toBeNull();
});

test("Show the plain flow takes the run off the path, and Show the last run on the path puts it back", async () => {
  const user = userEvent.setup();
  const { container } = render(page({ past: SAMPLE_FLOW_RUN_FAILED }));
  await user.click(screen.getByRole("button", { name: "Show the plain flow" }));
  expect(container.querySelector("[data-path]")).toBeNull();
  expect(container.querySelector("[data-rail=quiet]")).toBeNull();
  expect(screen.getByRole("status", { name: "The plain flow" }).textContent).toContain("The plain flow");
  await user.click(screen.getByRole("button", { name: "Show the last run on the path" }));
  expect(container.querySelector('[data-path="failed"]')).not.toBeNull();
});

test("the header shows the last runs as bars, oldest at the left, each with a name; the one on the path is pressed", () => {
  render(page({ past: SAMPLE_FLOW_RUN_FAILED, onPickRun: () => {} }));
  const group = screen.getByRole("group", { name: "The last runs" });
  expect(group.textContent).toContain("Last 3 runs");
  const bars = within(group).getAllByRole("button");
  expect(bars.map((bar) => bar.getAttribute("aria-label")?.split(" · ")[0])).toEqual(["Finished", "Stopped", "Failed"]);
  expect(bars[2]!.getAttribute("aria-label")).toContain("21 min");
  expect(bars[2]!.getAttribute("title")).toBe(bars[2]!.getAttribute("aria-label"));
  expect(bars.map((bar) => bar.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
  expect(bars[2]!.className).toContain("ring-2");
  expect(bars[0]!.querySelector("i")!.className).toContain("bg-allow");
  expect(bars[1]!.querySelector("i")!.className).toContain("bg-faint");
  expect(bars[2]!.querySelector("i")!.className).toContain("bg-deny");
});

test("a bar picks its run: the page asks for it, and the line names it as a run, not the last", async () => {
  const user = userEvent.setup();
  const onPickRun = vi.fn();
  const view = render(page({ past: SAMPLE_FLOW_RUN_FAILED, onPickRun }));
  await user.click(within(screen.getByRole("group", { name: "The last runs" })).getAllByRole("button")[0]!);
  expect(onPickRun).toHaveBeenCalledWith("wr_1");
  view.rerender(page({ past: SAMPLE_FLOW_RUN_DONE, pastPicked: true, onPickRun }));
  expect(screen.getByRole("status", { name: "The run on the path" }).textContent).toContain("On the path: the run");
  expect(screen.getByRole("status", { name: "The run on the path" }).textContent).not.toContain("the last run");
});

test("a bar picked while the plain flow is shown draws that run again", async () => {
  const user = userEvent.setup();
  const { container } = render(page({ past: SAMPLE_FLOW_RUN_FAILED, onPickRun: () => {} }));
  await user.click(screen.getByRole("button", { name: "Show the plain flow" }));
  expect(container.querySelector("[data-path]")).toBeNull();
  await user.click(within(screen.getByRole("group", { name: "The last runs" })).getAllByRole("button")[0]!);
  expect(container.querySelector("[data-path]")).not.toBeNull();
});

test("no more than twelve bars are drawn, the newest twelve", () => {
  const runs = Array.from({ length: 15 }, (_, at) => stat(`wr_${at}`, "done"));
  render(page({ stats: { runs, steps: [], usual: null } }));
  const bars = within(screen.getByRole("group", { name: "The last runs" })).getAllByRole("button");
  expect(bars).toHaveLength(12);
});

test("a run that goes adds a clay bar at the right, and the bars of the past stay", () => {
  render(page({ followed: SAMPLE_FLOW_RUN_RUNNING, onStop: () => Promise.resolve() }));
  const group = screen.getByRole("group", { name: "The last runs" });
  const own = within(group).getByRole("img", { name: /^This run: Running/ });
  expect(own.querySelector("i")!.className).toContain("bg-clay");
  expect(own.nextElementSibling).toBeNull();
  expect(within(group).getAllByRole("button")).toHaveLength(2);
});

test("a step says how long it usually takes, and nothing when no number is known", () => {
  render(page());
  expect(row(/^Draft the stories/).textContent).toContain("usually 3 min");
  expect(row(/^Check the answer/).textContent).not.toContain("usually");
  expect(row(/^Take the inputs/).textContent).not.toContain("usually");
});

test("never run: no bars, no run on the path, and a line that says so", () => {
  const { container } = render(page({ stats: { runs: [], steps: [], usual: null } }));
  expect(screen.queryByRole("group", { name: "The last runs" })).toBeNull();
  expect(screen.getByRole("status", { name: "Nothing has run" }).textContent).toContain("Nothing has run yet");
  expect(container.querySelector("[data-path]")).toBeNull();
});

test("everything the old strip offered is still there: the state, the time and cost, Open the run, Clear and the changed-file notice", async () => {
  const user = userEvent.setup();
  const onClear = vi.fn();
  const onNavigate = vi.fn();
  const changed = { ...SAMPLE_FLOW_RUN_DONE, run: { ...SAMPLE_FLOW_RUN_DONE.run, only_step: true, from_run: { workflow_run_id: "wr_before", step_key: "stories", step_number: 2, step_title: "Draft the stories", file_changed: true } } };
  render(page({ followed: changed, onClear, onNavigate, initialEditor: { problems: [], view: "both" } }));
  const line = screen.getByRole("status", { name: "The run on the path" });
  expect(line.textContent).toMatch(/finished.*\$0\.004/);
  // In the Both view the golem's card is not there, so the line has the way to the run.
  await user.click(within(line).getByRole("button", { name: "Open the run ↗" }));
  expect(onNavigate).toHaveBeenCalledWith("/runs/wr_stories");
  await user.click(within(line).getByRole("button", { name: "Clear" }));
  expect(onClear).toHaveBeenCalled();
  expect(screen.getAllByRole("status").some((node) => /code changed|changed/i.test(node.textContent ?? ""))).toBe(true);
});

test("a run that goes in the Flow view has Open the run in the golem's card, not twice", () => {
  render(page({ followed: SAMPLE_FLOW_RUN_RUNNING, onStop: () => Promise.resolve() }));
  expect(screen.getAllByRole("button", { name: "Open the run ↗" })).toHaveLength(1);
  expect(within(screen.getByRole("group", { name: "golem" })).getByRole("button", { name: "Open the run ↗" })).toBeTruthy();
});

test("the flow and the golem's card are a pair: the flow column is as wide as its content, not the wide stage", () => {
  const { container } = render(page({ past: SAMPLE_FLOW_RUN_FAILED }));
  expect(container.querySelector(".lg\\:max-w-flow-stage")).toBeNull();
  expect(container.querySelector(".lg\\:max-w-flow")).not.toBeNull();
  expect(container.querySelector(".lg\\:gap-8")).not.toBeNull();
});

test("the rail and the golem hold still with reduced motion", () => {
  const { container } = render(page({ followed: SAMPLE_FLOW_RUN_RUNNING }));
  expect(container.querySelector("[data-rail]")!.className).toContain("motion-reduce:transition-none");
  expect(container.querySelector(".pixel-golem-walk")).not.toBeNull();
});

test("the helpers: the state of a step, the rail, the usual time and the time of a run", () => {
  expect(pathState([])).toBe("none");
  expect(pathState([{ status: "done" }, { status: "failed" }])).toBe("failed");
  expect(pathState([{ status: "running" }])).toBe("working");
  expect(pathState([{ status: "skipped" }])).toBe("none");
  expect(pathState([{ status: "done" }, { status: "done" }])).toBe("done");
  const matches = matchSteps(SAMPLE_DRAFT_STORIES_STEPS, SAMPLE_FLOW_RUN_FAILED.steps);
  expect(travelled(SAMPLE_DRAFT_STORIES_STEPS, matches, 0)).toBe(true);
  expect(travelled(SAMPLE_DRAFT_STORIES_STEPS, matches, 1)).toBe(false);
  expect(travelled(SAMPLE_DRAFT_STORIES_STEPS, matches, 3)).toBe(false);
  expect([...usualByStep(SAMPLE_DRAFT_STORIES_STEPS, STATS)]).toEqual([["stories", 180_000]]);
  const morning = new Date(2026, 11, 2, 5, 46).toISOString();
  const now = new Date(2026, 11, 2, 12, 0).getTime();
  expect(whenRan(morning, now)).toBe("today 05:46");
  expect(whenRan(new Date(2026, 11, 1, 18, 2).toISOString(), now)).toBe("yesterday 18:02");
  expect(whenRan(new Date(2026, 10, 20, 9, 5).toISOString(), now)).toBe("20 Nov 09:05");
  expect(whenRan(null, now)).toBe("");
});
