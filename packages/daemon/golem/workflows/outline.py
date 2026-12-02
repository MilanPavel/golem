"""A workflow's outline, read from its code by fixed rules (ADR-062).

``outline(source)`` parses a workflow file with ``ast`` and lists what each
``@workflow`` function does as steps: the ``run.*`` calls, the loops and ``if``
statements around them, and a grey ``code`` step for anything else. It never
imports the file, never runs it and never asks a model, so the same file always
gives the same outline.

Rules, in short:

* A call on the first parameter (whatever it is named) with a known method is a
  step of that kind, awaited or not. ``run.parallel(...)`` and
  ``asyncio.gather(...)`` around run calls put them in one group.
* ``for`` loops and comprehensions give ``for_each``; ``if`` gives ``condition``.
* A statement that calls an arbitrary helper, or a ``with``/``try``/``while``/
  ``match`` with no run call inside, is a ``code`` step. Consecutive ones merge.
  Plain assignments of simple expressions are not steps.
* A step's title is its ``title=``; for ``run.step`` its name; for ``run.notify`` its
  ``title=``; else words from what the call says (the key, the agent type, the skill or
  tool name), never a prompt, a brief or a notification text. ``item`` is the source of the
  ``item=`` expression, ``group_title`` the ``title=`` of the ``run.parallel`` around the
  call, and ``does`` the first sentence of the docstring of the function a ``run.step`` calls,
  when the file defines it.
* ``run.output(...)`` marks a result and ``run.progress(...)`` tells how far a step is;
  neither is a step: both are left out.
* ``getattr(run, x)(...)`` and unknown ``run.foo(...)`` are ``code`` steps titled
  by their source text.
* ``after`` lists the steps whose results this step reads, by following names.
* A ``title=`` or ``key=`` of the form ``"A" if c else "B"`` gives ``A``; the other texts go to
  ``title_later`` and ``key_later``.
* A code step is named, in this order, by a ``# step: Some words`` comment right above it (the
  comment line after it is ``does``), the name of the function it calls made readable when the
  file defines it (``does`` is that function's docstring, its first sentence, whole), the called
  name made readable (a call on ``run.inputs`` is "Take the inputs"), and last its source text.
  ``does`` is only filled from words the title did not use. A code step that has only its source
  text for a title is ``small``; clients fold such steps into a line.
* The last ``return`` of the workflow function is the one step of kind ``end`` (``end="finish"``),
  last in the list, with ``gives``: the keys of the returned dict literal or the fields of the
  returned model built in the file. Falling off the end gives no step. Any other ``return`` and
  every ``raise`` is no step: it is an entry of ``next`` of the step before it (``to`` is
  ``finish`` or ``fail``, ``text`` is a ``raise`` message in words), with ``scope="loop"`` when
  it leaves a loop the step is in. A ``raise`` before any step is still an ``end`` step.
* ``maybe`` is true for a step under an ``if`` of the workflow function.
* Each step inside a ``for``/``while`` of the workflow function has ``loop``: ``Up to n tries``
  (a literal list or ``range(n)`` whose body can ``return`` or ``break``), ``n times``, or the
  ``for_each`` words. ``for_each`` stays as it was.
* ``next`` is filled only for plain shapes: ``except ...: continue`` around the step is
  ``error`` to ``next_try``; ``if <cond>: return`` straight after it is ``<cond>`` to ``finish``;
  falling to the end of a loop that can leave early is ``else`` to ``next_try``.
"""

from __future__ import annotations

import ast
import io
import re
from dataclasses import dataclass, field, replace
from typing import Any

STEP_KINDS = ("step", "agent", "review", "notify", "llm", "tool", "skill")
_PURE_BUILTINS = frozenset(
    {
        *("len", "str", "int", "float", "bool", "list", "dict", "set", "tuple", "sorted"),
        *("sum", "min", "max", "any", "all", "enumerate", "zip", "range", "reversed", "repr"),
        *("abs", "round", "isinstance", "frozenset"),
    }
)
_TITLE_MAX = 80
PARAMS: dict[str, tuple[str, ...]] = {
    "step": ("name", "fn"),
    "agent": ("type", "brief", "model", "key", "gets", "budget", "worktree", "title"),
    "review": ("draft", "ask", "key", "title"),
    "notify": ("text", "title", "key"),
    "llm": ("prompt", "schema", "model", "key", "title"),
    "tool": ("name",),
    "skill": ("name", "args", "key", "title", "model"),
}
"""The positional parameter names of each ``run.*`` method, for naming a positional argument."""
KEYWORD_ONLY: dict[str, tuple[str, ...]] = {
    "step": ("key", "retries", "backoff", "item"),
    "tool": ("key",),
}
"""The keyword-only parameters that ``PARAMS`` does not list."""


class OutlineError(ValueError):
    """The source cannot be read as a workflow; ``line`` says where."""

    def __init__(self, message: str, line: int | None = None) -> None:
        super().__init__(f"line {line}: {message}" if line else message)
        self.message = message
        self.line = line


@dataclass(frozen=True)
class WorkflowInput:
    name: str
    type: str | None = None
    default: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"name": self.name, "type": self.type, "default": self.default}


@dataclass(frozen=True)
class OutlineArg:
    """One argument of a ``run.*`` call, with its exact place in the source.

    ``line`` and ``end_line`` count from 1, ``col`` and ``end_col`` are character offsets from 0
    (``end_col`` is just after the last character). ``value`` is the text of a plain literal (the
    string itself, or a number or bool as written), else None.
    """

    name: str
    source: str
    literal: bool
    line: int
    col: int
    end_line: int
    end_col: int
    value: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "source": self.source,
            "literal": self.literal,
            "value": self.value,
            "line": self.line,
            "col": self.col,
            "end_line": self.end_line,
            "end_col": self.end_col,
        }


