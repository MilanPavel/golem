import type { WorkflowEntryInfo, WorkflowOutlineStep } from "../../store/workflows.ts";

/**
 * Two real workflows as the outline reads them since protocol 2.207: small steps, early stops as `next`, `maybe`,
 * and what Finish gives. The step lines are found in the code, so they stay right when the code changes.
 */

const lineOf = (code: string, needle: string, from = 1): number => {
  const at = code.split("\n").findIndex((line, index) => index + 1 >= from && line.includes(needle));
  if (at < 0) throw new Error(`no line with ${needle}`);
  return at + 1;
};

const make = (id: string, kind: string, title: string, lines: [number, number], extra: Partial<WorkflowOutlineStep> = {}): WorkflowOutlineStep => ({ id, kind, title, lines, ...extra });

export const SAMPLE_NIGHTLY_SCOUT: WorkflowEntryInfo = {
  id: "/Users/you/.golem/workflows/nightly_scout.py::nightly_scout",
  name: "nightly_scout",
  path: "/Users/you/.golem/workflows/nightly_scout.py",
  project: null,
  state: "ok",
  trigger: { kind: "manual" },
  title: "Nightly scout",
  inputs: [
    { name: "profile", type: "str" },
    { name: "postings", type: "str" },
    { name: "top", type: "int", default: "5" },
  ],
  description: "Scores each posting for one person and writes a short brief of the best ones.",
};

export const SAMPLE_NIGHTLY_SCOUT_CODE = `from pydantic import BaseModel

from golem.workflow import Run, WorkflowError, manual, workflow


class Input(BaseModel):
    profile: str
    postings: str
    top: int = 5


@workflow(
    trigger=manual(),
    inputs=Input,
    description="Scores each posting for one person and writes a short brief of the best ones.",
)
async def nightly_scout(run: Run) -> dict:
    given = Input.model_validate(run.inputs)
    results = await score_all(run, given)
    scored = [s for s in results if isinstance(s, Scored)]
    failures = [str(r) for r in results if not isinstance(r, Scored)]
    if not scored:
        raise WorkflowError(f"No posting could be scored: {failures[0]}")
    best = sorted(scored, key=lambda s: s.total, reverse=True)[: given.top]
    brief = None
    if best:
        # step: Write the brief
        # Asks the model for a short brief of the best postings.
        got = await run.llm(
            brief_prompt(given, best),
            schema=Brief,
            key="brief",
            title="Write the brief",
        )
        written = Brief.model_validate(got)
        brief = written.model_dump(mode="json")
    return {
        "scores": [s.model_dump(mode="json") for s in scored],
        "brief": brief,
    }
`;

export const SAMPLE_NIGHTLY_SCOUT_HASH = "5c1e9a07b3d2";

export const SAMPLE_NIGHTLY_SCOUT_STEPS: WorkflowOutlineStep[] = [
  make("code-1", "code", "Take the inputs", [lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "given ="), lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "results =")], {
    does: "Reads the postings and scores each one.",
    next: [{ when: "not scored", to: "fail", text: "No posting could be scored", scope: null }],
  }),
  make("code-2", "code", "best = sorted(scored, key=lambda s: s.total, reverse=True)[: given.top]", [lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "best = sorted"), lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "best = sorted")], { small: true }),
  make("brief", "llm", "Write the brief", [lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "got = await"), lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "        )")], {
    does: "Asks the model for a short brief of the best postings.",
    key: "brief",
    condition: "best",
    maybe: true,
  }),
  make("code-3", "code", "written = Brief.model_validate(got)", [lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "written ="), lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "brief = written")], { small: true, condition: "best", maybe: true }),
  make("end:finish", "end", "Finish", [lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "return {"), lineOf(SAMPLE_NIGHTLY_SCOUT_CODE, "    }")], { end: "finish", gives: ["scores", "brief"] }),
];

export const SAMPLE_PREP_PACK: WorkflowEntryInfo = {
  id: "/Users/you/.golem/workflows/prep_pack.py::prep_pack",
  name: "prep_pack",
  path: "/Users/you/.golem/workflows/prep_pack.py",
  project: null,
  state: "ok",
  trigger: { kind: "manual" },
  title: "Prepare an interview",
  inputs: [
    { name: "profile", type: "str" },
    { name: "posting", type: "str", default: '""' },
    { name: "mode", type: "str", default: '"posting"' },
    { name: "research", type: "str", default: '""' },
  ],
  description: "Research the company, then write the prep pack: facts with sources, the process, likely questions, the gaps, questions for them, money.",
};

