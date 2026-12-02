import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../app.tsx";
import { ConnectionProvider } from "../../store/connection-context.tsx";
import type { ConnectionSnapshot } from "../../store/connection.ts";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame } from "../../store/test-support.ts";
import { sidebarItemStore } from "../sidebar/sidebar-item.ts";
import { SAMPLE_BROKEN, SAMPLE_HELLO, SAMPLE_PR_DIGEST, SAMPLE_PR_DIGEST_CODE, SAMPLE_PR_DIGEST_FAILED_RUN, SAMPLE_PR_DIGEST_GET, SAMPLE_PR_DIGEST_LAST_RUN, SAMPLE_PR_DIGEST_PROBLEMS, SAMPLE_PR_DIGEST_STEPS, SAMPLE_BRIEFING, SAMPLE_PROJECT_STARTER, SAMPLE_STARTERS, SAMPLE_UNTRUSTED, SAMPLE_WORKFLOW_LIST, SAMPLE_WORKFLOW_LIST_TWO_PROJECTS, SAMPLE_WORKFLOW_RUNS, WORKFLOWS_NOW } from "./sample.ts";
import { SAMPLE_FLOW_RUN_RUNNING } from "./run-sample.ts";
import { SAMPLE_MORNING_BRIEF, SAMPLE_WORKFLOW_ROUTINE, SAMPLE_WORKFLOW_WATCH_ROUTINE } from "../routines/sample.ts";
import { routinesStarting, stepLines, workflowGroups, workflowRuns } from "./text.ts";
import { WorkflowDetail } from "./workflow-detail.tsx";
import { WorkflowsPanel } from "./workflows-panel.tsx";
import type { WorkflowListResult } from "../../store/workflows.ts";
import { WorkflowsEmpty, starterStillToAdd } from "./workflows-empty.tsx";

const noContrast = { rules: { "color-contrast": { enabled: false } } };
const CONNECTED: ConnectionSnapshot = { state: { status: "connected" }, daemonVersion: "0.9.1" };

beforeEach(() => {
  localStorage.clear();
  sidebarItemStore.set("sessions");
});
afterEach(() => {
  history.replaceState(null, "", "/");
  sidebarItemStore.set("sessions");
});

test("the panel lists This project first, then Yours, and a broken workflow shows its error", async () => {
  const onNavigate = vi.fn();
  const { container } = render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} selected={SAMPLE_PR_DIGEST.id} onNavigate={onNavigate} />);
  const headings = screen.getAllByText(/^(This project|Yours)/).map((node) => node.textContent);
  expect(headings).toEqual(["This project · site", "Yours"]);
  expect(screen.getByRole("link", { name: /pr_digest/ }).getAttribute("aria-current")).toBe("page");
  // One line each: the description is the tooltip, not a second line.
  expect(screen.getByRole("link", { name: /pr_digest/ }).textContent).not.toContain("One line for each open pull request");
  expect(screen.getByRole("link", { name: /pr_digest/ }).getAttribute("title")).toContain("One line for each open pull request");
  expect(screen.getByRole("link", { name: /nightly/ }).getAttribute("title")).toContain("Run the checks on the main branch");
  // No description: the trigger says what starts it.
  expect(screen.getByRole("link", { name: /hello/ }).getAttribute("title")).toContain("By hand");
  expect(screen.getByRole("link", { name: /broken/ }).getAttribute("title")).toContain("ImportError: cannot import name 'Runn'");
  expect(screen.getByRole("link", { name: /pr_digest/ }).getAttribute("href")).toBe(`/workflows/${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`);
  await userEvent.setup().click(screen.getByRole("link", { name: /hello/ }));
  expect(onNavigate).toHaveBeenCalledWith(expect.stringMatching(/^\/workflows\//));
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("the + button beside the filter opens a menu with New workflow, which opens the New workflow page", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const { container } = render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} selected={null} onNavigate={onNavigate} />);
  await user.click(screen.getByRole("button", { name: "Add a workflow" }));
  expect(screen.queryByRole("menuitem", { name: "Open folder…" })).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "New workflow" }));
  expect(onNavigate).toHaveBeenCalledWith("/workflows/new");
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("a row is marked with a clock for a scheduled one, a red dot after a failed run and a spinner while one runs", () => {
  const runs = [
    { ...SAMPLE_WORKFLOW_RUNS[2]!, origin: `workflow:${SAMPLE_PR_DIGEST.name}` },
    { ...SAMPLE_WORKFLOW_RUNS[0]!, status: "running" as const, origin: "workflow:nightly" },
  ];
  const routines = [{ ...SAMPLE_WORKFLOW_ROUTINE, config: { ...SAMPLE_WORKFLOW_ROUTINE.config, workflow: SAMPLE_HELLO.name } }];
  render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} runs={runs} routines={routines} selected={null} onNavigate={vi.fn()} />);
  expect(within(screen.getByRole("link", { name: /pr_digest/ })).getByText("last run failed")).toBeTruthy();
  expect(within(screen.getByRole("link", { name: /nightly/ })).getByText("running")).toBeTruthy();
  expect(within(screen.getByRole("link", { name: /hello/ })).getByText(/^(scheduled|in )/)).toBeTruthy();
  // Without the data, nothing is marked.
  expect(within(screen.getByRole("link", { name: /broken/ })).queryByText(/running|failed|scheduled/)).toBeNull();
});

