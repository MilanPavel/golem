"""Handlers for ``workflow.list|get|check|save|start|status|cancel|resume|review.answer`` (ADR-062).

``workflow.start`` writes the run row, starts the engine as a background task of the
:class:`~golem.workflows.service.WorkflowService` and returns the id at once; the steps reach
clients as ``workflow.run.*`` and ``workflow.step.*`` notifications. A run's headless session
is not made yet (``session_id`` stays null until agent steps need it).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import hashlib
import json
import statistics
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any, cast

from golem.folders import FolderError, checked_folder
from golem.serve_limits import LimitRefused, Slot
from golem.server import serve_pictures
from golem.server.dispatcher import (
    ASK_CANCELLED,
    INTERNAL_ERROR,
    INVALID_PARAMS,
    RequestContext,
    RpcCallError,
    principal_of,
)
from golem.server.routines import routine_update
from golem.server.serve_rpc import limit_refusal
from golem.store.workflow_runs import (
    IdempotencyConflictError,
    IdempotentReplayError,
    WorkflowRunRecord,
    WorkflowStepRecord,
)
from golem.workflows.check import CheckEnv, Problem
from golem.workflows.create import CreateError, file_name
from golem.workflows.edit import EditError, remove_argument, set_argument
from golem.workflows.lines import result_line
from golem.workflows.model_view import step_model, workflow_model
from golem.workflows.outline import OutlineError, WorkflowOutline, outline
from golem.workflows.outputs import OutputError, read_marked_file
from golem.workflows.propose import AskCancelled, ProposeError
from golem.workflows.registry import PROJECT_DIR, WorkflowEntry
from golem.workflows.run_events import ENDING
from golem.workflows.service import (
    AnswersError,
    ResumeError,
    ReviewError,
    SaveError,
    StartError,
    WorkflowService,
    input_issue,
)
from golem.workflows.starter import STARTERS, StarterError
from golem.workflows.starter import get as get_starter
from golem.workflows.stats import STATS_RUNS, stats_of
from golem_protocol.commands import (
    RoutineUpdateParams,
    WorkflowAddStarterParams,
    WorkflowAddStarterResult,
    WorkflowCancelParams,
    WorkflowCancelResult,
    WorkflowCheckParams,
    WorkflowCheckResult,
    WorkflowCloseFolderParams,
    WorkflowCreateParams,
    WorkflowCreateResult,
    WorkflowDraftParams,
    WorkflowDraftResult,
    WorkflowEditStepParams,
    WorkflowEditStepResult,
    WorkflowEntryInfo,
    WorkflowEventsParams,
    WorkflowEventsResult,
    WorkflowGetParams,
    WorkflowGetResult,
    WorkflowInputInfo,
    WorkflowListParams,
    WorkflowListResult,
    WorkflowModelInfo,
    WorkflowOpenedFolder,
    WorkflowOpenFolderParams,
    WorkflowOutlineStep,
    WorkflowProblem,
    WorkflowProposeCancelParams,
    WorkflowProposeCancelResult,
    WorkflowProposeParams,
    WorkflowProposeResult,
    WorkflowReadOutputParams,
    WorkflowReadOutputResult,
    WorkflowResumeParams,
    WorkflowResumeResult,
    WorkflowReviewAnswerAllParams,
    WorkflowReviewAnswerAllResult,
    WorkflowReviewAnswerParams,
    WorkflowReviewAnswerResult,
    WorkflowReviewInfo,
    WorkflowRunInfo,
    WorkflowRunsParams,
    WorkflowRunsResult,
    WorkflowSaveParams,
    WorkflowSaveResult,
    WorkflowStarterInfo,
    WorkflowStarterRoutine,
    WorkflowStartersParams,
    WorkflowStartersResult,
    WorkflowStartParams,
    WorkflowStartResult,
    WorkflowStatsParams,
    WorkflowStatsResult,
    WorkflowStatusParams,
    WorkflowStatusResult,
    WorkflowStepInfo,
    WorkflowTriggerInfo,
)


def _service(ctx: RequestContext) -> WorkflowService:
    service = ctx.state.workflows
    if service is None:
        raise RpcCallError(INTERNAL_ERROR, "workflows are not available")
    return service


def _folders(folders: list[str]) -> list[Path]:
    found: list[Path] = []
    for text in folders:
        folder = Path(text)
        if not folder.is_absolute():
            raise RpcCallError(INVALID_PARAMS, f"{text} is not an absolute path")
        found.append(folder.resolve())
    return found


def _trigger(entry: WorkflowEntry) -> WorkflowTriggerInfo | None:
    spec = entry.spec
    if spec is None or spec.trigger is None:
        return None
    t = spec.trigger
    return WorkflowTriggerInfo(
        kind=t.kind,
        expr=getattr(t, "expr", None),
        path=getattr(t, "path", None),
    )


def _info(entry: WorkflowEntry) -> WorkflowEntryInfo:
    spec = entry.spec
    return WorkflowEntryInfo(
        id=entry.id,
        name=entry.name,
        path=str(entry.path),
        project=None if entry.project is None else str(entry.project),
        state=entry.state,
        error=entry.error,
        trigger=_trigger(entry),
        inputs=[]
        if spec is None
        else [
            WorkflowInputInfo(name=n, type=t, required=n in spec.required) for n, t in spec.inputs
        ],
        description="" if spec is None else spec.description,
        title=None if spec is None else spec.title,
        model=None if spec is None else spec.model,
    )


def _find(entries: list[WorkflowEntry], ident: str) -> WorkflowEntry:
    for entry in entries:
        if entry.id == ident:
            return entry
    raise RpcCallError(INVALID_PARAMS, f"no workflow {ident}")


async def _target(
    service: WorkflowService, id: str | None, draft: str | None, folder: str | None
) -> WorkflowEntry:
    """The workflow a text belongs to: the saved one called ``id``, or, for a draft that is no file
    yet, a stand-in that has the name and the project the file would get."""
    if id is not None:
        return _find(await service.refresh([]), id)
    assert draft is not None  # the params check says id or draft
    try:
        function = file_name(draft).file
    except CreateError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    project = None if folder is None else _folders([folder])[0]
    return WorkflowEntry(
        id=f"draft::{function}",
        name=function,
        path=(project or Path.home()) / f"{function}.py",
        project=project,
        state="ok",
        spec=None,
        error=None,
        mtime=0.0,
    )


def _opened_info(folder: Path) -> WorkflowOpenedFolder:
    try:
        folder.resolve(strict=True)
        isdir = folder.is_dir()
        if isdir:
            next(folder.iterdir(), None)
    except OSError as exc:
        return WorkflowOpenedFolder(path=str(folder), error=f"{folder} cannot be read: {exc}")
    if not isdir:
        return WorkflowOpenedFolder(path=str(folder), error=f"There is no folder at {folder}.")
    return WorkflowOpenedFolder(path=str(folder))


async def _list(service: WorkflowService, folders: list[Path]) -> WorkflowListResult:
    entries = await service.refresh(folders)
    opened = service.opened_folders()
    inside = {*opened, *(f / PROJECT_DIR for f in opened)}

    def wanted(e: WorkflowEntry) -> bool:
        # A file of an opened folder shows even when its project (the parent) was not asked for.
        return (
            e.project is None
            or e.project in folders
            or e.project in opened
            or e.path.parent in inside
        )

    shown = [e for e in entries if wanted(e)]
    return WorkflowListResult(
        workflows=[_info(e) for e in shown],
        opened=[await asyncio.to_thread(_opened_info, f) for f in opened],
    )


async def workflow_list(ctx: RequestContext, params: WorkflowListParams) -> WorkflowListResult:
    return await _list(_service(ctx), _folders(params.folders))


async def workflow_open_folder(
    ctx: RequestContext, params: WorkflowOpenFolderParams
) -> WorkflowListResult:
    """Remember a folder from disk, and answer with the list."""
    service = _service(ctx)
    try:
        folder = Path(checked_folder(params.path, Path.home()))
    except FolderError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    await service.open_folder(folder)
    return await _list(service, [])


async def workflow_close_folder(
    ctx: RequestContext, params: WorkflowCloseFolderParams
) -> WorkflowListResult:
    """Forget an opened folder, and answer with the list. The files stay."""
    service = _service(ctx)
    folder = _folders([params.path])[0]
    await service.close_folder(folder)
    return await _list(service, [])


def _outline_all(
    text: str, name: str, env: CheckEnv | None
) -> tuple[list[WorkflowOutlineStep], str | None, WorkflowModelInfo | None]:
    """The steps, the reason they cannot be read, and the workflow's own model."""
    try:
        found: list[WorkflowOutline] = outline(text)
    except OutlineError as exc:
        return [], str(exc), None
    for one in found:
        if one.name != name:
            continue
        steps: list[WorkflowOutlineStep] = []
        for s in one.steps:
            made = WorkflowOutlineStep.model_validate(s.to_dict())
            seen = None if env is None else step_model(s, one.model, env)
            if seen is not None:
                made = made.model_copy(
                    update={
                        "model": seen.written,
                        "model_now": seen.now,
                        "model_ready": seen.ready,
                    }
                )
            steps.append(made)
        info = None
        if env is not None:
            base = workflow_model(one.model, env)
            info = WorkflowModelInfo(
                model=one.model, now=base.now, ready=base.ready, note=base.note
            )
        return steps, None, info
    return [], None, None


