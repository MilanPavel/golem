"""The outline of a workflow, read from its code by fixed rules (#1762)."""

from __future__ import annotations

import json

import pytest

from golem.workflows.outline import OutlineError, OutlineStep, outline

UPGRADE = """\
from golem.workflow import Run, schedule, workflow
from .packages import list_outdated, open_pull_request

@workflow(trigger=schedule("mon 06:00"))
async def upgrade_dependencies(run: Run) -> None:
    outdated = await run.step("list outdated", list_outdated, run.repo)
    if not outdated:
        return

    upgrades = await run.parallel(
        run.agent("worker",
                  brief=f"Upgrade {p.name} to {p.latest}. Fix what breaks. Run the tests.",
                  worktree=f"upgrade/{p.name}", budget="$0.50")
        for p in outdated
    )
    notes = await run.agent("reviewer", gets=[u.diff for u in upgrades],
                          brief="Check each diff. One line per package.")

    green = [u for u in upgrades if u.tests_passed]
    await run.notify(f"{len(green)} ready, {len(upgrades)-len(green)} need you")
    approved = await run.review(green, notes, ask="Open these pull requests?")

    for u in approved:
        await run.step(f"PR {u.package}", open_pull_request, u,
                       key=f"pr:{u.package}:{u.version}")
"""

FLAKY = """\
from golem.workflow import Run, workflow
from .tests import run_many

@workflow(inputs={"test": str, "times": int})
async def flaky_test_hunt(run: Run, test: str, times: int = 20) -> None:
    results = await run.step("run it", run_many, test, times)
    if results.failed == 0:
        return
    timing, state = await run.parallel(
        run.agent("explorer", gets=[results], brief=f"Why does {test} fail? Timing."),
        run.agent("explorer", gets=[results], brief=f"Why does {test} fail? Shared state."),
    )
    fix = await run.agent("worker", gets=[results, timing, state], worktree=f"flaky/{test}",
                          brief=f"Make {test} reliable. Run it {times} times.", budget="$0.50")
    if await run.review(fix, ask="Apply this fix?"):
        await run.step("apply", fix.apply, key=f"flaky:{test}")
"""

INVOICES = """\
from golem.workflow import Run, new_file, workflow
from .sheets import Invoice, add_row

@workflow(trigger=new_file("~/Invoices", "*.pdf"))
async def invoices_to_sheet(run: Run, file: str) -> None:
    inv = await run.llm("Read this invoice.", file=file, schema=Invoice)
    if inv.total > 500:
        inv = await run.review(inv, ask="A large invoice. Is this right?")
    await run.step("add row", add_row, "Invoices 2026", inv, key=f"invoice:{inv.number}")
    await run.notify(f"Added {inv.vendor}, {inv.total} €")
"""

DIGEST = """\
from golem.workflow import Run, schedule, workflow
from .digest import assemble, post_to_slack

@workflow(trigger=schedule("weekdays 08:30"), inputs={"repo": str})
async def pr_digest(run: Run, repo: str = "origin") -> None:
    prs = await run.tool("github.list_pull_requests", repo=repo, state="open")
    if not prs:
        return
    summaries = await run.parallel(
        run.agent("explorer", gets=[pr], brief="Summarise this PR in two lines.")
        for pr in prs
    )
    digest = await run.step("assemble", assemble, summaries)
    if await run.review(digest, ask="Post this digest to #standup?"):
        await run.step("post", post_to_slack, "#standup", digest, key=f"digest:{run.date}")
"""


def one(source: str) -> tuple[object, dict[str, OutlineStep]]:
    (wf,) = outline(source)
    return wf, {s.id: s for s in wf.steps}


