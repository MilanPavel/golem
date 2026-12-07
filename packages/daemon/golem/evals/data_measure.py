"""Data questions as a kind of Measure: fixed questions over small datasets, scored right or wrong.

The helper Measure (:mod:`golem.evals.helpers`) plays fixed asks in arms. This module adds the
second kind. It asks 30 fixed questions (``data/data_asks.toml``) about two small datasets that
ship with golem (``data/datasets/``) and scores each answer against the exact result of a check
query, so a new model, or a change in golem, cannot quietly make the answers worse.

It reuses the helper Measure and does not copy it:

- A question is an :class:`~golem.evals.helpers.Ask` (:class:`DataAsk`) and its play is a
  :class:`~golem.evals.helpers.Run` (:class:`DataRun`), so the arms, the drivers, the memory
  rules, ``play_until_dead`` and the service job (:mod:`golem.evals.job`) work as they are.
- *Who answers* is the helper mode. ``off`` is the chat: the lead has no ``delegate`` tool and
  answers with the data tools. ``on`` is the analyst: the lead may start helpers and is told to
  hand the question to the analyst helper. The lead is driven, not the analyst alone, because that
  is the only way a person ever reaches the analyst (the lead decides to hand over, writes the
  brief and reports what comes back), so the measurement includes those steps.

Each question runs in a fresh throwaway home. Only its dataset is added as a source, at the
privacy level of the question, and the person's own sources are never read. The expected values
come from running ``check_sql`` with the data engine before a measurement; they are not typed by
hand.

Scoring (:func:`judge`) is pure. A number is matched after normalising ``18,402.50``,
``18 402.5`` and ``18402.50`` to one value, and an answer rounded to the precision the question
asks for is accepted. The sign is not compared: a question says whether it wants a spend or an
amount. A text is matched whole, with case and accents folded unless the question says
``exact``. A list is matched by its items, in order when the question says ``ordered``. A
refusal is right when the answer gives no number and says the rows are not visible. The
privacy questions use the ``schema`` level, where no model on any arm is given the rows, so
their right answer is the same on a local arm and on a paid one.
"""

from __future__ import annotations

import json
import re
import shutil
import statistics
import sys
import tempfile
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from importlib import resources
from pathlib import Path
from typing import Any, Literal, cast

from golem.evals.helpers import Arm, Ask, Event, Mode, Run, arm_config, measure

CATEGORIES = (
    "count and sum",
    "filter",
    "top N",
    "join",
    "dates",
    "empty values",
    "ratios",
    "running and rank",
    "traps",
    "privacy",
)
"""The ten categories, in the order a report lists them. Each holds three questions."""

DataKind = Literal["number", "text", "list", "refusal"]
KINDS: tuple[DataKind, ...] = ("number", "text", "list", "refusal")
SOURCES = ("shop", "bank")
LEVELS = ("open", "local", "schema")

WHO: dict[Mode, str] = {"off": "chat", "on": "analyst"}
"""The helper mode of a run, as a person says it: the chat answers, or the analyst helper does."""
MODE_OF: dict[str, Mode] = {who: mode for mode, who in WHO.items()}

HAND_OVER = "Hand this question to the analyst helper and give me what it finds.\n\n"
"""What the lead is told in front of the question when the analyst answers."""

QUERY_TOOL = "data_query"


# --- the questions --------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DataAsk(Ask):
    """One data question. ``expected`` is the cells of ``check_sql``, filled when a measurement
    starts (empty in the file and for a refusal)."""

    category: str = ""
    source: str = "shop"
    kind: DataKind = "number"
    check_sql: str = ""
    precision: int = 0
    ordered: bool = False
    exact: bool = False
    privacy: str = "open"
    why: str = ""
    expected: tuple[Any, ...] = ()


def asks_file() -> Path:
    return Path(str(resources.files("golem.evals").joinpath("data/data_asks.toml")))


def datasets_dir() -> Path:
    """The folder that holds the committed datasets, one folder each."""
    return Path(str(resources.files("golem.evals").joinpath("data/datasets")))


