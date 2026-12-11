"""Filesystem layout for a golem home directory."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from golem.platform import Endpoint, current

_HOME_ENV = "GOLEM_HOME"
_APP_ENV = "GOLEM_APP"
_RUN_ENV = "GOLEM_RUN"


class DefinitionRootError(PermissionError):
    """A write under the definition root (``GOLEM_APP``) while it is not the state root."""


@dataclass(frozen=True, slots=True)
class GolemPaths:
    """Resolved paths of one golem, in three folders.

    * definition (``app``, ``GOLEM_APP``): what an app is, read-only when it differs from ``home``:
      ``config_file``, ``skills_dir``, ``agents_dir``, ``workflows_dir``, ``flows_dir``.
    * state (``home``, ``GOLEM_HOME``): everything golem writes: databases, data, logs, cache,
      tokens.
    * run (``run``, ``GOLEM_RUN``): the socket and the pid lock.

    With ``app`` and ``run`` unset, definition and state are ``home`` and run is ``home/run``.
    """

    home: Path
    app: Path | None = None
    run: Path | None = None

    @property
    def app_root(self) -> Path:
        """The definition root."""
        return self.app if self.app is not None else self.home

    @property
    def run_root(self) -> Path:
        """The run folder."""
        return self.run if self.run is not None else self.home / "run"

    @property
    def split(self) -> bool:
        """True when the definition root is a different folder from the state root."""
        return self.app is not None and self.app != self.home

    def definition_locked(self, path: Path) -> bool:
        """True when ``path`` is under the definition root and that root is not the state root."""
        if not self.split:
            return False
        target = _normalize(Path(path))
        return _inside(target, self.app_root) and not _inside(target, self.home)

    def guard_definition_write(self, path: Path) -> None:
        """Raise :class:`DefinitionRootError` naming ``path`` when golem may not write it."""
        if self.definition_locked(path):
            raise DefinitionRootError(
                f"{path} is under the definition folder {self.app_root} (GOLEM_APP), which "
                f"golem never writes when it differs from the state folder {self.home} "
                "(GOLEM_HOME); change it in the app's files and deploy them again"
            )

    @property
    def config_file(self) -> Path:
        return self.app_root / "config.toml"

    @property
    def database_file(self) -> Path:
        return self.home / "golem.db"

    @property
    def checkpoints_file(self) -> Path:
        return self.home / "checkpoints.db"

    @property
    def memory_file(self) -> Path:
        return self.home / "memory.db"

    @property
    def skills_dir(self) -> Path:
        return self.app_root / "skills"

    @property
    def agents_dir(self) -> Path:
        return self.app_root / "agents"

    @property
    def workflows_dir(self) -> Path:
        return self.app_root / "workflows"

    @property
    def measure_dir(self) -> Path:
        """One ``NAME.toml`` for each Measure set of the app (``golem serve measure``)."""
        return self.app_root / "measure"

    @property
    def flows_dir(self) -> Path:
        return self.app_root / "flows"

    @property
    def evals_dir(self) -> Path:
        """One ``<id>.json`` for each helper measurement (``evals.start``): state."""
        return self.evals_state_dir

    @property
    def evals_state_dir(self) -> Path:
        """Where Measure job records live: always under the state root (``<home>/evals``)."""
        return self.home / "evals"

    @property
    def copies_dir(self) -> Path:
        """One git copy of a folder for each helper that edits files (``coding/copies.py``)."""
        return self.home / "copies"

    @property
    def data_dir(self) -> Path:
        """What the data engine keeps: its DuckDB extensions and scratch space."""
        return self.home / "data"

    @property
    def data_extensions_dir(self) -> Path:
        """DuckDB extensions, installed once. A query never downloads one."""
        return self.data_dir / "extensions"

    @property
    def data_results_dir(self) -> Path:
        """One ``<result_id>.parquet`` for each query result the data tools kept."""
        return self.data_dir / "results"

    @property
    def data_downloads_dir(self) -> Path:
        """One folder for each url source: its downloaded copy and ``download.json``."""
        return self.data_dir / "downloads"

    @property
    def data_snapshots_dir(self) -> Path:
        """One folder for each database source with a snapshot: its Parquet files and a record."""
        return self.data_dir / "snapshots"

    @property
    def data_temp_dir(self) -> Path:
        """Where a query that outgrows its memory limit spills."""
        return self.data_dir / "tmp"

    @property
    def files_dir(self) -> Path:
        """The bytes of the pictures and files, one ``ab/<sha256>`` each (``store/files.py``).

        Next to ``golem.db``, whose ``files`` table names them."""
        return self.home / "files"

    @property
    def logs_dir(self) -> Path:
        return self.home / "logs"

    @property
    def log_file(self) -> Path:
        return self.logs_dir / "golem.jsonl"

    @property
    def ollama_log_file(self) -> Path:
        """What an ``ollama serve`` that golem started prints."""
        return self.logs_dir / "ollama.log"

    @property
    def omlx_log_file(self) -> Path:
        """What an ``omlx serve`` that golem started prints."""
        return self.logs_dir / "omlx.log"

    @property
    def cache_dir(self) -> Path:
        return self.home / "cache"

    @property
    def run_dir(self) -> Path:
        return self.run_root

    @property
    def socket_path(self) -> Path:
        return self.run_dir / "golem.sock"

    @property
    def endpoint(self) -> Endpoint:
        """Where this daemon listens, as the current platform names it."""
        return current().endpoint(self.socket_path)

    @property
    def pid_file(self) -> Path:
        return self.run_dir / "golem.pid"

    def ensure_layout(self) -> None:
        """Create the directories the daemon expects. Existing files stay in place."""
        self.home.mkdir(parents=True, exist_ok=True)
        for directory in (
            self.skills_dir,
            self.flows_dir,
            self.evals_dir,
            self.logs_dir,
            self.run_dir,
            self.cache_dir,
        ):
            if not self.definition_locked(directory):  # the definition root is read-only
                directory.mkdir(parents=True, exist_ok=True)


def resolve_paths(home: Path | None = None) -> GolemPaths:
    """Resolve the golem folders.

    Home: explicit ``home``, then ``GOLEM_HOME``, then the platform's default (``~/.golem``, or
    ``%LOCALAPPDATA%\\golem`` on Windows). Definition root: ``GOLEM_APP``, else home. Run folder:
    ``GOLEM_RUN``, else ``<home>/run``.
    """
    env = os.environ.get(_HOME_ENV, "").strip()
    if home is not None:
        root = _normalize(home)
    elif env:
        root = _normalize(Path(env))
    else:
        root = current().default_home()
    app = _env_path(_APP_ENV)
    return GolemPaths(root, None if app == root else app, _env_path(_RUN_ENV))


_bound: GolemPaths | None = None


def bind_paths(paths: GolemPaths | None) -> None:
    """Make ``paths`` the folders of the running daemon: the low-level writers guard against
    them instead of re-reading the environment. ``None`` unbinds."""
    global _bound
    _bound = paths


def guard_definition_write(path: Path, paths: GolemPaths | None = None) -> None:
    """Refuse a write to ``path`` under the definition root.

    ``paths`` defaults to the running daemon's own (:func:`bind_paths`), else the environment.
    """
    _paths_or_default(paths).guard_definition_write(path)


def definition_locked(path: Path, paths: GolemPaths | None = None) -> bool:
    return _paths_or_default(paths).definition_locked(path)


def _paths_or_default(paths: GolemPaths | None) -> GolemPaths:
    if paths is not None:
        return paths
    return _bound if _bound is not None else resolve_paths()


def _env_path(name: str) -> Path | None:
    value = os.environ.get(name, "").strip()
    return _normalize(Path(value)) if value else None


def _inside(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def _normalize(path: Path) -> Path:
    return path.expanduser().resolve()
