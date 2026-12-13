"""The workflow service: the registry, the engine and the runs in flight (ADR-062).

``launch`` runs the engine as a background task the service tracks, so shutdown and
``workflow.cancel`` can stop it. The engine's events go out as ``workflow.run.*`` and
``workflow.step.*`` notifications. A run gets a headless session (``origin`` is
``workflow:<name>``) only when a step needs one: an agent, a skill, or a tool that reads the
session. It only holds the run's helpers and files, no turn starts, and it is not listed in
Sessions. A run of plain steps has none.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import threading
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from pydantic import BaseModel

from golem.paths import guard_definition_write
from golem.routine_scheduler import trusted_folders
from golem.serve_limits import ServeLimits, Slot
from golem.store.workflow_runs import (
    WorkflowReviewRecord,
    WorkflowRunRecord,
    WorkflowRuns,
    WorkflowStepRecord,
)
from golem.workflow import WorkflowError
from golem.workflows.agents import WorkflowAgents
from golem.workflows.check import CheckEnv, Problem, check
from golem.workflows.create import CreateError, Named, create_file, file_name, skeleton
from golem.workflows.engine import AgentStarted, WorkflowEngine, restart_policy
from golem.workflows.llm import Llm
from golem.workflows.propose import (
    AskCancelled,
    AskProgress,
    Proposal,
    ProposeError,
    draft,
    numbered_outline,
    propose,
)
from golem.workflows.registry import WorkflowEntry, WorkflowRegistry
from golem.workflows.rerun import code_changed_before
from golem.workflows.run_events import RunEvents
from golem.workflows.starter import StarterError, add_starter
from golem.workflows.tools import WorkflowTools
from golem_protocol import rpc
from golem_protocol.commands import (
    PendingItem,
    WorkflowOutputEvent,
    WorkflowProposeProgressEvent,
    WorkflowRunEvent,
    WorkflowStepEvent,
    WorkflowStepProgressEvent,
)

log = logging.getLogger("golem.server")

OPENED_FILE = "workflow_folders.json"
"""Next to ``config.toml``: the folders opened from disk, as a JSON list of paths."""

_NOTIFICATIONS: dict[str, type[BaseModel]] = {
    "workflow.run.started": rpc.WorkflowRunStartedNotification,
    "workflow.run.waiting": rpc.WorkflowRunWaitingNotification,
    "workflow.run.resumed": rpc.WorkflowRunResumedNotification,
    "workflow.run.updated": rpc.WorkflowRunUpdatedNotification,
    "workflow.run.done": rpc.WorkflowRunDoneNotification,
    "workflow.run.failed": rpc.WorkflowRunFailedNotification,
    "workflow.run.cancelled": rpc.WorkflowRunCancelledNotification,
    "workflow.output.added": rpc.WorkflowOutputAddedNotification,
    "workflow.step.progress": rpc.WorkflowStepProgressNotification,
    "workflow.step.started": rpc.WorkflowStepStartedNotification,
    "workflow.step.done": rpc.WorkflowStepDoneNotification,
    "workflow.step.failed": rpc.WorkflowStepFailedNotification,
    "workflow.step.waiting": rpc.WorkflowStepWaitingNotification,
    "workflow.step.in_doubt": rpc.WorkflowStepInDoubtNotification,
}


REVIEW_DENIED = "this golem serves an app and answers a review no: [serve] ask is deny"
STOPPED = "the daemon stopped during the run"
RESUMABLE = ("running", "waiting", "failed")


class ResumeError(Exception):
    """A run cannot be continued: it is unknown, in flight, or ended."""


class ReviewError(Exception):
    """A review cannot be answered: the run or review is unknown, or it was answered already."""


class AnswersError(ReviewError):
    """``answer_reviews`` refused: ``code`` is ``run_not_waiting``, ``answers_incomplete`` or
    ``answer_invalid`` (the words the API maps). Nothing was saved."""

    def __init__(self, code: str, message: str, missing: list[str] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.missing = missing


class SaveError(Exception):
    """A ``workflow.save`` that was refused; the text says why."""


class StartError(Exception):
    """A workflow cannot start: not found, not trusted, broken, or wrong inputs."""


_KINDS: dict[str, tuple[type, ...]] = {
    "str": (str,),
    "int": (int,),
    "float": (int, float),
    "bool": (bool,),
}
_ENDED = {
    "workflow.run.done": "done",
    "workflow.run.failed": "failed",
    "workflow.run.cancelled": "cancelled",
}


def input_issue(entry: WorkflowEntry, inputs: dict[str, Any]) -> tuple[str, str] | None:
    """The first input that does not fit what the workflow ``entry`` declares: its name and what
    is wrong. A required input that is missing (or null) comes first."""
    declared = {} if entry.spec is None else dict(entry.spec.inputs)
    for key in () if entry.spec is None else entry.spec.required:
        if inputs.get(key) is None:
            return key, f"input {key!r} of {entry.name} is required"
    for key, value in inputs.items():
        kind = declared.get(key)
        if kind is None:
            known = ", ".join(declared) or "none"
            return key, f"{entry.name} has no input {key!r} (it takes: {known})"
        types = _KINDS.get(kind)
        if types is None:
            continue
        if (isinstance(value, bool) and kind != "bool") or not isinstance(value, types):
            return key, f"input {key!r} of {entry.name} is a {kind}, not {value!r}"
    return None


def input_problem(entry: WorkflowEntry, inputs: dict[str, Any]) -> str | None:
    """What is wrong with ``inputs`` for the workflow ``entry`` declares, or None."""
    issue = input_issue(entry, inputs)
    return None if issue is None else issue[1]


TRIM_EVERY_SECONDS = 3600
"""How often the daemon trims the events of old runs."""

PREVIEW_CHARS = 200
"""How much of a review's draft its pending item carries."""

