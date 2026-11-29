"""The ``data.*`` methods: list the data sources, look one up, query it, cancel a query.

These are you looking at your own data from a page, so a query may run on any source: a
source's privacy limits only what goes to a model. You see sample rows of every source except
a ``schema`` one. ``session_id`` picks the folder whose project sources count.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from pydantic import ValidationError

from golem.config import (
    DATA_RESERVED,
    DATA_SOURCE_NAME,
    DataSourceSettings,
    load_data_sources,
)
from golem.config_edit import (
    DataExistsError,
    DataTableError,
    add_data_source,
    remove_data_source,
    update_data_source,
)
from golem.data.database import DatabaseTarget, build_url, kind_of_url, parse_url
from golem.data.draft import INSTRUCTION, UNUSABLE, build_prompt, clean
from golem.data.draft import SAMPLE_ROWS as DRAFT_ROWS
from golem.data.notes import MAX_BYTES, TOO_LONG, write_notes
from golem.data.queries import SavedQuery
from golem.data.results import KIND, table_record, wire_rows
from golem.data.sources import DataSources, SourceInfo, TableInfo
from golem.data.types import DataError, NeedsExtension
from golem.models.errors import BudgetSpent, ModelUnreachable
from golem.models.router import ModelConfigError
from golem.secrets import SecretStoreError
from golem.server.dispatcher import (
    BUDGET_SPENT,
    INTERNAL_ERROR,
    INVALID_PARAMS,
    KEYCHAIN_UNAVAILABLE,
    MODEL_NOT_CONFIGURED,
    RequestContext,
    RpcCallError,
)
from golem.server.mcp_edit import config_target, get_scope, store_secrets
from golem.sessions.manager import SchemaMismatchError, SessionNotFoundError
from golem_protocol.commands import (
    DataAddParams,
    DataAddResult,
    DataBrowseKeepParams,
    DataBrowseKeepResult,
    DataBrowseParams,
    DataBrowseResult,
    DataCancelParams,
    DataCancelResult,
    DataChanged,
    DataColumn,
    DataColumnProfile,
    DataDescribeParams,
    DataDescribeResult,
    DataDownloadCancelParams,
    DataDownloadCancelResult,
    DataExportParams,
    DataExportResult,
    DataExtensionInstallParams,
    DataExtensionInstallResult,
    DataInspectParams,
    DataInspectResult,
    DataListParams,
    DataListResult,
    DataNotesDraftParams,
    DataNotesDraftResult,
    DataNotesGetParams,
    DataNotesGetResult,
    DataNotesSetParams,
    DataNotesSetResult,
    DataProfileParams,
    DataProfileResult,
    DataQueriesRemoveParams,
    DataQueriesRemoveResult,
    DataQueriesSaveParams,
    DataQueriesSaveResult,
    DataQueryParams,
    DataRefreshParams,
    DataRefreshResult,
    DataRemoveParams,
    DataRemoveResult,
    DataResult,
    DataResultPageParams,
    DataSavedQuery,
    DataSnapshot,
    DataSnapshotDeleteParams,
    DataSnapshotDeleteResult,
    DataSnapshotPlanParams,
    DataSnapshotPlanResult,
    DataSnapshotTable,
    DataSnapshotTakeParams,
    DataSnapshotTakeResult,
    DataSource,
    DataTable,
    DataUpdateParams,
    DataUpdateResult,
    DataUrlCheckParams,
    DataUrlCheckResult,
)
from golem_protocol.rpc import DataChangedNotification

SAMPLE_ROWS = 10
"""How many rows of each table ``data.describe`` shows."""


def _sources(ctx: RequestContext) -> DataSources:
    sources = ctx.state.data
    if sources is None:
        raise RpcCallError(INVALID_PARAMS, "data sources are not available")
    return sources


async def _root(ctx: RequestContext, session_id: str | None) -> Path | None:
    """The folder of the session, or None for no session or a session without a folder."""
    if session_id is None or ctx.state.sessions is None:
        return None
    try:
        cwd = await ctx.state.sessions.cwd_of(session_id)
    except (SessionNotFoundError, SchemaMismatchError) as exc:
        raise RpcCallError(INVALID_PARAMS, f"there is no session {session_id}") from exc
    return None if cwd is None else Path(cwd)


async def _where(
    ctx: RequestContext, session_id: str | None, project: str | None, *, lenient: bool = False
) -> Path | None:
    """The folder whose project sources count: the session's, else a trusted ``project``.

    ``lenient`` lets a folder that is not trusted count as no folder, for the list a person
    sees before choosing anything. Everything else says why it cannot go on.
    """
    if session_id is not None or project is None:
        return await _root(ctx, session_id)
    folder = Path(project).expanduser()
    policy = ctx.state.policy
    if folder.is_absolute() and policy is not None and policy.trusted(folder):
        return folder.resolve()
    if lenient:
        return None
    raise RpcCallError(
        INVALID_PARAMS,
        f"The project {project} is not trusted, so its sources are not opened. "
        "Trust the project first.",
    )


def wire_source(info: SourceInfo) -> DataSource:
    """A source for the wire. It never holds a password."""
    return DataSource(
        name=info.name,
        kind=info.kind,
        scope=info.scope,
        project=info.project,
        location=info.location,
        privacy=info.privacy,
        status=info.status,
        error=info.error,
        tables=None if info.tables is None else len(info.tables),
        rows=info.rows,
        watch=info.watch,
        needs_extension=info.needs_extension,  # type: ignore[arg-type]
        in_keychain=info.in_keychain,
        timeout_s=info.timeout_s,
        warning=info.warning,
        refresh=info.refresh,  # type: ignore[arg-type]
        downloaded_at=info.downloaded_at,
        download_bytes=info.download_bytes,
        download_done=info.download_done,
        download_total=info.download_total,
        snapshot=_wire_snapshot(info),
    )


def _wire_snapshot(info: SourceInfo) -> DataSnapshot | None:
    taking = info.snapshot_total is not None
    if info.snapshot_taken_at is None and not taking and info.snapshot_error is None:
        return None
    return DataSnapshot(
        on=info.snapshot_on,
        taken_at=info.snapshot_taken_at,
        tables=list(info.snapshot_tables),
        bytes=info.snapshot_bytes or 0,
        taking_done=info.snapshot_done,
        taking_total=info.snapshot_total,
        taking_table=info.snapshot_table,
        error=info.snapshot_error,
    )


def wire_table(table: TableInfo) -> DataTable:
    return DataTable(
        name=table.name,
        rows=table.rows,
        live=table.live,
        columns=[
            DataColumn(
                name=c.name,
                type=c.type,
                min=c.min,
                max=c.max,
                distinct=c.distinct,
                distinct_estimate=c.distinct_estimate,
                null_fraction=c.null_fraction,
            )
            for c in table.columns
        ],
    )


_rows = wire_rows


async def data_list(ctx: RequestContext, params: DataListParams) -> DataListResult:
    root = await _where(ctx, params.session_id, params.project, lenient=True)
    found = await _sources(ctx).list(root)
    return DataListResult(sources=[wire_source(info) for info in found])


async def data_describe(ctx: RequestContext, params: DataDescribeParams) -> DataDescribeResult:
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        info = next((i for i in sources.snapshot(root) if i.name == params.source), None)
        shows_rows = info is not None and info.privacy != "schema"
        found = await sources.describe(
            root, params.source, params.table, sample=SAMPLE_ROWS if shows_rows else 0
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataDescribeResult(
        source=wire_source(found.source),
        tables=[wire_table(table) for table in found.tables],
        sample={name: _rows(rows) for name, rows in found.sample.items()},
        notes=found.notes,
        queries=[wire_query(q) for q in found.queries],
    )


def wire_query(query: SavedQuery) -> DataSavedQuery:
    return DataSavedQuery(
        name=query.name,
        sql=query.sql,
        description=query.description,
        last_run_at=query.last_run_at,
        last_rows=query.last_rows,
        last_ms=query.last_ms,
        last_error=query.last_error,
    )


async def data_profile(ctx: RequestContext, params: DataProfileParams) -> DataProfileResult:
    """The shape of each column of a table, for you to look at. Any source: no model gets it."""
    root = await _where(ctx, params.session_id, params.project)
    try:
        found = await _sources(ctx).profile(root, params.source, params.table)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataProfileResult(
        source=params.source,
        table=params.table,
        rows=found["rows"],
        distinct_estimate=found["distinct_estimate"],
        columns=[DataColumnProfile.model_validate(column) for column in found["columns"]],
    )


async def data_browse(ctx: RequestContext, params: DataBrowseParams) -> DataBrowseResult:
    """A page of a table, sorted and filtered over all its rows, for you to read.

    It is you reading your own data, so any source's rows. The SQL is built in the data engine
    from names it checks; nothing from the browser is run as SQL.
    """
    root = await _where(ctx, params.session_id, params.project)
    try:
        page = await _sources(ctx).browse(
            root,
            params.source,
            params.table,
            offset=params.offset,
            limit=params.limit,
            sort=None if params.sort is None else params.sort.model_dump(),
            filters=[f.model_dump() for f in params.filters],
            search=params.search,
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataBrowseResult(
        columns=[DataColumn(name=c["name"], type=c["type"]) for c in page.columns],
        rows=_rows(page.rows),
        total_rows=page.total_rows,
        elapsed_ms=page.elapsed_ms,
    )


async def data_browse_keep(
    ctx: RequestContext, params: DataBrowseKeepParams
) -> DataBrowseKeepResult:
    """The whole view of a table, kept as a result to export. The SQL is built in the engine."""
    root = await _where(ctx, params.session_id, params.project)
    try:
        result = await _sources(ctx).keep_browse(
            root,
            params.source,
            params.table,
            sort=None if params.sort is None else params.sort.model_dump(),
            filters=[f.model_dump() for f in params.filters],
            search=params.search,
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    if not result.stored:
        raise RpcCallError(INTERNAL_ERROR, "The view could not be kept for export.")
    return DataBrowseKeepResult(
        result_id=result.result_id, rows=len(result.rows), truncated=result.truncated
    )


async def data_query(ctx: RequestContext, params: DataQueryParams) -> DataResult:
    root = await _where(ctx, params.session_id, params.project)
    if (params.sql is None) == (params.saved is None):
        raise RpcCallError(INVALID_PARAMS, "Give either sql or the name of a saved query.")
    try:
        if params.saved is not None:
            result = await _sources(ctx).query_saved(
                root, params.source, params.saved, params.limit, params.result_id
            )
        else:
            result = await _sources(ctx).query(
                root, params.source, params.sql or "", params.limit, params.result_id
            )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    if result.stored and params.session_id is not None and ctx.state.artifacts is not None:
        # The result belongs to the session, so closing the session removes its file.
        await ctx.state.artifacts.put(
            params.session_id,
            None,
            KIND,
            table_record(
                result_id=result.result_id,
                source=result.source,
                sql=result.sql,
                columns=result.columns,
                rows=len(result.rows),
                truncated=result.truncated,
            ),
        )
    return DataResult(
        result_id=result.result_id,
        source=result.source,
        columns=[DataColumn(name=c["name"], type=c["type"]) for c in result.columns],
        rows=_rows(result.rows),
        total_rows=len(result.rows),
        truncated=result.truncated,
        elapsed_ms=result.elapsed_ms,
    )


async def data_result_page(ctx: RequestContext, params: DataResultPageParams) -> DataResult:
    """One page of a kept result. It is you reading your own data, so any source's rows."""
    try:
        found = await _sources(ctx).page(
            params.result_id, params.offset, params.limit, params.sort_column, params.sort_desc
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataResult(
        result_id=found.result_id,
        source=found.source,
        columns=[DataColumn(name=c["name"], type=c["type"]) for c in found.columns],
        rows=_rows(found.rows),
        total_rows=found.total_rows,
        truncated=False,
        elapsed_ms=0,
    )


async def data_export(ctx: RequestContext, params: DataExportParams) -> DataExportResult:
    """Write a kept result to a new file. You are asking, so there is no approval card."""
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        plan = await sources.plan_export(root, params.result_id, params.path, params.format)
        written = await sources.export(plan)
    except NeedsExtension as exc:
        return DataExportResult(path="", rows=0, needs_extension=exc.extension)  # type: ignore[arg-type]
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataExportResult(path=str(plan.path), rows=written)


async def data_cancel(ctx: RequestContext, params: DataCancelParams) -> DataCancelResult:
    await _sources(ctx).cancel(params.result_id)
    return DataCancelResult()


# -- inspecting and changing sources -----------------------------------------------------------


def _announce(ctx: RequestContext, source: str | None, reason: str) -> None:
    ctx.state.broadcast(
        DataChangedNotification(params=DataChanged(source=source, reason=reason))  # type: ignore[arg-type]
    )


async def data_inspect(ctx: RequestContext, params: DataInspectParams) -> DataInspectResult:
    root = await _root(ctx, params.session_id)
    try:
        if params.kind is not None:
            found = await _sources(ctx).inspect_database(
                _target(params), _plain(params.password), root
            )
        elif params.location is None:
            raise DataError("Say what to look at: a location, or a database with its host.")
        else:
            found = await _sources(ctx).inspect(params.location, root)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataInspectResult(
        kind=found.kind,
        files=found.files,
        tables=[wire_table(table) for table in found.tables],
        sample={name: _rows(rows) for name, rows in found.sample.items()},
        suggested_name=found.suggested_name,
        suggested_privacy=found.suggested_privacy,
        privacy_reason=found.privacy_reason,
        notes=list(found.notes),
        needs_extension=found.needs_extension,  # type: ignore[arg-type]
        url=found.url,
        server_version=found.server_version,
        warning=found.warning,
    )


def _plain(secret: Any) -> str | None:
    """The text of a ``SecretStr``, or None when there is none or it is empty."""
    value = None if secret is None else secret.get_secret_value()
    return value or None


def _target(params: DataInspectParams) -> DatabaseTarget:
    """The server ``params`` names. The address is built and read back, so it is checked."""
    if params.kind is None or not params.host or not params.database:
        raise DataError("A database needs a host and a database name.")
    raw = DatabaseTarget(
        params.kind, params.host, params.port, params.database, params.user, params.ssl_mode
    )
    return parse_url(build_url(raw))


async def _listed(ctx: RequestContext, root: Path | None, name: str) -> DataSource:
    for info in await _sources(ctx).list(root):
        if info.name == name:
            return wire_source(info)
    raise RpcCallError(INVALID_PARAMS, f"There is no source called {name}.")


async def data_add(ctx: RequestContext, params: DataAddParams) -> DataAddResult:
    from golem.data.engine import location_kind

    sources = _sources(ctx)
    scope = await get_scope(ctx, params.session_id)
    path = await config_target(ctx, params.scope, scope)
    root = None if scope.root is None else Path(scope.root)
    name = params.name
    if not re.match(DATA_SOURCE_NAME, name):
        raise RpcCallError(
            INVALID_PARAMS,
            f"{name!r} is not a source name: use letters, digits and _, starting with a letter, "
            "up to 32 characters.",
        )
    if name in DATA_RESERVED:
        raise RpcCallError(INVALID_PARAMS, f"{name} is the built-in source: pick another name.")
    if name in sources.taken_names(root):
        raise RpcCallError(INVALID_PARAMS, f"There is already a source called {name}.")
    kind = params.kind or kind_of_url(params.location)
    if kind in ("postgres", "mysql"):
        return await _add_database(ctx, params, path, root)
    if kind == "url" or (kind is None and urlsplit(params.location).scheme.lower() in _WEB):
        return await _add_url(ctx, params, path, root)
    if params.refresh is not None:
        raise RpcCallError(INVALID_PARAMS, "Only a file on the web is downloaded again.")
    if params.password is not None:
        raise RpcCallError(INVALID_PARAMS, "A file or a folder has no password.")
    place = Path(params.location).expanduser()
    kind = params.kind or await asyncio.to_thread(location_kind, str(place))
    if kind not in ("files", "sqlite", "duckdb"):
        raise RpcCallError(INVALID_PARAMS, f"golem cannot open {kind} sources yet.")
    watch = params.watch
    if "watch" not in params.model_fields_set:
        watch = kind == "files" and (
            place.is_dir() or re.search(r"[*?\[]", params.location) is not None
        )
    try:
        settings = DataSourceSettings(
            path=params.location,
            kind=kind,  # type: ignore[arg-type]
            privacy=params.privacy,
            watch=watch,
        )
    except ValidationError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc.errors()[0]["msg"])) from exc
    table: dict[str, Any] = {"path": params.location}
    if DataSourceSettings(path=params.location).resolved_kind != settings.resolved_kind:
        table["kind"] = settings.resolved_kind
    table["privacy"] = params.privacy
    if watch:
        table["watch"] = True
    try:
        await asyncio.to_thread(add_data_source, path, name, table)
    except DataExistsError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(name)
    _announce(ctx, name, "added")
    return DataAddResult(source=await _listed(ctx, root, name))


