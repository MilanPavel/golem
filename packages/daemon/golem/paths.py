"""Filesystem layout for a golem home directory."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

_HOME_ENV = "GOLEM_HOME"


@dataclass(frozen=True, slots=True)
class GolemPaths:
    """Resolved paths under a golem home directory."""

    home: Path

    @property
    def config_file(self) -> Path:
        return self.home / "config.toml"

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
        return self.home / "skills"

    @property
    def agents_dir(self) -> Path:
        return self.home / "agents"

    @property
    def workflows_dir(self) -> Path:
        return self.home / "workflows"

    @property
    def flows_dir(self) -> Path:
        return self.home / "flows"

    @property
    def evals_dir(self) -> Path:
        """One ``<id>.json`` for each helper measurement (``evals.start``)."""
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
    def cache_dir(self) -> Path:
        return self.home / "cache"

    @property
    def run_dir(self) -> Path:
        return self.home / "run"

    @property
    def socket_path(self) -> Path:
        return self.run_dir / "golem.sock"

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
            directory.mkdir(parents=True, exist_ok=True)


def resolve_paths(home: Path | None = None) -> GolemPaths:
    """Resolve the golem home.

    Precedence: explicit ``home``, then ``GOLEM_HOME``, then ``~/.golem``.
    """
    if home is not None:
        return GolemPaths(_normalize(home))
    env = os.environ.get(_HOME_ENV, "").strip()
    if env:
        return GolemPaths(_normalize(Path(env)))
    return GolemPaths(Path.home() / ".golem")


def _normalize(path: Path) -> Path:
    return path.expanduser().resolve()