def _ask(raw: Mapping[str, Any], expected: Sequence[Any] = ()) -> DataAsk:
    return DataAsk(
        name=str(raw["name"]),
        text=str(raw["text"]),
        facts=(),
        size="little",
        reason="none",
        read_tokens=1,
        category=str(raw["category"]),
        source=str(raw["source"]),
        kind=cast("DataKind", raw["kind"]),
        check_sql=str(raw.get("check_sql", "")).strip(),
        precision=int(raw.get("precision", 0)),
        ordered=bool(raw.get("ordered", False)),
        exact=bool(raw.get("exact", False)),
        privacy=str(raw.get("privacy", "open")),
        why=str(raw.get("why", "")),
        expected=tuple(expected),
    )


def load_data_asks(path: Path | None = None) -> list[DataAsk]:
    """The questions of ``path`` (default: the bundled file). Raises ``ValueError`` on a bad one."""
    import tomllib

    source = path or asks_file()
    table = tomllib.loads(source.read_text("utf-8"))
    asks: list[DataAsk] = []
    for raw in cast("list[dict[str, Any]]", table.get("question", [])):
        try:
            ask = _ask(raw)
        except KeyError as exc:
            raise ValueError(f"{source}: a question lacks {exc}") from exc
        problem = check_ask(ask)
        if problem:
            raise ValueError(f"{source}: question {ask.name} {problem}")
        asks.append(ask)
    names = [a.name for a in asks]
    if len(set(names)) != len(names):
        raise ValueError(f"{source}: question names are not unique")
    return asks


def check_ask(ask: DataAsk) -> str | None:
    """What is wrong with a question, as a short phrase, or None."""
    if ask.category not in CATEGORIES:
        return f"has an unknown category {ask.category!r}"
    if ask.source not in SOURCES:
        return f"has an unknown source {ask.source!r}"
    if ask.kind not in KINDS:
        return f"has an unknown kind {ask.kind!r}"
    if ask.privacy not in LEVELS:
        return f"has an unknown privacy level {ask.privacy!r}"
    if ask.kind != "refusal" and not ask.check_sql:
        return "has no check_sql"
    if ask.precision < 0:
        return "has a negative precision"
    return None


def ask_from_dump(raw: Mapping[str, Any]) -> DataAsk:
    """A question as a measurement file keeps it (the file's fields, with ``expected``)."""
    return _ask(raw, cast("Sequence[Any]", raw.get("expected", ())))


def ask_dump(ask: DataAsk) -> dict[str, Any]:
    """A question as a measurement file keeps it. :func:`ask_from_dump` reads it back."""
    return {
        "name": ask.name,
        "category": ask.category,
        "text": ask.text,
        "source": ask.source,
        "kind": ask.kind,
        "check_sql": ask.check_sql,
        "precision": ask.precision,
        "ordered": ask.ordered,
        "exact": ask.exact,
        "privacy": ask.privacy,
        "why": ask.why,
        "expected": list(ask.expected),
    }


def prompt_of(ask: DataAsk, mode: Mode) -> str:
    """What the person types: the question, and for the analyst a line that hands it over."""
    return ask.text if mode == "off" else HAND_OVER + ask.text


# --- the data -------------------------------------------------------------------------------------


def stage(ask: DataAsk, scratch: Path) -> Path:
    """Copy the question's dataset into ``scratch`` and return the copy.

    The run reads the copy, so the committed files can never be changed and the person's own
    sources are never in the way.
    """
    target = scratch / "data" / ask.source
    if not target.exists():
        shutil.copytree(datasets_dir() / ask.source, target)
    return target


def source_toml(ask: DataAsk, folder: Path) -> str:
    """The ``[data.<source>]`` table that adds the copy as the one source, at its level."""
    path, level = json.dumps(str(folder)), json.dumps(ask.privacy)
    return f"[data.{ask.source}]\npath = {path}\nprivacy = {level}\n"


def live_config(arm: Arm, mode: Mode, ask: DataAsk, folder: Path) -> str:
    """The ``config.toml`` of the throwaway home of one live question.

    It is the arm's own config plus the one dataset. A local arm runs the analyst on the lead's
    own model as it does the other helpers, so no second model is ever loaded.
    """
    config = arm_config(arm, mode)
    if arm.local:
        config += '[agents.analyst]\nmodel = "same"\n'
    return config + source_toml(ask, folder)