_WEB = ("http", "https")


async def _add_url(
    ctx: RequestContext, params: DataAddParams, path: Path, root: Path | None
) -> DataAddResult:
    """Add a file on the web: write the source, then download it in the background.

    The address was checked by the person (``data.url.check``) and typed by them, so there is
    no approval card. The download itself refuses what ``web_fetch`` refuses.
    """
    sources = _sources(ctx)
    name = params.name
    if params.password is not None:
        raise RpcCallError(INVALID_PARAMS, "A file on the web has no password.")
    table: dict[str, Any] = {"url": params.location.strip(), "privacy": params.privacy}
    if params.refresh not in (None, "manual"):
        table["refresh"] = params.refresh
    try:
        DataSourceSettings.model_validate({**table, "kind": "url"})
    except ValidationError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc.errors()[0]["msg"])) from exc
    try:
        await asyncio.to_thread(add_data_source, path, name, table)
    except DataExistsError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(name)
    _announce(ctx, name, "added")
    try:
        await sources.download(root, name)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataAddResult(source=await _listed(ctx, root, name))


async def _add_database(
    ctx: RequestContext, params: DataAddParams, path: Path, root: Path | None
) -> DataAddResult:
    """Add a Postgres or MySQL source. Its password goes to the user's Keychain, never a file."""
    sources = _sources(ctx)
    name = params.name
    try:
        target = parse_url(params.location)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    if params.kind is not None and params.kind != target.kind:
        raise RpcCallError(INVALID_PARAMS, f"The address is a {target.kind} address.")
    password = _plain(params.password)
    table: dict[str, Any] = {"url": build_url(target), "privacy": params.privacy}
    if password is not None:
        table["password"] = f"keychain:data/{name}"
    try:
        DataSourceSettings.model_validate({**table, "kind": target.kind})
    except ValidationError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc.errors()[0]["msg"])) from exc
    if password is not None:
        await store_secrets(ctx, {f"data/{name}": password})
    try:
        await asyncio.to_thread(add_data_source, path, name, table)
    except (DataExistsError, OSError, ValueError) as exc:
        await _drop_secret(ctx, name, password is not None)
        if isinstance(exc, DataExistsError):
            raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(name)
    _announce(ctx, name, "added")
    return DataAddResult(source=await _listed(ctx, root, name))