def _outline_steps(
    entry: WorkflowEntry, env: CheckEnv | None = None
) -> tuple[list[WorkflowOutlineStep], str | None, str | None, WorkflowModelInfo | None]:
    """The outline steps and the text of the entry's file, or the reason they cannot be read."""
    try:
        text = entry.path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return [], str(exc), None, None
    steps, problem, info = _outline_all(text, entry.name, env)
    return steps, problem, text, info


def _hash_of(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


async def workflow_get(ctx: RequestContext, params: WorkflowGetParams) -> WorkflowGetResult:
    service = _service(ctx)
    entry = _find(await service.refresh([]), params.id)
    info = _info(entry)
    if entry.state != "ok":
        return WorkflowGetResult(workflow=info)
    steps, problem, code, mine = await asyncio.to_thread(_outline_steps, entry, service.check_env)
    if problem is not None:
        info = info.model_copy(update={"error": f"the steps cannot be read: {problem}"})
    digest = await asyncio.to_thread(_hash_of, entry.path) if code is not None else None
    return WorkflowGetResult(
        workflow=info, steps=steps, code=code, code_hash=digest, workflow_model=mine
    )


def _problem(p: Problem) -> WorkflowProblem:
    return WorkflowProblem(
        severity=p.severity, line=p.line, step_id=p.step_id, message=p.message, fix=p.fix
    )


def _checked(
    service: WorkflowService, entry: WorkflowEntry, code: str
) -> tuple[list[WorkflowProblem], list[WorkflowOutlineStep], WorkflowModelInfo | None]:
    problems = [_problem(p) for p in service.check_code(code, entry)]
    steps, _, mine = _outline_all(code, entry.name, service.check_env)
    return problems, steps, mine


async def workflow_check(ctx: RequestContext, params: WorkflowCheckParams) -> WorkflowCheckResult:
    """Check the given ``code``, or the saved file. A broken or untrusted file is read as text
    and never imported, so it can be checked too."""
    service = _service(ctx)
    entry = await _target(service, params.id, params.draft, params.folder)
    code = params.code
    if code is None:
        try:
            code = await asyncio.to_thread(entry.path.read_text, encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise RpcCallError(INVALID_PARAMS, f"the file cannot be read: {exc}") from exc
    problems, steps, mine = await asyncio.to_thread(_checked, service, entry, code)
    return WorkflowCheckResult(problems=problems, steps=steps, workflow_model=mine)


async def workflow_edit_step(
    ctx: RequestContext, params: WorkflowEditStepParams
) -> WorkflowEditStepResult:
    """Set one argument of one step in ``code`` and return the new text with its outline and
    problems. Nothing is written: the editor keeps the text as an unsaved edit."""
    service = _service(ctx)
    entry = await _target(service, params.id, params.draft, params.folder)
    try:
        if params.value is None:
            code = await asyncio.to_thread(
                remove_argument, params.code, params.step_id, params.name, entry.name
            )
        else:
            code = await asyncio.to_thread(
                set_argument, params.code, params.step_id, params.name, params.value, entry.name
            )
    except EditError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    problems, steps, mine = await asyncio.to_thread(_checked, service, entry, code)
    return WorkflowEditStepResult(code=code, steps=steps, problems=problems, workflow_model=mine)


async def workflow_save(ctx: RequestContext, params: WorkflowSaveParams) -> WorkflowSaveResult:
    service = _service(ctx)
    entry = _find(await service.refresh([]), params.id)
    try:
        warnings = await asyncio.to_thread(service.save_code, entry, params.code, params.base_hash)
    except SaveError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    reloaded = [e for e in service.registry.entries() if e.path == entry.path]
    saved = next((e for e in reloaded if e.name == entry.name), None) or (
        reloaded[0] if reloaded else entry
    )
    steps, _, mine = _outline_all(params.code, saved.name, service.check_env)
    digest = await asyncio.to_thread(_hash_of, entry.path)
    return WorkflowSaveResult(
        workflow=_info(saved),
        steps=steps,
        workflow_model=mine,
        problems=[_problem(p) for p in warnings],
        code_hash=digest or hashlib.sha256(params.code.encode("utf-8")).hexdigest(),
    )


async def workflow_create(
    ctx: RequestContext, params: WorkflowCreateParams
) -> WorkflowCreateResult:
    """Write a new workflow file (a proposal's code, or the skeleton), and reload the registry."""
    service = _service(ctx)
    folder = None if params.folder is None else _folders([params.folder])[0]
    try:
        entry, _ = await service.create(params.name, folder, params.code)
    except CreateError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    try:
        code = await asyncio.to_thread(entry.path.read_text, encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"the new file cannot be read: {exc}") from exc
    problems, steps, mine = await asyncio.to_thread(_checked, service, entry, code)
    digest = await asyncio.to_thread(_hash_of, entry.path)
    return WorkflowCreateResult(
        workflow=_info(entry),
        steps=steps,
        workflow_model=mine,
        problems=problems,
        code_hash=digest or hashlib.sha256(code.encode("utf-8")).hexdigest(),
        code=code,
    )


async def workflow_draft(ctx: RequestContext, params: WorkflowDraftParams) -> WorkflowDraftResult:
    """Ask golem for a new workflow from a few sentences. One model call, checked, never saved."""
    service = _service(ctx)
    folder = None if params.folder is None else _folders([params.folder])[0]
    try:
        made = await service.draft_code(params.name, params.ask, folder, params.model)
    except ProposeError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    function = file_name(params.name).file
    steps, _, mine = _outline_all(made.code, function, service.check_env)
    return WorkflowDraftResult(
        code=made.code,
        note=made.note,
        steps=steps,
        workflow_model=mine,
        problems=[_problem(p) for p in made.problems],
        model=made.model,
    )


async def workflow_starters(
    ctx: RequestContext, params: WorkflowStartersParams
) -> WorkflowStartersResult:
    """The starter workflows golem ships."""
    del ctx, params
    return WorkflowStartersResult(
        starters=[
            WorkflowStarterInfo(
                id=s.id,
                title=s.title,
                line=s.line,
                needs_folder=s.needs_folder,
                routine=None
                if s.routine is None
                else WorkflowStarterRoutine(
                    name=s.routine.name, schedule=s.routine.schedule, words=s.routine.words
                ),
            )
            for s in STARTERS
        ]
    )


async def workflow_add_starter(
    ctx: RequestContext, params: WorkflowAddStarterParams
) -> WorkflowAddStarterResult:
    """Write a starter as a workflow file, and reload the registry."""
    service = _service(ctx)
    folder = None if params.folder is None else _folders([params.folder])[0]
    try:
        entry = await service.add_starter(params.id, folder)
    except StarterError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    routine: str | None = None
    problem: str | None = None
    if params.routine:
        made = get_starter(params.id)
        if made is None or made.routine is None:
            problem = f"{params.id} has no routine"
        else:
            try:
                await routine_update(
                    ctx,
                    RoutineUpdateParams(
                        name=made.routine.name,
                        create=True,
                        fields={
                            "name": made.routine.name,
                            "schedule": made.routine.schedule,
                            "workflow": entry.name,
                        },
                    ),
                )
                routine = made.routine.name
            except RpcCallError as exc:
                problem = f"the routine {made.routine.name} was not added: {exc}"
    return WorkflowAddStarterResult(
        id=entry.id,
        name=entry.name,
        path=str(entry.path),
        routine=routine,
        routine_problem=problem,
    )


async def workflow_propose(
    ctx: RequestContext, params: WorkflowProposeParams
) -> WorkflowProposeResult:
    """Ask golem for a change to the given ``code``. One model call, checked, never saved."""
    service = _service(ctx)
    entry = await _target(service, params.id, params.draft, params.folder)
    previous = (
        None if params.previous_code is None else (params.previous_code, params.previous_note or "")
    )
    try:
        if params.ask_id is None:
            made = await service.propose_code(entry, params.code, params.ask, previous)
        else:
            made = await service.propose_with_progress(
                params.ask_id,
                lambda say: service.propose_code(entry, params.code, params.ask, previous, say),
            )
    except AskCancelled as exc:
        raise RpcCallError(ASK_CANCELLED, "cancelled") from exc
    except ProposeError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    steps, _, mine = _outline_all(made.code, entry.name, service.check_env)
    return WorkflowProposeResult(
        code=made.code,
        # An older client reads the answer as a note on a file that did not change.
        note=made.answer or made.note,
        steps=steps,
        workflow_model=mine,
        problems=[_problem(p) for p in made.problems],
        model=made.model,
        kind=made.kind,
        answer=made.answer if made.kind == "answer" else None,
    )


async def workflow_propose_cancel(
    ctx: RequestContext, params: WorkflowProposeCancelParams
) -> WorkflowProposeCancelResult:
    """Stop the model call of a ``workflow.propose`` that has this ``ask_id``."""
    return WorkflowProposeCancelResult(cancelled=_service(ctx).cancel_ask(params.ask_id))


def _coerce(entry: WorkflowEntry, inputs: dict[str, Any]) -> dict[str, Any]:
    """Turn text values (from a command line) into the type the input declares."""
    spec = entry.spec
    types = {} if spec is None else dict(spec.inputs)
    out: dict[str, Any] = {}
    for key, value in inputs.items():
        if key not in types:
            raise RpcCallError(INVALID_PARAMS, f"{entry.name} has no input {key!r}")
        kind = types[key]
        try:
            if isinstance(value, str) and kind == "int":
                value = int(value)
            elif isinstance(value, str) and kind == "float":
                value = float(value)
            elif isinstance(value, str) and kind == "bool":
                if value.lower() not in ("true", "false"):
                    raise ValueError(value)
                value = value.lower() == "true"
        except ValueError as exc:
            raise RpcCallError(INVALID_PARAMS, f"input {key!r} is not a {kind}: {value}") from exc
        out[key] = value
    return out


async def _own_run(
    ctx: RequestContext, service: WorkflowService, run_id: str, sent: str | None
) -> WorkflowRunRecord:
    """The run ``run_id`` for the caller: the one lookup every handler that names a run shares.

    A connection of an app must send a principal (``principal_of``), and a run of another
    principal is answered exactly as an unknown id, never as forbidden (ADR-064)."""
    run = await service.runs.get_run(run_id, principal_of(ctx, sent))
    if run is None:
        raise RpcCallError(INVALID_PARAMS, f"no workflow run {run_id}")
    return run


async def workflow_start(ctx: RequestContext, params: WorkflowStartParams) -> WorkflowStartResult:
    service = _service(ctx)
    principal = principal_of(ctx, params.principal)
    if params.from_run is not None and params.from_key is not None:
        try:
            again, _ = await service.start_again(
                params.from_run, params.from_key, principal, only=params.only
            )
        except StartError as exc:
            raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
        return WorkflowStartResult(workflow_run_id=again)
    if params.name is not None:
        return await _start_named(ctx, service, params, principal or "")
    assert params.id is not None  # the params check says id or from_run
    entry = _find(await service.refresh([]), params.id)
    if entry.state == "untrusted":
        raise RpcCallError(
            INVALID_PARAMS,
            f"{entry.name} is in a folder that is not trusted; add it to trusted_projects first",
        )
    if entry.state != "ok":
        last = (entry.error or "it cannot be loaded").strip().splitlines()[-1:]
        raise RpcCallError(INVALID_PARAMS, f"{entry.name} is broken: {''.join(last)}")
    inputs = _coerce(entry, params.inputs)
    for key in () if entry.spec is None else entry.spec.required:
        if inputs.get(key) is None:
            raise RpcCallError(INVALID_PARAMS, f"input {key!r} of {entry.name} is required")
    run_id, _ = await service.start_run(
        entry, inputs, params.trigger, params.model, principal=principal or ""
    )
    return WorkflowStartResult(workflow_run_id=run_id)


def _with_code(code: str, message: str, **more: object) -> RpcCallError:
    """An invalid-params error whose ``data.code`` is a stable word the gateway maps."""
    return RpcCallError(INVALID_PARAMS, message, {"code": code, **more})


def _bad_input(entry: WorkflowEntry, inputs: dict[str, Any]) -> tuple[str, str] | None:
    """The first input that does not fit what the workflow declares: its name and what is wrong."""
    return input_issue(entry, inputs)


_KEY_LOCKS: dict[tuple[str, str], tuple[asyncio.Lock, int]] = {}


@contextlib.asynccontextmanager
async def _same_key(idempotency: tuple[str, str, str] | None) -> AsyncGenerator[None]:
    """Starts that carry the same ``Idempotency-Key`` go one at a time, so the second finds the
    first one's run and is a replay (which no limit refuses), however fast the retries race."""
    if idempotency is None:
        yield
        return
    name = idempotency[:2]
    lock, users = _KEY_LOCKS.get(name, (asyncio.Lock(), 0))
    _KEY_LOCKS[name] = (lock, users + 1)
    try:
        async with lock:
            yield
    finally:
        lock, users = _KEY_LOCKS[name]
        if users <= 1:
            del _KEY_LOCKS[name]
        else:
            _KEY_LOCKS[name] = (lock, users - 1)


async def _take_slot(
    ctx: RequestContext,
    service: WorkflowService,
    principal: str,
    idempotency: tuple[str, str, str] | None,
) -> Slot | None:
    """The place of a new run among the runs at once, after the money check; None when this
    daemon keeps no limits. A start that only replays an earlier run is never refused."""
    limits = service.limits
    if limits is None or not principal:
        return None
    if idempotency is not None and await service.runs.has_idempotency_key(*idempotency[:2]):
        return None
    try:
        await limits.check_start(principal, ctx.connection.app)
        return limits.reserve(principal)
    except LimitRefused as refused:
        raise limit_refusal(refused) from refused


async def _start_named(
    ctx: RequestContext, service: WorkflowService, params: WorkflowStartParams, principal: str
) -> WorkflowStartResult:
    """``workflow.start`` by name, as an app does it: the inputs are checked against the ones the
    workflow declares before anything is written, and the key makes the start once-only."""
    assert params.name is not None
    found = [e for e in await service.refresh([]) if e.name == params.name]
    entry = next((e for e in found if e.state == "ok"), None)
    if entry is None:
        why = "" if not found else f" ({found[0].state}: {(found[0].error or '').strip()[-200:]})"
        raise _with_code("workflow_not_found", f"no workflow {params.name} that can run{why}")
    bad = _bad_input(entry, params.inputs)
    if bad is not None:
        raise _with_code("input_invalid", bad[1], field=bad[0])
    idempotency = (
        None
        if params.idempotency_key is None or params.request_digest is None
        else (ctx.connection.app or "", params.idempotency_key, params.request_digest)
    )
    async with _same_key(idempotency):
        known = idempotency is not None and await service.runs.has_idempotency_key(*idempotency[:2])
        # Checked before anything is made; a start that only replays an earlier run keeps nothing.
        pictures = [] if known else await serve_pictures.check(ctx, principal, params.images)
        slot = await _take_slot(ctx, service, principal, idempotency)

        async def keep(session_id: str) -> None:
            await serve_pictures.keep(ctx, session_id, pictures)

        try:
            run_id, _ = await service.start_run(
                entry,
                params.inputs,
                params.trigger,
                params.model,
                principal=principal,
                metadata=params.metadata,
                idempotency=idempotency,
                traceparent=params.traceparent,
                app_key_id=ctx.connection.app,
                slot=slot,
                keep_files=keep if pictures else None,
            )
        except IdempotentReplayError as replay:
            return WorkflowStartResult(workflow_run_id=replay.run_id, replayed=True)
        except IdempotencyConflictError as exc:
            raise _with_code(
                "idempotency_conflict", "the key was used before with another request"
            ) from exc
    return WorkflowStartResult(workflow_run_id=run_id)


async def _origin(service: WorkflowService, run: WorkflowRunRecord) -> dict[str, Any] | None:
    """Where a run started again from a step came from, or None."""
    if run.from_run_id is None or run.from_key is None:
        return None
    old = await service.runs.get_run(run.from_run_id)
    steps = await service.runs.list_steps(run.from_run_id)
    place = next((n for n, s in enumerate(steps, 1) if s.step_key == run.from_key), None)
    if old is None or place is None:
        return None
    step = steps[place - 1]
    return {
        "workflow_run_id": old.workflow_run_id,
        "started_at": old.started_at,
        "step_key": step.step_key,
        "step_title": step.title or step.step_key,
        "step_number": place,
        "file_changed": bool(run.file_changed),
    }


async def _run_info(service: WorkflowService, run: WorkflowRunRecord) -> WorkflowRunInfo:
    entry = next((e for e in service.registry.entries() if e.id == run.workflow_id), None)
    spec = None if entry is None else entry.spec
    outputs = await service.runs.list_outputs(run.workflow_run_id)
    last = await service.events.last_at(run.workflow_run_id)
    return WorkflowRunInfo.model_validate(
        {
            "workflow_run_id": run.workflow_run_id,
            "workflow_id": run.workflow_id,
            "name": run.name,
            "status": run.status,
            "trigger": run.trigger,
            "inputs": json.loads(run.inputs_json or "{}"),
            "session_id": run.session_id,
            "started_at": run.started_at,
            "finished_at": run.finished_at,
            "error": run.error,
            "title": None if spec is None else spec.title,
            "description": "" if spec is None else spec.description,
            "result": json.loads(run.result_json) if run.result_json else None,
            "outputs": [
                {"title": o.title, "value": json.loads(o.value_json), "summary": o.summary}
                for o in outputs
            ],
            "summary": outputs[0].summary if outputs else None,
            "steps_expected": await service.engine.expected(run.workflow_run_id),
            "usual_ms": await _usual_ms(service, run),
            "from_run": await _origin(service, run),
            "only_step": bool(run.only_step),
            "created_at": run.created_at,
            "updated_at": max(
                t for t in (run.created_at, run.started_at, run.finished_at, last) if t
            ),
            "metadata": json.loads(run.metadata_json) if run.metadata_json else {},
            "cost_usd": await service.runs.cost_of(run.workflow_run_id),
            "traceparent": run.traceparent,
        }
    )


USUAL_RUNS = 5
"""A run's usual time is the median of this many of the last done runs of its workflow."""


def median_ms(spans: list[int]) -> int | None:
    """The median of the times, or None when there are fewer than two."""
    if len(spans) < 2:
        return None
    return int(statistics.median(spans))


async def _usual_ms(service: WorkflowService, run: WorkflowRunRecord) -> int | None:
    """How long a run of this workflow usually takes, from its last done runs."""
    return median_ms(await service.runs.recent_durations_ms(run.workflow_id, USUAL_RUNS))


def _step_info(
    step: WorkflowStepRecord, of: int | None = None, progress: str | None = None
) -> WorkflowStepInfo:
    saved = json.loads(step.result_json) if step.result_json else None
    return WorkflowStepInfo.model_validate(
        {
            "key": step.step_key,
            "kind": step.kind,
            "title": step.title or step.step_key,
            "status": step.status,
            "group": step.group_key,
            "group_title": step.group_title,
            "item": step.item,
            "reused_from": step.reused_from,
            "attempts": step.attempts,
            "error": step.error,
            "child_session_id": step.child_session_id,
            "model": step.model,
            "cost_usd": step.cost_usd,
            "started_at": step.started_at,
            "finished_at": step.finished_at,
            "result": saved,
            "line": result_line(saved, step.kind),
            "of": of,
            "progress": progress,
        }
    )


async def workflow_status(
    ctx: RequestContext, params: WorkflowStatusParams
) -> WorkflowStatusResult:
    service = _service(ctx)
    runs = service.runs
    run = await _own_run(ctx, service, params.workflow_run_id, params.principal)
    steps = await runs.list_steps(params.workflow_run_id)
    reviews = [
        WorkflowReviewInfo(
            key=r.step_key,
            ask=json.loads(r.pending_json).get("ask") or "",
            draft=json.loads(r.pending_json).get("draft"),
            created_at=r.created_at,
        )
        for r in await runs.list_open_reviews(params.workflow_run_id)
    ]
    return WorkflowStatusResult(
        run=await _run_info(service, run),
        steps=[
            _step_info(
                s,
                service.engine.total_of(run.workflow_run_id, s.title or s.step_key),
                service.engine.progress_of(run.workflow_run_id, s.step_key),
            )
            for s in steps
        ],
        reviews=reviews,
    )


async def workflow_stats(ctx: RequestContext, params: WorkflowStatsParams) -> WorkflowStatsResult:
    """How the last runs of a workflow went: one read of the stored runs and steps."""
    service = _service(ctx)
    return stats_of(await service.runs.recent_with_steps(params.id, STATS_RUNS))


def _cursor(run: WorkflowRunRecord) -> str:
    raw = json.dumps([run.created_at, run.workflow_run_id]).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _from_cursor(text: str) -> tuple[str, str]:
    try:
        found = cast(object, json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))))
        if isinstance(found, list) and len(cast(list[object], found)) == 2:
            created, run_id = cast(list[object], found)
            if isinstance(created, str) and isinstance(run_id, str):
                return created, run_id
    except (ValueError, binascii.Error):
        pass
    raise RpcCallError(INVALID_PARAMS, "the cursor is not one this daemon gave")


