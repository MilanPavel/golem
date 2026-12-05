"""``golem serve measure``: run the app's Measure sets before a deploy (ADR-064, step 21.16).

A set is a file ``measure/NAME.toml`` in the app folder (``GOLEM_APP``). It lists cases. A case
asks one of the app's agents a question, or starts one of its workflows, and checks the text that
comes back. A case passes when all its checks hold. The score of a set is the share of its cases
that pass, 0 to 1. A set passes when its score reaches its pass mark.

The run is a daemon of its own, in this process, in serve mode, on a state folder of its own (a
new temporary one unless ``--home`` names one). It listens on that folder's socket only and the
live deployment's data is never opened. The sets run through the methods an app key has
(``serve.chat.run``, ``workflow.start``, ``workflow.status``, ``serve.usage``), so a case sees
the same agents, workflows, tools and model settings the served app has. No ask waits for a
person. Each case is a user of its own, so its cost is read from ``serve.usage``.

Exit codes: 0 every set passed, 1 a set failed or the spend limit stopped the run, 2 it could
not run (a set that does not load, a missing model key, a daemon that did not start).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shutil
import tempfile
import tomllib
import uuid
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

from golem.config import load_settings
from golem.models.keys import ProviderKeys
from golem.models.router import ModelRouter
from golem.modes import capabilities, secret_store
from golem.paths import GolemPaths, bind_paths, resolve_paths
from golem.platform import current
from golem.platform.tcp import open_endpoint
from golem.server.dispatcher import MODEL_NOT_CONFIGURED

SET_SUFFIX = ".toml"
DEFAULT_PASS_MARK = 1.0
"""A set with no pass mark of its own, run with no ``--min-score``: every case must pass."""
CASE_TIMEOUT_S = 600.0
HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "golem-serve-measure"}

_CASE_KEYS = frozenset(
    {"name", "agent", "workflow", "ask", "inputs", "contains", "not_contains", "matches"}
)
_SET_KEYS = frozenset({"description", "pass_mark", "case"})


class MeasureError(Exception):
    """The run could not be done (exit 2). The message is plain text for the person."""


# --- the sets ---------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Case:
    name: str
    agent: str | None = None
    workflow: str | None = None
    ask: str = ""
    inputs: dict[str, Any] = field(default_factory=dict[str, Any])
    contains: tuple[str, ...] = ()
    not_contains: tuple[str, ...] = ()
    matches: str | None = None


@dataclass(frozen=True, slots=True)
class MeasureSet:
    name: str
    description: str
    pass_mark: float | None
    cases: tuple[Case, ...]


def _strings(raw: object, where: str, problems: list[str]) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, list) and all(isinstance(item, str) for item in cast(list[object], raw)):
        return tuple(cast(list[str], raw))
    problems.append(f"{where} must be a list of text")
    return ()


def _case(raw: object, index: int, where: str, problems: list[str]) -> Case | None:
    here = f"{where}: case {index}"
    if not isinstance(raw, dict):
        problems.append(f"{here} must be a table")
        return None
    table = cast(dict[str, Any], raw)
    name = table.get("name")
    if isinstance(name, str) and name.strip():
        here = f"{where}: case {name!r}"
    else:
        problems.append(f"{here}: name is required")
        name = f"case {index}"
    start = len(problems)
    for key in sorted(set(table) - _CASE_KEYS):
        problems.append(f"{here}: unknown key {key}")
    agent, workflow = table.get("agent"), table.get("workflow")
    if (agent is None) == (workflow is None):
        problems.append(f"{here}: give exactly one of agent and workflow")
    for key, value in (("agent", agent), ("workflow", workflow)):
        if value is not None and not (isinstance(value, str) and value):
            problems.append(f"{here}: {key} must be a name")
    ask = table.get("ask", "")
    if not isinstance(ask, str):
        problems.append(f"{here}: ask must be text")
        ask = ""
    if agent is not None and not ask.strip():
        problems.append(f"{here}: an agent case needs an ask")
    inputs = table.get("inputs", {})
    if not isinstance(inputs, dict):
        problems.append(f"{here}: inputs must be a table")
        inputs = {}
    contains = _strings(table.get("contains"), f"{here}: contains", problems)
    absent = _strings(table.get("not_contains"), f"{here}: not_contains", problems)
    pattern = table.get("matches")
    if pattern is not None:
        if not isinstance(pattern, str):
            problems.append(f"{here}: matches must be text")
            pattern = None
        else:
            try:
                re.compile(pattern)
            except re.error as exc:
                problems.append(f"{here}: matches is not a regular expression ({exc})")
    if not (contains or absent or pattern):
        problems.append(f"{here}: give at least one of contains, not_contains and matches")
    if len(problems) > start:
        return None
    return Case(
        name=str(name),
        agent=agent,
        workflow=workflow,
        ask=ask,
        inputs=cast(dict[str, Any], inputs),
        contains=contains,
        not_contains=absent,
        matches=pattern,
    )


def load_set(path: Path) -> tuple[MeasureSet | None, list[str]]:
    """One set file, and the problems in it. The set is None when there is any problem."""
    where = f"measure/{path.name}"
    problems: list[str] = []
    try:
        table = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, [f"{where}: {_first_line(str(exc))}"]
    for key in sorted(set(table) - _SET_KEYS):
        problems.append(f"{where}: unknown key {key}")
    description = table.get("description", "")
    if not isinstance(description, str):
        problems.append(f"{where}: description must be text")
        description = ""
    mark = table.get("pass_mark")
    if mark is not None and not (
        isinstance(mark, (int, float)) and not isinstance(mark, bool) and 0 <= mark <= 1
    ):
        problems.append(f"{where}: pass_mark must be a number from 0 to 1")
        mark = None
    raw_cases = table.get("case")
    cases: list[Case] = []
    if not isinstance(raw_cases, list) or not raw_cases:
        problems.append(f"{where}: a set needs at least one [[case]]")
    else:
        names: set[str] = set()
        for index, raw in enumerate(cast(list[object], raw_cases), start=1):
            case = _case(raw, index, where, problems)
            if case is None:
                continue
            if case.name in names:
                problems.append(f"{where}: two cases are named {case.name!r}")
            names.add(case.name)
            cases.append(case)
    if problems:
        return None, problems
    return (
        MeasureSet(path.stem, description, None if mark is None else float(mark), tuple(cases)),
        [],
    )


def load_sets(folder: Path, wanted: Sequence[str] = ()) -> tuple[list[MeasureSet], list[str]]:
    """The sets of ``folder``, or only those named in ``wanted``, and every problem found."""
    try:
        files = sorted(
            f
            for f in folder.iterdir()
            if f.suffix == SET_SUFFIX and f.is_file() and not f.name.startswith((".", "_"))
        )
    except OSError:
        files = []
    problems: list[str] = []
    known = {f.stem for f in files}
    for name in wanted:
        if name not in known:
            problems.append(f"measure/{name}{SET_SUFFIX}: there is no such set")
    sets: list[MeasureSet] = []
    for file in files:
        if wanted and file.stem not in wanted:
            continue
        found, errors = load_set(file)
        problems.extend(errors)
        if found is not None:
            sets.append(found)
    if not files and not problems:
        problems.append(f"{folder}: there are no Measure sets (NAME{SET_SUFFIX} files)")
    return sets, problems


def check_sets(paths: GolemPaths) -> list[str]:
    """For ``golem serve check``: the problems in ``measure/``. None when the folder is absent."""
    folder = paths.measure_dir
    if not folder.is_dir():
        return []
    if not any(f.suffix == SET_SUFFIX for f in folder.iterdir()):
        return []
    sets, problems = load_sets(folder)
    agents: set[str] = (
        {p.stem for p in paths.agents_dir.glob("*.md")} if paths.agents_dir.is_dir() else set()
    )
    flows: set[str] = (
        {p.stem for p in paths.workflows_dir.glob("*.py")}
        if paths.workflows_dir.is_dir()
        else set()
    )
    for one in sets:
        for case in one.cases:
            if case.agent is not None and case.agent not in agents:
                problems.append(
                    f"measure/{one.name}.toml: case {case.name!r}: there is no agent {case.agent}"
                )
            if case.workflow is not None and case.workflow not in flows:
                problems.append(
                    f"measure/{one.name}.toml: case {case.name!r}: "
                    f"there is no workflow {case.workflow}"
                )
    return problems


# --- the checks -------------------------------------------------------------------------------


def judge(case: Case, text: str) -> list[str]:
    """What is wrong with ``text`` for ``case``. Empty when the case passes."""
    lower = text.lower()
    failures = [f"does not contain {item!r}" for item in case.contains if item.lower() not in lower]
    failures += [f"contains {item!r}" for item in case.not_contains if item.lower() in lower]
    if case.matches is not None and re.search(case.matches, text) is None:
        failures.append(f"does not match {case.matches!r}")
    return failures


# --- results ----------------------------------------------------------------------------------


@dataclass(slots=True)
class CaseResult:
    name: str
    passed: bool
    failures: list[str]
    cost_usd: float = 0.0
    skipped: bool = False


@dataclass(slots=True)
class SetResult:
    name: str
    score: float
    pass_mark: float
    passed: bool
    cases: list[CaseResult]
    cost_usd: float

    @property
    def cases_passed(self) -> int:
        return sum(1 for c in self.cases if c.passed)


@dataclass(slots=True)
class Report:
    sets: list[SetResult]
    cost_usd: float
    home: str
    max_usd: float | None = None
    stopped: str | None = None
    """Set when the run was stopped before it ended, with the reason."""
    error: str | None = None
    """Set when the run could not be done."""

    @property
    def passed(self) -> bool:
        return self.error is None and self.stopped is None and all(s.passed for s in self.sets)

    @property
    def exit_code(self) -> int:
        if self.error is not None:
            return 2
        return 0 if self.passed else 1

    def to_json(self) -> str:
        body = {
            "verdict": "error" if self.error else ("pass" if self.passed else "fail"),
            "exit_code": self.exit_code,
            "cost_usd": round(self.cost_usd, 6),
            "max_usd": self.max_usd,
            "stopped": self.stopped,
            "error": self.error,
            "home": self.home,
            "sets": [
                {**asdict(s), "cases_passed": s.cases_passed, "cases_total": len(s.cases)}
                for s in self.sets
            ],
        }
        return json.dumps(body, indent=2)

    def to_text(self) -> str:
        lines: list[str] = []
        for s in self.sets:
            mark = "pass" if s.passed else "FAIL"
            lines.append(
                f"{mark}  {s.name}  score {s.score:.2f} (mark {s.pass_mark:.2f})  "
                f"{s.cases_passed}/{len(s.cases)} cases  ${s.cost_usd:.4f}"
            )
            for case in s.cases:
                if case.skipped:
                    lines.append(f"      skipped  {case.name}")
                elif not case.passed:
                    lines.append(f"      failed   {case.name}: {'; '.join(case.failures)}")
        if self.error is not None:
            lines.append(f"error: {self.error}")
        if self.stopped is not None:
            lines.append(f"stopped: {self.stopped}")
        lines.append(f"cost: ${self.cost_usd:.4f}")
        verdict = "error" if self.error else ("pass" if self.passed else "fail")
        lines.append(f"verdict: {verdict}")
        return "\n".join(lines)


# --- the run ----------------------------------------------------------------------------------


class _Client:
    """A line-framed JSON-RPC client of the daemon's socket."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._reader = reader
        self._writer = writer
        self._next = 1
        self._waiters: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._pump = asyncio.create_task(self._read())

    @classmethod
    async def connect(cls, path: Path) -> _Client:
        reader, writer = await open_endpoint(current().endpoint(path))
        return cls(reader, writer)

    async def _read(self) -> None:
        with contextlib.suppress(Exception):
            while line := await self._reader.readline():
                payload = cast(dict[str, Any], json.loads(line))
                request_id = payload.get("id")
                waiter = self._waiters.get(request_id) if isinstance(request_id, int) else None
                if waiter is not None and not waiter.done():
                    waiter.set_result(payload)
        for waiter in self._waiters.values():
            if not waiter.done():
                waiter.set_exception(ConnectionError("the daemon closed the connection"))

    async def call(
        self, method: str, params: dict[str, Any] | None = None, timeout: float = CASE_TIMEOUT_S
    ) -> dict[str, Any]:
        """The ``result``; a JSON-RPC error is raised as :class:`RpcFailed`."""
        request_id = self._next
        self._next += 1
        waiter: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._waiters[request_id] = waiter
        body = {"jsonrpc": "2.0", "method": method, "params": params or {}, "id": request_id}
        self._writer.write(json.dumps(body).encode() + b"\n")
        await self._writer.drain()
        try:
            reply = await asyncio.wait_for(waiter, timeout)
        finally:
            self._waiters.pop(request_id, None)
        error = reply.get("error")
        if error is not None:
            raise RpcFailed(cast(dict[str, Any], error))
        return cast(dict[str, Any], reply.get("result", {}))

    async def close(self) -> None:
        self._pump.cancel()
        self._writer.close()
        with contextlib.suppress(ConnectionError, OSError):
            await self._writer.wait_closed()