async def _drop_secret(ctx: RequestContext, name: str, stored: bool) -> None:
    """Delete the Keychain entry ``data/<name>`` when ``stored`` says there is one."""
    store = ctx.state.secrets
    if not stored or store is None:
        return
    try:
        await asyncio.to_thread(store.delete, f"data/{name}")
    except SecretStoreError as exc:
        raise RpcCallError(KEYCHAIN_UNAVAILABLE, str(exc)) from exc


def _find(sources: DataSources, root: Path | None, name: str) -> tuple[SourceInfo, Path]:
    """The source called ``name`` and the config file that holds it."""
    found = next((i for i in sources.snapshot(root) if i.name == name), None)
    if found is None:
        raise RpcCallError(INVALID_PARAMS, f"There is no source called {name}.")
    if found.scope == "builtin":
        raise RpcCallError(INVALID_PARAMS, "The built-in source cannot be changed or removed.")
    return found, found_path(sources, found)


def found_path(sources: DataSources, info: SourceInfo) -> Path:
    if info.scope == "project" and info.project is not None:
        return Path(info.project) / ".golem" / "config.toml"
    return sources.config_file


async def data_update(ctx: RequestContext, params: DataUpdateParams) -> DataUpdateResult:
    sources = _sources(ctx)
    root = await _root(ctx, params.session_id)
    info, path = _find(sources, root, params.name)
    changes: dict[str, Any] = {}
    if params.privacy is not None:
        changes["privacy"] = params.privacy
    if params.timeout_s is not None:
        changes["timeout_s"] = params.timeout_s
    password = _plain(params.password)
    if password is not None:
        if info.kind not in ("postgres", "mysql"):
            raise RpcCallError(INVALID_PARAMS, "A file or a folder has no password.")
        await store_secrets(ctx, {f"data/{info.name}": password})
        changes["password"] = f"keychain:data/{info.name}"
    if params.watch is not None:
        changes["watch"] = True if params.watch else None
    if params.refresh is not None:
        if info.kind not in ("url", "postgres", "mysql"):
            raise RpcCallError(
                INVALID_PARAMS, "Only a file on the web or a database snapshot is taken again."
            )
        changes["refresh"] = None if params.refresh == "manual" else params.refresh
    if params.snapshot is not None:
        if info.kind not in ("postgres", "mysql"):
            raise RpcCallError(INVALID_PARAMS, "Only a Postgres or MySQL source has a snapshot.")
        if params.snapshot and info.snapshot_taken_at is None:
            raise RpcCallError(INVALID_PARAMS, "There is no snapshot yet. Take one first.")
        changes["snapshot"] = True if params.snapshot else None
    if params.include is not None or params.exclude is not None:
        try:
            current = load_data_sources(path)[params.name].tables
        except (OSError, ValueError, KeyError) as exc:
            raise RpcCallError(INTERNAL_ERROR, f"could not read {path}: {exc}") from exc
        include = current.include if params.include is None else params.include
        exclude = current.exclude if params.exclude is None else params.exclude
        tables = {k: list(v) for k, v in (("include", include), ("exclude", exclude)) if v}
        changes["tables"] = tables or None
    try:
        await asyncio.to_thread(update_data_source, path, params.name, changes)
    except DataTableError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(params.name)
    _announce(ctx, params.name, "updated")
    return DataUpdateResult(source=await _listed(ctx, root, info.name))


