import { expect, test } from "bun:test";

import { API_STATES, EVENT_MAP, GOLEM_STATES, apiState, isEnding, sseFrame, termsOf, toApiEvent, toRun } from "./runs-map.ts";

test("every golem run state maps to an API state, and every API state is reached", () => {
  const reached = new Set<string>();
  for (const golem of GOLEM_STATES) {
    for (const reviewing of [true, false]) reached.add(apiState(golem, reviewing));
  }
  expect([...reached].sort()).toEqual([...API_STATES].sort());
  expect(apiState("pending", false)).toBe("submitted");
  expect(apiState("waiting", true)).toBe("input-required");
  expect(apiState("waiting", false)).toBe("working");
  expect(apiState("cancelled", false)).toBe("canceled");
  expect(() => apiState("paused", false)).toThrow();
});

test("the terms of a state list exactly the golem states that map to it", () => {
  for (const state of API_STATES) {
    const terms = termsOf(state);
    expect(terms.length).toBeGreaterThan(0);
    for (const t of terms) expect(apiState(t.status, t.reviewing ?? false)).toBe(state);
  }
  expect(termsOf("working")).toEqual([{ status: "running" }, { status: "waiting", reviewing: false }]);
});

test("every event the daemon logs is mapped, and none is sent that the YAML does not name", () => {
  const logged = [
    "workflow.run.started",
    "workflow.run.waiting",
    "workflow.run.resumed",
    "workflow.run.done",
    "workflow.run.failed",
    "workflow.run.cancelled",
    "workflow.run.error",
    "workflow.step.started",
    "workflow.step.done",
    "workflow.step.failed",
    "workflow.step.waiting",
    "workflow.step.in_doubt",
    "workflow.output.added",
  ];
  for (const name of logged) expect(EVENT_MAP[name]).not.toBeUndefined();
  expect(Object.keys(EVENT_MAP).sort()).toEqual([...logged, "workflow.step.progress", "workflow.run.updated"].sort());
  const names = new Set(["run.status", "step.started", "step.finished", "run.interrupt", "run.output", "run.error"]);
  for (const name of logged) {
    const api = toApiEvent({ seq: 1, name, params: { key: "k", kind: "step", title: "T", status: "done" } });
    expect(names.has(api?.event ?? "")).toBe(true);
  }
  expect(toApiEvent({ seq: 1, name: "workflow.step.progress", params: {} })).toBeNull();
  expect(toApiEvent({ seq: 1, name: "workflow.run.updated", params: {} })).toBeNull();
  expect(() => toApiEvent({ seq: 1, name: "workflow.run.exploded", params: {} })).toThrow();
});

test("events carry the sequence number as id and the shapes of the YAML", () => {
  expect(toApiEvent({ seq: 4, name: "workflow.run.waiting", params: { reviewing: true } })).toEqual({ id: 4, event: "run.status", data: { status: "input-required" } });
  expect(toApiEvent({ seq: 5, name: "workflow.run.waiting", params: {} })?.data).toEqual({ status: "working" });
  expect(toApiEvent({ seq: 6, name: "workflow.run.failed", params: {} })?.data).toEqual({ status: "failed" });
  expect(toApiEvent({ seq: 7, name: "workflow.run.error", params: { error: "boom" } })).toEqual({ id: 7, event: "run.error", data: { code: "workflow_failed", message: "boom" } });
  expect(toApiEvent({ seq: 8, name: "workflow.step.in_doubt", params: { key: "k", kind: "tool", title: "T", status: "in_doubt", cost_usd: null } })?.data).toEqual({
    key: "k",
    kind: "tool",
    title: "T",
    status: "in_doubt",
    error: null,
    cost_usd: null,
    line: null,
  });
  expect(toApiEvent({ seq: 9, name: "workflow.step.waiting", params: { key: "review:reply", title: "Reply", ask: "Look.", draft: "Hello" } })?.data).toEqual({
    id: "review:reply",
    kind: "review",
    title: "Reply",
    ask: "Look.",
    draft: "Hello",
  });
  expect(toApiEvent({ seq: 10, name: "workflow.output.added", params: { position: 0, title: "T", summary: null, value: null, size: 90000 } })?.data).toEqual({ position: 0, title: "T", summary: null, size: 90000 });
  expect(isEnding("workflow.run.done") && isEnding("workflow.run.failed") && isEnding("workflow.run.cancelled")).toBe(true);
  expect(isEnding("workflow.run.waiting")).toBe(false);
  expect(sseFrame({ id: 3, event: "run.status", data: { status: "working" } })).toBe('id: 3\nevent: run.status\ndata: {"status":"working"}\n\n');
});

test("a run resource has cost as recorded, no token counts, and an empty interrupts list", () => {
  const run = toRun(
    {
      run: { workflow_run_id: "wr_1", name: "score", status: "done", created_at: "c", updated_at: "u", result: { ok: true }, outputs: [{ title: "T", summary: "S", value: 1 }], cost_usd: 0.25, metadata: { a: "b" } },
      reviews: [],
    },
    "u1",
  );
  expect(run).toEqual({
    id: "wr_1",
    workflow: "score",
    user: "u1",
    status: "completed",
    created_at: "c",
    updated_at: "u",
    interrupts: [],
    usage: { cost_usd: 0.25 },
    metadata: { a: "b" },
    output: { result: { ok: true }, items: [{ position: 0, title: "T", summary: "S", value: 1 }] },
  });
  const failed = toRun({ run: { workflow_run_id: "wr_2", name: "s", status: "failed", error: "boom", outputs: [] } }, "u1");
  expect(failed["error"]).toEqual({ code: "workflow_failed", message: "boom" });
  expect("output" in failed).toBe(false);
});

test("the open reviews of a run are its interrupts: the key is the id, the step's title is the title", () => {
  const run = toRun(
    {
      run: { workflow_run_id: "wr_1", name: "score", status: "waiting", outputs: [] },
      steps: [{ key: "review:a", kind: "review", title: "Send the first?" }, { key: "other", kind: "step", title: "x" }],
      reviews: [
        { key: "review:a", ask: "First?", draft: "d" },
        { key: "review:b", ask: "Second?", draft: { body: 1 } },
      ],
    },
    "u1",
  );
  expect(run["status"]).toBe("input-required");
  expect(run["interrupts"]).toEqual([
    { id: "review:a", kind: "review", title: "Send the first?", ask: "First?", draft: "d" },
    { id: "review:b", kind: "review", title: "Second?", ask: "Second?", draft: { body: 1 } },
  ]);
  // a list page knows only that a review is open
  expect(toRun({ run: { workflow_run_id: "wr_2", name: "s", status: "waiting", outputs: [] }, reviews: [{}] }, "u1")["interrupts"]).toEqual([]);
});