async def workflow_runs(ctx: RequestContext, params: WorkflowRunsParams) -> WorkflowRunsResult:
    """A page of one principal's runs, newest first. From an app, the principal is required."""
    service = _service(ctx)
    principal = principal_of(ctx, params.principal)
    if principal is None:
        raise RpcCallError(INVALID_PARAMS, "principal is required")
    after = None if params.after is None else _from_cursor(params.after)
    runs, reviewing = await service.runs.list_page(
        principal, [(t.status, t.reviewing) for t in params.where], params.limit, after
    )
    page = runs[: params.limit]
    return WorkflowRunsResult(
        runs=[await _run_info(service, r) for r in page],
        reviewing=[r.workflow_run_id for r in page if r.workflow_run_id in reviewing],
        next=_cursor(page[-1]) if len(runs) > params.limit else None,
    )


async def workflow_events(
    ctx: RequestContext, params: WorkflowEventsParams
) -> WorkflowEventsResult:
    """The events of a run after ``after_seq``, and with ``subscribe`` the ones to come, to this
    connection only. The run is looked up with the caller's principal first, as everywhere."""
    service = _service(ctx)
    run = await _own_run(ctx, service, params.workflow_run_id, params.principal)
    log = service.events
    await log.flush()
    follower = (
        log.follow(ctx.connection, run.workflow_run_id, params.after_seq)
        if (params.subscribe)
        else None
    )
    try:
        events, more = await log.read(run.workflow_run_id, params.after_seq, params.limit)
        first, last = await log.bounds(run.workflow_run_id)
        ended = any(e.name in ENDING for e in events)
        if not ended and not more:
            # The run is over, its end event is in the log, and none of it is left to read.
            current = await service.runs.get_run(run.workflow_run_id)
            over = current is not None and current.status in ("done", "failed", "cancelled")
            if over and params.after_seq >= last and await log.has_ending(run.workflow_run_id):
                ended = True
            elif over and last == 0:
                # A run from before events were logged: there is nothing to follow.
                ended = True
        subscribed = False
        if follower is not None:
            if more or ended:
                log.unfollow(follower)
            else:
                read_to = events[-1].seq if events else params.after_seq
                events = [*events, *log.catch_up(follower, read_to)]
                if any(e.name in ENDING for e in events):
                    ended = True
                    log.unfollow(follower)
                else:
                    subscribed = True
        return WorkflowEventsResult(
            events=events,
            more=more,
            ended=ended,
            subscribed=subscribed,
            first_seq=first,
            last_seq=max(last, events[-1].seq if events else 0),
        )
    except BaseException:
        if follower is not None:
            log.unfollow(follower)
        raise


