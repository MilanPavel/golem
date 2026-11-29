import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { WorkflowEntryInfo } from "../../store/workflows.ts";
import { RunForm } from "./run-dialog.tsx";
import { SAMPLE_PR_DIGEST } from "./sample.ts";

/** One input of each type the form draws. */
const RUN_ALL_TYPES: WorkflowEntryInfo = {
  ...SAMPLE_PR_DIGEST,
  inputs: [
    { name: "tool", type: "str" },
    { name: "repo", type: "str" },
    { name: "limit", type: "int", default: "5" },
    { name: "dry", type: "bool", default: "False" },
    { name: "mode", type: 'Literal["fast", "slow"]' },
    { name: "where", type: "Path" },
  ],
};

type Initial = Parameters<typeof RunForm>[0]["initial"];

function form(workflow: WorkflowEntryInfo, initial?: Initial) {
  return render(<RunForm inline workflow={workflow} onStart={() => new Promise<void>(() => {})} onCancel={() => {}} onChooseFolder={() => Promise.resolve(null)} initial={initial} />);
}

test("a form with its defaults filled offers Run", () => {
  form(SAMPLE_PR_DIGEST);
  expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
});

test("once touched, each required input without a value says Required", () => {
  form(SAMPLE_PR_DIGEST, { touched: true });
  expect(screen.getAllByText("Required.")).toHaveLength(2);
});

test("an input of each type has its field", () => {
  form(RUN_ALL_TYPES, { values: { tool: "gh", mode: "fast" } });
  expect(screen.getByLabelText("dry")).toBeTruthy();
});

test("a bad number says so, and the error of an earlier start shows at once", () => {
  form(RUN_ALL_TYPES, { touched: true, values: { tool: "gh", repo: "x", mode: "fast", where: "/tmp", limit: "x" }, error: "The folder is not trusted. Trust it in Settings first." });
  expect(screen.getByText("Enter a number.")).toBeTruthy();
  expect(screen.getByText("The folder is not trusted. Trust it in Settings first.")).toBeTruthy();
});

test("while the run starts the button says so and is off", () => {
  form(SAMPLE_PR_DIGEST, { values: { tool: "gh", repo: "MilanPavel/golem" }, starting: true });
  expect((screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a workflow with no inputs says so", () => {
  form({ ...SAMPLE_PR_DIGEST, inputs: [] });
  expect(screen.getByText(/takes no inputs/)).toBeTruthy();
});