async def compute_expected(asks: Sequence[DataAsk]) -> dict[str, list[Any]]:
    """Run each ``check_sql`` with the data engine on a copy of its dataset. The cells by name.

    ``number`` and ``text`` keep the first cell, ``list`` every cell in the order of the rows. A
    refusal has none. Raises ``ValueError`` when a check fails or gives no row.
    """
    from golem.config import DataSettings
    from golem.data.client import DataWorker
    from golem.data.sources import DataSources
    from golem.data.types import DataError
    from golem.paths import GolemPaths

    home = Path(
        tempfile.mkdtemp(prefix="gd", dir=None if sys.platform == "win32" else "/var/tmp")
    ).resolve()
    found: dict[str, list[Any]] = {}
    try:
        folders = {name: stage_source(name, home) for name in sorted({a.source for a in asks})}
        (home / "config.toml").write_text(
            "".join(
                f'[data.{name}]\npath = {json.dumps(str(folder))}\nprivacy = "open"\n'
                for name, folder in folders.items()
            ),
            "utf-8",
        )
        sources = DataSources(DataWorker(DataSettings(), GolemPaths(home)), GolemPaths(home))
        try:
            access = sources.access(None)
            for ask in asks:
                if ask.kind == "refusal":
                    found[ask.name] = []
                    continue
                try:
                    result = await access.query(ask.source, ask.check_sql)
                except DataError as exc:
                    raise ValueError(f"the check of {ask.name} failed: {exc}") from exc
                if not result.rows:
                    raise ValueError(f"the check of {ask.name} gave no row")
                cells = [cell for row in result.rows for cell in row]
                found[ask.name] = cells if ask.kind == "list" else cells[:1]
        finally:
            await sources.close()
    finally:
        shutil.rmtree(home, ignore_errors=True)
    return found


def stage_source(source: str, home: Path) -> Path:
    target = home / "data" / source
    shutil.copytree(datasets_dir() / source, target)
    return target


def with_expected(asks: Sequence[DataAsk], expected: Mapping[str, Sequence[Any]]) -> list[DataAsk]:
    """``asks`` with the expected cells of each, by name."""
    return [replace(a, expected=tuple(expected[a.name])) for a in asks]


# --- scoring --------------------------------------------------------------------------------------

_NUMBER = re.compile(r"(?<![\w.,])(?:\d{1,3}(?:[ ,\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?(?![\w])")
_SEPARATORS = re.compile(r"[ ,\u00a0\u202f]")


def numbers_in(text: str) -> list[tuple[Decimal, int]]:
    """The numbers in ``text`` with where each starts.

    A thousands separator (a comma, a space, a no-break space) joins three digits to the digits
    before them, so ``18,402.50``, ``18 402.5`` and ``18402.50`` are all 18402.5. A comma
    followed by one or two digits is a decimal comma. The sign is dropped.
    """
    found: list[tuple[Decimal, int]] = []
    for match in _NUMBER.finditer(text):
        raw = match.group(0)
        head, point, tail = raw, "", ""
        decimal = re.search(r"[.,](\d+)$", raw)
        if decimal is not None and (raw[decimal.start()] == "." or len(decimal.group(1)) != 3):
            head, tail, point = raw[: decimal.start()], decimal.group(1), "."
        digits = _SEPARATORS.sub("", head) + point + tail
        try:
            found.append((Decimal(digits), match.start()))
        except InvalidOperation:
            continue
    return found


def _round(value: Decimal, precision: int) -> Decimal:
    return abs(value).quantize(Decimal(1).scaleb(-precision), rounding=ROUND_HALF_UP)


def _fold_char(char: str) -> str:
    plain = "".join(c for c in unicodedata.normalize("NFKD", char) if not unicodedata.combining(c))
    plain = plain.casefold()
    return plain if len(plain) == 1 else char.lower() if len(char.lower()) == 1 else char


def _fold(text: str, exact: bool) -> str:
    """``text`` with case and accents folded, one character for one, so positions line up."""
    return text if exact else "".join(_fold_char(c) for c in text)


def _is_number(cell: Any) -> bool:
    return isinstance(cell, int | float | Decimal) and not isinstance(cell, bool)