_TOUCHING = ("workflow.run.started", "workflow.run.waiting", "workflow.step.waiting")
"""Events after which the run's session summary may carry a different review list."""


def review_text(draft: object) -> str:
    """A review's draft as text: a string as it is, anything else as JSON."""
    return draft if isinstance(draft, str) else json.dumps(draft, indent=2)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _cut(text: str, size: int) -> str:
    one = " ".join(text.split())
    return one if len(one) <= size else one[: size - 1].rstrip() + "\u2026"


class WorkflowService:
    def __init__(
        self,
        *,
        runs: WorkflowRuns,
        user_dir: Path,
        user_file: Path,
        trusted: Callable[[Path], bool],
        broadcast: Callable[[BaseModel], None],
        create_session: Callable[[str, str | None, str, str], Awaitable[str]] | None = None,
        notify: Callable[[str, str, str | None, str | None], Awaitable[None]] | None = None,
        touch_session: Callable[[str], Awaitable[None]] | None = None,
        agents: WorkflowAgents | None = None,
        llm: Llm | None = None,
        tools: WorkflowTools | None = None,
        check_env: CheckEnv | None = None,
        reject_reviews: str | None = None,
        keep_events_days: int = 0,
    ) -> None:
        self.runs = runs
        self._keep_events_days = keep_events_days
        self._trimming: asyncio.Task[None] | None = None
        self.events = RunEvents(runs.database, runs)
        self.check_env = check_env or CheckEnv()
        self._llm = llm
        self._agents = agents
        self._touch_session = touch_session
        self._touches: set[asyncio.Task[None]] = set()
        self._broadcast = broadcast
        self._create_session = create_session
        self._session_lock = asyncio.Lock()
        self._folders: set[Path] = set()
        self._opened_lock = threading.Lock()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._asks: dict[str, asyncio.Task[Proposal]] = {}
        self.limits: ServeLimits | None = None
        """In a serve deployment, the counts of runs at once. A run counts while its task lives."""
        self._recovery: asyncio.Task[None] | None = None
        self._user_file = user_file
        self._opened_file = user_file.with_name(OPENED_FILE)
        self._user_trusted = trusted
        self._user_dir = user_dir
        self.registry = WorkflowRegistry(
            user_dir=user_dir,
            projects=self._projects,
            trusted=self._trusted,
            opened=self.opened_folders,
        )
        self._tell = notify
        self.on_ended: Callable[[str, str, str | None], None] | None = None
        """Called with ``(run id, status, error)`` when a run is done, failed or cancelled."""
        self.engine = WorkflowEngine(
            runs,
            self._emit,
            self._notify if notify else None,
            agent=self._agent if agents else None,
            skill=self._skill if agents and agents.has_skills else None,
            llm=llm,
            tools=tools,
            session=self.session_of,
            reject_reviews=reject_reviews,
        )

    async def _agent(
        self,
        run_id: str,
        key: str,
        agent_type: str,
        brief: str,
        model: str | None,
        batch: tuple[str, int] | None,
        gets: tuple[str, ...],
        budget: float | None,
        worktree: str | None,
        started: AgentStarted,
    ) -> dict[str, Any]:
        """Adapt a ``run.agent`` to the seam: the helper belongs to the run's session."""
        record = await self.runs.get_run(run_id)
        session_id = await self.session_of(run_id)
        if self._agents is None or record is None or session_id is None:
            raise WorkflowError("run.agent needs the run's session, and this run has none")
        return await self._agents.run(
            session_id=session_id,
            cwd=record.project,
            key=key,
            agent_type=agent_type,
            brief=brief,
            model=model,
            batch=batch,
            gets=gets,
            budget=budget,
            worktree=worktree,
            started=started,
        )

    async def _skill(
        self,
        run_id: str,
        key: str,
        name: str,
        args: str,
        model: str | None,
        started: AgentStarted,
    ) -> dict[str, Any]:
        """Adapt a ``run.skill`` to the seam: the helper belongs to the run's session."""
        record = await self.runs.get_run(run_id)
        session_id = await self.session_of(run_id)
        if self._agents is None or record is None or session_id is None:
            raise WorkflowError("run.skill needs the run's session, and this run has none")
        return await self._agents.run_skill(
            session_id=session_id,
            cwd=record.project,
            key=key,
            name=name,
            args=args,
            model=model,
            started=started,
        )

    async def _notify(self, title: str | None, text: str, run_id: str) -> None:
        """Adapt a ``run.notify`` to the Notifier: the run is the subject, its session is not."""
        if self._tell is None:
            return
        record = await self.runs.get_run(run_id)
        name = record.name if record is not None else "workflow"
        session_id = record.session_id if record is not None else None
        await self._tell(title or name, text, session_id, run_id)

    def _trusted(self, folder: Path) -> bool:
        """An opened folder counts as trusted, like the user's own."""
        return folder in self.opened_folders() or self._user_trusted(folder)

    def opened_folders(self) -> list[Path]:
        """The folders the person opened from disk, in the order they were opened."""
        try:
            data: object = json.loads(self._opened_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        listed = cast(list[object], data) if isinstance(data, list) else []
        return [Path(p) for p in listed if isinstance(p, str) and Path(p).is_absolute()]

    def _write_opened(self, folders: list[Path]) -> None:
        self._opened_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._opened_file.with_name(self._opened_file.name + ".tmp")
        tmp.write_text(json.dumps([str(f) for f in folders]), encoding="utf-8")
        tmp.replace(self._opened_file)

    async def open_folder(self, folder: Path) -> None:
        """Remember ``folder`` (already checked) and rescan."""
        with self._opened_lock:
            found = self.opened_folders()
            if folder not in found:
                self._write_opened([*found, folder])
        await asyncio.to_thread(self.registry.refresh)

    async def close_folder(self, folder: Path) -> None:
        """Forget ``folder``. The path is not checked: a folder that is gone can be removed."""
        with self._opened_lock:
            found = self.opened_folders()
            if folder in found:
                self._write_opened([f for f in found if f != folder])
        await asyncio.to_thread(self.registry.refresh)

    def _projects(self) -> list[Path]:
        """The folders asked for in ``workflow.list`` and the user's trusted folders."""
        return sorted({*self._folders, *trusted_folders(self._user_file)})

    def _emit(self, name: str, payload: dict[str, Any]) -> None:
        model = _NOTIFICATIONS.get(name)
        if model is None:
            return
        session_id = payload.get("session_id")
        if name in _TOUCHING and isinstance(session_id, str) and self._touch_session is not None:
            self._touch(session_id)
        params: type[BaseModel] = (
            WorkflowRunEvent
            if name.startswith("workflow.run.")
            else WorkflowOutputEvent
            if name.startswith("workflow.output.")
            else WorkflowStepProgressEvent
            if name == "workflow.step.progress"
            else WorkflowStepEvent
        )
        self._broadcast(model(params=params.model_validate(payload)))
        self.events.record(name, payload)
        ended = _ENDED.get(name)
        if ended is not None and self.on_ended is not None:
            try:
                self.on_ended(str(payload["workflow_run_id"]), ended, payload.get("error"))
            except Exception:
                log.exception("the end of a workflow run was not passed on: %s", payload)

    def _touch(self, session_id: str) -> None:
        """Have the session's summary sent again: its list of reviews may have changed."""
        touch = self._touch_session
        if touch is None:
            return

        async def push() -> None:
            try:
                await touch(session_id)
            except Exception:
                log.exception("the summary of session %s was not sent", session_id)

        task = asyncio.get_running_loop().create_task(push(), name="golem-workflow-touch")
        self._touches.add(task)
        task.add_done_callback(self._touches.discard)

    def start(self) -> None:
        """Start the registry, and deal with the runs the last daemon left ``running``."""
        self.registry.start()
        loop = asyncio.get_running_loop()
        self._recovery = loop.create_task(self._recover(), name="golem-workflow-recovery")
        if self._keep_events_days > 0:
            self._trimming = loop.create_task(self._trim_loop(), name="golem-workflow-trim")

    async def trim_events(self) -> int:
        """Trim the events of runs that ended more than ``keep_events_days`` ago. 0 days keeps
        them all. Returns how many events were deleted."""
        if self._keep_events_days <= 0:
            return 0
        cutoff = datetime.now(UTC) - timedelta(days=self._keep_events_days)
        return await self.events.trim(cutoff.isoformat())

    async def _trim_loop(self) -> None:
        while True:
            try:
                gone = await self.trim_events()
                if gone:
                    log.info("trimmed %d stored events of runs that ended long ago", gone)
            except Exception:
                log.exception("the events of old runs could not be trimmed")
            await asyncio.sleep(TRIM_EVERY_SECONDS)

    async def _recover(self) -> None:
        """Apply each ``running`` run's ``on_restart`` policy. ``waiting`` runs stay waiting."""
        try:
            found = await self.runs.steps_for_recovery()
        except Exception:
            log.exception("workflow runs could not be listed for recovery")
            return
        for run, _steps in found:
            if run.status != "running" or run.workflow_run_id in self._tasks:
                continue
            try:
                await self._apply_policy(run)
            except Exception:
                log.exception("workflow run %s could not be recovered", run.workflow_run_id)

    async def _policy(self, run: WorkflowRunRecord) -> str:
        """The run's ``on_restart``, read from the workflow file the run started from.

        The file is loaded the way ``execute`` loads it, so a file that cannot be loaded gives
        ``resume`` and the run then fails with the real error.
        """
        try:
            return await asyncio.to_thread(restart_policy, Path(run.path), run.name)
        except Exception:
            return "resume"

    async def _apply_policy(self, run: WorkflowRunRecord) -> None:
        run_id = run.workflow_run_id
        policy = await self._policy(run)
        log.info("workflow run %s was running at restart: on_restart=%s", run_id, policy)
        if policy == "fail":
            await self.engine.mark_failed(run_id, STOPPED)
        elif policy == "ask":
            await self.engine.mark_waiting(run_id)
        else:
            self.launch(run_id, self._counted(run))

    async def resume(
        self, run_id: str, model: str | None = None, principal: str | None = None
    ) -> WorkflowRunRecord:
        """Continue a ``running`` (orphaned), ``waiting`` or ``failed`` run; done steps are kept.

        ``model`` is this run's choice from now on (it beats the file's); None keeps the one the
        run had."""
        run = await self.runs.get_run(run_id, principal)
        if run is None:
            raise ResumeError(f"no workflow run {run_id}")
        if run_id in self._tasks:
            raise ResumeError(f"workflow run {run_id} is already running")
        if run.status not in RESUMABLE:
            raise ResumeError(f"workflow run {run_id} is {run.status}; only a stopped run resumes")
        if model is not None:
            await self.runs.set_run_model(run_id, model.strip() or None)
        self.launch(run_id, self._counted(run))
        return run

    async def answer_review(
        self,
        run_id: str,
        key: str,
        verdict: str,
        text: str | None,
        principal: str | None = None,
    ) -> WorkflowRunRecord:
        """Save the answer to a review, then continue the run once none of its reviews waits.

        ``approve`` without ``text`` answers with the draft itself. Raises :class:`ReviewError`.
        """
        run = await self.runs.get_run(run_id, principal)
        if run is None:
            raise ReviewError(f"no workflow run {run_id}")
        review = await self.runs.get_review(run_id, key)
        if review is None:
            raise ReviewError(f"workflow run {run_id} has no review {key!r}")
        if review.answer_json is not None:
            raise ReviewError(f"review {key!r} of workflow run {run_id} is answered already")
        if verdict == "edit" and not text:
            raise ReviewError("an edit needs text: what you would send instead")
        if verdict == "approve" and not text:
            text = review_text(json.loads(review.pending_json).get("draft"))
        answer = json.dumps({"verdict": verdict, "text": text or ""})
        if not await self.runs.answer_review(run_id, key, answer, _now()):
            raise ReviewError(f"review {key!r} of workflow run {run_id} is answered already")
        self._touch_run(run)
        if not await self.runs.list_open_reviews(run_id):
            await self._continue(run_id)
        return run

    async def answer_reviews(
        self,
        run_id: str,
        answers: list[tuple[str, str, str | None]],
        principal: str | None = None,
    ) -> WorkflowRunRecord:
        """Answer every open review of a waiting run at once, then continue the run.

        ``answers`` are ``(key, verdict, text)``. All are checked first and saved in one
        transaction: a refusal (:class:`AnswersError`) leaves every review open. The run
        continues once.
        """
        run = await self.runs.get_run(run_id, principal)
        if run is None:
            raise ReviewError(f"no workflow run {run_id}")
        open_reviews = {r.step_key: r for r in await self.runs.list_open_reviews(run_id)}
        if run.status != "waiting" or not open_reviews:
            raise AnswersError("run_not_waiting", f"workflow run {run_id} waits on no review")
        saved: list[tuple[str, str]] = []
        seen: set[str] = set()
        for key, verdict, text in answers:
            if key in seen:
                raise AnswersError("answer_invalid", f"review {key!r} is answered twice")
            seen.add(key)
            review = open_reviews.get(key)
            if review is None:
                raise AnswersError("answer_invalid", f"review {key!r} is not open")
            if verdict not in ("approve", "edit", "reject"):
                raise AnswersError("answer_invalid", f"{verdict!r} is not a verdict")
            if verdict == "edit" and not text:
                raise AnswersError("answer_invalid", "an edit needs text: what you would send")
            if verdict == "approve" and not text:
                text = review_text(json.loads(review.pending_json).get("draft"))
            saved.append((key, json.dumps({"verdict": verdict, "text": text or ""})))
        missing = [k for k in open_reviews if k not in seen]
        if missing:
            raise AnswersError("answers_incomplete", f"no answer for {', '.join(missing)}", missing)
        if not await self.runs.answer_reviews(run_id, saved, _now()):
            raise AnswersError("run_not_waiting", f"workflow run {run_id} waits on no review")
        self._touch_run(run)
        await self._continue(run_id)
        return run

    def _touch_run(self, run: WorkflowRunRecord) -> None:
        if run.session_id is not None:
            self._touch(run.session_id)

    async def _continue(self, run_id: str) -> None:
        """Run the workflow again after an answer. A task that is still ending is awaited first."""
        task = self._tasks.get(run_id)
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        run = await self.runs.get_run(run_id)
        if run is not None and run.status == "waiting":
            self.launch(run_id, self._counted(run))

    async def pending_items(self, session_id: str) -> list[PendingItem]:
        """The open reviews of the run that owns ``session_id``, oldest first."""
        run = await self.runs.by_session(session_id)
        if run is None or run.status != "waiting":
            return []
        return [
            review_item(run.workflow_run_id, r)
            for r in await self.runs.list_open_reviews(run.workflow_run_id)
        ]

    async def refresh(self, folders: list[Path]) -> list[WorkflowEntry]:
        self._folders.update(folders)
        await asyncio.to_thread(self.registry.refresh)
        return self.registry.entries()

    async def add_starter(self, starter_id: str, folder: Path | None) -> WorkflowEntry:
        """Copy a starter into ``folder`` (or the user's folder) and reload the registry.

        Raises :class:`~golem.workflows.starter.StarterError`.
        """
        path = await asyncio.to_thread(
            add_starter, starter_id, folder, user_dir=self._user_dir, trusted=self._trusted
        )
        entries = await self.refresh([] if folder is None else [folder])
        for entry in entries:
            if entry.path == path:
                return entry
        raise StarterError(f"{path} was written, but the registry does not list it")

    async def create(
        self, typed: str, folder: Path | None, code: str | None
    ) -> tuple[WorkflowEntry, Named]:
        """Write a new workflow file in ``folder`` (or the user's folder) and reload the registry.

        ``code`` None writes the two-step skeleton. Raises :class:`CreateError`.
        """
        named = file_name(typed)
        text = skeleton(named) if code is None else code
        folder_text = None if folder is None else str(folder)

        def taken(directory: Path, name: str) -> list[str]:
            return [e.name for e in self.registry.entries() if e.path.parent == directory]

        await self.refresh([] if folder is None else [folder])
        path = await asyncio.to_thread(
            create_file,
            named,
            text,
            folder,
            user_dir=self._user_dir,
            trusted=self._trusted,
            check=lambda source: check(source, folder_text, self.check_env),
            taken=taken,
        )
        entries = await self.refresh([] if folder is None else [folder])
        for entry in entries:
            if entry.path == path:
                return entry, named
        raise CreateError(f"{path} was written, but the registry does not list it")

    async def draft_code(
        self, typed: str, ask: str, folder: Path | None, model: str | None
    ) -> Proposal:
        """One model call that writes a new workflow from ``ask``, checked, never saved. Raises
        :class:`~golem.workflows.propose.ProposeError`."""
        try:
            named = file_name(typed)
        except CreateError as exc:
            raise ProposeError(str(exc)) from exc
        folder_text = None if folder is None else str(folder)
        offered = self.check_env.startable_agents or self.check_env.agents
        agents: Mapping[str, str] = {} if offered is None else offered(folder_text)
        return await draft(
            llm=self._llm,
            folder=folder_text,
            ask=ask,
            function=named.file,
            title=named.title,
            check=lambda text: check(text, folder_text, self.check_env),
            agents=agents,
            model=model,
        )

    def check_code(self, code: str, entry: WorkflowEntry) -> list[Problem]:
        """The problems of ``code`` as the file of ``entry`` (its folder decides the agents and
        the local-only rule). Reads nothing, imports nothing and asks no model."""
        folder = None if entry.project is None else str(entry.project)
        return check(code, folder, self.check_env)

    async def propose_code(
        self,
        entry: WorkflowEntry,
        code: str,
        ask: str,
        previous: tuple[str, str] | None = None,
        say: AskProgress | None = None,
    ) -> Proposal:
        """One model call that proposes a change to ``code``, checked, never saved. Raises
        :class:`~golem.workflows.propose.ProposeError`."""
        folder = None if entry.project is None else str(entry.project)
        agents: Mapping[str, str] = (
            {} if self.check_env.agents is None else self.check_env.agents(folder)
        )
        return await propose(
            llm=self._llm,
            folder=folder,
            code=code,
            ask=ask,
            check=lambda text: self.check_code(text, entry),
            agents=agents,
            previous=previous,
            steps=numbered_outline(code, entry.name),
            say=say,
        )

    async def propose_with_progress(
        self, ask_id: str, make: Callable[[AskProgress], Awaitable[Proposal]]
    ) -> Proposal:
        """Run ``make`` as the ask ``ask_id``: its stages and text go out as
        ``workflow.propose.progress`` and :meth:`cancel_ask` stops it. Raises
        :class:`~golem.workflows.propose.AskCancelled` when it was stopped."""
        if ask_id in self._asks:
            raise ProposeError("an ask with this id is already working")

        def send(stage: str, text: str, done: bool) -> None:
            self._broadcast(
                rpc.WorkflowProposeProgressNotification(
                    params=WorkflowProposeProgressEvent(
                        ask_id=ask_id,
                        stage=stage,  # pyright: ignore[reportArgumentType]
                        text=text,
                        done=done,
                    )
                )
            )

        say = AskProgress(send)
        task = asyncio.ensure_future(make(say))
        self._asks[ask_id] = task
        try:
            await asyncio.wait({task})
        except asyncio.CancelledError:
            task.cancel()  # The request itself was dropped: the model call stops too.
            raise
        finally:
            self._asks.pop(ask_id, None)
            say.finish()
        if task.cancelled():
            raise AskCancelled
        return task.result()

    def cancel_ask(self, ask_id: str) -> bool:
        """Stop the model call of ask ``ask_id``. False when none is running."""
        task = self._asks.get(ask_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    def save_code(self, entry: WorkflowEntry, code: str, base_hash: str) -> list[Problem]:
        """Write ``code`` as the file of ``entry`` and reload the registry.

        Raises :class:`SaveError` for an untrusted folder, a file that changed on disk since
        ``base_hash`` and code with an ``error`` problem. Returns the warnings.
        """
        if entry.state == "untrusted":
            raise SaveError(
                f"{entry.name} is in a folder that is not trusted; add it to trusted_projects first"
            )
        problems = self.check_code(code, entry)
        errors = [p for p in problems if p.severity == "error"]
        if errors:
            first = errors[0]
            more = f" (and {len(errors) - 1} more)" if len(errors) > 1 else ""
            raise SaveError(f"not saved: line {first.line}: {first.message}{more}")
        try:
            now = hashlib.sha256(entry.path.read_bytes()).hexdigest()
        except OSError as exc:
            raise SaveError(f"the file cannot be read: {exc}") from exc
        if now != base_hash:
            raise SaveError(
                "the file changed on disk since you opened it; load it again before you save"
            )
        temp = entry.path.with_name(f".{entry.path.name}.{os.getpid()}.tmp")
        try:
            guard_definition_write(entry.path)
            temp.write_bytes(code.encode("utf-8"))
            temp.replace(entry.path)
        except OSError as exc:
            temp.unlink(missing_ok=True)
            raise SaveError(f"the file cannot be written: {exc}") from exc
        self.registry.refresh()
        return problems

    async def run_status(self, workflow_run_id: str) -> tuple[str, str | None] | None:
        """The ``(status, error)`` of a run, None when there is no such run."""
        run = await self.runs.get_run(workflow_run_id)
        return None if run is None else (run.status, run.error)

    def find(self, name: str, project: Path | None = None) -> WorkflowEntry | None:
        """The workflow called ``name``: the one of ``project`` first, then the user's own."""
        found = [e for e in self.registry.entries() if e.name == name]
        for scope in (project, None) if project is not None else (None,):
            for entry in found:
                if entry.project == scope:
                    return entry
        if project is not None:
            # A run recorded before B.98 keeps the opened folder as its project: the file is in it.
            for entry in found:
                if entry.path.parent == project:
                    return entry
        return None

    def problem(self, name: str, project: Path | None, inputs: dict[str, Any]) -> str | None:
        """Why ``name`` cannot start with ``inputs`` now, or None. Reads the registry as it is."""
        entry = self.find(name, project)
        if entry is None:
            return f"there is no workflow called {name}"
        if entry.state == "untrusted":
            return f"{name} is in a folder that is not trusted"
        if entry.state != "ok":
            last = (entry.error or "it cannot be loaded").strip().splitlines()[-1:]
            return f"{name} is broken: {''.join(last)}"
        return input_problem(entry, inputs)

    async def start_run(
        self,
        entry: WorkflowEntry,
        inputs: dict[str, Any],
        trigger: str,
        model: str | None = None,
        again: tuple[WorkflowRunRecord, str, list[WorkflowStepRecord], bool, bool] | None = None,
        principal: str = "",
        metadata: dict[str, str] | None = None,
        idempotency: tuple[str, str, str] | None = None,
        traceparent: str | None = None,
        app_key_id: str | None = None,
        slot: Slot | None = None,
        keep_files: Callable[[str], Awaitable[None]] | None = None,
    ) -> tuple[str, str | None]:
        """Write a run and launch it. Returns ``(run id, session id)``; the session id is None
        until a step needs a session, so it is usually None here.

        ``idempotency`` is (app key id, key, digest); see :meth:`WorkflowRuns.create_run`, whose
        :class:`IdempotentReplayError` and :class:`IdempotencyConflictError` pass through.

        ``again`` is ``(old run, step key, steps to take over, file changed, only)`` of a run
        started again from a step: the steps are written into the new run before it launches.
        ``only`` makes it a try of one step: the run stops after that step.

        ``slot`` is the place the caller took for the run among the runs at once
        (:meth:`~golem.serve_limits.ServeLimits.reserve`). It is given back when the run's task
        ends, or here when the run is not made. ``app_key_id`` is the key that started it.

        ``keep_files`` keeps the run's input files: it is given the run's session id (made now,
        before the run launches) and binds the files to it. When it fails the run is marked
        failed, never launched, and the error passes on."""
        try:
            return await self._start(
                entry,
                inputs,
                trigger,
                model,
                again,
                principal,
                metadata,
                idempotency,
                traceparent,
                app_key_id,
                slot,
                keep_files,
            )
        except BaseException:
            if slot is not None:
                slot.release()
            raise

    async def _start(
        self,
        entry: WorkflowEntry,
        inputs: dict[str, Any],
        trigger: str,
        model: str | None,
        again: tuple[WorkflowRunRecord, str, list[WorkflowStepRecord], bool, bool] | None,
        principal: str,
        metadata: dict[str, str] | None,
        idempotency: tuple[str, str, str] | None,
        traceparent: str | None,
        app_key_id: str | None,
        slot: Slot | None,
        keep_files: Callable[[str], Awaitable[None]] | None = None,
    ) -> tuple[str, str | None]:
        data = await asyncio.to_thread(entry.path.read_bytes)
        digest = hashlib.sha256(data).hexdigest()
        run_id = await self.runs.create_run(
            entry.id,
            entry.name,
            str(entry.path),
            _now(),
            project=None if entry.project is None else str(entry.project),
            inputs_json=json.dumps(inputs),
            trigger=trigger,
            source_hash=digest,
            model=None if model is None else model.strip() or None,
            from_run_id=None if again is None else again[0].workflow_run_id,
            from_key=None if again is None else again[1],
            source_text=data.decode("utf-8", errors="replace"),
            file_changed=None if again is None else again[3],
            only_step=again is not None and again[4],
            principal=principal,
            metadata_json=json.dumps(metadata) if metadata else None,
            traceparent=traceparent,
            idempotency=idempotency,
            app_key_id=app_key_id,
        )
        if again is not None:
            await self.runs.copy_steps(run_id, again[2])
        if keep_files is not None:
            session_id = await self.session_of(run_id)
            try:
                if session_id is None:
                    raise StartError("this daemon makes no session to keep the run's files in")
                await keep_files(session_id)
            except BaseException as exc:
                await self.engine.mark_failed(run_id, f"the run's files were not kept: {exc}")
                raise
        self.launch(run_id, slot)
        record = await self.runs.get_run(run_id)
        return run_id, None if record is None else record.session_id

    async def start_again(
        self, from_run: str, from_key: str, principal: str | None = None, only: bool = False
    ) -> tuple[str, str | None]:
        """Start a new run of the same workflow with the same inputs, taking the saved results of
        the steps before ``from_key`` of ``from_run`` and running that step and what follows.

        The old run is left as it is. Raises :class:`StartError` with the reason when the run is
        unknown or not over, the step is unknown, or it is not in a run of its own (inside a
        ``run.parallel`` group). A file that changed above the step does not refuse: the run
        starts and records it (``file_changed``).

        With ``only`` the run is a try of that one step: the steps before it are taken over, the
        step runs, and the run ends with its result. Like a run again it starts when the code above
        the step changed and says so (``file_changed``)."""
        old = await self.runs.get_run(from_run, principal)
        if old is None:
            raise StartError(f"there is no workflow run {from_run}")
        if old.status not in ("done", "failed", "cancelled"):
            raise StartError(f"the run is {old.status}; only a run that is over can start again")
        steps = await self.runs.list_steps(from_run)
        chosen = next((s for s in steps if s.step_key == from_key), None)
        if chosen is None:
            raise StartError(f"the run has no step {from_key!r}")
        if chosen.group_key is not None:
            raise StartError(
                f"{chosen.title or from_key} runs inside a group of steps that go together;"
                " run again from a step outside the group"
            )
        project = None if old.project is None else Path(old.project)
        await asyncio.to_thread(self.registry.refresh)
        inputs: dict[str, Any] = json.loads(old.inputs_json or "{}")
        problem = self.problem(old.name, project, inputs)
        entry = self.find(old.name, project)
        if problem is not None or entry is None:
            raise StartError(problem or f"there is no workflow called {old.name}")
        text = await asyncio.to_thread(entry.path.read_text, encoding="utf-8", errors="replace")
        # A file that changed above the step does not stop the run: it says so, and the steps
        # before are taken as they were.
        if old.source_text is None:
            # An old run kept no text: only the hash of the whole file can say.
            now_hash = hashlib.sha256(await asyncio.to_thread(entry.path.read_bytes)).hexdigest()
            changed = old.source_hash is None or now_hash != old.source_hash
        else:
            changed = (
                code_changed_before(
                    old.source_text, text, old.name, chosen.kind, chosen.title or from_key, from_key
                )
                is not None
            )
        taken = [s for s in steps if s.seq < chosen.seq and s.status == "done"]
        return await self.start_run(
            entry,
            inputs,
            "manual",
            old.model,
            (old, from_key, taken, changed, only),
            principal=old.principal,
        )

    async def start_named(
        self,
        name: str,
        project: Path | None,
        inputs: dict[str, Any],
        trigger: str,
        model: str | None = None,
        principal: str = "",
    ) -> tuple[str, str | None]:
        """Start the workflow ``name`` (see :meth:`find`). Raises :class:`StartError`."""
        await asyncio.to_thread(self.registry.refresh)
        problem = self.problem(name, project, inputs)
        entry = self.find(name, project)
        if problem is not None or entry is None:
            raise StartError(problem or f"there is no workflow called {name}")
        return await self.start_run(entry, inputs, trigger, model, principal=principal)

    def _counted(self, run: WorkflowRunRecord) -> Slot | None:
        """A slot among the runs at once for a run that goes on, None for a run of yours."""
        if self.limits is None or not run.principal:
            return None
        return self.limits.enter(run.principal)

    def launch(self, run_id: str, slot: Slot | None = None) -> None:
        if run_id in self._tasks:
            if slot is not None:
                slot.release()
            return
        loop = asyncio.get_running_loop()
        task = loop.create_task(self._run(run_id), name=f"golem-workflow-{run_id}")
        self._tasks[run_id] = task

        def ended(_task: asyncio.Task[None]) -> None:
            self._tasks.pop(run_id, None)
            if slot is not None:
                slot.release()

        task.add_done_callback(ended)

    async def session_of(self, run_id: str) -> str | None:
        """The run's session, made now when it has none (a step needs one).

        One lock covers the making, so parallel steps share one session. The session is titled
        ``<workflow> · run of <date>``, and ``workflow.run.updated`` tells clients it exists.
        None when this daemon makes no sessions or the make failed.
        """
        async with self._session_lock:
            record = await self.runs.get_run(run_id)
            if record is None or record.session_id is not None or self._create_session is None:
                return None if record is None else record.session_id
            title = f"{record.name} \u00b7 run of {record.created_at[:10]}"
            try:
                session_id = await self._create_session(
                    f"workflow:{record.name}", record.project, title, record.principal
                )
                await self.runs.set_run_session(run_id, session_id)
            except Exception:
                log.exception("workflow run %s got no session", run_id)
                return None
        updated = await self.runs.get_run(run_id)
        if updated is not None:
            self._emit(
                "workflow.run.updated",
                {
                    "workflow_run_id": updated.workflow_run_id,
                    "workflow_id": updated.workflow_id,
                    "name": updated.name,
                    "status": updated.status,
                    "trigger": updated.trigger,
                    "session_id": updated.session_id,
                    "started_at": updated.started_at,
                    "finished_at": updated.finished_at,
                    "error": updated.error,
                },
            )
        return session_id

    async def _warn_if_changed(self, run_id: str) -> None:
        """Log when the workflow file is not the one the run started with (versions: #17)."""
        record = await self.runs.get_run(run_id)
        if record is None or record.source_hash is None:
            return
        try:
            data = await asyncio.to_thread(Path(record.path).read_bytes)
        except OSError:
            return
        if hashlib.sha256(data).hexdigest() != record.source_hash:
            log.warning("workflow run %s: %s changed since the run started", run_id, record.path)

    async def _run(self, run_id: str) -> None:
        try:
            await self._warn_if_changed(run_id)
            await self.engine.execute(run_id)
        except asyncio.CancelledError:
            record = await self.runs.get_run(run_id)
            if record is not None and record.status == "pending" and not self.engine.stopping:
                # Cancelled before the engine began: the engine never set the status.
                await self.engine.mark_cancelled(run_id)
        except Exception:
            log.exception("workflow run %s broke", run_id)

    async def cancel(self, run_id: str) -> bool:
        task = self._tasks.get(run_id)
        if task is None or task.done():
            # No task: a run that waits (for a review, or after a restart) or has not begun holds
            # none, so end it here, the way a cancelled running run ends.
            run = await self.runs.get_run(run_id)
            if run is None or run.status not in ("pending", "waiting"):
                return False
            await self.runs.close_reviews(run_id, _now())
            await self.engine.mark_cancelled(run_id)
            return True
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return True

    async def aclose(self) -> None:
        await self.registry.aclose()
        # A run stopped by shutdown is not cancelled: it stays `running` and the next start
        # applies its on_restart policy.
        self.engine.stopping = True
        tasks = list(self._tasks.values())
        if self._trimming is not None:
            tasks.append(self._trimming)
            self._trimming = None
        if self._recovery is not None:
            tasks.append(self._recovery)
            self._recovery = None
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        await self.events.aclose()


def review_item(run_id: str, review: WorkflowReviewRecord) -> PendingItem:
    """The ``review`` pending item of an open review row."""
    pending = json.loads(review.pending_json)
    return PendingItem(
        kind="review",
        since=review.created_at,
        ask=_cut(str(pending.get("ask") or "Review this"), 500),
        preview=_cut(review_text(pending.get("draft")), PREVIEW_CHARS),
        workflow_run_id=run_id,
        key=review.step_key,
    )


__all__ = [
    "REVIEW_DENIED",
    "AnswersError",
    "ResumeError",
    "ReviewError",
    "StartError",
    "WorkflowService",
    "input_problem",
    "review_item",
    "review_text",
]