async def data_remove(ctx: RequestContext, params: DataRemoveParams) -> DataRemoveResult:
    sources = _sources(ctx)
    root = await _root(ctx, params.session_id)
    info, path = _find(sources, root, params.name)
    try:
        await asyncio.to_thread(remove_data_source, path, params.name)
    except DataTableError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(params.name)
    if info.kind in ("url", "postgres", "mysql"):
        await sources.discard(params.name, None if info.project is None else Path(info.project))
    # The Keychain entry goes with its source, unless another source of that name still uses it.
    if info.in_keychain and params.name not in sources.taken_names(root):
        await _drop_secret(ctx, params.name, True)
    _announce(ctx, params.name, "removed")
    return DataRemoveResult()


async def data_url_check(ctx: RequestContext, params: DataUrlCheckParams) -> DataUrlCheckResult:
    """Read the headers of an address. A refusal is a sentence, never a download."""
    try:
        found = await _sources(ctx).check_url(params.url)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataUrlCheckResult(kind=found.kind, size=found.size, host=found.host)


async def data_refresh(ctx: RequestContext, params: DataRefreshParams) -> DataRefreshResult:
    """Start downloading a url source now. It returns at once; ``data.changed`` reports progress."""
    root = await _where(ctx, params.session_id, params.project)
    try:
        await _sources(ctx).download(root, params.source)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataRefreshResult()


