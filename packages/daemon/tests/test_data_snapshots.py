"""Snapshots of database sources: copy tables into Parquet files and read them back.

No server is needed. The engine attaches a DuckDB file where the scanner would attach a Postgres
server (the stand-in of ``test_data_databases``), and a worker that runs in this process stands
where the worker process stands. The live tests at the end run only with ``GOLEM_TEST_PG_URL`` or
``GOLEM_TEST_MYSQL_URL`` set and the extension installed, and they only read.
"""
# pyright: reportPrivateUsage=false

from __future__ import annotations

import asyncio
import os
import threading
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from urllib.parse import unquote, urlsplit

import duckdb
import pytest
from pydantic import ValidationError
from test_server import HELLO, RpcClient, error_code, rpc_result, start_daemon, stop_daemon

from golem.config import DataSettings, DataSourceSettings
from golem.data import engine
from golem.data import snapshot as snap
from golem.data.client import DataWorker
from golem.data.database import DatabaseTarget
from golem.data.download import parse_size
from golem.data.engine import Limits, Source, extension_installed
from golem.data.sources import DataSources
from golem.data.tools import snapshot_line
from golem.data.types import DataError, SourceSpec
from golem.paths import GolemPaths
from golem.secrets import MemorySecrets
from golem.server.data_rpc import wire_source
from golem.server.dispatcher import INVALID_PARAMS

PASSWORD = "s3cr3t"
NOW = datetime(2026, 11, 29, 14, 2, tzinfo=UTC)
URL = "postgres://golem_ro@db.example.com:5432/shop"

STAND_IN = """
create macro postgres_query(d, q) as table
select * from (
  select 'PostgreSQL 17.2 on aarch64' as a, null::varchar as b, null::bigint as c
    where q like 'select version%'
  union all select 'public', 'orders', 3 where q like '%reltuples%'
  union all select 'app', 'invoices', 2 where q like '%reltuples%'
  union all select 'app', 'big', 40000000 where q like '%reltuples%'
  union all select '0', null, null where q like '%has_table_privilege%'
)
"""


@pytest.fixture
def database(tmp_path: Path) -> Path:
    path = tmp_path / "server.duckdb"
    connection = duckdb.connect(str(path))
    connection.execute("create schema public; create schema app")
    connection.execute("create table public.orders (id integer, total double)")
    connection.execute("insert into public.orders values (1, 10), (2, 32.5), (3, 7)")
    connection.execute("create table app.invoices (n integer, who varchar)")
    connection.execute("insert into app.invoices values (1, 'ada'), (2, 'bob')")
    connection.execute("create table app.big (n integer)")
    connection.execute("create view public.cheap as select * from public.orders where total < 20")
    connection.close()
    return path


class Server:
    """The stand-in's switch: reachable or not."""

    def __init__(self, database: Path) -> None:
        self.database = database
        self.reachable = True
        self.attached = 0


@pytest.fixture
def server(database: Path, monkeypatch: pytest.MonkeyPatch) -> Server:
    """Attach ``database`` where the scanner would attach a server."""
    found = Server(database)

    def attach(connection: Any, spec: SourceSpec, target: DatabaseTarget) -> None:
        del target
        if not found.reachable:
            raise DataError("Cannot connect to the postgres database at db.example.com: refused")
        found.attached += 1
        connection.execute(f"attach '{found.database}' as src (read_only)")
        connection.execute(STAND_IN)
        assert spec.password == PASSWORD

    monkeypatch.setattr(engine, "attach_server", attach)

    def load(connection: Any, extension: str, file: str, limits: Limits) -> None:
        del connection, extension, file, limits

    monkeypatch.setattr(Source, "_load_on", staticmethod(load))
    return found


def _open(tmp_path: Path, *, snapshot: tuple[tuple[str, str], ...] = ()) -> Source:
    spec = SourceSpec("shop", "postgres", URL, PASSWORD, snapshot=snapshot)
    return Source(spec, Limits(extension_dir=tmp_path / "ext", temp_dir=tmp_path / "tmp"))


# -- the plan and the cap ---------------------------------------------------------------------


