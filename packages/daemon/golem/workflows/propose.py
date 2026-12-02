"""Ask golem: one model call that proposes a change to a workflow file (3.11.4, #1881).

``propose`` makes **one** call through the same path as ``run.llm`` (so the chat's routing, the
dispatcher ``job`` slot, the budget caps and the usage table all apply, and a local-only folder
only ever gets a local model). The model gets the ``golem.workflow`` API, the agents the folder
knows, the current file and the ask, and gives back the whole new file and a short note. The
file goes through :func:`~golem.workflows.check.check`; its problems come back with it. Nothing
is written: the editor shows the proposal and the person accepts it.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from golem.workflow import Run, WorkflowError
from golem.workflows.check import Problem
from golem.workflows.edit import DECORATOR, EditError, remove_argument, set_workflow_model
from golem.workflows.llm import Llm, parse_object
from golem.workflows.outline import OutlineError, outline

__all__ = [
    "AskCancelled",
    "AskProgress",
    "Proposal",
    "ProposeError",
    "api_reference",
    "build_draft_prompt",
    "draft",
    "numbered_outline",
    "propose",
]

_FENCE = re.compile(r"^```[a-zA-Z]*\s*\n(.*?)\n```\s*$", re.DOTALL)
MAX_ASK = 4000
MAX_NOTE = 1000
MAX_ANSWER = 4000

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "kind": {
            "type": "string",
            "enum": ["answer", "change"],
            "description": "answer for a question, change for a new file.",
        },
        "answer": {
            "type": "string",
            "description": "For an answer: the reply in plain words. Leave out for a change.",
        },
        "code": {"type": "string", "description": "The whole new text of the workflow file."},
        "note": {
            "type": "string",
            "description": "One or two sentences: what changed and why.",
        },
    },
    "required": ["kind"],
}


class ProposeError(Exception):
    """No proposal could be made; the text says why."""


class AskCancelled(Exception):
    """The person stopped the ask; the model call was cancelled."""


Stage = Literal["reading", "thinking", "writing", "checking"]
SAY_INTERVAL = 0.25
"""The model's text goes out at most this often (four times a second)."""

_ANSWER_KEY = re.compile(r'"(answer|note)"\s*:\s*"')
_ESCAPES = {"n": "\n", "t": "\t", '"': '"', "\\": "\\", "/": "/", "b": "", "f": "", "r": ""}


def readable(partial: str) -> str:
    """The reply or the note of the model's JSON so far, as far as it is written ("" when it has
    not begun, or when the model writes only a file). Never the file itself."""
    found = _ANSWER_KEY.search(partial)
    if found is None:
        return ""
    out: list[str] = []
    rest = partial[found.end() :]
    i = 0
    while i < len(rest):
        ch = rest[i]
        if ch == '"':
            break
        if ch == "\\":
            if i + 1 >= len(rest):
                break
            nxt = rest[i + 1]
            if nxt == "u":
                digits = rest[i + 2 : i + 6]
                if len(digits) < 4:
                    break
                with contextlib.suppress(ValueError):
                    out.append(chr(int(digits, 16)))
                i += 6
                continue
            out.append(_ESCAPES.get(nxt, nxt))
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