class RpcFailed(Exception):
    def __init__(self, error: dict[str, Any]) -> None:
        super().__init__(str(error.get("message", "the daemon refused the call")))
        self.error = error

    @property
    def reason(self) -> str:
        data = self.error.get("data")
        return str(cast(dict[str, Any], data).get("reason", "")) if isinstance(data, dict) else ""


async def _run_case(app: _Client, principal: str, case: Case) -> str:
    """The text a case produced. Raises :class:`RpcFailed` when the daemon refused it."""
    if case.agent is not None:
        done = await app.call(
            "serve.chat.run",
            {
                "model": case.agent,
                "messages": [{"role": "user", "text": case.ask}],
                "principal": principal,
            },
        )
        return str(done.get("text", ""))
    started = await app.call(
        "workflow.start", {"name": case.workflow, "inputs": case.inputs, "principal": principal}
    )
    run_id = started["workflow_run_id"]
    while True:
        status = await app.call(
            "workflow.status", {"workflow_run_id": run_id, "principal": principal}
        )
        run = cast(dict[str, Any], status["run"])
        state = run.get("status")
        if state == "done":
            break
        if state in ("failed", "cancelled"):
            raise MeasureCaseError(f"the run {state}: {run.get('error') or 'no reason given'}")
        if state == "waiting":
            raise MeasureCaseError("the run waits for a person; no ask is answered in serve mode")
        await asyncio.sleep(0.1)
    parts = [json.dumps(o.get("value"), ensure_ascii=False) for o in run.get("outputs", [])]
    parts.append(json.dumps(run.get("result"), ensure_ascii=False))
    return "\n".join(parts)


