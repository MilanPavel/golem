import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { expect, test, vi } from "vitest";
import type { WorkflowStatsResult } from "../../../store/workflows.ts";
import { SAMPLE_FLOW_RUN_DONE, SAMPLE_FLOW_RUN_FAILED, SAMPLE_FLOW_RUN_RUNNING } from "../run-sample.ts";
import { SAMPLE_DRAFT_STORIES_STEPS, SAMPLE_NO_STATS, SAMPLE_PR_DIGEST, SAMPLE_PR_DIGEST_CODE, SAMPLE_PR_DIGEST_FAILED_RUN, SAMPLE_PR_DIGEST_HASH, SAMPLE_PR_DIGEST_LAST_RUN, SAMPLE_PR_DIGEST_STATS, SAMPLE_PR_DIGEST_STATS_FAILED, SAMPLE_PR_DIGEST_STEPS, WORKFLOWS_NOW } from "../sample.ts";
import { cardState, firstSentence, GolemCard, usualWords, type GolemCardProps } from "./golem-card.tsx";
import { WorkflowEditor, type WorkflowEditorProps } from "./workflow-editor.tsx";

const DESCRIPTION = "One line for each open pull request, checked by you, then a notice. It runs on demand.";

function card(props: Partial<GolemCardProps> = {}) {
  return <GolemCard description={DESCRIPTION} outline={SAMPLE_PR_DIGEST_STEPS} onAsk={() => {}} {...props} />;
}

const followed = (sample: typeof SAMPLE_FLOW_RUN_DONE) => ({ ...sample, now: WORKFLOWS_NOW });
const scene = (container: HTMLElement) => container.querySelector("svg[data-scene]")?.getAttribute("data-scene");

test("resting: the description's first sentence, what a run usually takes and costs, and the ask chips with the main one first", () => {
  const { container } = render(card({ lastRun: SAMPLE_PR_DIGEST_LAST_RUN, stats: SAMPLE_PR_DIGEST_STATS }));
  const group = within(screen.getByRole("group", { name: "golem" }));
  expect(group.getByText("golem")).toBeTruthy();
  expect(group.getByText("One line for each open pull request, checked by you, then a notice.")).toBeTruthy();
  expect(group.queryByText(/It runs on demand/)).toBeNull();
  expect(group.getByText("About 7 min and $0.31 a run")).toBeTruthy();
  expect(scene(container)).toBe("read");
  expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual(["Explain it", "Make it cheaper", "What can go wrong?"]);
  // The scene is decoration.
  expect(container.querySelector("svg[data-scene]")?.getAttribute("aria-hidden")).toBe("true");
});

test("with no finished run the usual time and cost are left out", () => {
  render(card({ lastRun: SAMPLE_PR_DIGEST_LAST_RUN, stats: { runs: [], usual: null, steps: [] } satisfies WorkflowStatsResult }));
  expect(screen.queryByText(/a run$/)).toBeNull();
  expect(usualWords({ usual: { duration_ms: null, cost_usd: 0.31, of: 2 } })).toBe("About $0.31 a run");
  expect(usualWords({ usual: null })).toBe("");
  expect(firstSentence("Checks the repo. Then tells you.")).toBe("Checks the repo.");
  expect(firstSentence("No full stop")).toBe("No full stop");
});

test("last run failed: the step and when in the deny colour, the first line of the error, and what went through", () => {
  const { container } = render(card({ lastRun: SAMPLE_PR_DIGEST_FAILED_RUN, stats: SAMPLE_PR_DIGEST_STATS_FAILED, onRunFrom: () => Promise.resolve() }));
  const group = within(screen.getByRole("group", { name: "golem" }));
  const first = group.getByText(/The last run failed at/);
  expect(first.textContent).toBe("The last run failed at Summarise each pull request, today 9:05.");
  expect(first.className).toContain("text-deny");
  expect(group.getByText("The model did not answer in time.")).toBeTruthy();
  expect(group.getByText("Everything before it went through.")).toBeTruthy();
  expect(scene(container)).toBe("puzzled");
  expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual(["Why did it fail?", "Run again from that step", "Explain it"]);
});