class AskProgress:
    """What golem says while it works on an ask: the stage, and the model's text so far.

    ``send(stage, text, done)`` is the transport. A stage goes out at once; the text goes out at
    most four times a second, the latest one last. ``finish`` sends the closing ``done``."""

    def __init__(self, send: Callable[[str, str, bool], None]) -> None:
        self._send = send
        self.stage: Stage | None = None
        self._text = ""
        self._last = -SAY_INTERVAL
        self._later: asyncio.TimerHandle | None = None
        self._finished = False

    def at(self, stage: Stage) -> None:
        """Move to ``stage``. The same stage again says nothing."""
        if self._finished or stage == self.stage:
            return
        self.stage = stage
        self._flush()

    def text(self, whole: str) -> None:
        """The model's text so far (the JSON it writes); only the reply or note goes out."""
        if self._finished:
            return
        shown = readable(whole)
        if self.stage != "writing":
            self.at("writing")
        if shown == self._text:
            return
        self._text = shown
        wait = SAY_INTERVAL - (asyncio.get_running_loop().time() - self._last)
        if wait <= 0:
            self._flush()
        elif self._later is None:
            self._later = asyncio.get_running_loop().call_later(wait, self._flush)

    def _flush(self) -> None:
        if self._later is not None:
            self._later.cancel()
            self._later = None
        if self.stage is None:
            return
        self._last = asyncio.get_running_loop().time()
        self._send(self.stage, self._text if self.stage == "writing" else "", False)

    def finish(self) -> None:
        if self._finished or self.stage is None:
            self._finished = True
            return
        if self._later is not None:
            self._later.cancel()
            self._later = None
        self._finished = True
        self._send(self.stage, self._text if self.stage == "writing" else "", True)


@dataclass(frozen=True, slots=True)
class Proposal:
    """A ``change`` (the whole new file and a note) or an ``answer`` (text, the file untouched)."""

    code: str
    note: str
    problems: list[Problem]
    model: str
    kind: Literal["answer", "change"] = "change"
    answer: str = ""


def api_reference() -> str:
    """The public ``run.*`` methods: signature and the first paragraph of the docstring."""
    lines: list[str] = []
    for name, fn in inspect.getmembers(Run, inspect.isfunction):
        if name.startswith("_"):
            continue
        params = [
            p.replace(annotation=inspect.Parameter.empty)
            for p in list(inspect.signature(fn).parameters.values())[1:]
        ]
        doc = inspect.getdoc(fn) or ""
        first = doc.split("\n\n", 1)[0].replace("\n", " ").strip()
        shown = str(inspect.Signature(params)).removeprefix("(").removesuffix(")")
        lines.append(f"run.{name}({shown}): {first}" if first else f"run.{name}({shown})")
    return "\n".join(lines)


STEP_RULES = (
    '- A step\'s function gets its arguments after the function: `run.step("Read it", read, path)`'
    ' or with names, `run.step("Read it", read, path=path)`. There is no args= or kwargs=.\n'
    "- A value a person sets when the workflow starts is a parameter of the workflow function"
    ' AND is declared in the decorator, `@workflow(inputs={"folder": str})`; without that'
    " the start refuses it.\n"
    "- Use `run.llm` to write, summarise or answer in text; use `run.agent` only when the work"
    " needs tools (files, shell, search). Do not pass key= to a step that only reads or"
    " computes: key= marks a step that changes something outside golem."
)

EXAMPLE = (
    "A small correct file:\n"
    "```python\n"
    "from golem.workflow import Run, workflow\n\n"
    "def read_file(folder: str, name: str) -> str:\n"
    '    return open(f"{folder}/{name}").read()\n\n'
    '@workflow(title="Summarise a file", description="Reads one file and summarises it.",'
    ' inputs={"folder": str})\n'
    "async def summarise(run: Run, folder: str) -> str:\n"
    '    text = await run.step("Read the file", read_file, folder, "notes.txt")\n'
    '    summary = await run.llm(f"Summarise:\\n{text}", title="Summarise it")\n'
    '    await run.output(summary, title="Summary")\n'
    "    return summary\n"
    "```"
)


def numbered_outline(code: str, name: str) -> str:
    """The steps of workflow ``name`` as ``1. kind: title`` lines, or "" when none can be read."""
    try:
        found = outline(code)
    except OutlineError:
        return ""
    for one in found:
        if one.name == name:
            return "\n".join(f"{n}. {s.kind}: {s.title}" for n, s in enumerate(one.steps, 1))
    return ""