def test_upgrade_dependencies() -> None:
    (wf,) = outline(UPGRADE)
    assert wf.name == "upgrade_dependencies"
    assert wf.trigger == 'schedule("mon 06:00")'
    assert wf.inputs == ()
    assert wf.lines == (4, 25)
    assert [(s.id, s.kind) for s in wf.steps] == [
        ("step:list-outdated", "step"),
        ("agent:worker", "agent"),
        ("agent:reviewer", "agent"),
        ("notify-1", "notify"),
        ("review-1", "review"),
        ("step-1", "step"),
    ]
    listing, worker, reviewer, notify, review, pr = wf.steps
    assert listing.title == "list outdated"
    assert listing.lines == (6, 6)
    assert listing.after == ()

    assert worker.title == "Worker agent \u00b7 upgrade/{p.name}"
    assert worker.agent == "worker"
    assert worker.group == "parallel-1"
    assert worker.for_each == "for each p in outdated"
    assert worker.lines == (10, 15)
    assert (worker.brief_line, worker.budget_line, worker.budget) == (12, 13, "$0.50")
    assert worker.after == ("step:list-outdated",)

    assert reviewer.group is None
    assert reviewer.gets == "[u.diff for u in upgrades]"
    assert reviewer.lines == (16, 17)
    assert reviewer.brief_line == 17
    assert reviewer.after == ("agent:worker",)

    assert notify.title == "Notification"
    assert notify.lines == (20, 20)
    assert notify.after == ("agent:worker",)

    assert review.title == "Open these pull requests?"
    assert review.after == ("agent:worker", "agent:reviewer")

    assert pr.title == "PR {u.package}"
    assert pr.for_each == "for each u in approved"
    assert pr.lines == (24, 25)
    assert pr.key == "pr:{u.package}:{u.version}"
    assert pr.after == ("review-1",)


def test_flaky_test_hunt() -> None:
    (wf,) = outline(FLAKY)
    assert [(w.name, w.type, w.default) for w in wf.inputs] == [
        ("test", "str", None),
        ("times", "int", "20"),
    ]
    assert wf.trigger is None
    assert [s.kind for s in wf.steps] == [
        "step",
        "agent",
        "agent",
        "agent",
        "review",
        "step",
    ]
    run, timing, state, fix, review, apply = wf.steps
    assert (timing.group, state.group) == ("parallel-1", "parallel-1")
    assert (timing.lines, state.lines) == ((10, 10), (11, 11))
    assert timing.for_each is None
    assert timing.after == (run.id,)
    assert fix.group is None
    assert fix.lines == (13, 14)
    assert fix.after == (run.id, timing.id, state.id)
    assert fix.budget == "$0.50"
    assert review.title == "Apply this fix?"
    assert review.after == (fix.id,)
    assert apply.title == "apply"
    assert apply.condition == 'await run.review(fix, ask="Apply this fix?")'
    assert apply.after == (fix.id, review.id)


def test_invoices_to_sheet() -> None:
    (wf,) = outline(INVOICES)
    assert wf.trigger == 'new_file("~/Invoices", "*.pdf")'
    assert [i.name for i in wf.inputs] == ["file"]
    assert [s.kind for s in wf.steps] == ["llm", "review", "step", "notify"]
    read, review, add, notify = wf.steps
    assert read.title == "Ask the model"
    assert review.condition == "inv.total > 500"
    assert review.after == (read.id,)
    assert review.lines == (8, 8)
    assert add.condition is None
    assert add.after == (review.id,)  # `inv` was replaced by the review's answer
    assert add.key == "invoice:{inv.number}"
    assert notify.after == (review.id,)


def test_pr_digest() -> None:
    (wf,) = outline(DIGEST)
    assert [(i.name, i.type, i.default) for i in wf.inputs] == [("repo", "str", '"origin"')]
    kinds = [s.kind for s in wf.steps]
    assert kinds == ["tool", "agent", "step", "review", "step"]
    tool, summarise, assemble, review, post = wf.steps
    assert tool.title == "github.list_pull_requests"
    assert tool.id == "tool:github-list-pull-requests"
    assert summarise.for_each == "for each pr in prs"
    assert summarise.lines == (9, 12)
    assert summarise.after == (tool.id,)
    assert assemble.lines == (13, 13)
    assert assemble.after == (summarise.id,)
    assert post.after == (assemble.id, review.id)