export const SAMPLE_PREP_PACK_CODE = `from pydantic import BaseModel, ValidationError

from golem.workflow import Run, WorkflowError, manual, workflow


class Input(BaseModel):
    profile: str
    posting: str = ""
    mode: str = "posting"
    research: str = ""


@workflow(
    trigger=manual(),
    inputs=Input,
    description="Research the company, then write the prep pack for an interview.",
)
async def prep_pack(run: Run) -> dict:
    given = Input.model_validate(run.inputs)
    research = given.research
    if given.mode == "posting" and not research:
        got = await run.agent(
            "researcher",
            brief=research_brief(given),
            title="Research the company",
        )
        research = got["answer"]
        research = tidy(research)
    brief = write_brief(given, research)
    last = ""
    for attempt in (1, 2):
        got = await run.agent(
            "writer",
            brief=brief + last,
            gets=Pack,
            key=f"pack_{attempt}",
            title="Write the pack",
        )
        try:
            pack = Pack.model_validate(got["answer"])
            break
        except ValidationError as error:
            last = f"\\nYour last pack did not fit: {error}"
    else:
        raise WorkflowError(f"the writer's pack does not fit the schema: {last}")
    return {
        "pack": pack.model_dump(mode="json"),
        "research": research,
    }
`;

export const SAMPLE_PREP_PACK_HASH = "a84d20f6e1c7";

const PACK_LOOP = { id: "loop-1", title: "Up to 2 tries", lines: [lineOf(SAMPLE_PREP_PACK_CODE, "for attempt"), lineOf(SAMPLE_PREP_PACK_CODE, "last = f")] as [number, number] };

export const SAMPLE_PREP_PACK_STEPS: WorkflowOutlineStep[] = [
  make("code-1", "code", "Take the inputs", [lineOf(SAMPLE_PREP_PACK_CODE, "given ="), lineOf(SAMPLE_PREP_PACK_CODE, "given =")]),
  make("code-2", "code", "research = given.research", [lineOf(SAMPLE_PREP_PACK_CODE, "research = given"), lineOf(SAMPLE_PREP_PACK_CODE, "research = given")], { small: true }),
  make("research", "agent", "Research the company", [lineOf(SAMPLE_PREP_PACK_CODE, "got = await"), lineOf(SAMPLE_PREP_PACK_CODE, "        )")], {
    does: "Reads the company's public pages and notes facts with their sources.",
    agent: "researcher",
    key: "research",
    condition: 'given.mode == "posting" and not research',
    maybe: true,
  }),
  make("code-3", "code", 'research = got["answer"]', [lineOf(SAMPLE_PREP_PACK_CODE, 'research = got'), lineOf(SAMPLE_PREP_PACK_CODE, 'research = got')], { small: true, condition: 'given.mode == "posting" and not research', maybe: true }),
  make("code-3b", "code", "research = tidy(research)", [lineOf(SAMPLE_PREP_PACK_CODE, "research = tidy"), lineOf(SAMPLE_PREP_PACK_CODE, "research = tidy")], { small: true, condition: 'given.mode == "posting" and not research', maybe: true }),
  make("code-4", "code", "Write the brief", [lineOf(SAMPLE_PREP_PACK_CODE, "brief = write_brief"), lineOf(SAMPLE_PREP_PACK_CODE, "brief = write_brief")], { does: "Puts the profile, the posting and the research into one brief for the writer." }),
  make("pack", "agent", "Write the pack", [lineOf(SAMPLE_PREP_PACK_CODE, "got = await", lineOf(SAMPLE_PREP_PACK_CODE, "for attempt")), lineOf(SAMPLE_PREP_PACK_CODE, "        )", lineOf(SAMPLE_PREP_PACK_CODE, "for attempt"))], {
    does: "Writes the six parts of the prep pack from the brief.",
    agent: "writer",
    key: "pack_1",
    for_each: "for each attempt in (1, 2)",
    loop: PACK_LOOP,
    next: [
      { when: "else", to: "next_try", text: "The pack does not fit its shape", scope: null },
      { when: "else", to: "fail", text: "No good pack after 2 tries", scope: "loop" },
    ],
  }),
  make("end:finish", "end", "Finish", [lineOf(SAMPLE_PREP_PACK_CODE, "return {"), lineOf(SAMPLE_PREP_PACK_CODE, "    }")], { end: "finish", gives: ["pack", "research"] }),
];