def _agents_text(agents: Mapping[str, str]) -> str:
    if not agents:
        return "No agents can be used here: do not use run.agent (use run.llm to write text)."
    return "\n".join(f"- {name} (model wish: {wish})" for name, wish in sorted(agents.items()))


def build_prompt(
    code: str,
    ask: str,
    agents: Mapping[str, str],
    previous: tuple[str, str] | None,
    steps: str = "",
) -> str:
    parts = [
        "You answer questions about a golem workflow file and change it. The file is Python that"
        " uses `golem.workflow`: `@workflow()` async functions that take `run: Run` and call"
        " `run.*` steps.",
        "The step API:\n" + api_reference(),
        "Agents known in this folder (only these may be named in run.agent):\n"
        + _agents_text(agents),
        "Rules: keep what the ask does not touch. model= is a wish (cheapest, same, stronger,"
        " local ...), never a model name. Do not invent run.* methods or keyword arguments."
        " If the ask is a question (such as an explanation), do not change the file: answer it.\n"
        + STEP_RULES,
        f"The current file:\n```python\n{code}\n```",
    ]
    if steps:
        parts.append(
            "The steps of the workflow, numbered as the person sees them (when you refer to a"
            ' step in an answer, write "step 3" with its number, never its line):\n' + steps
        )
    if previous is not None:
        prev_code, prev_note = previous
        parts.append(
            "You already proposed this change to that file"
            + (f" ({prev_note})" if prev_note else "")
            + f":\n```python\n{prev_code}\n```\nThe person wants one more change on top of that"
            " proposal. Answer with the whole file with both changes."
        )
    parts.append(f"The ask:\n{ask}")
    parts.append(
        "Decide what the ask is, and answer with one JSON object. A question: "
        '{"kind": "answer", "answer": <the reply in plain words, short, with "step N" for steps>}.'
        ' A request to change the file: {"kind": "change", "code": <the whole new file>, "note":'
        " <one or two sentences on what changed and why>}."
    )
    return "\n\n".join(parts)


def _unfence(text: str) -> str:
    fenced = _FENCE.match(text.strip())
    return fenced.group(1) if fenced else text


async def propose(
    *,
    llm: Llm | None,
    folder: str | None,
    code: str,
    ask: str,
    check: Callable[[str], list[Problem]],
    agents: Mapping[str, str] | None = None,
    previous: tuple[str, str] | None = None,
    steps: str = "",
    say: AskProgress | None = None,
) -> Proposal:
    """One model call, then a check of the answer. Raises :class:`ProposeError`.

    ``say`` is told the stage (reading, thinking, writing, checking) and, from a model that
    streams, the text as it is written."""
    if llm is None:
        raise ProposeError("no model is available to write a proposal")
    wish = ask.strip()
    if not wish:
        raise ProposeError("say what to change")
    if len(wish) > MAX_ASK:
        raise ProposeError(f"the ask is too long (at most {MAX_ASK} characters)")
    if say is not None:
        say.at("reading")
    prompt = build_prompt(code, wish, agents or {}, previous, steps)
    if say is not None:
        say.at("thinking")
    try:
        if say is not None and getattr(llm, "streams", False):
            answer = await llm(prompt, SCHEMA, "same", folder, progress=say.text)
        else:
            answer = await llm(prompt, SCHEMA, "same", folder)
    except WorkflowError as exc:
        raise ProposeError(str(exc)) from exc
    except Exception as exc:
        raise ProposeError(f"no model could write a proposal: {exc}") from exc
    if say is not None:
        if say.stage == "writing":
            say.text(answer.text)  # The last piece of a model that streams.
        else:
            say.at("writing")  # A model that does not stream is done writing when it answers.
    try:
        found = parse_object(answer.text)
    except WorkflowError as exc:
        raise ProposeError("the model did not answer with a proposal; try again") from exc
    kind = found.get("kind")
    if kind is None and "code" in found:
        kind = "change"  # An older style reply: the file and a note.
    if kind == "answer":
        said_answer = found.get("answer")
        if not isinstance(said_answer, str) or not said_answer.strip():
            raise ProposeError("the model gave no answer; try again")
        return Proposal(code, "", [], answer.model, "answer", said_answer.strip()[:MAX_ANSWER])
    if kind != "change":
        raise ProposeError("the model did not answer with a proposal; try again")
    new = found.get("code")
    note = found.get("note")
    if not isinstance(new, str) or not new.strip():
        raise ProposeError("the model gave no file; try again")
    text = _unfence(new)
    if not text.endswith("\n"):
        text += "\n"
    said = note.strip() if isinstance(note, str) else ""
    if say is not None:
        say.at("checking")
    first = Proposal(text, said[:MAX_NOTE], check(text), answer.model)
    # Only problems the change brought: those the old file already had are not the model's.
    before = {(p.severity, p.message) for p in check(code)}
    return await _repaired(
        first,
        (llm, prompt, "same", folder),
        check,
        lambda p: (p.severity, p.message) not in before,
    )