async def data_download_cancel(
    ctx: RequestContext, params: DataDownloadCancelParams
) -> DataDownloadCancelResult:
    root = await _where(ctx, params.session_id, params.project)
    try:
        _sources(ctx).cancel_download(root, params.source)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataDownloadCancelResult()


async def data_snapshot_plan(
    ctx: RequestContext, params: DataSnapshotPlanParams
) -> DataSnapshotPlanResult:
    """The tables that could be copied, with the estimate of each and whether it fits the cap."""
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        found = await sources.snapshot_plan(root, params.source)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataSnapshotPlanResult(
        tables=[
            DataSnapshotTable(
                name=item.name,
                rows=item.rows,
                bytes=item.bytes,
                fits=item.fits,
                reason=item.reason,
            )
            for item in found
        ],
        cap=sources.snapshots.cap,
    )


async def data_snapshot_take(
    ctx: RequestContext, params: DataSnapshotTakeParams
) -> DataSnapshotTakeResult:
    """Start copying tables into Parquet files. It returns at once; ``data.changed`` reports."""
    root = await _where(ctx, params.session_id, params.project)
    try:
        await _sources(ctx).take_snapshot(root, params.source, params.tables)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataSnapshotTakeResult()


async def data_snapshot_delete(
    ctx: RequestContext, params: DataSnapshotDeleteParams
) -> DataSnapshotDeleteResult:
    """Delete the copies. The source reads the server again."""
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        info = next((i for i in sources.snapshot(root) if i.name == params.source), None)
        await sources.delete_snapshot(root, params.source)
        if info is not None and info.snapshot_on:
            _, path = _find(sources, root, params.source)
            await asyncio.to_thread(update_data_source, path, params.source, {"snapshot": None})
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write the config file: {exc}") from exc
    await sources.forget(params.source)
    _announce(ctx, params.source, "updated")
    return DataSnapshotDeleteResult()


