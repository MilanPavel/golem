import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import { createPage } from "./page.ts";
import { PageProvider, useWorkflowStats } from "./page-context.tsx";
import { fakeClient, fakeFrame } from "./test-support.ts";
import { workflowStatsKey } from "./workflows.ts";

const STATS = {
  runs: [{ workflow_run_id: "wr_1", session_id: null, status: "done" as const, started_at: "2026-12-01T10:00:00+00:00", duration_ms: 4000, cost_usd: 0.1 }],
  usual: { duration_ms: 4000, cost_usd: 0.1, of: 1 },
  steps: [{ key: "fetch", title: "fetch", kind: "step" as const, usual_ms: 2000 }],
};

function setup() {
  const fake = fakeClient();
  const doc = new EventTarget() as unknown as Document;
  (doc as { visibilityState: string }).visibilityState = "visible";
  const page = createPage(fake.client, { frame: fakeFrame(), doc });
  page.start();
  const wrapper = ({ children }: { children: ReactNode }) => <PageProvider page={page}>{children}</PageProvider>;
  return { fake, page, wrapper };
}

test("useWorkflowStats reads workflow.stats for the workflow", async () => {
  const { fake, page, wrapper } = setup();
  fake.raw.workflowStats.mockResolvedValue(STATS);
  const hook = renderHook(() => useWorkflowStats("w1"), { wrapper });
  await waitFor(() => expect(hook.result.current.data).toEqual(STATS));
  expect(fake.raw.workflowStats).toHaveBeenCalledWith("w1");
  page.stop();
});

test("useWorkflowStats with no workflow waits and reads nothing", async () => {
  const { fake, page, wrapper } = setup();
  const hook = renderHook(() => useWorkflowStats(null), { wrapper });
  expect(hook.result.current.fetchStatus).toBe("idle");
  expect(fake.raw.workflowStats).not.toHaveBeenCalled();
  page.stop();
});

test("the stats of a workflow with no runs are empty lists and no usual", async () => {
  const { page, wrapper } = setup();
  const hook = renderHook(() => useWorkflowStats("w2"), { wrapper });
  await waitFor(() => expect(hook.result.current.data).toEqual({ runs: [], usual: null, steps: [] }));
  page.stop();
});

test("the stats key is per workflow", () => {
  expect(workflowStatsKey("w1")).toEqual(["workflow.stats", "w1"]);
  expect(workflowStatsKey("w1")).not.toEqual(workflowStatsKey("w2"));
});