def test_to_dict_is_json() -> None:
    for src in (UPGRADE, FLAKY, INVOICES, DIGEST):
        data = [w.to_dict() for w in outline(src)]
        assert json.loads(json.dumps(data)) == data
    step = outline(UPGRADE)[0].to_dict()["steps"][1]
    assert step["lines"] == [10, 15]
    assert step["after"] == ["step:list-outdated"]


def test_unknown_code_is_a_grey_step_and_consecutive_ones_merge() -> None:
    src = """\
@workflow
async def w(run):
    x = 1
    helper(x)
    other = compute(x)
    await run.notify("hi")
    with open("f") as f:
        f.read()
    try:
        risky()
    except Exception:
        pass
"""
    (wf,) = outline(src)
    assert [(s.kind, s.lines) for s in wf.steps] == [
        ("code", (4, 5)),
        ("notify", (6, 6)),
        ("code", (7, 12)),
    ]
    assert wf.steps[0].title == "Helper"
    assert wf.steps[0].id == "code-1"
    assert wf.steps[1].after == ()


def test_plain_assignments_are_not_steps() -> None:
    src = '''\
@workflow
async def w(run):
    """Say hi."""
    a = 1
    b = [x for x in range(3)]
    n = len(b)
    return n
'''
    (wf,) = outline(src)
    assert [(s.kind, s.end) for s in wf.steps] == [("end", "finish")]
    assert wf.docstring == "Say hi."


def test_nested_if_and_for() -> None:
    src = """\
@workflow
async def w(run, items):
    got = await run.step("load", load)
    for a in got:
        if a.ok:
            for b in a.children:
                await run.agent("worker", brief="Fix it\\nmore", budget=1)
        else:
            await run.notify("bad")
"""
    (wf,) = outline(src)
    load, agent, notify = wf.steps
    assert agent.for_each == "for each a in got; for each b in a.children"
    assert agent.condition == "a.ok"
    assert agent.lines == (7, 7)
    assert agent.title == "Worker agent"
    assert agent.budget == "1"
    assert agent.after == (load.id,)
    assert notify.condition == "not (a.ok)"
    assert notify.for_each == "for each a in got"
    assert notify.lines == (9, 9)
    assert [i.name for i in wf.inputs] == ["items"]


def test_run_parameter_may_have_any_name_and_calls_need_no_await() -> None:
    src = """\
import golem.workflow

@golem.workflow.workflow()
async def w(r: Run):
    r.notify("a")
    await r.step("b", f)
    run.notify("not this one")
"""
    (wf,) = outline(src)
    # `run` is not the parameter here, so that call is just code
    assert [(s.kind, s.title) for s in wf.steps] == [
        ("notify", "Notification"),
        ("step", "b"),
        ("code", 'run.notify("not this one")'),
    ]


def test_gather_groups_run_calls() -> None:
    src = """\
import asyncio

@workflow
async def w(run, xs):
    await asyncio.gather(*[run.agent("worker", brief=x) for x in xs])
    await asyncio.gather(run.llm("a"), run.llm("b"))
"""
    (wf,) = outline(src)
    groups = [s.group for s in wf.steps]
    assert groups == ["parallel-1", "parallel-2", "parallel-2"]
    assert wf.steps[0].for_each == "for each x in xs"


def test_dynamic_calls_still_make_a_step() -> None:
    src = """\
@workflow
async def w(run, which, name):
    await getattr(run, which)("x")
    await run.mystery(1)
    await run.step(name, f)
    await run.agent(which)
"""
    (wf,) = outline(src)
    assert [s.kind for s in wf.steps] == ["code", "code", "step", "agent"]
    assert wf.steps[0].title == 'getattr(run, which)("x")'
    assert wf.steps[1].title == "run.mystery(1)"
    assert wf.steps[2].title == "name"
    assert wf.steps[3].agent == "which"