test("under the workflows a Starters group lists the starters not added yet, each opening the New workflow page", async () => {
  const onNavigate = vi.fn();
  const { container, rerender } = render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} starters={SAMPLE_STARTERS} selected={null} onNavigate={onNavigate} />);
  const group = within(screen.getByRole("list", { name: "Starters" }));
  const link = group.getByRole("link", { name: /Morning briefing/ });
  expect(link.getAttribute("href")).toBe("/workflows/new");
  await userEvent.setup().click(link);
  expect(onNavigate).toHaveBeenCalledWith("/workflows/new");
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
  rerender(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} starters={[]} selected={null} onNavigate={onNavigate} />);
  expect(screen.queryByRole("list", { name: "Starters" })).toBeNull();
});

test("with two projects each group is named by its folder, and an untrusted file says so", () => {
  render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST_TWO_PROJECTS} selected={null} onNavigate={() => {}} />);
  expect(screen.getByText("site")).toBeTruthy();
  expect(screen.getByText("other")).toBeTruthy();
  expect(screen.getByRole("link", { name: /deploy/ }).textContent).toContain("not trusted");
});

test("the panel filters, and says so when there are none or the answer has not come", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<WorkflowsPanel list={SAMPLE_WORKFLOW_LIST} selected={null} onNavigate={() => {}} />);
  await user.type(screen.getByRole("textbox", { name: "Filter workflows" }), "zzz");
  expect(screen.getByText("No workflows match.")).toBeTruthy();
  rerender(<WorkflowsPanel list={{ workflows: [] }} selected={null} onNavigate={() => {}} />);
  expect(screen.getByText(/No workflows yet/)).toBeTruthy();
  rerender(<WorkflowsPanel list={null} selected={null} onNavigate={() => {}} />);
  expect(screen.getByText("Loading workflows.")).toBeTruthy();
  rerender(<WorkflowsPanel list={null} error="down" selected={null} onNavigate={() => {}} />);
  expect(screen.getByText("Could not load workflows.")).toBeTruthy();
});

test("groups and run filtering are pure", () => {
  expect(workflowGroups(SAMPLE_WORKFLOW_LIST.workflows).map((group) => group.label)).toEqual(["This project", "Yours"]);
  expect(stepLines(SAMPLE_PR_DIGEST_STEPS)).toEqual(new Set([12, 15, 20, 23]));
  const other = { ...SAMPLE_WORKFLOW_RUNS[0]!, session_id: "x", origin: "workflow:other" };
  const routine = { ...SAMPLE_WORKFLOW_RUNS[0]!, session_id: "y", kind: "routine" as const, origin: "workflow:pr_digest" };
  expect(workflowRuns([...SAMPLE_WORKFLOW_RUNS, other, routine], "pr_digest")).toHaveLength(SAMPLE_WORKFLOW_RUNS.length + 1);
});

function detail(extra: Partial<Parameters<typeof WorkflowDetail>[0]> = {}) {
  return (
    <WorkflowDetail workflow={SAMPLE_PR_DIGEST} steps={SAMPLE_PR_DIGEST_STEPS} code={SAMPLE_PR_DIGEST_CODE} runs={SAMPLE_WORKFLOW_RUNS} now={WORKFLOWS_NOW} onNavigate={() => {}} {...extra} />
  );
}

