import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The words and the behaviour of the panels, the detail header, the routine editor, the workflow editor, the run page
// and the New workflow page are checked by the tests in features/workflows, features/routines and
// features/workflows-run; axe by gallery-axe.test.tsx. These check that every state is drawn, and the things no other test checks.
test("the gallery's Workflows section draws the panels and the detail header in each state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="workflows" />);
  expectDrawn(container, [
    "Workflows, slip",
    "Workflows, two projects, slip",
    "Workflows, empty, slip",
    "Workflows, loading, slip",
    ...["one routine", "two routines", "not scheduled", "never run", "last run failed", "checks failing", "no check yet", "broken"].map((name) => `Workflow detail, ${name}, slip`),
  ]);
  const detail = (name: string) => within(screen.getByRole("region", { name: `Workflow detail, ${name}, slip` }));
  expect(detail("one routine").queryByRole("tab")).toBeNull();
  expect(within(detail("no check yet").getByRole("group", { name: "About this workflow" })).queryByText(/checks pass/)).toBeNull();
  expect(detail("broken").getByRole("alert").textContent).toContain("ImportError");
});

test("the gallery's routine editor stories draw each state", () => {
  const theme = "slip";
  showTheme(theme);
  const { container, unmount } = render(<Gallery only="routines" />);
  expectDrawn(
    container,
    ["Routine detail, workflow", "Routine editor, workflow, inputs filled", "Routine editor, workflow, required input missing", "Routine editor, workflow, daemon problems", "Routine editor, workflow, watch folder", "Routine editor, workflow, none picked", "Routine editor, prompt"].map((name) => `${name}, ${theme}`),
  );
  const story = (name: string) => within(screen.getByRole("region", { name: `${name}, ${theme}` }));
  expect((story("Routine editor, workflow, inputs filled").getByRole("combobox", { name: "Workflow" }) as HTMLSelectElement).value).toBe("pr_digest");
  expect(story("Routine editor, prompt").getByRole("textbox", { name: "Prompt" })).toBeTruthy();
  unmount();
  // A routine's workflow run reads as the routine, with the workflow named after it. It is drawn in the Runs section.
  render(<Gallery only="runs" />);
  const run = story("Runs list, routine workflow run").getByRole("link");
  expect(run.textContent).toContain("weekday-pr-digest");
  expect(run.textContent).toContain("workflow pr_digest");
  expect(run.textContent).toContain("by schedule");
});

test("the gallery's Workflow editor stories draw each state", () => {
  const theme = "slip";
  showTheme(theme);
  const { container } = render(<Gallery only="workflows" />);
  expectDrawn(
    container,
    [
      "Workflow editor, clean",
      "Workflow editor, edited, not saved",
      "Workflow editor, problems",
      "Workflow editor, conflict",
      "Workflow editor, selected step",
      "Workflow editor, loop and ends",
      "Workflow editor, loop step open",
      "Workflow editor, loop, code only",
      "Workflow editor, flow only",
      "Workflow editor, code only",
      "Workflow editor, flow with a stop line, takes and gives",
      "Workflow editor, flow with small steps folded",
      "Workflow editor, flow with a small step open",
      "Workflow editor, step open with the code peek",
      "Workflow editor, loop with a stop line at its foot",
      "Workflow editor, broken file",
      "Workflow editor, untrusted, read only",
      "Workflow editor, ask golem, asking",
      "Workflow editor, ask golem, writing",
      "Workflow editor, ask golem, answer",
      "Workflow editor, ask golem, proposal with checks passing",
      "Workflow editor, ask golem, proposal with a problem",
      "Workflow editor, ask golem, refine",
      "Workflow editor, ask golem, no model",
      "Step fields, agent step",
      "Step fields, a value the code computes",
      "Step fields, code step",
      "Step fields, a field refused",
    ].map((name) => `${name}, ${theme}`),
  );
  // A selector on the region finds a story at once; a role query over the whole gallery is slow.
  const story = (name: string) => {
    const region = container.querySelector<HTMLElement>(`[role="region"][aria-label="${name}, ${theme}"]`);
    if (region === null) throw new Error(`no story ${name}`);
    return within(region);
  };
  // No other test checks these: the outline of an edit, the selected step and the outline-only view of the sample,
  // the broken file, the text a person types to ask, and the model and agent of a step.
  expect(within(story("Workflow editor, edited, not saved").getByRole("list", { name: "Outline" })).getAllByRole("listitem")).toHaveLength(3);
  expect(story("Workflow editor, selected step").getByRole("button", { name: /Summarise each pull request/ }).getAttribute("aria-expanded")).toBe("true");
  expect(story("Workflow editor, flow only").queryByRole("textbox")).toBeNull();
  const flowView = story("Workflow editor, flow only");
  expect(flowView.getByRole("button", { name: /Check the digest/ }).textContent).toContain("Asks you to look at the digest before it goes out.");
  expect(within(flowView.getByRole("group", { name: "Selected step" })).getByRole("button", { name: "Summarise each pull request" })).toBeTruthy();
  const codeView = story("Workflow editor, code only");
  expect(codeView.getByRole("textbox", { name: "Code of pr_digest" })).toBeTruthy();
  expect(codeView.queryByRole("list", { name: "Outline" })).toBeNull();
  expect(story("Workflow editor, broken file").getByRole("alert").textContent).toContain("ImportError");
  expect((story("Workflow editor, ask golem, asking").getByRole("textbox", { name: "Ask golem to change this workflow" }) as HTMLInputElement).value).toBe("add a step after 1");
  const fields = story("Step fields, agent step").getByRole("group", { name: "Selected step" });
  expect((within(fields).getByLabelText("Agent") as HTMLSelectElement).value).toBe("worker");
  expect((within(fields).getByLabelText("Model") as HTMLSelectElement).value).toBe("cheapest");
  expect((within(fields).getByLabelText("Budget") as HTMLInputElement).value).toBe("$0.50");
  expect(story("Step fields, a field refused").getByRole("alert").textContent).toContain("model is a wish");
});