class MeasureCaseError(Exception):
    """A case that did not produce an answer. It fails the case, not the run."""


async def _cost(app: _Client, principal: str) -> float:
    try:
        usage = await app.call("serve.usage", {"principal": principal}, timeout=30)
    except (RpcFailed, TimeoutError):
        return 0.0
    return float(usage.get("cost_usd", 0.0))


async def _play(
    app: _Client,
    sets: Sequence[MeasureSet],
    min_score: float | None,
    max_usd: float | None,
    home: str,
) -> Report:
    report = Report(sets=[], cost_usd=0.0, home=home, max_usd=max_usd)
    for one in sets:
        mark = (
            one.pass_mark
            if one.pass_mark is not None
            else (min_score if min_score is not None else DEFAULT_PASS_MARK)
        )
        results: list[CaseResult] = []
        for number, case in enumerate(one.cases, start=1):
            if report.stopped is not None:
                results.append(CaseResult(case.name, False, [], skipped=True))
                continue
            principal = f"measure-{one.name}-{number}"
            try:
                text = await _run_case(app, principal, case)
                failures = judge(case, text)
            except RpcFailed as exc:
                if exc.error.get("code") == MODEL_NOT_CONFIGURED:
                    raise MeasureError(str(exc)) from exc
                failures = [str(exc)]
            except MeasureCaseError as exc:
                failures = [str(exc)]
            except TimeoutError:
                failures = [f"no answer in {CASE_TIMEOUT_S:.0f} seconds"]
            cost = await _cost(app, principal)
            report.cost_usd += cost
            results.append(CaseResult(case.name, not failures, failures, cost))
            if max_usd is not None and report.cost_usd >= max_usd:
                report.stopped = (
                    f"the spend ${report.cost_usd:.4f} reached --max-usd ${max_usd:.4f}"
                )
        ran = [c for c in results if not c.skipped]
        score = sum(1 for c in ran if c.passed) / len(one.cases)
        report.sets.append(
            SetResult(
                one.name,
                score,
                mark,
                bool(ran) and score >= mark and len(ran) == len(one.cases),
                results,
                sum(c.cost_usd for c in results),
            )
        )
    return report