def test_the_estimate_comes_from_the_row_count_and_the_column_types() -> None:
    assert snap.estimate(None, ["INTEGER"]) is None
    assert snap.estimate(1_000, ["INTEGER", "DOUBLE"]) == 1_000 * 12 // 2
    assert snap.estimate(1_000, ["VARCHAR(20)", "DECIMAL(10,2)"]) == 1_000 * 32 // 2
    assert snap.estimate(0, []) == 0


def test_a_table_over_the_cap_does_not_fit_and_says_why() -> None:
    cap = parse_size("2GB")
    big = snap.candidate("events", 310_000_000, ["BIGINT"] * 5, cap)
    assert not big.fits and big.reason == "too big for a snapshot at the 2 GB cap"
    small = snap.candidate("customers", 48_000, ["INTEGER", "VARCHAR"], cap)
    assert small.fits and small.reason is None and small.bytes == 48_000 * 28 // 2
    unknown = snap.candidate("view_like", None, ["INTEGER"], cap)
    assert unknown.fits and unknown.bytes is None


def test_the_engine_lists_the_tables_with_estimates_and_types_and_no_views(
    tmp_path: Path, server: Server
) -> None:
    plan = {t["name"]: t for t in _open(tmp_path).snapshot_plan()}
    assert set(plan) == {"orders", "app.invoices", "app.big"}
    assert plan["orders"]["rows"] == 3 and plan["orders"]["types"] == ["INTEGER", "DOUBLE"]
    assert plan["app.big"]["rows"] == 40_000_000


def test_a_file_source_has_no_snapshot(tmp_path: Path) -> None:
    (tmp_path / "a.csv").write_text("x\n1\n", encoding="utf-8")
    source = Source(SourceSpec("files", "files", str(tmp_path / "a.csv")), Limits())
    with pytest.raises(DataError, match="Only a database source"):
        source.snapshot_plan()


def test_a_snapshot_is_a_setting_of_a_database_only() -> None:
    assert DataSourceSettings(url=URL, snapshot=True, refresh="daily").snapshot
    with pytest.raises(ValidationError, match="snapshot is for a Postgres or MySQL"):
        DataSourceSettings(path="/tmp/a.csv", snapshot=True)
    with pytest.raises(ValidationError, match="refresh is for a file on the web"):
        DataSourceSettings(path="/tmp/a.csv", refresh="daily")


# -- the files ----------------------------------------------------------------------------------


def test_a_copy_is_written_where_the_daemon_says_and_nowhere_else(
    tmp_path: Path, server: Server
) -> None:
    source = _open(tmp_path)
    target = tmp_path / "out" / "orders.parquet"
    target.parent.mkdir()
    assert source.snapshot_table("orders", target) == {"rows": 3}
    assert duckdb.sql(f"select count(*) from read_parquet('{target}')").fetchone() == (3,)
    assert [p.name for p in target.parent.iterdir()] == ["orders.parquet"]
    with pytest.raises(DataError, match="There is no table called cheap to copy"):
        source.snapshot_table("cheap", tmp_path / "out" / "cheap.parquet")
    with pytest.raises(DataError, match="There is no table called nope to copy"):
        source.snapshot_table("nope", tmp_path / "out" / "nope.parquet")


def test_the_copy_connection_is_locked_and_may_write_one_file(
    tmp_path: Path, server: Server
) -> None:
    source = _open(tmp_path)
    target = tmp_path / "orders.parquet"
    con = source.copy_connection(target)
    try:

        def setting(name: str) -> str:
            row = con.execute(f"select current_setting('{name}')").fetchone()
            return str(row[0])

        assert setting("enable_external_access").lower() == "false"
        assert setting("lock_configuration").lower() == "true"
        assert target.as_posix() in setting("allowed_paths")  # DuckDB spells paths with /
        # ... and nothing else: not another file, not a setting, not another database.
        other = tmp_path / "elsewhere.parquet"
        for sql in [
            f"copy (select 1) to '{other}' (format parquet)",
            "set enable_external_access = true",
            "set allowed_paths = []",
            "set lock_configuration = false",
            f"attach '{tmp_path / 'x.db'}' as x",
            "install httpfs",
        ]:
            with pytest.raises(duckdb.Error):
                con.execute(sql)
        assert not other.exists()
    finally:
        con.close()


