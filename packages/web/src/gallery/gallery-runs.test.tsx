import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The grouped list, the banners, the filter, the failed run and the progress of a running run are checked by
// features/runs/runs.test.tsx, runs-page.test.tsx and features/workflows-run/workflow-run.test.tsx; axe by gallery-axe.test.tsx.
// These check that every state is drawn, and the few things no other test checks.
test("the gallery shows a step result of each kind", () => {
  showTheme("slip");
  render(<Gallery only="workflow-run" />);
  const results = within(screen.getByRole("region", { name: "Step results by kind, slip" }));
  for (const kind of ["text", "record", "table", "file", "link", "changes", "empty", "other"]) expect(results.getByRole("group", { name: `Result, ${kind}` })).toBeTruthy();
});

test("the gallery's Runs section draws the panel, the grouped list, and the banner for each trigger", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="runs" />);
  expectDrawn(container, ["Runs, slip", "Runs, empty, slip", "Runs list, slip", "Routine banners, slip"]);
  expect(within(screen.getByRole("complementary", { name: "Runs, empty, slip" })).getByText("Nothing has run yet.")).toBeTruthy();
});

test("the gallery's Runs page draws the filter chip beside the list, a failed run open, and an empty filter", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="runs" />);
  expectDrawn(container, ["Runs page, filtered to a workflow, slip", "Runs page, a failed run open, slip", "Runs page, nothing for the filter, slip", "Runs page, every run, slip"]);
});

test("the gallery draws a run with a known total, with none, a loop part way, a parallel group and a model answer as it is written", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="workflow-run" />);
  expectDrawn(
    container,
    ["running", "running, no total to count against", "running, a loop twelve feeds in", "running, a parallel group", "running, a model answer as it is written"].map((name) => `Workflow run, ${name}, slip`),
  );
});