async def workflow_read_output(
    ctx: RequestContext, params: WorkflowReadOutputParams
) -> WorkflowReadOutputResult:
    """The text of an output of a run that is a file path the run marked."""
    service = _service(ctx)
    runs = service.runs
    await _own_run(ctx, service, params.workflow_run_id, params.principal)
    outputs = await runs.list_outputs(params.workflow_run_id)
    if params.index >= len(outputs):
        raise RpcCallError(INVALID_PARAMS, f"the run has no output {params.index}")
    try:
        path, text, truncated, size = await asyncio.to_thread(
            read_marked_file, json.loads(outputs[params.index].value_json), Path.home()
        )
    except OutputError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return WorkflowReadOutputResult(path=path, text=text, truncated=truncated, size=size)


async def workflow_cancel(
    ctx: RequestContext, params: WorkflowCancelParams
) -> WorkflowCancelResult:
    service = _service(ctx)
    await _own_run(ctx, service, params.workflow_run_id, params.principal)
    return WorkflowCancelResult(cancelled=await service.cancel(params.workflow_run_id))


async def workflow_resume(
    ctx: RequestContext, params: WorkflowResumeParams
) -> WorkflowResumeResult:
    service = _service(ctx)
    try:
        run = await service.resume(
            params.workflow_run_id, params.model, principal_of(ctx, params.principal)
        )
    except ResumeError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return WorkflowResumeResult(run=await _run_info(service, run))