def test_a_source_that_reads_a_snapshot_stays_locked(tmp_path: Path, server: Server) -> None:
    file = tmp_path / "orders.parquet"
    _open(tmp_path).snapshot_table("orders", file)
    source = _open(tmp_path, snapshot=(("orders", str(file)),))
    cursor = source.cursor()
    try:
        row = cursor.execute("select current_setting('enable_external_access')").fetchone()
        assert row == (False,) or str(row[0]).lower().lower() == "false"
        allowed = cursor.execute("select current_setting('allowed_paths')").fetchone()
        assert allowed is not None and file.resolve().as_posix() in str(allowed[0])
        for sql in [
            "set enable_external_access = true",
            "set allowed_paths = []",
            f"copy (select 1) to '{tmp_path / 'leak.parquet'}' (format parquet)",
            f"select * from read_parquet('{tmp_path / 'server.duckdb'}')",
        ]:
            with pytest.raises(duckdb.Error):
                cursor.execute(sql)
    finally:
        cursor.close()
    assert not (tmp_path / "leak.parquet").exists()


def test_a_source_reads_copied_tables_from_files_and_the_others_live(
    tmp_path: Path, server: Server
) -> None:
    file = tmp_path / "orders.parquet"
    _open(tmp_path).snapshot_table("orders", file)
    # The server changes after the copy.
    writer = duckdb.connect(str(server.database))
    writer.execute("insert into public.orders values (4, 99)")
    writer.execute("insert into app.big values (1), (2)")
    writer.close()
    source = _open(tmp_path, snapshot=(("orders", str(file)),))
    tables = {t["name"]: t for t in source.tables()}
    assert {n: t["live"] for n, t in tables.items()} == {
        "orders": False,
        "cheap": True,
        "app.big": True,
        "app.invoices": True,
    }
    assert tables["orders"]["rows"] == 3  # counted in the file, not estimated
    assert source.query("select count(*) from orders", 10)["rows"] == [[3]]
    assert source.query("select count(*) from app.big", 10)["rows"] == [[2]]
    joined = "select o.id, i.who from orders o join app.invoices i on i.n = o.id order by 1"
    assert source.query(joined, 10)["rows"] == [[1, "ada"], [2, "bob"]]
    assert source.describe("orders")["rows"] == 3
    assert [c["name"] for c in source.describe("app.big")["columns"]] == ["n"]
    shown = source.browse("orders", {"limit": 10})
    assert shown["total_rows"] == 3


def test_with_the_server_unreachable_the_copied_tables_still_work(
    tmp_path: Path, server: Server
) -> None:
    files: dict[str, Path] = {}
    for table in ("orders", "app.invoices"):
        files[table] = tmp_path / f"{table}.parquet"
        _open(tmp_path).snapshot_table(table, files[table])
    server.reachable = False
    source = _open(tmp_path, snapshot=tuple((t, str(p)) for t, p in files.items()))
    assert "refused" in source.info["offline"]
    assert [t["name"] for t in source.tables()] == ["app.invoices", "orders"]
    assert source.query("select count(*) from orders", 10)["rows"] == [[3]]
    assert source.query("select who from app.invoices order by n", 10)["rows"] == [["ada"], ["bob"]]
    with pytest.raises(DataError, match="cannot reach the server"):
        source.snapshot_plan()


# -- the daemon side ----------------------------------------------------------------------------


