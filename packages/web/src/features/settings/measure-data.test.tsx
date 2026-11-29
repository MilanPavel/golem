import type { EvalDataMeasurement, EvalDataSummary, EvalPlanArm } from "../../store/evals.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../app.tsx";
import { createPage } from "../../store/page.ts";
import { PageProvider } from "../../store/page-context.tsx";
import { fakeClient, fakeFrame, summary } from "../../store/test-support.ts";
import { closePalette } from "../palette/index.ts";
import { SAMPLE_AGENTS } from "./agents-sample.ts";
import { showAgentsTab } from "./agents-tab.ts";
import { SAMPLE_DATA_BOTH, SAMPLE_DATA_DONE, SAMPLE_DATA_HISTORY, SAMPLE_DATA_QUESTIONS, SAMPLE_DATA_RUNNING } from "./measure-data-sample.ts";
import { settingsContextStore } from "./index.ts";

const FOLDER = "/Users/you/repos/golem";
const ARMS: EvalPlanArm[] = [{ name: "local-32k", label: "Local, 32K window", kind: "local", tier: "local", model: "ollama/qwen3:14b", window: 32768, asks: 5, minutes: 12, verdict: "fits", needed_gb: 10, ram_gb: 36, free_gb: 24, reason: "It fits." }];

function mount(opts: { get?: EvalDataMeasurement; list?: EvalDataSummary[]; plan?: { running: string | null } } = {}) {
  history.replaceState(null, "", "/settings/agents");
  const fake = fakeClient();
  fake.raw.listAgents.mockResolvedValue({ agents: SAMPLE_AGENTS });
  fake.raw.agentsKeep.mockResolvedValue({ ok: true, errors: [], values: { keep_days: 7, keep_problem_days: 30, use_helpers: "ask" } });
  fake.raw.status.mockResolvedValue({ version: "0.5.0" });
  fake.raw.evalsPlan.mockResolvedValue({ arms: ARMS, running: null });
  fake.raw.evalsDataPlan.mockResolvedValue({ arms: ARMS, questions: [...SAMPLE_DATA_QUESTIONS], running: opts.plan?.running ?? null });
  fake.raw.evalsDataList.mockResolvedValue({ measurements: opts.list ?? [] });
  if (opts.get !== undefined) fake.raw.evalsDataGet.mockResolvedValue({ measurement: opts.get });
  const page = createPage(fake.client, { frame: fakeFrame() });
  page.start();
  fake.setState({ status: "connected" });
  act(() => {
    fake.emitSummary(summary("a", "2026-11-01T11:59:00Z", FOLDER));
  });
  settingsContextStore.set({ sessionId: "a", cwd: FOLDER });
  render(
    <PageProvider page={page}>
      <App />
    </PageProvider>,
  );
  return { user: userEvent.setup(), fake };
}

async function openData(m: ReturnType<typeof mount>) {
  await screen.findByText("7 agents");
  await m.user.click(screen.getByRole("tab", { name: /^Measure/ }));
  const panel = screen.getByRole("tabpanel", { name: /^Measure/ });
  await m.user.click(within(panel).getByRole("button", { name: "Data" }));
  return panel;
}

beforeEach(() => {
  localStorage.clear();
  settingsContextStore.set(null);
  showAgentsTab("agents");
});
afterEach(() => {
  closePalette();
  settingsContextStore.set(null);
  history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
  showAgentsTab("agents");
});

test("Helpers stays the page it was; Data shows who answers and the questions", async () => {
  const m = mount();
  await screen.findByText("7 agents");
  await m.user.click(screen.getByRole("tab", { name: /^Measure/ }));
  const panel = screen.getByRole("tabpanel", { name: /^Measure/ });
  expect(await within(panel).findByRole("list", { name: "Arms of the measurement" })).toBeTruthy();
  expect(panel.textContent).toContain("fixed asks twice");
  expect(within(panel).getByRole("button", { name: "Helpers" }).getAttribute("aria-pressed")).toBe("true");
  await m.user.click(within(panel).getByRole("button", { name: "Data" }));
  await within(panel).findByText("See the 5 questions");
  expect(within(panel).getByRole("button", { name: "The chat" }).getAttribute("aria-pressed")).toBe("true");
  await m.user.click(within(panel).getByRole("button", { name: "Both" }));
  await waitFor(() => expect(m.fake.raw.evalsDataPlan).toHaveBeenLastCalledWith(undefined, undefined, "both"));
  await m.user.click(within(panel).getByRole("button", { name: "Helpers" }));
  expect(panel.textContent).toContain("fixed asks twice");
});