async def run_sets(
    paths: GolemPaths,
    sets: Sequence[MeasureSet],
    *,
    min_score: float | None = None,
    max_usd: float | None = None,
    router: ModelRouter | None = None,
) -> Report:
    """Start a daemon on ``paths`` (its own state), run ``sets`` through an app key, stop it."""
    from golem.server.app import DaemonApp

    settings = load_settings(home=paths.home, project_dir=paths.home)
    caps = capabilities(settings)
    secrets = secret_store(caps)
    paths.ensure_layout()
    bind_paths(paths)
    router = router or ModelRouter(settings, home=paths.home, keys=ProviderKeys(secrets))
    daemon = DaemonApp(paths, router=router, secrets=secrets, caps=caps)
    serving = asyncio.create_task(daemon.serve(install_signals=False))
    owner: _Client | None = None
    app: _Client | None = None
    try:
        owner = await _connect(paths.socket_path, serving)
        await owner.call("hello", HELLO, timeout=30)
        made = await owner.call(
            "serve.key.create", {"name": f"measure-{uuid.uuid4().hex[:8]}"}, timeout=30
        )
        app = await _connect(paths.socket_path, serving)
        await app.call("connection.identify_app", {"key_id": made["info"]["id"]}, timeout=30)
        await app.call("hello", HELLO, timeout=30)
        report = await _play(app, sets, min_score, max_usd, str(paths.home))
        write_record(paths, report)
        return report
    finally:
        for client in (app, owner):
            if client is not None:
                await client.close()
        daemon.request_shutdown()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(serving, timeout=20)
        bind_paths(None)