async def data_extension_install(
    ctx: RequestContext, params: DataExtensionInstallParams
) -> DataExtensionInstallResult:
    try:
        await _sources(ctx).install_extension(params.name)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    _announce(ctx, None, "updated")
    return DataExtensionInstallResult()


# -- notes -------------------------------------------------------------------------------------


async def data_notes_get(ctx: RequestContext, params: DataNotesGetParams) -> DataNotesGetResult:
    """The notes of a source, null when there are none, and where they are kept."""
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        found = await sources.read_notes(root, params.source)
        path = sources.notes_path(root, params.source)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    return DataNotesGetResult(text=None if found is None else found.text, path=str(path))


async def data_notes_set(ctx: RequestContext, params: DataNotesSetParams) -> DataNotesSetResult:
    """Save the notes. Empty text deletes the file, so the built-in source gets its own back."""
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    info = next((i for i in sources.snapshot(root) if i.name == params.source), None)
    if info is None:
        raise RpcCallError(INVALID_PARAMS, f"There is no source called {params.source}.")
    if info.scope == "project" and params.session_id is not None:
        # A project folder named without a session was checked as trusted when it was resolved.
        await config_target(ctx, "project", await get_scope(ctx, params.session_id))
    if len(params.text.encode("utf-8")) > MAX_BYTES:
        raise RpcCallError(INVALID_PARAMS, TOO_LONG)
    path = sources.notes_path(root, params.source)
    try:
        await asyncio.to_thread(write_notes, path, params.text)
    except OSError as exc:
        raise RpcCallError(INTERNAL_ERROR, f"could not write {path}: {exc}") from exc
    _announce(ctx, params.source, "notes")
    return DataNotesSetResult(path=str(path))