test("the gallery's golem card stories draw each state with its scene", () => {
  const theme = "slip";
  showTheme(theme);
  const { container } = render(<Gallery only="workflows" />);
  const titles = ["resting", "working on an ask", "puzzled", "never run", "away", "cheer"].map((name) => `Golem card, ${name}`);
  expectDrawn(container, titles.map((name) => `${name}, ${theme}`));
  const scenes = titles.map((title) => container.querySelector(`[role="region"][aria-label="${title}, ${theme}"] svg[data-scene]`)?.getAttribute("data-scene"));
  expect(scenes).toEqual(["read", "read", "puzzled", "sleep", "away", "cheer"]);
  const region = (title: string) => within(container.querySelector<HTMLElement>(`[role="region"][aria-label="${title}, ${theme}"]`)!);
  const chips = (title: string) => within(region(title).getByRole("group", { name: "golem" })).getAllByRole("button").map((button) => button.textContent);
  expect(chips("Golem card, resting")).toEqual(["Explain it", "Make it cheaper", "What can go wrong?"]);
  expect(chips("Golem card, puzzled")[0]).toBe("Why did it fail?");
  expect(chips("Golem card, away")).toEqual(["Stop the run", "Open the run ↗"]);
  // The header agrees with the card.
  for (const title of ["Golem card, resting", "Golem card, puzzled", "Golem card, away", "Golem card, cheer"]) expect(region(title).queryByText(/Never run/)).toBeNull();
});

test("the gallery's Run dialog stories draw each state", () => {
  const theme = "slip";
  showTheme(theme);
  const { container } = render(<Gallery only="workflows" />);
  expectDrawn(container, ["defaults filled", "required missing", "every input type", "bad number and error from the start", "starting", "no inputs"].map((name) => `Run dialog, ${name}, ${theme}`));
});

test("the gallery's Workflow run section draws each state", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="workflow-run" />);
  expectDrawn(
    container,
    [
      "running",
      "waiting for a review",
      "tool ask and worker row",
      "failed",
      "cancelled",
      "done with no result: what it did",
      "done with a text result",
      "done with a file result",
      "done with a file result that was cut",
      "done with several results",
      "thirty steps in a loop",
    ].map((title) => `Workflow run, ${title}, slip`),
  );
});