async def _connect(socket: Path, serving: asyncio.Task[None]) -> _Client:
    for _ in range(600):
        if serving.done():
            raise MeasureError(f"the daemon did not start: {serving.exception() or 'it stopped'}")
        try:
            return await _Client.connect(socket)
        except (FileNotFoundError, ConnectionRefusedError):
            await asyncio.sleep(0.1)
    raise MeasureError("the daemon did not start in 60 seconds")


# --- the command ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Options:
    sets: tuple[str, ...] = ()
    min_score: float | None = None
    max_usd: float | None = None
    json: bool = False
    home: Path | None = None


def run_measure(
    options: Options,
    *,
    out: Callable[[str], object] = print,
    router: ModelRouter | None = None,
) -> int:
    """``golem serve measure``. Prints the report and returns the exit code."""
    live_home = resolve_paths().home
    app_root = resolve_paths().app_root
    temp: Path | None = None
    saved = {k: os.environ.get(k) for k in ("GOLEM_HOME", "GOLEM_RUN", "GOLEM_MODE")}
    try:
        if options.home is not None:
            home = options.home.expanduser().resolve()
            if home in (live_home, app_root):
                raise MeasureError(
                    f"--home {home} is the folder of the running deployment; "
                    "use a folder of its own"
                )
            home.mkdir(parents=True, exist_ok=True)
        else:
            # Short, so the socket path fits (104 bytes on macOS).
            temp = home = Path(tempfile.mkdtemp(prefix="gm-"))
        os.environ["GOLEM_HOME"] = str(home)
        os.environ["GOLEM_RUN"] = str(home / "run")
        os.environ["GOLEM_MODE"] = "serve"
        paths = resolve_paths(home)
        if not paths.app_root.is_dir():
            raise MeasureError(f"{paths.app_root}: the app folder does not exist (GOLEM_APP)")
        sets, problems = load_sets(paths.measure_dir, options.sets)
        from golem.serve_check import check_app

        problems += check_app(paths)
        if problems:
            raise MeasureError("\n".join(problems))
        report = asyncio.run(
            run_sets(
                paths, sets, min_score=options.min_score, max_usd=options.max_usd, router=router
            )
        )
    except MeasureError as exc:
        report = Report(sets=[], cost_usd=0.0, home="", max_usd=options.max_usd, error=str(exc))
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        if temp is not None:
            shutil.rmtree(temp, ignore_errors=True)
    if temp is not None:
        report.home = "(a temporary folder, removed)"
    out(report.to_json() if options.json else report.to_text())
    return report.exit_code


def write_record(paths: GolemPaths, report: Report) -> Path:
    """Keep the report as ``<home>/evals/gate/<time>.json``, so two runs can be compared. Under
    ``evals/gate`` and not ``evals``, where the helper Measure keeps its own files."""
    folder = paths.evals_dir / "gate"
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    target = folder / f"{stamp}.json"
    target.write_text(report.to_json() + "\n", encoding="utf-8")
    return target


def _first_line(text: str) -> str:
    return next((line.strip() for line in text.splitlines() if line.strip()), "invalid")
