import type { WorkflowRunInfo, WorkflowStepInfo } from "../../store/workflows.ts";
import type { FollowedRun } from "./editor/run-follow.ts";
import { SAMPLE_DRAFT_STORIES, WORKFLOWS_NOW } from "./sample.ts";

/** A run as the page follows it: the folded `workflow.status` of the run, for the samples and tests. */
export type SampleFollowedRun = Pick<FollowedRun, "run" | "steps">;

/** A time `seconds` before the samples' "now". */
const ago = (seconds: number): string => new Date(WORKFLOWS_NOW - seconds * 1000).toISOString();

const MODEL = "claude-haiku-5-5";

const base = (extra: Partial<WorkflowRunInfo>): WorkflowRunInfo => ({
  workflow_run_id: "wr_stories",
  workflow_id: SAMPLE_DRAFT_STORIES.id,
  name: SAMPLE_DRAFT_STORIES.name,
  title: "Draft stories",
  description: SAMPLE_DRAFT_STORIES.description,
  status: "running",
  trigger: "manual",
  inputs: {},
  session_id: null,
  started_at: ago(12),
  finished_at: null,
  error: null,
  ...extra,
});

const one = (key: string, extra: Partial<WorkflowStepInfo>): WorkflowStepInfo => ({
  key,
  kind: "step",
  title: key,
  status: "done",
  attempts: 1,
  started_at: ago(12),
  finished_at: ago(12),
  ...extra,
});

const INPUTS = one("code-1", { title: "Take the inputs", result: "5 inputs, all fine" as unknown as WorkflowStepInfo["result"], line: "5 inputs, all fine", finished_at: ago(11.9) });

const TRY_ONE = one("stories", { kind: "llm", title: "Draft the stories", model: MODEL, cost_usd: 0.002, started_at: ago(11.9), finished_at: ago(5.7), result: "4 stories" as unknown as WorkflowStepInfo["result"], line: "4 stories" });

const CHECK_ONE = one("check", { title: "Check the answer", started_at: ago(5.7), finished_at: ago(5.6), result: "1 problem: the story “Mentored the new team” has no number" as unknown as WorkflowStepInfo["result"], line: "1 problem: the story “Mentored the new team” has no number" });

const WRITING = "Led the migration of the billing service to the new queue\nMentored the new team of six engineers\nCut the nightly build from 40 to 12 minutes";

/** The first try of the morning's stories: the model is writing, its text so far under the step. */
export const SAMPLE_FLOW_RUN_RUNNING: SampleFollowedRun = {
  run: base({ started_at: ago(2.4) }),
  steps: [
    { ...INPUTS, started_at: ago(2.4), finished_at: ago(2.3) },
    one("stories", { kind: "llm", title: "Draft the stories", status: "running", model: MODEL, started_at: ago(2.3), finished_at: null, progress: WRITING }),
  ],
};

/** The second try: the first try's lines stay, the step is renamed, the model writes again. */
export const SAMPLE_FLOW_RUN_RETRY: SampleFollowedRun = {
  run: base({ started_at: ago(8.1) }),
  steps: [
    INPUTS,
    TRY_ONE,
    CHECK_ONE,
    one("stories_again", { kind: "llm", title: "Draft the stories again", status: "running", model: MODEL, started_at: ago(5.6), finished_at: null, progress: WRITING.split("\n").slice(0, 2).join("\n") }),
  ],
};

const RESULT = { stories: ["Led the migration of the billing service", "Mentored the new team of six engineers", "Cut the nightly build from 40 to 12 minutes", "Ran the incident review"], asks: ["Tell us about a time you led a team"] };

/** A run that finished on its second try, with its result. */
export const SAMPLE_FLOW_RUN_DONE: SampleFollowedRun = {
  run: base({ status: "done", started_at: ago(12.9), finished_at: ago(0), summary: "4 new stories, 6 asks", result: RESULT }),
  steps: [
    { ...INPUTS, started_at: ago(12.9), finished_at: ago(12.8) },
    { ...TRY_ONE, started_at: ago(12.8), finished_at: ago(6.3) },
    { ...CHECK_ONE, started_at: ago(6.3), finished_at: ago(6.2) },
    one("stories_again", { kind: "llm", title: "Draft the stories again", model: MODEL, cost_usd: 0.002, started_at: ago(6.2), finished_at: ago(0.1), result: "4 stories" as unknown as WorkflowStepInfo["result"], line: "4 stories" }),
    one("check_2", { title: "Check the answer", started_at: ago(0.1), finished_at: ago(0), result: "no problems" as unknown as WorkflowStepInfo["result"], line: "no problems" }),
  ],
};

/** A run that failed on its second try: the step says why in one line, the run says it in the strip. */
export const SAMPLE_FLOW_RUN_FAILED: SampleFollowedRun = {
  run: base({ status: "failed", started_at: ago(30), finished_at: ago(0), error: "the model did not answer in time\nAsk again, or pick another model." }),
  steps: [
    { ...INPUTS, started_at: ago(30), finished_at: ago(29.9) },
    { ...TRY_ONE, started_at: ago(29.9), finished_at: ago(23) },
    { ...CHECK_ONE, started_at: ago(23), finished_at: ago(22.9) },
    one("stories_again", { kind: "llm", title: "Draft the stories again", status: "failed", model: MODEL, started_at: ago(22.9), finished_at: ago(0), error: "the model did not answer in time\nAsk again, or pick another model." }),
  ],
};