async def _query_source(
    ctx: RequestContext, source: str, session_id: str | None, project: str | None
) -> tuple[Path | None, DataSources]:
    """The folder and sources for a change to the queries of ``source``. A project's source
    needs a trusted project, as its notes do."""
    root = await _where(ctx, session_id, project)
    sources = _sources(ctx)
    info = next((i for i in sources.snapshot(root) if i.name == source), None)
    if info is None:
        raise RpcCallError(INVALID_PARAMS, f"There is no source called {source}.")
    if info.scope == "project" and session_id is not None:
        # A project folder named without a session was checked as trusted when it was resolved.
        await config_target(ctx, "project", await get_scope(ctx, session_id))
    return root, sources


async def data_queries_save(
    ctx: RequestContext, params: DataQueriesSaveParams
) -> DataQueriesSaveResult:
    """Keep a query with its source: new, replaced by name, or renamed from ``previous_name``."""
    root, sources = await _query_source(ctx, params.source, params.session_id, params.project)
    try:
        saved = await sources.save_query(
            root,
            params.source,
            params.name,
            params.sql,
            params.description,
            replace=params.replace,
            previous_name=params.previous_name,
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    _announce(ctx, params.source, "queries")
    return DataQueriesSaveResult(query=wire_query(saved))


async def data_queries_remove(
    ctx: RequestContext, params: DataQueriesRemoveParams
) -> DataQueriesRemoveResult:
    root, sources = await _query_source(ctx, params.source, params.session_id, params.project)
    try:
        await sources.remove_query(root, params.source, params.name)
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    _announce(ctx, params.source, "queries")
    return DataQueriesRemoveResult()


async def data_notes_draft(
    ctx: RequestContext, params: DataNotesDraftParams
) -> DataNotesDraftResult:
    """A proposal for the notes, from the schema and, where allowed, sample rows. Not saved."""
    drafts = ctx.state.drafts
    if drafts is None:
        raise RpcCallError(INTERNAL_ERROR, "the daemon is not ready to draft notes yet")
    root = await _where(ctx, params.session_id, params.project)
    sources = _sources(ctx)
    try:
        info = next((i for i in sources.snapshot(root) if i.name == params.source), None)
        shows_rows = info is not None and info.privacy != "schema"
        found = await sources.describe(root, params.source, sample=DRAFT_ROWS if shows_rows else 0)
        reply, _model = await drafts.ask(
            INSTRUCTION, lambda local: build_prompt(found, local=local), "a notes draft"
        )
    except DataError as exc:
        raise RpcCallError(INVALID_PARAMS, str(exc)) from exc
    except BudgetSpent as exc:
        raise RpcCallError(BUDGET_SPENT, f"{exc}; {exc.hint}") from exc
    except ModelConfigError as exc:
        raise RpcCallError(MODEL_NOT_CONFIGURED, str(exc)) from exc
    except ModelUnreachable as exc:
        raise RpcCallError(INTERNAL_ERROR, f"{exc}; {exc.hint}") from exc
    text = clean(reply)
    if not text:
        raise RpcCallError(INVALID_PARAMS, UNUSABLE)
    return DataNotesDraftResult(text=text + "\n")