@dataclass(frozen=True)
class OutlineLoop:
    """The ``for`` or ``while`` of the workflow function a step is inside, in words."""

    id: str
    title: str
    lines: tuple[int, int]

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "title": self.title, "lines": list(self.lines)}


@dataclass(frozen=True)
class OutlineNext:
    """What happens after a step: ``when`` (``error``, ``else`` or a condition's source) goes ``to``
    ``next_try`` (the loop goes round again), ``finish`` (the workflow returns) or ``fail`` (it
    raises, and ``text`` says why in words). ``scope`` is ``loop`` when it happens after the loop
    the step is in has run out."""

    when: str
    to: str
    text: str | None = None
    scope: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"when": self.when, "to": self.to, "text": self.text, "scope": self.scope}


@dataclass(frozen=True)
class OutlineStep:
    id: str
    kind: str
    title: str
    lines: tuple[int, int]
    agent: str | None = None
    group: str | None = None
    for_each: str | None = None
    condition: str | None = None
    key: str | None = None
    gets: str | None = None
    budget: str | None = None
    brief_line: int | None = None
    budget_line: int | None = None
    after: tuple[str, ...] = ()
    args: tuple[OutlineArg, ...] = ()
    item: str | None = None
    group_title: str | None = None
    does: str | None = None
    title_later: tuple[str, ...] = ()
    key_later: tuple[str, ...] = ()
    end: str | None = None
    loop: OutlineLoop | None = None
    next: tuple[OutlineNext, ...] = ()
    small: bool = False
    maybe: bool = False
    gives: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "agent": self.agent,
            "lines": list(self.lines),
            "group": self.group,
            "for_each": self.for_each,
            "condition": self.condition,
            "key": self.key,
            "gets": self.gets,
            "budget": self.budget,
            "brief_line": self.brief_line,
            "budget_line": self.budget_line,
            "after": list(self.after),
            "args": [a.to_dict() for a in self.args],
            "item": self.item,
            "group_title": self.group_title,
            "does": self.does,
            "title_later": list(self.title_later),
            "key_later": list(self.key_later),
            "end": self.end,
            "loop": None if self.loop is None else self.loop.to_dict(),
            "next": [n.to_dict() for n in self.next],
            "small": self.small,
            "maybe": self.maybe,
            "gives": list(self.gives),
        }


@dataclass(frozen=True)
class WorkflowOutline:
    name: str
    lines: tuple[int, int]
    inputs: tuple[WorkflowInput, ...] = ()
    trigger: str | None = None
    docstring: str | None = None
    steps: tuple[OutlineStep, ...] = field(default=())
    model: str | None = None
    """The text of a literal ``@workflow(model=...)``, else None."""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "lines": list(self.lines),
            "inputs": [i.to_dict() for i in self.inputs],
            "trigger": self.trigger,
            "docstring": self.docstring,
            "steps": [s.to_dict() for s in self.steps],
        }


def _seg(source: str, node: ast.expr) -> str:
    """The source text of ``node`` (one line), else its normalised unparse."""
    seg = ast.get_source_segment(source, node)
    return seg if seg and "\n" not in seg else ast.unparse(node)


def _seg_any(source: str, node: ast.expr) -> str:
    """The source text of ``node``, however many lines it spans."""
    return ast.get_source_segment(source, node) or ast.unparse(node)


def outline(source: str) -> list[WorkflowOutline]:
    """One outline per ``@workflow`` function in ``source``."""
    return [b.build() for b in builders(source)]


def builders(source: str) -> list[Builder]:
    """One builder per ``@workflow`` function; ``nodes`` maps step ids to calls."""
    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        raise OutlineError(e.msg, e.lineno) from e
    except ValueError as e:  # null bytes
        raise OutlineError(str(e)) from e
    defined = {
        node.name: node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef)
    }
    classes = {node.name: node for node in tree.body if isinstance(node, ast.ClassDef)}
    return [
        Builder(node, source, defined, classes) for node in defined.values() if _workflow_deco(node)
    ]


def literal_text(node: ast.expr) -> str | None:
    """The value of a plain literal (a str, int, float or bool, or an f-string with no
    expressions) as text, else None."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str | int | float | bool):
        return str(node.value) if not isinstance(node.value, str) else node.value
    if isinstance(node, ast.JoinedStr) and all(isinstance(p, ast.Constant) for p in node.values):
        return "".join(str(p.value) for p in node.values if isinstance(p, ast.Constant))
    return None


# ---- decorator and header ----


def _dotted(node: ast.expr) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{_dotted(node.value)}.{node.attr}"
    return ""


def _workflow_deco(fn: ast.AsyncFunctionDef | ast.FunctionDef) -> ast.expr | None:
    """The ``@workflow`` / ``@workflow(...)`` / ``@golem.workflow.workflow`` decorator."""
    for d in fn.decorator_list:
        target = d.func if isinstance(d, ast.Call) else d
        if _dotted(target).rsplit(".", 1)[-1] == "workflow":
            return d
    return None


def _literalish(node: ast.expr) -> bool:
    """A literal, or a call/tuple/list of literals such as ``schedule("mon 06:00")``."""
    if isinstance(node, ast.Call):
        return bool(_dotted(node.func)) and all(
            _literalish(a) for a in [*node.args, *(k.value for k in node.keywords)]
        )
    if isinstance(node, ast.Tuple | ast.List):
        return all(_literalish(e) for e in node.elts)
    try:
        ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
        return False
    return True


def _text(node: ast.expr) -> str:
    """Plain words for an expression: a string's value, an f-string's template, else source."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        out: list[str] = []
        for part in node.values:
            if isinstance(part, ast.Constant):
                out.append(str(part.value))
            elif isinstance(part, ast.FormattedValue):
                out.append("{" + ast.unparse(part.value) + "}")
        return "".join(out)
    return ast.unparse(node)