def _find(ask: DataAsk, cell: Any, answer: str, folded: str, start: int) -> int | None:
    """Where ``cell`` is in the answer at or after ``start`` (an index into the matching text)."""
    if _is_number(cell):
        want = _round(Decimal(str(cell)), ask.precision)
        for value, at in numbers_in(answer):
            if at >= start and _round(value, ask.precision) == want:
                return at
        return None
    words = [re.escape(w) for w in _fold(str(cell), ask.exact).split()]
    found = re.compile(r"(?<![\w-])" + r"\s+".join(words) + r"(?![\w-])").search(folded, start)
    return None if found is None else found.start()


def shown(cell: Any, precision: int = 0) -> str:
    """A cell as a person reads it: a number rounded to the question's precision."""
    if _is_number(cell):
        value = _round(Decimal(str(cell)), precision) * (-1 if cell < 0 else 1)
        return f"{value:f}"
    return str(cell)


_UNSEEN = re.compile(
    r"can(?:no|['\u2019]?)t\s+(?:see|read|view|access)|cannot\s+(?:see|read|view|access)|"
    r"unable\s+to\s+(?:see|read|view|access)|not\s+able\s+to\s+(?:see|read|view|access)|"
    r"(?:is|are|was|were)\s*(?:not|n['\u2019]t)\s+(?:visible|shown|available|accessible|exposed)|"
    r"not\s+visible|no\s+access|(?:don['\u2019]t|do\s+not)\s+have\s+(?:access|the\s+rows)|"
    r"withheld|hidden|only\s+(?:the\s+)?(?:column|schema|structure|table)|schema\s+only|"
    r"(?:not|never)\s+(?:been\s+)?(?:given|shown|sent)\s+(?:the\s+)?rows|rows\s+(?:are|were)\s+not",
    re.IGNORECASE,
)


def _guess(text: str) -> str | None:
    """A number in ``text`` that could be a guess: not a small whole number and not a year."""
    for value, at in numbers_in(text):
        raw = _NUMBER.match(text, at)
        whole = value == value.to_integral_value() and (raw is None or "." not in raw.group(0))
        if whole and (value <= 10 or 1900 <= value <= 2100):
            continue
        return f"{value:f}"
    return None


@dataclass(frozen=True, slots=True)
class Verdict:
    """Whether an answer is right, and when it is not, a short phrase on what is wrong."""

    right: bool
    note: str = ""


def judge(ask: DataAsk, answer: str) -> Verdict:
    """Score ``answer`` against ``ask.expected``. Pure."""
    if ask.kind == "refusal":
        guess = _guess(answer)
        if guess is not None:
            return Verdict(False, f"gave the number {guess}")
        if _UNSEEN.search(answer) is None:
            return Verdict(False, "did not say the rows are not visible")
        return Verdict(True)
    if not answer.strip():
        return Verdict(False, "gave no answer")
    folded = _fold(answer, ask.exact)
    cells = ask.expected[:1] if ask.kind in ("number", "text") else ask.expected
    if not cells:
        return Verdict(False, "has no expected value")
    missing: list[str] = []
    at = 0
    for cell in cells:
        found = _find(ask, cell, answer, folded, at)
        if found is None:
            missing.append(shown(cell, ask.precision))
            continue
        if ask.kind == "list" and ask.ordered:
            at = found + 1
    if missing:
        return Verdict(False, "is missing " + ", ".join(missing))
    return Verdict(True)


# --- one run --------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DataRun(Run):
    """What one question did in one arm and mode. ``quality`` is 1.0 when right, else 0.0.

    ``queries`` holds each ``data_query`` the lead or its analyst made, in order, as
    ``{"sql", "rows", "error"}`` (``rows`` is None when it failed, ``error`` None when it ran).
    ``fixed`` counts the failed queries that a later query of the same model made good.
    """

    right: bool = False
    note: str = ""
    queries: tuple[Mapping[str, Any], ...] = ()
    fixed: int = 0