test("start sends the arm and who, and opens the run", async () => {
  const m = mount({ get: SAMPLE_DATA_RUNNING });
  const panel = await openData(m);
  await m.user.click(await within(panel).findByRole("checkbox", { name: "Local, 32K window" }));
  await m.user.click(within(panel).getByRole("button", { name: "The analyst helper" }));
  await m.user.click(within(panel).getByRole("button", { name: "Start" }));
  await waitFor(() => expect(m.fake.raw.evalsDataStart).toHaveBeenCalledWith({ arms: ["local-32k"], who: "analyst", allow_tight: false }));
  expect(m.fake.raw.evalsStart).not.toHaveBeenCalled();
  await within(panel).findByRole("progressbar");
});

test("a data run shows the dot on the tab", async () => {
  mount({ list: [{ ...SAMPLE_DATA_HISTORY[0], state: "running", runs_played: 1 } as EvalDataSummary] });
  await screen.findByText("7 agents");
  await waitFor(() => expect(screen.getByRole("tab", { name: /^Measure/ }).querySelector("[data-measuring]")).not.toBeNull());
});

test("a finished measurement: tiles, the line against the last, categories and the table", async () => {
  const m = mount({ list: [...SAMPLE_DATA_HISTORY], get: SAMPLE_DATA_DONE });
  const panel = await openData(m);
  await m.user.click((await within(panel).findAllByRole("button", { name: /Open the measurement of .*Done/ }))[0] as HTMLElement);
  const numbers = await within(panel).findByRole("list", { name: "Numbers" });
  expect(numbers.textContent).toContain("3 / 5");
  expect(numbers.textContent).toContain("1.4");
  expect(numbers.textContent).toContain("median time per question");
  const line = within(panel).getByRole("status");
  expect(line.getAttribute("data-compare")).toBe("bad");
  expect(line.textContent).toContain("2 fewer right than 27 Nov");
  expect(line.textContent).toContain("ratios · avg order");
  expect(line.textContent).toContain("traps · novak");
  expect(within(panel).getByRole("list", { name: "Categories" }).textContent).toContain("ratios");
  const table = within(panel).getByRole("table", { name: /^Questions/ });
  expect(table.textContent).toContain("84.02 (counted refunds)");
  expect(within(panel).queryByRole("button", { name: "Use these numbers" })).toBeNull();
  // An opened row: the question, expected, the check query, the answer and each SQL with its error or rows.
  await m.user.click(within(table).getByRole("button", { name: /average order value/ }));
  expect(table.textContent).toContain("select avg(amount) from orders where amount > 0");
  expect(table.textContent).toContain("Error: Column amnt does not exist");
  expect(table.textContent).toContain("1 row");
});

test("pin as baseline and delete go through the data calls", async () => {
  const m = mount({ list: [...SAMPLE_DATA_HISTORY], get: SAMPLE_DATA_DONE });
  const panel = await openData(m);
  await m.user.click((await within(panel).findAllByRole("button", { name: /Open the measurement of .*Done/ }))[0] as HTMLElement);
  await m.user.click(await within(panel).findByRole("button", { name: "Pin as baseline" }));
  await waitFor(() => expect(m.fake.raw.evalsDataPin).toHaveBeenCalledWith("d1", true));
  await m.user.click(within(panel).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(m.fake.raw.evalsDelete).toHaveBeenCalledWith("d1"));
});

test("with both ways the table has two answer columns", async () => {
  const m = mount({ list: [...SAMPLE_DATA_HISTORY], get: SAMPLE_DATA_BOTH });
  const panel = await openData(m);
  await m.user.click((await within(panel).findAllByRole("button", { name: /Open the measurement of .*Done/ }))[0] as HTMLElement);
  const table = await within(panel).findByRole("table", { name: /^Questions/ });
  expect(within(table).getByRole("columnheader", { name: "Said by the chat" })).toBeTruthy();
  expect(within(table).getByRole("columnheader", { name: "Said by the analyst helper" })).toBeTruthy();
});