def _first_line(text: str) -> str:
    line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    return line if len(line) <= _TITLE_MAX else line[: _TITLE_MAX - 1].rstrip() + "…"


def _first_sentence(doc: str) -> str:
    """The first sentence of a docstring, on one line."""
    text = " ".join(doc.split())
    end = re.search(r"[.!?](\s|$)", text)
    return text[: end.start() + 1] if end else text


def _doc_sentence(doc: str) -> str:
    """The first sentence of a docstring's first paragraph, whole, on one line, no full stop."""
    para = next((p for p in re.split(r"\n\s*\n", doc.strip()) if p.strip()), "")
    return _first_sentence(para).rstrip(".")


def _readable(name: str) -> str:
    return _capital(name.strip("_").replace("_", " "))


def _message(exc: ast.expr | None) -> str | None:
    """The message of ``raise X("...")`` in words: the text parts of an f-string, with the
    ``{...}`` parts dropped and the colon or dash they leave at the end removed."""
    if not isinstance(exc, ast.Call) or not exc.args:
        return None
    arg = exc.args[0]
    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
        text = arg.value
    elif isinstance(arg, ast.JoinedStr):
        text = "".join(str(p.value) for p in arg.values if isinstance(p, ast.Constant))
    else:
        return None
    return " ".join(text.split()).strip(" :;,-\u2013\u2014") or None


def _capital(text: str) -> str:
    return text[:1].upper() + text[1:]


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40]


def _pure_call(call: ast.Call) -> bool:
    """A call that is no step of its own: a plain builtin, or a method of a string literal."""
    f = call.func
    if isinstance(f, ast.Name):
        return f.id in _PURE_BUILTINS
    return (
        isinstance(f, ast.Attribute)
        and isinstance(f.value, ast.Constant)
        and isinstance(f.value.value, str)
    )


def _scoped(node: ast.AST, *, loops: bool = True) -> list[ast.AST]:
    """The nodes below ``node`` in the same function (not inside a nested ``def``, ``class`` or
    ``lambda``), and not inside a nested loop unless ``loops``."""
    out: list[ast.AST] = []
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef | ast.Lambda):
            continue
        out.append(child)
        if loops or not isinstance(child, ast.For | ast.AsyncFor | ast.While):
            out += _scoped(child, loops=loops)
    return out


def has_exit(st: ast.stmt) -> bool:
    """Whether ``st`` is, or holds, a ``return`` or a ``raise`` of the workflow function."""
    return isinstance(st, ast.Return | ast.Raise) or any(
        isinstance(n, ast.Return | ast.Raise) for n in _scoped(st)
    )


def _leaves_early(body: list[ast.stmt]) -> bool:
    """Whether a loop body can end the loop before it runs out: a ``return`` or a ``break``."""
    for st in body:
        if isinstance(st, ast.Return) or any(isinstance(n, ast.Return) for n in _scoped(st)):
            return True
        if isinstance(st, ast.For | ast.AsyncFor | ast.While):
            continue
        if isinstance(st, ast.Break) or any(
            isinstance(n, ast.Break) for n in _scoped(st, loops=False)
        ):
            return True
    return False


def _literal_count(it: ast.expr) -> int | None:
    """n for a literal tuple or list of n items, or ``range(n)``; else None."""
    if isinstance(it, ast.Tuple | ast.List) and not any(
        isinstance(e, ast.Starred) for e in it.elts
    ):
        return len(it.elts)
    if (
        isinstance(it, ast.Call)
        and isinstance(it.func, ast.Name)
        and it.func.id == "range"
        and len(it.args) == 1
        and isinstance(it.args[0], ast.Constant)
        and isinstance(it.args[0].value, int)
        and not isinstance(it.args[0].value, bool)
    ):
        return it.args[0].value
    return None


def _is_return_if(st: ast.stmt) -> bool:
    return (
        isinstance(st, ast.If)
        and not st.orelse
        and len(st.body) == 1
        and isinstance(st.body[0], ast.Return)
    )


def _branches(node: ast.expr) -> list[ast.expr]:
    """The values a conditional expression can give, in order: ``A if c else B`` is ``[A, B]``."""
    if isinstance(node, ast.IfExp):
        return [*_branches(node.body), *_branches(node.orelse)]
    return [node]


# ---- walking the body ----


@dataclass(frozen=True)
class _Ctx:
    group: str | None = None
    group_title: str | None = None
    for_each: tuple[str, ...] = ()
    conditions: tuple[str, ...] = ()
    deps: frozenset[str] = frozenset()
    fixed: tuple[int, int] | None = None  # whole statement, inside a comprehension
    loop: OutlineLoop | None = None  # the innermost ``for``/``while`` of the workflow function
    guarded: bool = False  # under an ``if`` statement of the workflow function
    guard: str | None = None  # what the nearest ``if`` or ``except`` says, for ``next``