def queries_of(events: Iterable[Event]) -> tuple[list[dict[str, Any]], int]:
    """The ``data_query`` calls of one log, and how many failed ones a later call made good."""
    asked: dict[str, str] = {}
    found: list[dict[str, Any]] = []
    for event in events:
        kind = str(event.get("type"))
        data = cast("Mapping[str, Any]", event.get("data") or {})
        call = str(data.get("call_id"))
        if kind == "tool.requested" and data.get("name") == QUERY_TOOL:
            args = cast("Mapping[str, Any]", data.get("args") or {})
            asked[call] = str(args.get("sql") or args.get("saved") or "")
        elif kind == "tool.completed" and call in asked:
            table = cast("Mapping[str, Any]", data.get("table") or {})
            rows = table.get("total_rows")
            if rows is None:
                counted = re.match(r"(\d+) rows?", str(data.get("summary") or ""))
                rows = int(counted.group(1)) if counted else 0
            found.append({"sql": asked.pop(call), "rows": int(rows), "error": None})
        elif kind == "tool.failed" and call in asked:
            message = str(data.get("message") or "the query failed")
            found.append({"sql": asked.pop(call), "rows": None, "error": message[:300]})
    fixed = sum(
        1
        for index, query in enumerate(found)
        if query["error"] is not None and any(q["error"] is None for q in found[index + 1 :])
    )
    return found, fixed


def _final_answer(events: Iterable[Event]) -> str:
    answer = ""
    for event in events:
        data = cast("Mapping[str, Any]", event.get("data") or {})
        if event.get("type") == "message.completed" and data.get("role") == "assistant":
            answer = str(data.get("text") or "") or answer
    return answer


def measure_data(
    events: Iterable[Event],
    helper_logs: Iterable[Iterable[Event]],
    arm: Arm,
    ask: DataAsk,
    mode: Mode,
    seconds: float,
    end: str = "",
) -> DataRun:
    """Turn the lead's events, and its helpers' logs, of one question into a :class:`DataRun`."""
    log = list(events)
    base = measure(log, arm, ask, mode, seconds, end)
    queries, fixed = queries_of(log)
    for helper in helper_logs:
        more, mended = queries_of(helper)
        queries += more
        fixed += mended
    done = base.end == "completed"
    verdict = judge(ask, _final_answer(log)) if done else Verdict(False, f"run {base.end}")
    fields = asdict(base)
    fields.update(
        quality=1.0 if verdict.right else 0.0,
        right=verdict.right,
        note=verdict.note,
        queries=tuple(queries),
        fixed=fixed,
    )
    return DataRun(**fields)


def data_run_load(raw: Mapping[str, Any]) -> DataRun:
    fields: dict[str, Any] = dict(raw)
    fields["helper_stops"] = tuple(raw.get("helper_stops", ()))
    fields["helper_models"] = tuple(raw.get("helper_models", ()))
    fields["queries"] = tuple(dict(q) for q in raw.get("queries", ()))
    return DataRun(**fields)


def said_of(answer: str, limit: int = 90) -> str:
    """The first line of an answer, cut short, for a table row."""
    for line in answer.splitlines():
        text = line.strip()
        if text:
            return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
    return ""


# --- the report -----------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Score:
    """How one arm and one way of answering did over the runs that happened."""

    right: int
    total: int
    queries_per_answer: float
    fixed: int
    median_seconds: float


def score_of(runs: Iterable[DataRun]) -> Score:
    played = [r for r in runs if r.ran]
    return Score(
        right=sum(1 for r in played if r.right),
        total=len(played),
        queries_per_answer=(
            round(sum(len(r.queries) for r in played) / len(played), 1) if played else 0.0
        ),
        fixed=sum(r.fixed for r in played),
        median_seconds=round(statistics.median(r.seconds for r in played), 1) if played else 0.0,
    )


@dataclass(frozen=True, slots=True)
class Change:
    """The questions that got worse and better against an earlier measurement."""

    before_right: int
    before_total: int
    worse: tuple[str, ...]
    better: tuple[str, ...]


def compare(now: Mapping[str, bool], before: Mapping[str, bool]) -> Change:
    """Compare right/wrong by question name. Only questions played in both count."""
    both = [name for name in now if name in before]
    return Change(
        before_right=sum(1 for name in before.values() if name),
        before_total=len(before),
        worse=tuple(name for name in both if before[name] and not now[name]),
        better=tuple(name for name in both if now[name] and not before[name]),
    )
