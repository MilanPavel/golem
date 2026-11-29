import assert from "node:assert/strict";
import { test } from "node:test";

import { runWhenText } from "./routines.ts";
import type { RunLike } from "./runs.ts";
import {
  filterRuns,
  hasRunFilters,
  parseRunBy,
  parseRunState,
  runByChipText,
  runDayGroups,
  runDayHeading,
  runPageGroups,
  runStartedBy,
  runStateChipText,
  runStateOf,
} from "./runs-days.ts";

const NOW = new Date(2026, 10, 17, 18, 30).getTime();
const at = (daysAgo: number, hour: number): string => new Date(2026, 10, 17 - daysAgo, hour, 0).toISOString();
const run = (id: string, extra: Partial<Omit<RunLike, "session_id">> = {}): RunLike & { session_id: string } => ({ session_id: id, kind: "routine", status: "succeeded", ...extra });

test("runs fall under Today, Yesterday and then the date, newest day first, and an empty day has no heading", () => {
  const runs = [run("old", { started_at: at(5, 9) }), run("y", { started_at: at(1, 8) }), run("t1", { started_at: at(0, 8) }), run("t2", { started_at: at(0, 9) })];
  const groups = runDayGroups(runs, NOW);
  assert.deepEqual(
    groups.map((group) => [group.label, group.items.map((item) => item.session_id)]),
    [
      ["Today", ["t2", "t1"]],
      ["Yesterday", ["y"]],
      [runWhenText(at(5, 9), NOW), ["old"]],
    ],
  );
  assert.equal(groups[2]!.label, "Thu 12 Nov");
  assert.equal(runDayHeading(groups[0]!), "Today (2)");
  assert.deepEqual(runDayGroups([], NOW), []);
});

test("the page keeps Needs you and Running on top, shows only groups with runs, and puts the rest under days", () => {
  const runs = [
    run("t", { started_at: at(0, 9) }),
    run("w", { status: "waiting", started_at: at(2, 9) }),
    run("r", { status: "running", started_at: at(3, 9) }),
    run("q", { status: "queued", started_at: at(0, 10) }),
  ];
  assert.deepEqual(
    runPageGroups(runs, NOW).map((group) => [group.label, group.items.map((item) => item.session_id)]),
    [
      ["Needs you", ["w"]],
      ["Running", ["q", "r"]],
      ["Today", ["t"]],
    ],
  );
  assert.deepEqual(runPageGroups([run("t", { started_at: at(0, 9) })], NOW).map((group) => group.label), ["Today"]);
});

test("a future start is today and a run with no readable start is last, under Earlier", () => {
  const groups = runDayGroups([run("bad", { started_at: "nope" }), run("none"), run("future", { started_at: at(-1, 9) }), run("y", { started_at: at(1, 9) })], NOW);
  assert.deepEqual(
    groups.map((group) => [group.label, group.items.map((item) => item.session_id)]),
    [
      ["Today", ["future"]],
      ["Yesterday", ["y"]],
      ["Earlier", ["bad", "none"]],
    ],
  );
});

test("who started a run is read from its trigger, and from its kind for a detached ask", () => {
  assert.equal(runStartedBy(run("a", { trigger: "manual" })), "you");
  assert.equal(runStartedBy(run("b", { trigger: "schedule" })), "routine");
  assert.equal(runStartedBy(run("c", { trigger: "watch" })), "routine");
  assert.equal(runStartedBy(run("d", { trigger: "hook" })), "routine");
  assert.equal(runStartedBy({ kind: "ask", status: "succeeded" }), "cli");
  // A workflow run says nothing about who started it.
  assert.equal(runStartedBy({ kind: "workflow", origin: "workflow:x", status: "succeeded", workflow_run_id: "wr" }), null);
});

test("a state is the words the rows use, with queued and running as one", () => {
  const states = (["queued", "running", "waiting", "succeeded", "failed", "cancelled", "skipped"] as const).map((status) => runStateOf(run("x", { status })));
  assert.deepEqual(states, ["running", "running", "waiting", "finished", "failed", "stopped", "skipped"]);
});

test("filters combine, and a null filter keeps everything", () => {
  const runs = [
    run("a", { trigger: "manual", status: "failed" }),
    run("b", { trigger: "schedule", status: "failed" }),
    run("c", { trigger: "schedule", status: "succeeded", origin: "workflow:pr", workflow_id: "/p::pr" }),
    { kind: "workflow", origin: "workflow:pr", workflow_id: "/p::pr", status: "failed", workflow_run_id: "wr" } as RunLike,
  ];
  const ids = (list: RunLike[]) => list.map((item) => item.session_id ?? item.workflow_run_id);
  assert.deepEqual(ids(filterRuns(runs, {})), ["a", "b", "c", "wr"]);
  assert.deepEqual(ids(filterRuns(runs, { state: "failed" })), ["a", "b", "wr"]);
  assert.deepEqual(ids(filterRuns(runs, { state: "failed", by: "routine" })), ["b"]);
  assert.deepEqual(ids(filterRuns(runs, { workflow: "/p::pr", state: "failed" })), ["wr"]);
  assert.deepEqual(ids(filterRuns(runs, { by: "you", state: "finished" })), []);
  assert.equal(hasRunFilters({}), false);
  assert.equal(hasRunFilters({ state: "failed" }), true);
});

test("a workflow run is started by who its stored trigger says, and a routine firing's trigger wins", () => {
  const flow = (workflow_trigger: string | null, trigger?: RunLike["trigger"]) => run("w", { kind: "workflow", origin: "workflow:pr", workflow_trigger, trigger });
  assert.equal(runStartedBy(flow("manual")), "you");
  assert.equal(runStartedBy(flow("try")), "you");
  assert.equal(runStartedBy(flow("chat")), "golem");
  assert.equal(runStartedBy(flow("routine:nightly")), "routine");
  assert.equal(runStartedBy(flow("manual", "schedule")), "routine");
  assert.equal(runStartedBy(flow("routine:nightly", "manual")), "you");
  assert.equal(runStartedBy(flow(null)), null);
  const runs = [flow("manual"), flow("chat"), run("c", { kind: "ask" })];
  assert.equal(filterRuns(runs, { by: "golem" }).length, 1);
  assert.equal(filterRuns(runs, { by: "you" }).length, 1);
  assert.equal(parseRunBy("golem"), "golem");
  assert.equal(runByChipText("golem"), "Started by: golem");
});

test("an address value that is not an option is ignored, and the chips say their choice", () => {
  assert.equal(parseRunBy("routine"), "routine");
  assert.equal(parseRunBy("robot"), null);
  assert.equal(parseRunBy(null), null);
  assert.equal(parseRunState("waiting"), "waiting");
  assert.equal(parseRunState("done"), null);
  assert.equal(runByChipText(null), "Started by: anyone");
  assert.equal(runByChipText("cli"), "Started by: The CLI");
  assert.equal(runStateChipText(null), "State: any");
  assert.equal(runStateChipText("waiting"), "State: Waiting for you");
});