class Builder:
    def __init__(
        self,
        fn: ast.AsyncFunctionDef | ast.FunctionDef,
        source: str,
        defined: dict[str, ast.AsyncFunctionDef | ast.FunctionDef] | None = None,
        classes: dict[str, ast.ClassDef] | None = None,
    ) -> None:
        self.fn = fn
        self.defined = defined or {}
        self.classes = classes or {}
        returns = [n for n in _scoped(fn) if isinstance(n, ast.Return)]
        self.last_return = max(returns, key=lambda n: (n.lineno, n.col_offset), default=None)
        self.finish: tuple[ast.Return, _Ctx, frozenset[str], int] | None = None
        self.exits: dict[int, list[OutlineNext]] = {}
        self.source = source
        self.src = source.splitlines()
        params = [a.arg for a in [*fn.args.posonlyargs, *fn.args.args]]
        self.run = params[0] if params else "run"
        self.steps: list[OutlineStep] = []
        self.env: dict[str, frozenset[str]] = {}
        self.used: set[str] = set()
        self.counts: dict[str, int] = {}
        self.groups = 0
        self.loops = 0
        self.retry_loops: set[str] = set()
        self.stmt: ast.stmt = fn
        self.nodes: dict[str, ast.Call] = {}
        self.raw = io.StringIO(source, newline="").readlines()

    def char_col(self, line: int, col: int) -> int:
        """The character offset of the UTF-8 byte offset ``col`` on ``line`` (from 1)."""
        text = self.raw[line - 1] if 0 < line <= len(self.raw) else ""
        return len(text.encode("utf-8")[:col].decode("utf-8", errors="ignore"))

    def arg_of(self, name: str, node: ast.expr) -> OutlineArg:
        end_line = node.end_lineno or node.lineno
        end_col = node.end_col_offset or node.col_offset
        value = literal_text(node)
        return OutlineArg(
            name=name,
            source=_seg_any(self.source, node),
            literal=value is not None,
            value=value,
            line=node.lineno,
            col=self.char_col(node.lineno, node.col_offset),
            end_line=end_line,
            end_col=self.char_col(end_line, end_col),
        )

    def args_of(self, call: ast.Call, kind: str) -> tuple[OutlineArg, ...]:
        names = PARAMS.get(kind, ())
        found = [
            self.arg_of(names[i], a)
            for i, a in enumerate(call.args)
            if i < len(names) and not isinstance(a, ast.Starred)
        ]
        found += [self.arg_of(k.arg, k.value) for k in call.keywords if k.arg]
        return tuple(sorted(found, key=lambda a: (a.line, a.col)))

    def seg(self, node: ast.expr) -> str:
        return _seg(self.source, node)

    # -- header
    def build(self) -> WorkflowOutline:
        fn = self.fn
        deco = _workflow_deco(fn)
        trigger: str | None = None
        model: str | None = None
        declared: dict[str, str | None] = {}
        if isinstance(deco, ast.Call):
            for kw in deco.keywords:
                if kw.arg == "model":
                    model = literal_text(kw.value)
                elif kw.arg == "trigger" and _literalish(kw.value):
                    trigger = self.seg(kw.value)
                elif kw.arg == "inputs" and isinstance(kw.value, ast.Dict):
                    for k, v in zip(kw.value.keys, kw.value.values, strict=True):
                        if isinstance(k, ast.Constant) and isinstance(k.value, str):
                            declared[k.value] = self.seg(v)
        args = [*fn.args.posonlyargs, *fn.args.args]
        defaults: list[ast.expr | None] = [None] * (len(args) - len(fn.args.defaults))
        defaults += fn.args.defaults
        inputs = [
            WorkflowInput(
                a.arg,
                self.seg(a.annotation) if a.annotation else declared.get(a.arg),
                self.seg(d) if d else None,
            )
            for a, d in list(zip(args, defaults, strict=True))[1:]
        ]
        for kwa, kd in zip(fn.args.kwonlyargs, fn.args.kw_defaults, strict=True):
            inputs.append(
                WorkflowInput(
                    kwa.arg,
                    self.seg(kwa.annotation) if kwa.annotation else declared.get(kwa.arg),
                    self.seg(kd) if kd else None,
                )
            )
        have = {i.name for i in inputs}
        inputs += [WorkflowInput(n, t) for n, t in declared.items() if n not in have]
        body = fn.body
        doc = ast.get_docstring(fn)
        if doc is not None:
            body = body[1:]
        self.body(body, _Ctx())
        self.emit_finish()
        self.mark_next(body, None)
        for at, found in self.exits.items():
            have = self.steps[at].next
            extra = [n for n in found if not any((h.when, h.to) == (n.when, n.to) for h in have)]
            self.steps[at] = replace(self.steps[at], next=(*have, *extra))
        first = min([fn.lineno, *(d.lineno for d in fn.decorator_list)])
        return WorkflowOutline(
            name=fn.name,
            lines=(first, fn.end_lineno or fn.lineno),
            inputs=tuple(inputs),
            trigger=trigger,
            docstring=doc,
            steps=tuple(self.steps),
            model=model,
        )

    # -- statements
    def body(self, stmts: list[ast.stmt], ctx: _Ctx) -> None:
        pending: list[ast.stmt] = []
        for st in stmts:
            if self.is_code(st):
                if pending and self.step_comment(st) is not None:
                    self.add_code(pending, ctx)
                    pending = []
                pending.append(st)
                continue
            if pending:
                self.add_code(pending, ctx)
                pending = []
            self.statement(st, ctx)
        if pending:
            self.add_code(pending, ctx)

    def add_code(self, stmts: list[ast.stmt], ctx: _Ctx) -> None:
        span = (stmts[0].lineno, stmts[-1].end_lineno or stmts[-1].lineno)
        title, does, small = self.code_words(stmts[0], span)
        self.emit("code", title, span, ctx, slug=None, does=does, small=small)

    def step_comment(self, st: ast.stmt) -> tuple[str, str | None] | None:
        """The words of a ``# step: Some words`` comment right above ``st``, and the comment line
        after it (what the step does), if any."""
        block: list[str] = []
        at = st.lineno - 2
        while 0 <= at < len(self.src) and self.src[at].strip().startswith("#"):
            block.insert(0, self.src[at].strip().lstrip("#").strip())
            at -= 1
        for n, text in enumerate(block):
            if text.lower().startswith("step:"):
                title = text[5:].strip()
                if not title:
                    return None
                more = block[n + 1] if n + 1 < len(block) and block[n + 1] else None
                return title, more
        return None

    @staticmethod
    def first_call(st: ast.stmt) -> ast.Call | None:
        calls = [n for n in ast.walk(st) if isinstance(n, ast.Call) and not _pure_call(n)]
        calls.sort(key=lambda n: (n.lineno, n.col_offset))
        return calls[0] if calls else None

    def code_words(self, st: ast.stmt, span: tuple[int, int]) -> tuple[str, str | None, bool]:
        """A code step's title, what it does and whether it is small: a ``# step:`` comment, else
        the name of the function it calls (when the file defines it, with its docstring as what it
        does), else the called name made readable, else the source text, which makes it small.
        ``does`` is filled from what the title did not use; nothing is invented."""
        call = self.first_call(st)
        fn = self.defined.get(call.func.id) if call and isinstance(call.func, ast.Name) else None
        doc = ast.get_docstring(fn) if fn is not None else None
        sentence = _doc_sentence(doc) if doc and doc.strip() else None
        found = self.step_comment(st)
        if found is not None:
            return _first_line(found[0]), found[1] or sentence, False
        if fn is not None:
            return _readable(fn.name), sentence, False
        if call is not None:
            if any(
                ast.unparse(n) == f"{self.run}.inputs"
                for n in ast.walk(call)
                if isinstance(n, ast.Attribute)
            ):
                return "Take the inputs", None, False
            if isinstance(call.func, ast.Name):
                return _readable(call.func.id), None, False
        at = call.lineno if call is not None else span[0]
        return (_first_line(self.src[at - 1]) if at <= len(self.src) else "code"), None, True

    def has_run_call(self, node: ast.AST) -> bool:
        return any(
            isinstance(n, ast.Call) and self.run_method(n) is not None for n in ast.walk(node)
        )

    def is_code(self, st: ast.stmt) -> bool:
        if self.has_run_call(st):
            return False
        if isinstance(st, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            return False
        if has_exit(st):  # a return or raise is an end step of its own
            return False
        if isinstance(st, ast.With | ast.AsyncWith | ast.Try | ast.While | ast.Match):
            return True
        return any(isinstance(n, ast.Call) and not _pure_call(n) for n in ast.walk(st))

    def statement(self, st: ast.stmt, ctx: _Ctx) -> None:
        self.stmt = st
        if isinstance(st, ast.If):
            ids = self.expr(st.test, ctx)
            cond = self.seg(st.test)
            inner = replace(ctx, deps=ctx.deps | ids | self.names_deps(st.test))
            self.body(
                st.body,
                replace(inner, conditions=(*ctx.conditions, cond), guarded=True, guard=cond),
            )
            if st.orelse:
                other = f"not ({cond})"
                self.body(
                    st.orelse,
                    replace(inner, conditions=(*ctx.conditions, other), guarded=True, guard=other),
                )
        elif isinstance(st, ast.For | ast.AsyncFor):
            ids = self.expr(st.iter, ctx)
            deps = ctx.deps | ids | self.names_deps(st.iter)
            label = f"for each {self.seg(st.target)} in {self.seg(st.iter)}"
            self.bind(st.target, deps)
            loop = self.new_loop(st, f"Once {label}", count=_literal_count(st.iter))
            inner = replace(
                ctx,
                for_each=(*ctx.for_each, label),
                deps=deps,
                loop=loop,
            )
            self.body(st.body, inner)
            self.mark_next(st.body, loop)
            self.body(st.orelse, ctx)
        elif isinstance(st, ast.With | ast.AsyncWith):
            for item in st.items:
                self.expr(item.context_expr, ctx)
            self.body(st.body, ctx)
        elif isinstance(st, ast.Try):
            self.body(st.body, ctx)
            for h in st.handlers:
                self.body(h.body, replace(ctx, guard="error"))
            self.body(st.orelse, ctx)
            self.body(st.finalbody, ctx)
        elif isinstance(st, ast.While):
            self.expr(st.test, ctx)
            label = f"while {self.seg(st.test)}"
            loop = self.new_loop(st, label, count=None)
            self.body(st.body, replace(ctx, for_each=(*ctx.for_each, label), loop=loop))
            self.mark_next(st.body, loop)
        elif isinstance(st, ast.Match):
            for case in st.cases:
                self.body(case.body, ctx)
        elif isinstance(st, ast.Assign | ast.AnnAssign | ast.AugAssign):
            value = st.value
            if value is None:
                return
            ids = self.expr(value, ctx)
            targets = st.targets if isinstance(st, ast.Assign) else [st.target]
            deps = ids or self.names_deps(value)
            ordered = [s.id for s in self.steps if s.id in ids]
            for t in targets:
                self.bind(t, deps, positional=ordered)
        elif isinstance(st, ast.Return):
            ids = self.expr(st.value, ctx) if st.value is not None else frozenset[str]()
            if st is self.last_return:
                reads = ids | (
                    self.names_deps(st.value) if st.value is not None else frozenset[str]()
                )
                self.finish = (st, ctx, reads, len(self.steps) - 1)
            elif ctx.guard is not None:
                self.early_exit(ctx, "finish", None)
        elif isinstance(st, ast.Raise):
            exc = st.exc
            if not self.early_exit(ctx, "fail", _message(exc)):  # nothing before it to hang it on
                says = _text(exc.args[0]) if isinstance(exc, ast.Call) and exc.args else None
                self.emit_end(st, "fail", "Give up", says, ctx, exc)
        elif isinstance(st, ast.Expr):
            self.expr(st.value, ctx)

    def early_exit(self, ctx: _Ctx, to: str, text: str | None) -> bool:
        """A ``return`` or ``raise`` that is not the last return: an entry of ``next`` of the step
        before it. False when there is no step before it."""
        if not self.steps:
            return False
        at = len(self.steps) - 1
        prev = self.steps[at]
        scope = "loop" if prev.loop is not None and prev.loop != ctx.loop else None
        self.exits.setdefault(at, []).append(OutlineNext(ctx.guard or "else", to, text, scope))
        return True

    def emit_finish(self) -> None:
        """The one ``Finish`` step, last in the list, with the lines of the last ``return``. A bare
        ``return`` with steps after it is an early stop, not a ``Finish``."""
        if self.finish is None:
            return
        st, ctx, reads, before = self.finish
        if st.value is None and any(s.lines[0] > st.lineno for s in self.steps):
            # A bare ``return`` with steps after it only stops early: no ``Finish``.
            if ctx.guard is not None and before >= 0:
                prev = self.steps[before]
                scope = "loop" if prev.loop is not None and prev.loop != ctx.loop else None
                self.exits.setdefault(before, []).append(
                    OutlineNext(ctx.guard, "finish", None, scope)
                )
            return
        self.emit(
            "end",
            "Finish",
            (st.lineno, st.end_lineno or st.lineno),
            ctx,
            slug="finish",
            extra_deps=reads,
            end="finish",
            gives=self.gives_of(st.value),
        )

    def gives_of(self, node: ast.expr | None) -> tuple[str, ...]:
        """What a ``return`` gives: the string keys of a dict literal, or the fields of a model
        class of this file, built with or without ``.model_dump(...)``. Empty when unreadable."""
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in ("model_dump", "dict")
        ):
            node = node.func.value
        if isinstance(node, ast.Dict):
            return tuple(
                k.value
                for k in node.keys
                if isinstance(k, ast.Constant) and isinstance(k.value, str)
            )
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            return tuple(dict.fromkeys(self.fields_of(node.func.id, set())))
        return ()

    def fields_of(self, name: str, seen: set[str]) -> list[str]:
        cls = self.classes.get(name)
        if cls is None or name in seen:
            return []
        seen.add(name)
        out: list[str] = []
        for base in cls.bases:
            if isinstance(base, ast.Name):
                out += self.fields_of(base.id, seen)
        for item in cls.body:
            if (
                isinstance(item, ast.AnnAssign)
                and isinstance(item.target, ast.Name)
                and not item.target.id.startswith("_")
                and "ClassVar" not in ast.unparse(item.annotation)
            ):
                out.append(item.target.id)
        return out

    def emit_end(
        self,
        st: ast.stmt,
        end: str,
        title: str,
        does: str | None,
        ctx: _Ctx,
        node: ast.expr | None,
    ) -> None:
        """A ``return`` or ``raise`` of the workflow function: a step of kind ``end``."""
        ids = self.expr(node, ctx) if node is not None else frozenset[str]()
        span = (st.lineno, st.end_lineno or st.lineno)
        self.emit(
            "end",
            title,
            span,
            ctx,
            slug=_slug(title),
            extra_deps=ids,
            node=node,
            does=does,
            end=end,
        )

    def new_loop(
        self, st: ast.For | ast.AsyncFor | ast.While, words: str, count: int | None
    ) -> OutlineLoop:
        self.loops += 1
        early = _leaves_early(st.body)
        title = words
        if count is not None and count > 0:
            if early:
                title = "Up to 1 try" if count == 1 else f"Up to {count} tries"
            else:
                title = "1 time" if count == 1 else f"{count} times"
        loop = OutlineLoop(f"loop-{self.loops}", title, (st.lineno, st.end_lineno or st.lineno))
        if early:
            self.retry_loops.add(loop.id)
        return loop

    def produces_steps(self, st: ast.stmt) -> bool:
        return self.has_run_call(st) or self.is_code(st) or has_exit(st)

    def mark_next(self, stmts: list[ast.stmt], loop: OutlineLoop | None) -> None:
        """Fill ``next`` of the steps of a statement list: ``except: continue`` around a step is
        an error that goes to the next try, an ``if <cond>: return`` straight after the last step
        goes to the finish, and falling to the end of a loop that can leave early goes to the next
        try."""
        retry = loop is not None and loop.id in self.retry_loops
        for i, st in enumerate(stmts):
            if not isinstance(st, ast.Try | ast.Assign | ast.AnnAssign | ast.AugAssign | ast.Expr):
                continue
            last_line = st.end_lineno or st.lineno
            if isinstance(st, ast.Try) and st.body:
                last_line = st.body[-1].end_lineno or last_line
            own = [
                n
                for n, s in enumerate(self.steps)
                if st.lineno <= s.lines[1] <= last_line and s.kind != "end"
            ]
            if not own:
                continue
            errors = (
                [OutlineNext("error", "next_try")]
                if retry
                and isinstance(st, ast.Try)
                and any(h.body and isinstance(h.body[-1], ast.Continue) for h in st.handlers)
                else []
            )
            for n in own[:-1]:
                self.steps[n] = replace(self.steps[n], next=tuple(errors))
            after = [*errors]
            j = i + 1
            while j < len(stmts) and _is_return_if(stmts[j]):
                found = stmts[j]
                assert isinstance(found, ast.If)
                after.append(OutlineNext(self.seg(found.test), "finish"))
                j += 1
            if retry and not any(self.produces_steps(r) for r in stmts[j:]):
                after.append(OutlineNext("else", "next_try"))
            self.steps[own[-1]] = replace(self.steps[own[-1]], next=tuple(after))

    def bind(
        self, target: ast.expr, deps: frozenset[str], positional: list[str] | None = None
    ) -> None:
        if isinstance(target, ast.Name):
            self.env[target.id] = deps
        elif isinstance(target, ast.Tuple | ast.List):
            if positional and len(positional) == len(target.elts):
                for t, one in zip(target.elts, positional, strict=True):
                    self.bind(t, frozenset({one}))
            else:
                for t in target.elts:
                    self.bind(t, deps)
        elif isinstance(target, ast.Starred):
            self.bind(target.value, deps)

    def names_deps(self, node: ast.AST) -> frozenset[str]:
        out: set[str] = set()
        for n in ast.walk(node):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
                out |= self.env.get(n.id, frozenset())
        return frozenset(out)

    # -- expressions: return the ids of the steps produced, in order
    def run_method(self, call: ast.Call) -> str | None:
        f = call.func
        if (
            isinstance(f, ast.Attribute)
            and isinstance(f.value, ast.Name)
            and f.value.id == self.run
        ):
            return f.attr
        if (
            isinstance(f, ast.Call)
            and isinstance(f.func, ast.Name)
            and f.func.id == "getattr"
            and f.args
            and isinstance(f.args[0], ast.Name)
            and f.args[0].id == self.run
        ):
            return "?"
        return None

    def expr(self, node: ast.AST, ctx: _Ctx) -> frozenset[str]:
        return frozenset(self.visit(node, ctx))

    def visit(self, node: ast.AST, ctx: _Ctx) -> list[str]:
        if isinstance(node, ast.Lambda):
            return []
        if isinstance(node, ast.Call):
            method = self.run_method(node)
            if method == "parallel" or (method is None and self.is_gather(node)):
                self.groups += 1
                named = {k.arg: k.value for k in node.keywords if k.arg}.get("title")
                if named is None and len(node.args) > 1:
                    named = node.args[1]
                words = literal_text(named) if named is not None else None
                grouped = replace(
                    ctx, group=f"parallel-{self.groups}", group_title=(words or "").strip() or None
                )
                return self.visit_children(node, grouped)
            if method is not None:
                return self.visit_step(node, method, ctx)
        if isinstance(node, ast.ListComp | ast.SetComp | ast.GeneratorExp | ast.DictComp):
            return self.visit_comp(node, ctx)
        return self.visit_children(node, ctx)

    def visit_children(self, node: ast.AST, ctx: _Ctx) -> list[str]:
        out: list[str] = []
        for child in ast.iter_child_nodes(node):
            out += self.visit(child, ctx)
        return out

    def is_gather(self, call: ast.Call) -> bool:
        return _dotted(call.func).rsplit(".", 1)[-1] == "gather" and self.has_run_call(call)

    def visit_comp(
        self, node: ast.ListComp | ast.SetComp | ast.GeneratorExp | ast.DictComp, ctx: _Ctx
    ) -> list[str]:
        saved = dict(self.env)
        out: list[str] = []
        inner = replace(ctx, fixed=(self.stmt.lineno, self.stmt.end_lineno or self.stmt.lineno))
        for gen in node.generators:
            out += self.visit(gen.iter, inner)
            deps = inner.deps | self.names_deps(gen.iter)
            self.bind(gen.target, deps)
            label = f"for each {self.seg(gen.target)} in {self.seg(gen.iter)}"
            inner = replace(inner, for_each=(*inner.for_each, label), deps=deps)
            for cond in gen.ifs:
                inner = replace(inner, conditions=(*inner.conditions, self.seg(cond)))
        elts = [node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]
        for e in elts:
            out += self.visit(e, inner)
        self.env = saved
        return out

    def visit_step(self, call: ast.Call, method: str, ctx: _Ctx) -> list[str]:
        nested: list[str] = []
        for child in [*call.args, *(k.value for k in call.keywords)]:
            nested += self.visit(child, ctx)
        deps = frozenset(nested)
        if method in ("output", "progress"):  # marks a result or a progress text; not a step
            return nested
        span = self.span(call, ctx)
        if method not in STEP_KINDS:  # unknown or dynamic: still a step, titled by its source
            title = _first_line(self.seg(call))
            return [self.emit("code", title, span, ctx, slug=None, extra_deps=deps, node=call)]
        kind = method
        kw = {k.arg: k.value for k in call.keywords if k.arg}
        first = call.args[0] if call.args else kw.get("type")
        key_node = kw.get("key")
        key_first = _branches(key_node)[0] if key_node is not None else None
        key_literal = (
            key_first.value
            if isinstance(key_first, ast.Constant) and isinstance(key_first.value, str)
            else None
        )
        brief = kw.get("brief")
        agent: str | None = None
        slug: str | None = None
        # A tool's keyword arguments are the tool's own, so ``title=`` is never its title.
        titles = [] if kind in ("tool", "step") else self.given_titles(call, kind, kw)
        given = titles[0] if titles else None
        keys = _branches(key_node) if key_node is not None else []
        item: str | None = None
        does: str | None = None
        if kind == "agent":
            agent = (_text(first) if first is not None else "") or None
            title = given or f"{_capital(agent or 'agent')} agent"
            worktree = kw.get("worktree")
            if worktree is not None:
                title = f"{title} \u00b7 {_text(worktree)}"
            slug = _slug(agent) if agent else None
        elif kind == "review":
            ask = kw.get("ask")
            title = given or (_first_line(_text(ask)) if ask is not None else "Ask you")
        elif kind == "notify":
            title = given or "Notification"
        elif kind == "llm":
            key_text = _text(key_first) if key_first is not None else ""
            title = given or (_capital(key_text) if key_text else "Ask the model")
            if isinstance(first, ast.Constant):
                slug = _slug(_first_line(_text(first)))
        elif kind == "step":
            title = _first_line(_text(first)) if first is not None else "step"
            if isinstance(first, ast.Constant):
                slug = _slug(title)
            item_node = kw.get("item")
            item = self.seg(item_node) if item_node is not None else None
            does = self.does_of(call)
        else:  # tool and skill: the name
            title = given or (_first_line(_text(first)) if first is not None else kind)
            if isinstance(first, ast.Constant):
                slug = _slug(title)
        key = None if key_first is None else _text(key_first)
        budget_node = kw.get("budget")
        budget = (
            str(budget_node.value)
            if isinstance(budget_node, ast.Constant) and budget_node.value is not None
            else None
        )
        sid = self.emit(
            kind,
            title,
            span,
            ctx,
            slug=slug,
            key=key,
            title_later=tuple(t for t in titles[1:] if t != given),
            key_later=tuple(t for t in dict.fromkeys(_text(k) for k in keys[1:]) if t != key),
            key_literal=key_literal,
            agent=agent,
            gets=self.seg(kw["gets"]) if "gets" in kw else None,
            budget=budget,
            brief_line=brief.lineno if brief is not None else None,
            budget_line=budget_node.lineno if budget_node is not None else None,
            extra_deps=deps,
            node=call,
            args=self.args_of(call, kind),
            item=item,
            does=does,
        )
        self.nodes[sid] = call
        return [sid]

    def given_titles(self, call: ast.Call, kind: str, kw: dict[str, ast.expr]) -> list[str]:
        """The texts of the ``title=`` argument (also when it is passed by position): one, or
        the branches of ``"A" if c else "B"`` in order. Empty when there is none."""
        node = kw.get("title")
        names = PARAMS.get(kind, ())
        if node is None and "title" in names and names.index("title") < len(call.args):
            node = call.args[names.index("title")]
        found = [_text(b).strip() for b in _branches(node)] if node is not None else []
        return [_first_line(t) for t in found if t]

    def does_of(self, call: ast.Call) -> str | None:
        """The first sentence of the docstring of the function a ``run.step`` calls."""
        fn = (
            call.args[1]
            if len(call.args) > 1
            else next((k.value for k in call.keywords if k.arg == "fn"), None)
        )
        found = self.defined.get(fn.id) if isinstance(fn, ast.Name) else None
        doc = ast.get_docstring(found) if found is not None else None
        return _first_sentence(doc) if doc else None

    @staticmethod
    def span(call: ast.Call, ctx: _Ctx) -> tuple[int, int]:
        if ctx.fixed:
            return ctx.fixed
        return (call.lineno, call.end_lineno or call.lineno)

    def emit(
        self,
        kind: str,
        title: str,
        span: tuple[int, int],
        ctx: _Ctx,
        *,
        slug: str | None,
        key: str | None = None,
        key_literal: str | None = None,
        agent: str | None = None,
        gets: str | None = None,
        budget: str | None = None,
        brief_line: int | None = None,
        budget_line: int | None = None,
        extra_deps: frozenset[str] = frozenset(),
        node: ast.AST | None = None,
        args: tuple[OutlineArg, ...] = (),
        item: str | None = None,
        does: str | None = None,
        title_later: tuple[str, ...] = (),
        key_later: tuple[str, ...] = (),
        end: str | None = None,
        small: bool = False,
        gives: tuple[str, ...] = (),
    ) -> str:
        sid = self.make_id(kind, key_literal, slug)
        reads: frozenset[str] = ctx.deps | extra_deps
        if node is not None:
            reads |= self.names_deps(node)
        after = tuple(s.id for s in self.steps if s.id in reads and s.id != sid)
        self.steps.append(
            OutlineStep(
                id=sid,
                kind=kind,
                title=title,
                lines=span,
                agent=agent,
                group=ctx.group,
                for_each="; ".join(ctx.for_each) or None,
                condition=" and ".join(ctx.conditions) or None,
                key=key,
                gets=gets,
                budget=budget,
                brief_line=brief_line,
                budget_line=budget_line,
                after=after,
                args=args,
                item=item,
                group_title=ctx.group_title,
                does=does,
                title_later=title_later,
                key_later=key_later,
                end=end,
                loop=None if end else ctx.loop,
                small=small,
                maybe=ctx.guarded and end is None,
                gives=gives,
            )
        )
        return sid

    def make_id(self, kind: str, key: str | None, slug: str | None) -> str:
        if key:
            base = key
        elif slug:
            base = f"{kind}:{slug}"
        else:
            self.counts[kind] = self.counts.get(kind, 0) + 1
            base = f"{kind}-{self.counts[kind]}"
        sid, n = base, 2
        while sid in self.used:
            sid = f"{base}~{n}"
            n += 1
        self.used.add(sid)
        return sid


def expected_steps(source: str, name: str) -> int | None:
    """How many steps the workflow ``name`` is expected to list, or None when it cannot be known.

    A repeating step is one row, as the run page folds it. None for a file that cannot be read,
    a workflow with no step, and one with a step under an ``if``: that step may be skipped, so
    a count would be a guess.
    """
    try:
        found = outline(source)
    except OutlineError:
        return None
    for one in found:
        if one.name != name:
            continue
        steps = [s for s in one.steps if s.kind in STEP_KINDS]
        if not steps or any(s.condition is not None for s in steps):
            return None
        return len(steps)
    return None