def _worse(a: Proposal, b: Proposal) -> bool:
    """True when ``a`` has more errors than ``b``, or as many and more warnings."""

    def count(one: Proposal) -> tuple[int, int]:
        mine = [p for p in one.problems if not p.setup]
        return sum(p.severity == "error" for p in mine), sum(p.severity == "warning" for p in mine)

    return count(a) > count(b)


async def _repaired(
    first: Proposal,
    call: tuple[Llm, str, str | None, str | None],
    check: Callable[[str], list[Problem]],
    counts: Callable[[Problem], bool] = lambda p: True,
    finish: Callable[[str], str] = lambda code: code,
) -> Proposal:
    """``first``, or one repaired file when the checker found a problem in it.

    One more call with the prompt, the file and the problems (line, message, fix); the file
    with fewer errors, then fewer warnings, wins and a tie keeps ``first``. Problems that depend
    on this setup (``setup``) and those ``counts`` rejects do not start a retry. The retry
    never fails the request: a call that raises, or an answer that is not a file, is dropped.
    """
    llm, prompt, wish, folder = call
    todo = [p for p in first.problems if not p.setup and counts(p)]
    if not todo:
        return first
    lines = "\n".join(
        f"- line {p.line} ({p.severity}): {p.message}" + (f" Fix: {p.fix}" if p.fix else "")
        for p in todo
    )
    again = (
        f"{prompt}\n\nYou wrote this file:\n```python\n{first.code}```\n\nThe checker found"
        f" these problems in it:\n{lines}\n\nAnswer with the whole corrected file, in the same"
        " JSON format as before. Change only what the problems need."
    )
    try:
        answer = await llm(again, SCHEMA, wish, folder)
        found = parse_object(answer.text)
        new, note = found.get("code"), found.get("note")
        if found.get("kind", "change") != "change" or not isinstance(new, str) or not new.strip():
            return first
        text = finish(_unfence(new))
        if not text.endswith("\n"):
            text += "\n"
        said = note.strip()[:MAX_NOTE] if isinstance(note, str) and note.strip() else first.note
        second = Proposal(text, said, check(text), answer.model)
    except Exception:
        return first
    return second if _worse(first, second) else first