test("a run that goes: where it is, the time so far, Stop the run and Open the run; the scene is away", async () => {
  const user = userEvent.setup();
  const onStop = vi.fn();
  const onOpenRun = vi.fn();
  const { container } = render(card({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_RUNNING), onStop, onOpenRun }));
  const group = within(screen.getByRole("group", { name: "golem" }));
  expect(group.getByText(/^I am on/).textContent).toMatch(/^I am on Draft the stories · try 1 of 2, step \d of \d\./);
  expect(group.getByText(/so far$/)).toBeTruthy();
  expect(scene(container)).toBe("away");
  await user.click(group.getByRole("button", { name: "Stop the run" }));
  expect(onStop).toHaveBeenCalledTimes(1);
  await user.click(group.getByRole("button", { name: "Open the run ↗" }));
  expect(onOpenRun).toHaveBeenCalledWith(SAMPLE_FLOW_RUN_RUNNING.run.workflow_run_id);
});

test("while the run is being stopped the button says so", () => {
  render(card({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_RUNNING), onStop: () => {}, stopping: true }));
  expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
});

test("a run that is done: Done, its result in one line, Open the result and Run again; the scene cheers", async () => {
  const user = userEvent.setup();
  const onRun = vi.fn();
  const { container } = render(card({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_DONE), onRun, onOpenRun: () => {} }));
  const group = within(screen.getByRole("group", { name: "golem" }));
  expect(group.getByText("Done. Here is what came out.")).toBeTruthy();
  expect(scene(container)).toBe("cheer");
  expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual(["Open the result ↗", "Run again"]);
  await user.click(group.getByRole("button", { name: "Run again" }));
  expect(onRun).toHaveBeenCalledTimes(1);
});

test("a run that was never made: it says so, quotes the description and offers Run it once; the scene sleeps", async () => {
  const user = userEvent.setup();
  const onRun = vi.fn();
  const { container } = render(card({ lastRun: null, stats: SAMPLE_NO_STATS, onRun }));
  const group = within(screen.getByRole("group", { name: "golem" }));
  expect(group.getByText(/^This one has never run\. I have read the code: one line for each open pull request/)).toBeTruthy();
  expect(scene(container)).toBe("sleep");
  await user.click(group.getByRole("button", { name: "Run it once" }));
  expect(onRun).toHaveBeenCalledTimes(1);
});

test("the states come from what the page knows, and no model is asked", () => {
  const steps = SAMPLE_PR_DIGEST_STEPS;
  expect(cardState({ outline: steps }).kind).toBe("well");
  expect(cardState({ outline: steps, lastRun: SAMPLE_PR_DIGEST_LAST_RUN, stats: SAMPLE_PR_DIGEST_STATS }).kind).toBe("well");
  expect(cardState({ outline: steps, lastRun: null, stats: SAMPLE_NO_STATS }).kind).toBe("never");
  expect(cardState({ outline: steps, lastRun: SAMPLE_PR_DIGEST_FAILED_RUN }).kind).toBe("failed");
  expect(cardState({ outline: steps, stats: { runs: [{ workflow_run_id: "w", status: "cancelled" }] } }).kind).toBe("stopped");
  expect(cardState({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_RUNNING) }).kind).toBe("away");
  expect(cardState({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_DONE) }).kind).toBe("done");
  expect(cardState({ outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_FAILED), lastRun: SAMPLE_PR_DIGEST_LAST_RUN }).kind).toBe("failed");
});

test("a stopped last run says where it got to", () => {
  render(card({ lastRun: { ...SAMPLE_PR_DIGEST_LAST_RUN, steps: SAMPLE_PR_DIGEST_LAST_RUN.steps.slice(0, 1) }, stats: { runs: [{ workflow_run_id: "w", status: "cancelled" }], usual: null, steps: [] }, onRunFrom: () => Promise.resolve() }));
  expect(screen.getByText(/The last run was stopped\. It got to/).textContent).toContain("List the pull requests");
  expect(screen.getByRole("button", { name: "Run again from that step" })).toBeTruthy();
});