def test_ids_are_unique() -> None:
    src = """\
@workflow
async def w(run):
    await run.step("same", f)
    await run.step("same", f)
    await run.step("a", f, key="k")
    await run.step("b", f, key="k")
"""
    (wf,) = outline(src)
    ids = [s.id for s in wf.steps]
    assert len(set(ids)) == 4
    assert ids[2] == "k"


def test_only_workflow_functions_and_several_per_file() -> None:
    src = """\
async def helper(run):
    await run.notify("no")

@workflow
async def a(run):
    await run.notify("a")

@workflow(trigger=schedule(when))
async def b(run):
    await run.notify("b")
"""
    first, second = outline(src)
    assert (first.name, second.name) == ("a", "b")
    assert second.trigger is None
    assert outline("x = 1\n") == []


def test_syntax_error_has_a_line() -> None:
    with pytest.raises(OutlineError) as e:
        outline("@workflow\nasync def w(run):\n    await run.step(\n")
    assert e.value.line is not None
    assert "line" in str(e.value)


OUTPUTS = """\
from golem.workflow import Run, workflow

@workflow()
async def report(run: Run) -> str:
    await run.output("started", title="Start")
    one = await run.step("Make it", make)
    await run.output(one, title="Made")
    if one:
        await run.output("extra")
    two = await run.step("Check it", check_it, one)
    await run.output(two, title="Checked", summary="all fine")
    return two
"""


def test_run_output_is_not_a_step_and_changes_nothing_around_it() -> None:
    from golem.workflows.check import check

    [flow] = outline(OUTPUTS)
    assert [(s.kind, s.title, s.lines) for s in flow.steps] == [
        ("step", "Make it", (6, 6)),
        ("step", "Check it", (10, 10)),
        ("end", "Finish", (12, 12)),
    ]
    assert [s.id for s in flow.steps][:2] == ["step:make-it", "step:check-it"]
    assert flow.steps[1].after == ("step:make-it",)
    assert [p for p in check(OUTPUTS, None) if p.severity == "error"] == []


DRAFT_STORIES = """\
from golem.workflow import Run, workflow


def prompt(given, again):
    return "ask"


def problems(out, given):
    found = []
    if not out.stories:
        found.append("no stories")
    return found


@workflow(inputs={"profile": dict}, title="Draft stories")
async def draft_stories(run: Run) -> dict:
    given = Input.model_validate(run.inputs)
    last = ""
    for attempt in (1, 2):
        try:
            out = Written.model_validate(
                await run.llm(
                    prompt(given, last),
                    schema=Written,
                    key="stories" if attempt == 1 else "stories_again",
                    title="Draft the stories" if attempt == 1 else "Draft the stories again",
                )
            )
        except ValidationError as error:
            last = str(error)[:600]
            continue
        wrong = problems(out, given)
        if not wrong:
            return Output(**out.model_dump()).model_dump(mode="json")
        last = "; ".join(wrong)
    raise ValueError(f"the stories do not fit the schema: {last}")
"""


def test_names_in_words_with_a_loop_and_ends() -> None:
    (wf,) = outline(DRAFT_STORIES)
    assert [(s.kind, s.title) for s in wf.steps] == [
        ("code", "Take the inputs"),
        ("llm", "Draft the stories"),
        ("code", "Problems"),
        ("end", "Finish"),
    ]
    take, draft, problems, finish = wf.steps
    assert (draft.key, draft.title_later, draft.key_later) == (
        "stories",
        ("Draft the stories again",),
        ("stories_again",),
    )
    assert draft.id == "stories"
    assert take.loop is None
    assert draft.loop is not None and problems.loop == draft.loop
    assert draft.loop.title == "Up to 2 tries"
    assert [(n.when, n.to) for n in draft.next] == [("error", "next_try")]
    assert [(n.when, n.to, n.text, n.scope) for n in problems.next] == [
        ("not wrong", "finish", None, None),
        ("else", "next_try", None, None),
        ("else", "fail", "the stories do not fit the schema", "loop"),
    ]
    assert (finish.end, finish.loop, finish.condition) == ("finish", None, "not wrong")
    assert (finish.maybe, finish.gives) == (False, ())
    assert [(s.small, s.maybe) for s in wf.steps] == [(False, False)] * 4
    assert take.to_dict()["loop"] is None
    loop = draft.to_dict()["loop"]
    assert isinstance(loop, dict) and loop["id"] == "loop-1" and loop["title"] == "Up to 2 tries"