class InProcessWorker(DataWorker):
    """Runs the engine in this process, where the worker process would run it."""

    def __init__(self, paths: GolemPaths) -> None:
        super().__init__(DataSettings(), paths)
        self.opened: dict[str, Source] = {}
        self.copying: dict[str, duckdb.DuckDBPyConnection] = {}
        self.cancelled: set[str] = set()
        self.before_copy: threading.Event | None = None
        self.entered = threading.Event()
        self.fail_on: str | None = None
        self.copied: list[str] = []

    async def attach(self, spec: SourceSpec) -> list[dict[str, Any]]:
        limits = Limits(extension_dir=self._paths.data_extensions_dir)
        source = await asyncio.to_thread(Source, spec, limits)
        self.opened[spec.name] = source
        self._info[spec.name] = source.info
        return source.tables()

    async def detach(self, name: str) -> None:
        source = self.opened.pop(name, None)
        self._info.pop(name, None)
        if source is not None:
            source.close()

    async def describe(self, source: str, table: str) -> dict[str, Any]:
        return self.opened[source].describe(table)

    async def query(
        self,
        source: str,
        sql: str,
        limit: int | None = None,
        *,
        result_id: str | None = None,
        store: Path | None = None,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self.opened[source].query, sql, limit or 1000)

    async def snapshot_plan(self, source: str) -> list[dict[str, Any]]:
        return self.opened[source].snapshot_plan()

    async def snapshot_table(self, source: str, table: str, path: Path, *, tag: str) -> int:
        def run() -> int:
            if table == self.fail_on:
                raise DataError("Cannot copy: the server went away")
            self.entered.set()
            if self.before_copy is not None:
                self.before_copy.wait(5)
            if tag in self.cancelled:
                raise DataError("The snapshot was cancelled.")
            self.copied.append(table)
            return int(self.opened[source].snapshot_table(table, path)["rows"])

        return await asyncio.to_thread(run)

    async def cancel(self, result_id: str) -> bool:
        self.cancelled.add(result_id)
        if self.before_copy is not None:
            self.before_copy.set()
        return True

    async def close(self) -> None:
        for source in self.opened.values():
            source.close()


@pytest.fixture
def paths(tmp_path: Path) -> GolemPaths:
    found = GolemPaths(tmp_path / "home")
    found.ensure_layout()
    marker = found.data_extensions_dir / "v1" / "postgres_scanner.duckdb_extension"
    marker.parent.mkdir(parents=True)
    marker.write_text("x")
    return found


@pytest.fixture
async def sources(paths: GolemPaths, server: Server) -> AsyncIterator[DataSources]:
    worker = InProcessWorker(paths)
    found = DataSources(worker, paths, max_download=parse_size("2GB"))
    found.secrets = MemorySecrets({"data/shop": PASSWORD})
    found.snapshots.now = lambda: NOW
    yield found
    await found.close()


def _config(paths: GolemPaths, extra: str = "") -> None:
    paths.config_file.write_text(
        f'[data.shop]\nurl = "{URL}"\npassword = "keychain:data/shop"\nprivacy = "open"\n{extra}',
        encoding="utf-8",
    )


async def _settle(sources: DataSources) -> None:
    while any(job.task for job in sources.snapshots._jobs.values()):
        tasks = [j.task for j in sources.snapshots._jobs.values() if j.task]
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.sleep(0)
    await asyncio.sleep(0.05)


def _info(sources: DataSources) -> Any:
    return next(i for i in sources.snapshot(None) if i.name == "shop")


def _folder(paths: GolemPaths) -> Path:
    return paths.data_snapshots_dir / "shop"


async def _take(sources: DataSources, tables: list[str] | None = None) -> None:
    await sources.take_snapshot(None, "shop", tables)
    await _settle(sources)