test("a chip asks with its own words, and a chip that cannot be used says why instead of being off", async () => {
  const user = userEvent.setup();
  const onAsk = vi.fn();
  render(card({ lastRun: SAMPLE_PR_DIGEST_FAILED_RUN, stats: SAMPLE_PR_DIGEST_STATS_FAILED, onAsk }));
  await user.click(screen.getByRole("button", { name: "Why did it fail?" }));
  expect(onAsk).toHaveBeenCalledWith('why did the last run fail at "Summarise each pull request"?', "Why did it fail?");
  // Without a way to start again from a step, that chip is not shown; none is shown but off.
  expect(screen.queryByRole("button", { name: "Run again from that step" })).toBeNull();
  for (const button of screen.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(false);
});

test("Run again from that step starts from the failed step and shows the daemon's reason when it is refused", async () => {
  const user = userEvent.setup();
  const onRunFrom = vi.fn().mockRejectedValue(new Error("The run is gone."));
  render(card({ lastRun: SAMPLE_PR_DIGEST_FAILED_RUN, stats: SAMPLE_PR_DIGEST_STATS_FAILED, onRunFrom }));
  await user.click(screen.getByRole("button", { name: "Run again from that step" }));
  expect(onRunFrom).toHaveBeenCalledWith("summarise:1912");
  expect((await screen.findByRole("alert")).textContent).toContain("The run is gone.");
  expect((screen.getByRole("button", { name: "Run again from that step" }) as HTMLButtonElement).disabled).toBe(false);
});

test("while golem is on a question the card says so", () => {
  render(card({ lastRun: SAMPLE_PR_DIGEST_LAST_RUN, stats: SAMPLE_PR_DIGEST_STATS, asking: true }));
  expect(screen.getByText(/golem is on your question/)).toBeTruthy();
});

test("the card has no accessibility violations in any state", async () => {
  const states: Partial<GolemCardProps>[] = [
    { lastRun: SAMPLE_PR_DIGEST_LAST_RUN, stats: SAMPLE_PR_DIGEST_STATS },
    { lastRun: SAMPLE_PR_DIGEST_FAILED_RUN, stats: SAMPLE_PR_DIGEST_STATS_FAILED, onRunFrom: () => Promise.resolve() },
    { lastRun: null, stats: SAMPLE_NO_STATS, onRun: () => {} },
    { outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_RUNNING), onStop: () => {}, onOpenRun: () => {} },
    { outline: SAMPLE_DRAFT_STORIES_STEPS, followed: followed(SAMPLE_FLOW_RUN_DONE), onRun: () => {}, onOpenRun: () => {} },
  ];
  for (const state of states) {
    const { container, unmount } = render(<main>{card(state)}</main>);
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((one) => one.id)).toEqual([]);
    unmount();
  }
});

function editor(props: Partial<WorkflowEditorProps> = {}) {
  return <WorkflowEditor workflow={SAMPLE_PR_DIGEST} steps={SAMPLE_PR_DIGEST_STEPS} code={SAMPLE_PR_DIGEST_CODE} codeHash={SAMPLE_PR_DIGEST_HASH} initial={{ problems: [], view: "outline" }} onSave={() => Promise.reject(new Error("no"))} card={{ stats: SAMPLE_PR_DIGEST_STATS }} lastRun={SAMPLE_PR_DIGEST_LAST_RUN} {...props} />;
}

test("the card is in the Flow view only, and the ask box does not pop its chips there", async () => {
  const user = userEvent.setup();
  const { unmount } = render(editor({ onPropose: () => new Promise(() => {}) }));
  expect(screen.getByRole("group", { name: "golem" })).toBeTruthy();
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  expect(screen.queryByRole("group", { name: "Suggestions" })).toBeNull();
  unmount();
  render(editor({ initial: { problems: [], view: "both" }, onPropose: () => new Promise(() => {}) }));
  expect(screen.queryByRole("group", { name: "golem" })).toBeNull();
  await user.click(screen.getByRole("textbox", { name: "Ask golem to change this workflow" }));
  expect(screen.getByRole("group", { name: "Suggestions" })).toBeTruthy();
});

test("a chip in the card asks golem, and the sheet over the ask box shows the progress", async () => {
  const user = userEvent.setup();
  const onPropose = vi.fn(() => new Promise<never>(() => {}));
  render(editor({ onPropose }));
  await user.click(within(screen.getByRole("group", { name: "golem" })).getByRole("button", { name: "Make it cheaper" }));
  expect(onPropose).toHaveBeenCalledTimes(1);
  expect((onPropose.mock.calls[0] as unknown[])[1]).toBe("make it cheaper");
  await waitFor(() => expect(screen.getByRole("group", { name: "golem is working" })).toBeTruthy());
  expect(screen.getByRole("group", { name: "golem is working" }).textContent).toContain("Make it cheaper");
  expect(screen.getByText(/golem is on your question/)).toBeTruthy();
});

test("without a way to ask, the card has no ask chips; a file that is read only has none either", () => {
  const { unmount } = render(editor());
  expect(within(screen.getByRole("group", { name: "golem" })).queryByRole("button")).toBeNull();
  unmount();
  render(editor({ onPropose: () => new Promise(() => {}), codeHash: null }));
  expect(within(screen.getByRole("group", { name: "golem" })).queryByRole("button", { name: "Explain it" })).toBeNull();
});