def test_a_workflow_that_falls_off_the_end_has_no_end_step() -> None:
    src = """\
@workflow
async def w(run):
    await run.notify("hi")
"""
    (wf,) = outline(src)
    assert [s.kind for s in wf.steps] == ["notify"]


def test_loop_words() -> None:
    src = """\
@workflow
async def w(run, items):
    for i in range(3):
        await run.notify("a")
    for i in [1]:
        await run.notify("b")
    for item in items:
        await run.notify("c")
    for i in (1, 2, 3):
        if await run.review(i, ask="ok?"):
            break
    while True:
        await run.notify("d")
"""
    (wf,) = outline(src)
    assert [s.loop.title if s.loop else None for s in wf.steps] == [
        "3 times",
        "1 time",
        "Once for each item in items",
        "Up to 3 tries",
        "while True",
    ]
    assert all(s.next == () for s in wf.steps[:3])


def test_a_comment_or_a_docstring_names_a_code_step() -> None:
    src = '''\
def tidy(x):
    """Clean the text up.

    More about it.
    """
    return x


def shout(x):
    return x


@workflow
async def w(run):
    # step: Get the files ready
    # Copies them into place.
    prepare(run.inputs)
    await run.notify("a")
    tidy(1)
    await run.notify("b")
    shout(2)
    # step: Shout it
    shout(3)
    await run.notify("c")
    helper.thing(4)
    await run.notify("d")
    prepare_it(run.inputs)
'''
    (wf,) = outline(src)
    assert [(s.title, s.does) for s in wf.steps if s.kind == "code"] == [
        ("Get the files ready", "Copies them into place."),
        ("Tidy", "Clean the text up"),
        ("Shout", None),
        ("Shout it", None),
        ("helper.thing(4)", None),
        ("Take the inputs", None),
    ]


def test_the_docstring_fills_does_when_a_comment_names_the_step() -> None:
    src = '''\
def tidy(x):
    """Clean the text up."""

@workflow
async def w(run):
    # step: Make it tidy
    tidy(1)
'''
    (wf,) = outline(src)
    assert (wf.steps[0].title, wf.steps[0].does) == ("Make it tidy", "Clean the text up")


def test_return_and_raise_inside_blocks_are_ends() -> None:
    src = """\
@workflow
async def w(run, x):
    try:
        await run.notify("a")
    except ValueError:
        raise RuntimeError("bad " + x)
    if x:
        return
    raise
"""
    (wf,) = outline(src)
    assert [(s.kind, s.end) for s in wf.steps] == [("notify", None), ("end", "finish")]
    notify, finish = wf.steps
    assert [(n.when, n.to, n.text) for n in notify.next] == [
        ("x", "finish", None),
        ("error", "fail", None),
        ("else", "fail", None),
    ]
    assert finish.condition == "x"


NIGHTLY = """\
from pydantic import BaseModel

TOP = 3


class Brief(BaseModel):
    headline: str = ""
    brief: str


class Output(BaseModel):
    scores: list[int]
    headline: str
    brief: str


@workflow
async def nightly_scout(run: Run) -> dict[str, Any]:
    given = Input.model_validate(run.inputs)
    found = await run.parallel([score(p) for p in given.postings], title="Score each posting")
    scores = [one for one in found if one is not None]
    if given.postings and not scores:
        raise WorkflowError(f"No posting could be scored: {failures[0]}")
    brief = ""
    if scores:
        got = await run.llm("Write", schema=Brief, key="brief", title="Write the brief")
        written = Brief.model_validate(got)
        headline, brief = written.headline.strip(), written.brief
    return Output(scores=scores, headline="", brief=brief).model_dump(mode="json")
"""