test("the header shows the title and file, the state and the description, and there are no tabs", async () => {
  const { container } = render(detail());
  expect(screen.getByRole("heading", { name: /pr_digest/ })).toBeTruthy();
  expect(screen.getByText("pr_digest.py")).toBeTruthy();
  const description = screen.getByText("One line for each open pull request, checked by you, then a notice.");
  expect(description.getAttribute("title")).toBe(SAMPLE_PR_DIGEST.description);
  expect(screen.queryAllByRole("tab")).toEqual([]);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("table", { name: "Inputs" })).toBeNull();
  // Without a way to start, Run… is there and disabled.
  expect((screen.getByRole("button", { name: "Run…" }) as HTMLButtonElement).disabled).toBe(true);
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("a title replaces the name in the heading", () => {
  render(detail({ workflow: { ...SAMPLE_PR_DIGEST, title: "Pull request digest" } }));
  expect(screen.getByRole("heading", { name: /Pull request digest/ })).toBeTruthy();
});

test("the routine fact says Not scheduled with no routine and opens New routine with this workflow filled in", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const { container } = render(detail({ routines: [], onNavigate }));
  const fact = screen.getByRole("link", { name: /Not scheduled/ });
  expect(fact.textContent).toContain("+ Add a routine");
  expect(fact.getAttribute("href")).toBe(`/routines?new&workflow=${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`);
  await user.click(fact);
  expect(onNavigate).toHaveBeenCalledWith(`/routines?new&workflow=${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`);
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("the routine fact shows the one routine's schedule and opens it", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const { container } = render(detail({ routines: [SAMPLE_WORKFLOW_ROUTINE], onNavigate }));
  const fact = screen.getByRole("link", { name: /Weekdays at 09:00/ });
  expect(fact.getAttribute("href")).toBe("/routines/weekday-pr-digest");
  await user.click(fact);
  expect(onNavigate).toHaveBeenCalledWith("/routines/weekday-pr-digest");
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("the routine fact with two routines says how many and lists them, each a link", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  render(detail({ routines: [SAMPLE_WORKFLOW_ROUTINE, SAMPLE_WORKFLOW_WATCH_ROUTINE], onNavigate }));
  await user.click(screen.getByRole("button", { name: /2 routines/ }));
  const rows = within(screen.getByRole("list", { name: "Routines that start it" })).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("weekday-pr-digest");
  const link = within(rows[1]!).getByRole("link");
  expect(link.getAttribute("href")).toBe(`/routines/${SAMPLE_WORKFLOW_WATCH_ROUTINE.config.name}`);
  await user.click(link);
  expect(onNavigate).toHaveBeenCalledWith(`/routines/${SAMPLE_WORKFLOW_WATCH_ROUTINE.config.name}`);
});

test("the last run is a link with its state and when, and opens that run", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const { container } = render(detail({ runs: SAMPLE_WORKFLOW_RUNS.filter((run) => run.status === "failed"), onNavigate }));
  const fact = screen.getByRole("link", { name: /failed/ });
  expect(fact.getAttribute("href")).toBe("/s/w_fail");
  await user.click(fact);
  expect(onNavigate).toHaveBeenCalledWith("/s/w_fail");
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("a workflow that never ran says Never run", () => {
  render(detail({ runs: [] }));
  expect(screen.getByText("Never run")).toBeTruthy();
});

test("the header says nothing about Ready or the project, and has no path line", () => {
  render(detail({ workflow: { ...SAMPLE_PR_DIGEST, project: "/Users/me/app" } }));
  const header = document.querySelector("header")!;
  expect(within(header).queryByText("Ready")).toBeNull();
  expect(within(header).queryByText("project")).toBeNull();
  expect(within(header).queryByText(SAMPLE_PR_DIGEST.path)).toBeNull();
});

test("a broken file says so in the header", () => {
  render(detail({ workflow: SAMPLE_BROKEN, steps: [], code: null }));
  expect(within(screen.getByRole("group", { name: "About this workflow" })).getByText(/^Broken/)).toBeTruthy();
});

test("the model is a fact with a caret that opens what it means", async () => {
  const user = userEvent.setup();
  render(detail({ workflowModel: { model: "deepseek/chat", now: null, ready: true } }));
  const facts = within(screen.getByRole("group", { name: "About this workflow" }));
  await user.click(facts.getByRole("button", { name: "Model of this workflow" }));
  expect(screen.getByText(/Written in the file/)).toBeTruthy();
});

test("the ⋯ menu has Show in Finder, Copy the path with the path, See all runs and Remove from the list", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const onReveal = vi.fn(() => Promise.resolve());
  const onRemove = vi.fn();
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  render(detail({ onNavigate, onReveal, onRemove }));
  await user.click(screen.getByRole("button", { name: "More about this workflow" }));
  expect(within(screen.getByRole("menuitem", { name: /Copy the path/ })).getByText(SAMPLE_PR_DIGEST.path)).toBeTruthy();
  await user.click(screen.getByRole("menuitem", { name: /Copy the path/ }));
  expect(writeText).toHaveBeenCalledWith(SAMPLE_PR_DIGEST.path);
  await user.click(screen.getByRole("button", { name: "More about this workflow" }));
  await user.click(screen.getByRole("menuitem", { name: "Show in Finder" }));
  expect(onReveal).toHaveBeenCalledWith(SAMPLE_PR_DIGEST.path);
  await user.click(screen.getByRole("button", { name: "More about this workflow" }));
  await user.click(screen.getByRole("menuitem", { name: /See all runs/ }));
  expect(onNavigate).toHaveBeenCalledWith(`/runs?workflow=${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`);
  await user.click(screen.getByRole("button", { name: "More about this workflow" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove from the list" }));
  expect(onRemove).toHaveBeenCalled();
});

test("Remove from the list is only there when it can be done", async () => {
  const user = userEvent.setup();
  render(detail());
  await user.click(screen.getByRole("button", { name: "More about this workflow" }));
  expect(screen.queryByRole("menuitem", { name: "Remove from the list" })).toBeNull();
});

test("a failed check shows its count in the facts, and nothing shows before one or when it passes", () => {
  const first = render(detail());
  expect(screen.queryByText(/checks pass|problem/)).toBeNull();
  first.unmount();
  const second = render(detail({ initialEditor: { problems: [] } }));
  expect(within(screen.getByRole("group", { name: "About this workflow" })).queryByText(/checks pass/)).toBeNull();
  second.unmount();
  render(detail({ initialEditor: { problems: SAMPLE_PR_DIGEST_PROBLEMS } }));
  expect(within(screen.getByRole("group", { name: "About this workflow" })).getByText(`${SAMPLE_PR_DIGEST_PROBLEMS.length} problems`)).toBeTruthy();
});

test("the Code tab shows the file read only with a dot on each step's line", async () => {
  const { container } = render(detail());
  const editor = screen.getByRole("textbox", { name: "Code of pr_digest" }) as HTMLTextAreaElement;
  expect(editor.readOnly).toBe(true);
  expect(editor.value).toBe(SAMPLE_PR_DIGEST_CODE);
  // The gutter marks the four lines: "●12", "●15", "●20", "●23".
  const gutter = container.querySelector(".code-editor-layer")?.textContent ?? "";
  expect(gutter.match(/●/g)).toHaveLength(4);
  expect(gutter).toContain("●12");
  expect(screen.queryByRole("button", { name: "Show in Finder" })).toBeNull();
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("a step with no line number marks nothing", async () => {
  const steps = SAMPLE_PR_DIGEST_STEPS.map((step) => ({ ...step, lines: [null, null] as never }));
  const { container } = render(detail({ steps }));
  expect(container.querySelector(".code-editor-layer")?.textContent ?? "").not.toContain("●");
});

test("routinesStarting picks the routines whose workflow is this one", () => {
  expect(routinesStarting([SAMPLE_WORKFLOW_ROUTINE, SAMPLE_WORKFLOW_WATCH_ROUTINE, SAMPLE_MORNING_BRIEF], "pr_digest")).toHaveLength(2);
  expect(routinesStarting([SAMPLE_MORNING_BRIEF], "pr_digest")).toEqual([]);
});

test("a broken workflow shows its traceback, does not show code, and cannot run", async () => {
  const { container } = render(detail({ workflow: SAMPLE_BROKEN, steps: [], code: null, runs: [] }));
  expect(screen.getByRole("alert").textContent).toContain("ImportError: cannot import name 'Runn'");
  expect((screen.getByRole("button", { name: "Run…" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/not shown for a file that does not load/)).toBeTruthy();
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("an untrusted workflow says it is never run", () => {
  render(detail({ workflow: SAMPLE_UNTRUSTED, steps: [], code: null, runs: [] }));
  expect(screen.getByText(/listed and never run/)).toBeTruthy();
});

function mount(path: string, setup?: (fake: ReturnType<typeof fakeClient>) => void) {
  history.replaceState(null, "", path);
  const fake = fakeClient();
  setup?.(fake);
  const source = { subscribe: () => () => {}, getSnapshot: () => CONNECTED };
  const page = createPage(fake.client, { frame: fakeFrame(), doc: new EventTarget() as unknown as Document });
  page.start();
  render(
    <PageProvider page={page}>
      <ConnectionProvider source={source}>
        <App />
      </ConnectionProvider>
    </PageProvider>,
  );
  return fake;
}

test("/workflows says how many there are and how many are broken, and the rail's panel lists them", async () => {
  sidebarItemStore.set("workflows");
  mount("/workflows", ({ raw }) => {
    raw.listWorkflows.mockResolvedValue(SAMPLE_WORKFLOW_LIST);
  });
  expect(await screen.findByRole("heading", { name: "Workflows" })).toBeTruthy();
  expect(await screen.findByText("4 workflows · 1 broken")).toBeTruthy();
  expect(await screen.findByRole("link", { name: /pr_digest/ })).toBeTruthy();
});

test("/workflows/:id loads the workflow, its code and its runs for the pills, and a pushed workflow event refreshes the runs", async () => {
  const fake = mount(`/workflows/${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`, ({ raw }) => {
    raw.getWorkflow.mockResolvedValue(SAMPLE_PR_DIGEST_GET);
    raw.listRuns.mockResolvedValue({ runs: [SAMPLE_WORKFLOW_RUNS[1]!] });
  });
  expect(await screen.findByRole("heading", { name: /pr_digest/ })).toBeTruthy();
  expect(fake.raw.getWorkflow).toHaveBeenCalledWith(SAMPLE_PR_DIGEST.id);
  expect(await screen.findByRole("link", { name: /finished/ })).toBeTruthy();
  fake.raw.listRuns.mockResolvedValue({ runs: SAMPLE_WORKFLOW_RUNS });
  fake.emitWorkflow({ kind: "run", method: "workflow.run.started", params: {} as never });
  await waitFor(() => expect(screen.getByRole("link", { name: /waiting/ })).toBeTruthy());
});

test("a workflow the daemon does not know says so", async () => {
  mount("/workflows/nope", ({ raw }) => {
    raw.getWorkflow.mockRejectedValue(new Error("no workflow nope"));
  });
  expect(await screen.findByText(/no workflow nope|There is no such workflow/)).toBeTruthy();
});

const GO = { ...SAMPLE_PR_DIGEST, inputs: [...(SAMPLE_PR_DIGEST.inputs ?? []), { name: "limit", type: "int", default: "5" }, { name: "dry", type: "bool", default: "False" }, { name: "mode", type: 'Literal["fast", "slow"]' }, { name: "where", type: "Path" }] };

test("Run… opens a form from the inputs, marks the required ones and starts with what was typed", async () => {
  const user = userEvent.setup();
  const onStart = vi.fn(() => Promise.resolve());
  const { baseElement } = render(detail({ workflow: GO, onStart, onChooseFolder: async () => "/Users/you/repos/golem" }));
  await user.click(screen.getByRole("button", { name: "Run…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Run pr_digest" }));
  expect((dialog.getByLabelText("since") as HTMLInputElement).value).toBe("1d");
  expect((dialog.getByLabelText("limit") as HTMLInputElement).value).toBe("5");
  expect(dialog.getByText("str · default 1d")).toBeTruthy();
  // Nothing typed: the required fields complain, and nothing starts.
  await user.click(dialog.getByRole("button", { name: "Run" }));
  expect(dialog.getAllByText("Required.")).toHaveLength(4);
  expect(onStart).not.toHaveBeenCalled();
  await user.type(dialog.getByLabelText(/^tool/), "gh");
  await user.type(dialog.getByLabelText(/^repo/), "MilanPavel/golem");
  await user.selectOptions(dialog.getByLabelText(/^mode/), "fast");
  await user.click(dialog.getByRole("button", { name: "Choose a folder for where" }));
  await waitFor(() => expect((dialog.getByLabelText(/^where/) as HTMLInputElement).value).toBe("/Users/you/repos/golem"));
  await user.clear(dialog.getByLabelText("limit"));
  await user.type(dialog.getByLabelText("limit"), "x");
  await user.click(dialog.getByRole("button", { name: "Run" }));
  expect(dialog.getByText("Enter a number.")).toBeTruthy();
  await user.clear(dialog.getByLabelText("limit"));
  await user.type(dialog.getByLabelText("limit"), "7");
  await user.click(dialog.getByLabelText("dry"));
  expect((await axe.run(baseElement, noContrast)).violations).toEqual([]);
  await user.click(dialog.getByRole("button", { name: "Run" }));
  expect(onStart).toHaveBeenCalledWith({ tool: "gh", repo: "MilanPavel/golem", since: "1d", limit: 7, dry: true, mode: "fast", where: "/Users/you/repos/golem" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("an error from the start stays in the dialog and Run works again", async () => {
  const user = userEvent.setup();
  const onStart = vi.fn(() => Promise.reject(new Error("The folder is not trusted.")));
  render(detail({ workflow: { ...SAMPLE_PR_DIGEST, inputs: [{ name: "repo", type: "str", default: '"x"' }] }, onStart }));
  await user.click(screen.getByRole("button", { name: "Run…" }));
  await user.click(screen.getByRole("button", { name: "Run" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The folder is not trusted.");
  expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Run… is disabled for a broken workflow", () => {
  render(detail({ workflow: SAMPLE_BROKEN, onStart: () => Promise.resolve() }));
  expect((screen.getByRole("button", { name: "Run…" }) as HTMLButtonElement).disabled).toBe(true);
});

test("/workflows/:id: Run starts the workflow, the page stays and follows the run, Stop stops it and Open the run goes to it", async () => {
  const user = userEvent.setup();
  const path = `/workflows/${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`;
  const fake = mount(path, ({ raw }) => {
    raw.getWorkflow.mockResolvedValue(SAMPLE_PR_DIGEST_GET);
    raw.workflowStatus.mockImplementation(async (id: string) => ({ ...SAMPLE_FLOW_RUN_RUNNING, run: { ...SAMPLE_FLOW_RUN_RUNNING.run, workflow_run_id: id }, reviews: [], steps: [...SAMPLE_FLOW_RUN_RUNNING.steps] }));
  });
  await user.click(await screen.findByRole("button", { name: "Run…" }));
  await user.type(screen.getByLabelText(/^tool/), "gh");
  await user.type(screen.getByLabelText(/^repo/), "MilanPavel/golem");
  await user.click(screen.getByRole("button", { name: "Run" }));
  expect(fake.raw.startWorkflow).toHaveBeenCalledWith(SAMPLE_PR_DIGEST.id, { tool: "gh", repo: "MilanPavel/golem", since: "1d" });
  const line = await screen.findByRole("group", { name: "The run on the path" });
  expect(line.textContent).toContain("A run is on.");
  expect(location.pathname).toBe(path);
  expect(fake.raw.workflowStatus).toHaveBeenCalledWith("wr_1");
  await user.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(fake.raw.cancelWorkflow).toHaveBeenCalledWith("wr_1"));
  await user.click(await screen.findByRole("button", { name: "Open the run ↗" }));
  expect(location.pathname).toBe("/runs/wr_1");
});

const BOTH = [SAMPLE_BRIEFING, SAMPLE_PROJECT_STARTER];

test("starterStillToAdd drops a starter whose file is in the project folder or in your own folder", () => {
  const entry = (name: string, project: string | null) => ({ ...SAMPLE_PR_DIGEST, id: `${project}/${name}`, name, project });
  const left = (list: ReturnType<typeof entry>[], folder: string | null) => starterStillToAdd(BOTH, list, folder).map((starter) => starter.id);
  expect(left([], "/p")).toEqual(["morning_briefing", "review_changes"]);
  expect(left([entry("morning_briefing", null), entry("review_changes", "/p")], "/p")).toEqual([]);
  // Another project's file of that name does not count; a project starter with no folder is still to add.
  expect(left([entry("review_changes", "/other")], "/p")).toContain("review_changes");
  expect(left([entry("review_changes", "/p")], null)).toContain("review_changes");
  expect(left([entry("morning_briefing", "/p")], "/p")).toContain("morning_briefing");
});

test("the empty Workflows page has a + New workflow button and no starter cards", async () => {
  const user = userEvent.setup();
  const onNew = vi.fn();
  const { container } = render(<WorkflowsEmpty onNew={onNew} />);
  expect(screen.getByRole("heading", { name: "No workflows yet" })).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Starter workflows" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "+ New workflow" }));
  expect(onNew).toHaveBeenCalledTimes(1);
  expect((await axe.run(container, noContrast)).violations).toEqual([]);
});

test("/workflows with none opens the New workflow page from its button", async () => {
  const user = userEvent.setup();
  mount("/workflows", ({ raw }) => {
    raw.listWorkflows.mockResolvedValue({ workflows: [] });
    raw.listWorkflowStarters.mockResolvedValue({ starters: SAMPLE_STARTERS });
  });
  expect(await screen.findByRole("heading", { name: "No workflows yet" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "+ New workflow" }));
  expect(location.pathname).toBe("/workflows/new");
  expect(await screen.findByRole("heading", { name: "New workflow" })).toBeTruthy();
});

test("/workflows with some workflows has no Starters section: the starters are on the New workflow page", async () => {
  mount("/workflows", ({ raw }) => {
    raw.listWorkflows.mockResolvedValue(SAMPLE_WORKFLOW_LIST);
    raw.listWorkflowStarters.mockResolvedValue({ starters: SAMPLE_STARTERS });
  });
  expect(await screen.findByText("4 workflows · 1 broken")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Starters" })).toBeNull();
});

test("the Run… form has a Model row that starts as the workflow's model and is sent with the run when one is picked", async () => {
  const user = userEvent.setup();
  const onStart = vi.fn<NonNullable<Parameters<typeof WorkflowDetail>[0]["onStart"]>>(() => Promise.resolve());
  render(detail({ workflow: { ...SAMPLE_PR_DIGEST, inputs: [] }, onStart, models: ["qwen3.5:9b", "deepseek/chat"] }));
  await user.click(screen.getByRole("button", { name: "Run…" }));
  const row = screen.getByLabelText("Model") as HTMLSelectElement;
  expect(Array.from(row.options).map((option) => option.textContent)).toEqual(["The workflow's model", "qwen3.5:9b", "deepseek/chat"]);
  expect(row.value).toBe("");
  await user.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
  expect(onStart.mock.calls[0]).toHaveLength(1);

  await user.click(screen.getByRole("button", { name: "Run…" }));
  await user.selectOptions(screen.getByLabelText("Model"), "deepseek/chat");
  await user.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
  expect(onStart.mock.calls[1]?.[1]).toBe("deepseek/chat");
});

const OPENED_FOLDERS = [
  { path: "/Users/me/ext/flows", error: null },
  { path: "/Users/me/ext/empty", error: null },
  { path: "/Users/me/ext/gone", error: "There is no folder at /Users/me/ext/gone." },
];

test("Open folder… shows the folder browser and the line under it, and a pick opens the folder", async () => {
  const user = userEvent.setup();
  const onOpenFolder = vi.fn(async () => undefined);
  render(
    <WorkflowsPanel
      list={SAMPLE_WORKFLOW_LIST}
      selected={null}
      onNavigate={vi.fn()}
      onOpenFolder={onOpenFolder}
      onRemoveFolder={vi.fn()}
      folderBrowser={({ onPick }) => (
        <button type="button" onClick={() => onPick("/Users/me/ext/flows")}>
          pick a folder
        </button>
      )}
    />,
  );
  expect(screen.queryByText(/golem reads the Python files/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Add a workflow" }));
  await user.click(screen.getByRole("menuitem", { name: "Open folder…" }));
  expect(screen.getByText("golem reads the Python files in this folder that define a workflow, and runs them when you start one.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "pick a folder" }));
  expect(onOpenFolder).toHaveBeenCalledWith("/Users/me/ext/flows");
  expect(screen.queryByRole("button", { name: "pick a folder" })).toBeNull();
});

test("an opened folder is its own group, an empty one says so, a missing one shows why, and Remove from list takes it off", async () => {
  const user = userEvent.setup();
  const onRemoveFolder = vi.fn(async () => undefined);
  const inFolder = { ...SAMPLE_HELLO, id: "/Users/me/ext/flows/hi.py::hi", name: "hi", project: "/Users/me/ext/flows" };
  const list: WorkflowListResult = { workflows: [inFolder], opened: OPENED_FOLDERS };
  render(<WorkflowsPanel list={list} selected={null} onNavigate={vi.fn()} onOpenFolder={vi.fn()} onRemoveFolder={onRemoveFolder} folderBrowser={() => null} />);
  expect(screen.getByText("flows").getAttribute("title")).toBe("/Users/me/ext/flows");
  expect(screen.getByRole("link", { name: /hi/ })).toBeTruthy();
  expect(screen.getAllByText("No workflow files here.")).toHaveLength(1);
  expect(screen.getByText("There is no folder at /Users/me/ext/gone.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove flows from list" }));
  expect(onRemoveFolder).toHaveBeenCalledWith("/Users/me/ext/flows");
});

test("an opened workflows folder of a project shows its files in the opened group, though their project is the parent", () => {
  const inFolder = { ...SAMPLE_HELLO, id: "/Users/me/app/golem/workflows/hi.py::hi", name: "hi", path: "/Users/me/app/golem/workflows/hi.py", project: "/Users/me/app/golem" };
  const list: WorkflowListResult = { workflows: [inFolder], opened: [{ path: "/Users/me/app/golem/workflows", error: null }] };
  render(<WorkflowsPanel list={list} selected={null} onNavigate={vi.fn()} onOpenFolder={vi.fn()} onRemoveFolder={vi.fn()} folderBrowser={() => null} />);
  expect(screen.getAllByRole("link", { name: /hi/ })).toHaveLength(1);
  expect(screen.queryByText("No workflow files here.")).toBeNull();
  const group = document.querySelector('[data-opened-folder="/Users/me/app/golem/workflows"]');
  expect(group?.querySelector("a")).not.toBeNull();
});

test("a refusal from the daemon shows under the buttons", async () => {
  const user = userEvent.setup();
  render(
    <WorkflowsPanel
      list={SAMPLE_WORKFLOW_LIST}
      selected={null}
      onNavigate={vi.fn()}
      onOpenFolder={async () => {
        throw new Error("That folder is outside your home folder.");
      }}
      folderBrowser={({ onPick }) => (
        <button type="button" onClick={() => onPick("/etc")}>
          pick a folder
        </button>
      )}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Add a workflow" }));
  await user.click(screen.getByRole("menuitem", { name: "Open folder…" }));
  await user.click(screen.getByRole("button", { name: "pick a folder" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That folder is outside your home folder.");
});

test("/workflows/:id: Try this step starts a try from the latest finished run and the page follows it", async () => {
  const user = userEvent.setup();
  const path = `/workflows/${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`;
  const fake = mount(path, ({ raw }) => {
    raw.getWorkflow.mockResolvedValue(SAMPLE_PR_DIGEST_GET);
    raw.listRuns.mockResolvedValue({ runs: SAMPLE_WORKFLOW_RUNS.map((one) => ({ ...one, workflow_run_id: `wr_${one.session_id}` })) });
    raw.workflowStatus.mockImplementation(async (id: string) => (id === "wr_2" ? { ...SAMPLE_FLOW_RUN_RUNNING, run: { ...SAMPLE_FLOW_RUN_RUNNING.run, workflow_run_id: id }, reviews: [], steps: [...SAMPLE_FLOW_RUN_RUNNING.steps] } : { run: { ...SAMPLE_FLOW_RUN_RUNNING.run, workflow_run_id: id, status: "done" as const }, reviews: [], steps: [...SAMPLE_PR_DIGEST_LAST_RUN.steps] }));
  });
  await user.click(await screen.findByRole("button", { name: /^Summarise each pull request/ }));
  await user.click(screen.getByRole("button", { name: "Try this step" }));
  const finished = "wr_w_ok";
  await waitFor(() => expect(fake.raw.startWorkflowAgain).toHaveBeenCalledWith(finished, "summarise:1912", true));
  expect(await screen.findByRole("group", { name: "The run on the path" })).toBeTruthy();
  expect(fake.raw.workflowStatus).toHaveBeenCalledWith("wr_2");
});

// Step 3.15.11: one voice on the workflow page.

test("Never run has an icon like its neighbours", () => {
  render(detail({ runs: [] }));
  expect(within(screen.getByRole("group", { name: "About this workflow" })).getByText("Never run").querySelector("svg")).not.toBeNull();
});

const WITH_CODE = { codeHash: "h1", initialEditor: { problems: [], view: "outline" as const } };

test("the facts line has the model once, by its short name, and Save and the view switch at its right end", async () => {
  const user = userEvent.setup();
  const onEditStep = vi.fn(async () => ({ code: `${SAMPLE_PR_DIGEST_CODE}\n`, steps: SAMPLE_PR_DIGEST_STEPS, problems: [], workflow_model: { model: "anthropic/claude-haiku-5-5", now: "anthropic/claude-haiku-5-5", ready: true } }));
  render(detail({ ...WITH_CODE, onSave: async () => ({ code_hash: "h2", problems: [], steps: SAMPLE_PR_DIGEST_STEPS, workflow: SAMPLE_PR_DIGEST }), onEditStep, models: ["anthropic/claude-haiku-5-5"], workflowModel: { model: null, now: "anthropic/claude-sonnet-4-5", ready: true } }));
  const facts = within(screen.getByRole("group", { name: "About this workflow" }));
  const model = facts.getByRole("button", { name: "Model of this workflow" });
  expect(model.textContent).toBe("Sonnet 4.5· default");
  expect(model.getAttribute("title")).toBe("anthropic/claude-sonnet-4-5");
  // The editor has no row of its own: the view switch is inside the facts line.
  expect(facts.getByRole("group", { name: "View" })).toBeTruthy();
  expect(facts.getByText("Saved")).toBeTruthy();
  expect(screen.queryByText(/golem's default model · now/)).toBeNull();
  // Picking a model writes model= through the editor, and the Save button appears in the same line.
  await user.click(model);
  await user.click(screen.getByRole("button", { name: "anthropic/claude-haiku-5-5" }));
  await waitFor(() => expect(onEditStep).toHaveBeenCalledWith(SAMPLE_PR_DIGEST_CODE, "@workflow", "model", "anthropic/claude-haiku-5-5"));
  expect((await facts.findByRole("button", { name: "Save" })).textContent).toContain("Save");
  expect(facts.getByRole("button", { name: "Model of this workflow" }).textContent).toBe("Haiku 5.5");
});

test("each fact starts with an icon, and a last run that failed says so in the deny colour", () => {
  render(detail({ runs: SAMPLE_WORKFLOW_RUNS.filter((run) => run.status === "failed"), routines: [SAMPLE_WORKFLOW_ROUTINE], workflowModel: { model: null, now: "claude-sonnet-4-5", ready: true } }));
  const facts = screen.getByRole("group", { name: "About this workflow" });
  const file = within(facts).getByText("pr_digest.py");
  expect(file.querySelector("svg")).not.toBeNull();
  expect(file.querySelector("code")).toBeNull();
  const last = within(facts).getByRole("link", { name: /failed/ });
  expect(last.className).toContain("text-deny");
  expect(last.querySelector("svg")).not.toBeNull();
  expect(within(facts).getByTitle(/^Routine /).querySelector("svg")).not.toBeNull();
  expect(within(facts).getByRole("button", { name: "Model of this workflow" }).querySelector("svg")).not.toBeNull();
});

test("the page has no mono text outside the code, and an open step shows its condition as a literal", async () => {
  const user = userEvent.setup();
  render(detail({ ...WITH_CODE }));
  const mono = (root: ParentNode) => [...root.querySelectorAll("code, .font-mono")];
  expect(mono(screen.getByRole("group", { name: "About this workflow" }))).toEqual([]);
  const outline = screen.getByRole("list", { name: "Outline" });
  expect(mono(outline)).toEqual([]);
  // The condition is not under the name: it is a row inside the open step.
  await user.click(within(outline).getByRole("button", { name: /Tell you/ }));
  const open = within(screen.getByRole("group", { name: "Selected step" }));
  expect(open.getByText("Runs only when")).toBeTruthy();
  expect(open.getByText('reviewed["verdict"] != "reject"').tagName).toBe("CODE");
});

test("a step's line shows on hover and focus, and the clay ring is for the keyboard only", () => {
  render(detail({ ...WITH_CODE }));
  const row = within(screen.getByRole("list", { name: "Outline" })).getByRole("button", { name: /Summarise each pull request/ });
  expect(row.className).toContain("focus-visible:outline-2");
  expect(row.className).not.toMatch(/(^| )(outline-2|ring-clay|ring-2)( |$)/);
  const line = screen.getAllByRole("button", { name: /^Show lines? 15/ })[0]!;
  expect(line.textContent).toBe("lines 15–17");
  expect(line.className).toContain("opacity-0");
  // The kind and the line sit side by side in one flex row: the line is a sibling of the row button, not drawn over it.
  expect(line.className).not.toContain("absolute");
  expect(line.parentElement!.className).toContain("flex");
  expect(line.parentElement).toBe(row.parentElement);
  expect(line.className).toContain("group-focus-within:opacity-100");
});

test("the ask box is a centred column", () => {
  render(detail({ ...WITH_CODE, onSave: vi.fn(), onPropose: vi.fn() }));
  const form = screen.getByRole("textbox", { name: "Ask golem to change this workflow" }).closest("form")!;
  expect(form.parentElement!.className).toContain("max-w-column");
});

// Step 3.15.13: the last run on the path.

test("/workflows/:id: the last run is drawn on the path at rest, a bar draws an older run, and Show the plain flow takes it off", async () => {
  const user = userEvent.setup();
  const path = `/workflows/${encodeURIComponent(SAMPLE_PR_DIGEST.id)}`;
  const fake = mount(path, ({ raw }) => {
    raw.getWorkflow.mockResolvedValue(SAMPLE_PR_DIGEST_GET);
    raw.listRuns.mockResolvedValue({ runs: [{ ...SAMPLE_WORKFLOW_RUNS[2]!, workflow_run_id: "wr_fail" }, { ...SAMPLE_WORKFLOW_RUNS[1]!, workflow_run_id: "wr_ok" }] });
    raw.workflowStats.mockResolvedValue({
      runs: [
        { workflow_run_id: "wr_ok", status: "done", started_at: "2026-11-27T09:05:00Z", duration_ms: 420000, cost_usd: 0.31 },
        { workflow_run_id: "wr_fail", status: "failed", started_at: "2026-11-28T09:05:00Z", duration_ms: 160000, cost_usd: 0.05 },
      ],
      usual: { duration_ms: 420000, cost_usd: 0.31, of: 1 },
      steps: [{ key: "s1", kind: "tool", title: "List the pull requests", usual_ms: 10000 }],
    });
    raw.workflowStatus.mockImplementation(async (id: string) => ({
      run: { ...SAMPLE_FLOW_RUN_RUNNING.run, workflow_run_id: id, status: id === "wr_fail" ? ("failed" as const) : ("done" as const), started_at: "2026-11-27T09:05:00Z", finished_at: "2026-11-27T09:12:00Z" },
      reviews: [],
      steps: [...(id === "wr_fail" ? SAMPLE_PR_DIGEST_FAILED_RUN.steps : SAMPLE_PR_DIGEST_LAST_RUN.steps)],
    }));
  });
  // Where and why, without a click.
  const line = await screen.findByRole("status", { name: "The run on the path" });
  expect(line.textContent).toContain("the last run");
  expect(line.textContent).toContain("failed after 7 min");
  expect(await screen.findByText(/the model did not answer in time/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: /^List the pull requests/ }).textContent).toContain("usually 10 s");
  // A bar draws its run: that run's status is asked for, and the line names a run, not the last.
  const bars = within(await screen.findByRole("group", { name: "The last runs" })).getAllByRole("button");
  expect(bars).toHaveLength(2);
  await user.click(bars[0]!);
  await waitFor(() => expect(fake.raw.workflowStatus).toHaveBeenCalledWith("wr_ok"));
  await waitFor(() => expect(screen.getByRole("status", { name: "The run on the path" }).textContent).toContain("On the path: the run"));
  expect(screen.queryByText(/the model did not answer in time/i)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show the plain flow" }));
  expect(screen.getByRole("status", { name: "The plain flow" })).toBeTruthy();
});