async def test_the_plan_lists_the_tables_with_their_size_and_whether_they_fit(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    plan = {c.name: c for c in await sources.snapshot_plan(None, "shop")}
    assert plan["orders"].bytes == 3 * 12 // 2 and plan["orders"].fits
    assert plan["app.big"].rows == 40_000_000 and plan["app.big"].fits
    sources.snapshots.cap = 1_000_000
    plan = {c.name: c for c in await sources.snapshot_plan(None, "shop")}
    assert not plan["app.big"].fits
    assert plan["app.big"].reason == "too big for a snapshot at the 1 MB cap"
    with pytest.raises(DataError, match=r"app\.big is too big for a snapshot"):
        await sources.take_snapshot(None, "shop", ["orders", "app.big"])
    assert not _folder(paths).exists()


async def test_take_writes_the_files_and_records_them(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    seen: list[tuple[int | None, str | None]] = []
    sources.changed = lambda _name, reason: seen.append(
        (job.done, job.table)
        if reason == "progress" and (job := sources.snapshots.job("shop"))
        else (None, None)
    )
    await _take(sources, ["orders", "app.invoices"])
    folder = _folder(paths)
    assert sorted(p.name for p in folder.iterdir()) == [
        "app.invoices.parquet",
        "orders.parquet",
        "snapshot.json",
    ]
    meta = snap.read_meta(folder)
    assert meta is not None and meta.taken_at == NOW.isoformat()
    assert [(t.name, t.rows) for t in meta.tables] == [("orders", 3), ("app.invoices", 2)]
    assert meta.bytes == sum((folder / t.file).stat().st_size for t in meta.tables) > 0
    info = _info(sources)
    assert info.snapshot_taken_at == NOW.isoformat()
    assert info.snapshot_on is True  # the first snapshot is read from then on
    assert info.snapshot_tables == ("orders", "app.invoices") and info.snapshot_bytes == meta.bytes
    assert info.snapshot_done is None and info.snapshot_error is None
    assert (0, "orders") in seen and (1, "app.invoices") in seen  # progress, per table
    assert not snap.staging(folder).exists()


async def test_snapshot_on_reads_the_copies_and_marks_the_live_tables(
    sources: DataSources, paths: GolemPaths, server: Server
) -> None:
    _config(paths)
    await _take(sources, ["orders", "app.invoices"])
    writer = duckdb.connect(str(server.database))
    writer.execute("insert into public.orders values (4, 99)")
    writer.close()
    _config(paths, "snapshot = true\n")
    await sources.forget("shop")
    info = _info(sources)
    assert info.snapshot_on is True
    found = await sources.describe(None, "shop")
    live = {t.name: t.live for t in found.tables}
    assert live == {"orders": False, "app.invoices": False, "app.big": True, "cheap": True}
    assert (await sources.query(None, "shop", "select count(*) from orders")).rows == [[3]]
    assert (await sources.query(None, "shop", "select count(*) from app.big")).rows == [[0]]
    line = snapshot_line(found)
    assert line == (
        "rows from a snapshot taken 29 Nov 14:02; "
        "live tables (read from the server now): app.big, cheap"
    )
    # Off: the same files stay and the source reads the server again.
    _config(paths)
    await sources.forget("shop")
    assert (await sources.query(None, "shop", "select count(*) from orders")).rows == [[4]]
    assert _info(sources).snapshot_taken_at == NOW.isoformat() and not _info(sources).snapshot_on
    assert snapshot_line(await sources.describe(None, "shop")) is None


async def test_with_the_server_down_a_source_on_its_snapshot_still_opens(
    sources: DataSources, paths: GolemPaths, server: Server
) -> None:
    _config(paths)
    await _take(sources, ["orders"])
    server.reachable = False
    _config(paths, "snapshot = true\n")
    await sources.forget("shop")
    assert (await sources.query(None, "shop", "select count(*) from orders")).rows == [[3]]
    info = _info(sources)
    assert info.status == "ready" and info.snapshot_error is not None
    assert "only the tables in the snapshot work" in info.snapshot_error


async def test_a_snapshot_whose_files_are_gone_reads_the_server_and_says_so(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths, "snapshot = true\n")
    found = await sources.describe(None, "shop")
    assert {t.live for t in found.tables} == {False}
    assert _info(sources).warning == "The snapshot is gone, so this source reads the server."


async def test_taking_again_replaces_the_files_whole_or_not_at_all(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    await _take(sources, ["orders", "app.invoices"])
    folder = _folder(paths)
    before = {p.name: p.read_bytes() for p in folder.iterdir()}
    worker = sources.worker
    assert isinstance(worker, InProcessWorker)
    worker.fail_on = "app.invoices"
    await _take(sources)  # the same tables again; the second one fails
    assert {p.name: p.read_bytes() for p in folder.iterdir()} == before
    assert not snap.staging(folder).exists()
    error = _info(sources).snapshot_error
    assert error == (
        "The snapshot failed at 14:02: Cannot copy: the server went away. "
        "Showing the snapshot from today 14:02."
    )
    worker.fail_on = None
    sources.snapshots.now = lambda: NOW + timedelta(hours=1)
    await _take(sources, ["orders"])
    assert _info(sources).snapshot_tables == ("orders",)
    assert _info(sources).snapshot_error is None
    assert sorted(p.name for p in folder.iterdir()) == ["orders.parquet", "snapshot.json"]
    assert not folder.with_name("shop.old").exists()


async def test_cancel_removes_the_temporary_files_and_keeps_the_old_snapshot(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    await _take(sources, ["orders"])
    folder = _folder(paths)
    before = {p.name: p.read_bytes() for p in folder.iterdir()}
    worker = sources.worker
    assert isinstance(worker, InProcessWorker)
    worker.entered.clear()
    worker.before_copy = threading.Event()
    await sources.take_snapshot(None, "shop", ["orders", "app.invoices"])
    await asyncio.to_thread(worker.entered.wait, 5)
    assert _info(sources).snapshot_total == 2
    assert sources.cancel_download(None, "shop") is True
    await _settle(sources)
    assert not snap.staging(folder).exists()
    assert {p.name: p.read_bytes() for p in folder.iterdir()} == before
    assert _info(sources).snapshot_error is None
    assert sources.cancel_download(None, "shop") is False


async def test_a_cancelled_first_snapshot_leaves_no_folder(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    worker = sources.worker
    assert isinstance(worker, InProcessWorker)
    worker.before_copy = threading.Event()
    await sources.take_snapshot(None, "shop", ["orders"])
    await asyncio.to_thread(worker.entered.wait, 5)
    sources.cancel_download(None, "shop")
    await _settle(sources)
    assert not _folder(paths).exists() and not snap.staging(_folder(paths)).exists()
    assert _info(sources).snapshot_taken_at is None


async def test_delete_removes_the_files_and_removing_the_source_does_too(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    await _take(sources, ["orders"])
    assert _folder(paths).is_dir()
    await sources.delete_snapshot(None, "shop")
    assert not _folder(paths).exists() and _info(sources).snapshot_taken_at is None
    await _take(sources, ["orders"])
    assert _folder(paths).is_dir()
    await sources.discard("shop")
    assert not _folder(paths).exists()


async def test_a_retake_with_no_tables_named_takes_the_last_ones_again(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    await _take(sources, ["app.invoices"])
    sources.snapshots.now = lambda: NOW + timedelta(days=1)
    await _take(sources, None)
    info = _info(sources)
    assert info.snapshot_tables == ("app.invoices",)
    assert info.snapshot_taken_at == (NOW + timedelta(days=1)).isoformat()
    await sources.delete_snapshot(None, "shop")
    await _take(sources, None)  # no snapshot yet: every table that fits
    assert set(_info(sources).snapshot_tables) == {"orders", "app.invoices", "app.big"}


async def test_a_selection_over_the_cap_together_is_refused_with_the_sum(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths)
    sources.snapshots.cap = 100_000_000
    with pytest.raises(DataError, match=r"Together these tables come to about .* over the"):
        await sources.take_snapshot(None, "shop", ["app.big", "app.big"])
    with pytest.raises(DataError, match="Pick at least one table"):
        await sources.take_snapshot(None, "shop", [])


async def test_a_file_source_is_not_snapshotted(sources: DataSources, paths: GolemPaths) -> None:
    (paths.home / "a.csv").write_text("x\n1\n", encoding="utf-8")
    paths.config_file.write_text(
        f'[data.notes]\npath = "{(paths.home / "a.csv").as_posix()}"\n', encoding="utf-8"
    )
    with pytest.raises(DataError, match="is not a Postgres or MySQL source"):
        await sources.snapshot_plan(None, "notes")


async def test_refresh_takes_a_snapshot_again_when_it_is_due(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths, 'refresh = "daily"\n')
    assert await sources.refresh_due() == []  # no snapshot yet: nothing to retake
    await _take(sources, ["orders"])
    sources.snapshots.now = lambda: NOW + timedelta(hours=5)
    assert await sources.refresh_due() == []
    later = NOW + timedelta(days=1, minutes=1)
    sources.snapshots.now = lambda: later
    assert await sources.refresh_due() == ["shop"]
    await _settle(sources)
    assert _info(sources).snapshot_taken_at == later.isoformat()
    assert _info(sources).refresh == "daily"


async def test_a_failed_retake_is_not_tried_again_until_the_next_period(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths, 'refresh = "daily"\n')
    await _take(sources, ["orders"])
    worker = sources.worker
    assert isinstance(worker, InProcessWorker)
    worker.fail_on = "orders"
    sources.snapshots.now = lambda: NOW + timedelta(days=1, minutes=1)
    assert await sources.refresh_due() == ["shop"]
    await _settle(sources)
    assert "went away" in (_info(sources).snapshot_error or "")
    sources.snapshots.now = lambda: NOW + timedelta(days=1, hours=2)
    assert await sources.refresh_due() == []


# -- the wire -----------------------------------------------------------------------------------


async def test_the_wire_source_carries_the_snapshot_and_the_live_marks(
    sources: DataSources, paths: GolemPaths
) -> None:
    _config(paths, "refresh = 'weekly'\n".replace("'", '"'))
    await _take(sources, ["orders"])
    wired = wire_source(_info(sources))
    assert wired.refresh == "weekly"
    assert wired.snapshot is not None
    assert (wired.snapshot.on, wired.snapshot.tables) == (True, ["orders"])
    assert wired.snapshot.taken_at == NOW.isoformat() and wired.snapshot.bytes > 0
    assert wired.snapshot.taking_total is None and wired.snapshot.error is None


async def test_the_rpc_methods_guard_what_has_no_snapshot(short_home: Path) -> None:
    app, task = await start_daemon(short_home, secrets=MemorySecrets())
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        added = {"name": "shop", "location": URL, "privacy": "schema", "scope": "user"}
        rpc_result(await client.call("data.add", added))
        reply = await client.call("data.update", {"name": "shop", "snapshot": True})
        assert error_code(reply) == INVALID_PARAMS
        assert "There is no snapshot yet" in str(reply)
        updated = rpc_result(await client.call("data.update", {"name": "shop", "refresh": "daily"}))
        source = cast("dict[str, Any]", updated["source"])
        assert source["refresh"] == "daily" and source["snapshot"] is None
        assert rpc_result(await client.call("data.snapshot.delete", {"source": "shop"})) == {}
        bad = await client.call("data.snapshot.take", {"source": "shop", "tables": []})
        assert error_code(bad) == INVALID_PARAMS
        (short_home / "a.csv").write_text("x\n1\n", encoding="utf-8")
        files = {"name": "notes", "location": str(short_home / "a.csv"), "privacy": "open"}
        rpc_result(await client.call("data.add", {**files, "scope": "user"}))
        for method in ("data.snapshot.plan", "data.snapshot.take", "data.snapshot.delete"):
            reply = await client.call(method, {"source": "notes"})
            assert error_code(reply) == INVALID_PARAMS and "not a Postgres or MySQL" in str(reply)
        reply = await client.call("data.update", {"name": "notes", "snapshot": True})
        assert error_code(reply) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


# -- live servers -----------------------------------------------------------------------------


def _live(variable: str, kind: str) -> Source | None:
    url = os.environ.get(variable)
    if not url:
        return None
    parts = urlsplit(url)
    password = unquote(parts.password) if parts.password else None
    host = parts.hostname or "localhost"
    port = f":{parts.port}" if parts.port else ""
    user = f"{unquote(parts.username)}@" if parts.username else ""
    directory = Path(
        os.environ.get("GOLEM_TEST_EXTENSION_DIR", "~/.golem/data/extensions")
    ).expanduser()
    if not extension_installed(directory, kind):
        return None
    spec = SourceSpec("live", kind, f"{parts.scheme}://{user}{host}{port}{parts.path}", password)  # type: ignore[arg-type]
    return Source(spec, Limits(extension_dir=directory))


LIVE = [("GOLEM_TEST_PG_URL", "postgres"), ("GOLEM_TEST_MYSQL_URL", "mysql")]


@pytest.fixture(params=LIVE, ids=[kind for _, kind in LIVE])
def live(request: pytest.FixtureRequest) -> Iterator[Source]:
    variable, kind = request.param
    found = _live(variable, kind)
    if found is None:
        pytest.skip(f"{variable} is not set, or the {kind} extension is not installed")
    yield found
    found.close()


def test_live_the_plan_lists_tables_and_a_copy_is_read_back(live: Source, tmp_path: Path) -> None:
    """Only reads the server: the copy goes to a file under ``tmp_path``."""
    plan = live.snapshot_plan()
    small = [t for t in plan if t["rows"] is not None and 0 < t["rows"] < 10_000]
    if not small:
        pytest.skip("the server has no small table to copy")
    table = small[0]["name"]
    target = tmp_path / "copy.parquet"
    answer = live.snapshot_table(table, target)
    count = duckdb.sql(f"select count(*) from read_parquet('{target}')").fetchone()
    assert count is not None and count[0] == answer["rows"]