async def workflow_review_answer(
    ctx: RequestContext, params: WorkflowReviewAnswerParams
) -> WorkflowReviewAnswerResult:
    service = _service(ctx)
    try:
        run = await service.answer_review(
            params.workflow_run_id,
            params.key,
            params.verdict,
            params.text,
            principal_of(ctx, params.principal),
        )
    except ReviewError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return WorkflowReviewAnswerResult(run=await _run_info(service, run))


async def workflow_review_answer_all(
    ctx: RequestContext, params: WorkflowReviewAnswerAllParams
) -> WorkflowReviewAnswerAllResult:
    service = _service(ctx)
    try:
        run = await service.answer_reviews(
            params.workflow_run_id,
            [(a.key, a.verdict, a.text) for a in params.answers],
            principal_of(ctx, params.principal),
        )
    except AnswersError as exc:
        more: dict[str, object] = {} if exc.missing is None else {"missing": exc.missing}
        raise _with_code(exc.code, str(exc), **more) from exc
    except ReviewError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return WorkflowReviewAnswerAllResult(run=await _run_info(service, run))


__all__ = [
    "workflow_cancel",
    "workflow_check",
    "workflow_get",
    "workflow_list",
    "workflow_propose",
    "workflow_propose_cancel",
    "workflow_read_output",
    "workflow_resume",
    "workflow_review_answer",
    "workflow_review_answer_all",
    "workflow_save",
    "workflow_start",
    "workflow_stats",
    "workflow_status",
]