def build_draft_prompt(
    ask: str, function: str, title: str, agents: Mapping[str, str], model: str | None
) -> str:
    """The prompt for a new workflow file: the API, the agents, the rules and the ask."""
    model_rule = (
        f'Write @workflow(..., model="{model}") with exactly that model name.'
        if model
        else "Do not write model= on @workflow or on a step: the person did not pick a model."
    )
    parts = [
        "You write a new golem workflow file. It is Python that uses `golem.workflow`: one"
        " `@workflow(...)` async function that takes `run: Run` and calls `run.*` steps.",
        "The step API:\n" + api_reference(),
        "Agents known in this folder (only these may be named in run.agent):\n"
        + _agents_text(agents),
        "Rules:\n"
        f'- Name the function `{function}` and write `title="{title}"` in @workflow(...), and a'
        " short description= in plain words.\n"
        "- Every step has a title= in plain words that says what it does, such as"
        ' "Read the new files". Put each step on its own call.\n'
        "- A step that repeats over a list gets item= (what this one is: a file name, an"
        " address) and runs inside run.parallel with a title= for the group.\n"
        "- Leave the result with `await run.output(value, title=...)` and return it.\n"
        "- Do not write trigger=: a routine starts a workflow. Do not write wish words"
        " (cheapest, same, stronger, local) anywhere.\n"
        f"- {model_rule}\n"
        "- Anything that sends, deletes or posts something goes through `run.review` first.\n"
        f"{STEP_RULES}\n"
        "- Do not invent run.* methods or keyword arguments. Keep it short: only the steps"
        " the ask needs.",
        EXAMPLE,
        f"The ask:\n{ask}",
        'Answer with one JSON object: {"kind": "change", "code": <the whole file>, "note":'
        " <one or two sentences on what the steps do>}.",
    ]
    return "\n\n".join(parts)


def _rename_function(code: str, function: str) -> str:
    """The only ``@workflow`` function of ``code``, called ``function`` (its def line only)."""
    try:
        found = outline(code)
    except OutlineError:
        return code
    if len(found) != 1 or found[0].name == function:
        return code
    old = re.escape(found[0].name)
    return re.sub(rf"(def\s+){old}\b", rf"\g<1>{function}", code, count=1)


def _with_model(code: str, function: str, model: str | None) -> str:
    """``code`` with ``@workflow(model=)`` as the person picked: that name, or none at all."""
    try:
        if model:
            return set_workflow_model(code, model, function)
        return remove_argument(code, DECORATOR, "model", function)
    except EditError:
        return code


async def draft(
    *,
    llm: Llm | None,
    folder: str | None,
    ask: str,
    function: str,
    title: str,
    check: Callable[[str], list[Problem]],
    agents: Mapping[str, str] | None = None,
    model: str | None = None,
) -> Proposal:
    """One model call that writes a whole new file from a few sentences, then a check.

    ``model`` is the model the person picked: it writes the file, and it is the workflow's
    ``model=``. Without one golem's default model writes it and the file names no model.
    Nothing is written to disk. Raises :class:`ProposeError`.
    """
    if llm is None:
        raise ProposeError("no model is available to write a proposal")
    wish = ask.strip()
    if not wish:
        raise ProposeError("say what the workflow should do")
    if len(wish) > MAX_ASK:
        raise ProposeError(f"the ask is too long (at most {MAX_ASK} characters)")
    prompt = build_draft_prompt(wish, function, title, agents or {}, model)
    try:
        answer = await llm(prompt, SCHEMA, model, folder)
    except WorkflowError as exc:
        raise ProposeError(str(exc)) from exc
    except Exception as exc:
        raise ProposeError(f"no model could write a proposal: {exc}") from exc
    try:
        found = parse_object(answer.text)
    except WorkflowError as exc:
        raise ProposeError("the model did not answer with a workflow; try again") from exc
    new = found.get("code")
    note = found.get("note")
    if found.get("kind", "change") != "change" or not isinstance(new, str) or not new.strip():
        raise ProposeError("the model did not write a workflow; try again")
    text = _unfence(new)
    if not text.endswith("\n"):
        text += "\n"
    text = _with_model(_rename_function(text, function), function, model)
    said = note.strip() if isinstance(note, str) else ""
    first = Proposal(text, said[:MAX_NOTE], check(text), answer.model)
    return await _repaired(
        first,
        (llm, prompt, model, folder),
        check,
        finish=lambda code: _with_model(_rename_function(code, function), function, model),
    )