test("the gallery's New workflow stories draw the empty page, the page, a project, a taken name, a refusal, a draft and the schedule question", () => {
  const theme = "slip";
  showTheme(theme);
  const { container } = render(<Gallery only="workflows" />);
  expectDrawn(
    container,
    [
      "Workflows, nothing yet",
      "New workflow, the page",
      "New workflow, in a project, with a project starter",
      "New workflow, name taken",
      "New workflow, name refused by the daemon",
      "New workflow, golem could not write",
      "New workflow, a draft, not saved",
      "New workflow, saved, run it on a schedule",
      "New workflow, an empty file",
    ].map((name) => `${name}, ${theme}`),
  );
  const story = (name: string) => within(container.querySelector<HTMLElement>(`[role="region"][aria-label="${name}, ${theme}"]`) as HTMLElement);
  // No other test checks these: no starters beside the empty page, a starter button where a chat is the source, and the code view of an empty file.
  expect(story("Workflows, nothing yet").queryByRole("list", { name: "Starter workflows" })).toBeNull();
  expect(story("New workflow, the page").getByRole("heading", { name: "From a chat" }).parentElement?.querySelector("button")).toBeNull();
  expect(story("New workflow, an empty file").getByRole("button", { name: "Code" }).getAttribute("aria-pressed")).toBe("true");
});

test("the gallery draws a run in the flow in four states", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="workflows" />);
  expectDrawn(container, ["running", "second try", "finished", "failed"].map((name) => `Workflow run in the flow, ${name}, slip`));
  const story = (name: string) => within(screen.getByRole("region", { name: `Workflow run in the flow, ${name}, slip` }));
  expect(story("running").getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(story("finished").getByRole("region", { name: "Result of the run" })).toBeTruthy();
});

test("the gallery draws the last run on the path in five states, with the bars of the last runs in the header", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="workflows" />);
  const names = ["finished", "failed", "stopped", "an older run picked", "never run"];
  expectDrawn(container, names.map((name) => `Last run on the path, ${name}, slip`));
  const story = (name: string) => within(screen.getByRole("region", { name: `Last run on the path, ${name}, slip` }));
  expect(story("failed").getByRole("status", { name: "The run on the path" }).textContent).toContain("failed after");
  expect(story("failed").getByRole("list", { name: "What the run did in Draft the stories" }).textContent).toContain("the model did not answer in time");
  const card = within(story("failed").getByRole("group", { name: "golem" }));
  expect(card.getByText(/The last run failed at/).textContent).toContain("Draft the stories");
  expect(card.getByRole("button", { name: "Why did it fail?" })).toBeTruthy();
  expect(card.getByRole("button", { name: "Run again from that step" })).toBeTruthy();
  expect(within(story("failed").getByRole("group", { name: "About this workflow" })).queryByText("Never run")).toBeNull();
  expect(story("stopped").getByRole("status", { name: "The run on the path" }).textContent).toContain("stopped after");
  expect(story("finished").getByRole("status", { name: "The run on the path" }).textContent).toContain("finished in");
  expect(story("an older run picked").getByRole("status", { name: "The run on the path" }).textContent).toContain("On the path: the run");
  expect(story("finished").getByRole("button", { name: /^Draft the stories/ }).textContent).toContain("usually 3 min");
  for (const name of names.slice(0, 4)) expect(within(story(name).getByRole("group", { name: "The last runs" })).getAllByRole("button").length).toBeGreaterThan(5);
  expect(story("never run").queryByRole("group", { name: "The last runs" })).toBeNull();
  expect(story("never run").getByRole("status", { name: "Nothing has run" })).toBeTruthy();
  // A run that goes and one that is over are drawn with the bars and the usual time too.
  expect(within(screen.getByRole("region", { name: "Workflow run in the flow, running, slip" })).getByRole("img", { name: /^This run: Running/ })).toBeTruthy();
});

test("the gallery's workflow states say the model once and draw no mono outside code", () => {
  showTheme("slip");
  render(<Gallery only="workflows" />);
  const story = screen.getByRole("region", { name: "Workflow editor, selected step, slip" });
  const facts = within(within(story).getByRole("group", { name: "About this workflow" }));
  expect(facts.getByRole("button", { name: "Model of this workflow" }).textContent).toBe("Haiku 5.5· default");
  expect(facts.getByRole("group", { name: "View" })).toBeTruthy();
  // The header and the flow, with a step open, have no mono text: only the open step's literals and the code pane do.
  expect(within(story).getByRole("group", { name: "Selected step" })).toBeTruthy();
  expect(story.querySelector('[aria-label="About this workflow"] code, [aria-label="Outline"] > li > div > .font-mono')).toBeNull();
});