def test_an_early_raise_is_a_next_entry_and_the_finish_says_what_it_gives() -> None:
    (wf,) = outline(NIGHTLY)
    assert [(s.kind, s.title, s.small, s.maybe) for s in wf.steps] == [
        ("code", "Take the inputs", False, False),
        ("llm", "Write the brief", False, True),
        ("code", "written = Brief.model_validate(got)", True, True),
        ("end", "Finish", False, False),
    ]
    take, _write, _small, finish = wf.steps
    assert [(n.when, n.to, n.text, n.scope) for n in take.next] == [
        ("given.postings and not scores", "fail", "No posting could be scored", None)
    ]
    assert finish.gives == ("scores", "headline", "brief")
    data = finish.to_dict()
    assert data["gives"] == ["scores", "headline", "brief"] and data["small"] is False
    assert take.to_dict()["next"][0]["text"] == "No posting could be scored"


PREP = """\
class Written(BaseModel):
    facts: list[str]


class Output(Written):
    status: str


@workflow
async def prep(run):
    last = ""
    written = None
    for attempt in (1, 2):
        answer = await run.agent("prep-writer", "write", key="write", title="Write the pack")
        try:
            candidate = Written.model_validate(answer)
        except ValueError:
            continue
        wrong = other(candidate)
        if wrong:
            continue
        written = candidate
        break
    if written is None:
        raise ValueError(f"the writer's pack does not fit the schema: {last}")
    return Output(facts=[], status="ok").model_dump()
"""


def test_a_raise_after_a_loop_is_a_loop_scope_next_of_its_last_step() -> None:
    (wf,) = outline(PREP)
    assert [(s.kind, s.title, s.small) for s in wf.steps] == [
        ("agent", "Write the pack", False),
        ("code", "candidate = Written.model_validate(answer)", True),
        ("end", "Finish", False),
    ]
    assert [(n.when, n.to, n.text, n.scope) for n in wf.steps[1].next] == [
        ("else", "next_try", None, None),
        ("written is None", "fail", "the writer's pack does not fit the schema", "loop"),
    ]
    assert wf.steps[2].gives == ("facts", "status")


def test_a_docstring_gives_the_sentence_and_the_name_gives_the_title() -> None:
    src = '''\
def problems(x):
    """What is wrong with the pack, in a line. More words follow here."""


def long_one(x):
    """Gather every page the researcher named and keep the ones that are
    newer than last year, then say which are left."""


@workflow
async def w(run):
    await run.notify("a")
    problems(1)
    await run.notify("b")
    long_one(2)
    await run.notify("c")
    x = thing.go(3)
'''
    (wf,) = outline(src)
    code = [s for s in wf.steps if s.kind == "code"]
    assert [(s.title, s.does, s.small) for s in code] == [
        ("Problems", "What is wrong with the pack, in a line", False),
        (
            "Long one",
            "Gather every page the researcher named and keep the ones that are newer than last "
            "year, then say which are left",
            False,
        ),
        ("x = thing.go(3)", None, True),
    ]


def test_a_compound_small_step_is_titled_by_its_first_call_not_by_try() -> None:
    src = """\
@workflow
async def w(run):
    await run.notify("a")
    try:
        value = str(thing).strip()
    except ValueError:
        value = ""
"""
    (wf,) = outline(src)
    small = wf.steps[1]
    assert (small.title, small.small, small.lines) == (
        "value = str(thing).strip()",
        True,
        (4, 7),
    )


def test_an_early_return_under_an_if_is_a_finish_entry_and_no_return_gives_no_finish() -> None:
    src = """\
@workflow
async def w(run):
    got = await run.llm("a", key="a")
    if not got:
        return
    await run.notify("b")
"""
    (wf,) = outline(src)
    assert [s.kind for s in wf.steps] == ["llm", "notify"]
    assert [(n.when, n.to) for n in wf.steps[0].next] == [("not got", "finish")]
    assert wf.steps[1].maybe is False
