import os
import shutil
import sys
import tempfile
import uuid
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any

import pytest

from golem.store.database import Database


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Skip the tests marked ``posix_only`` on Windows, saying why."""
    if sys.platform != "win32":
        return
    for item in items:
        marker = item.get_closest_marker("posix_only")
        if marker is not None:
            reason = str(marker.kwargs.get("reason") or "needs POSIX")
            item.add_marker(pytest.mark.skip(reason=f"not on Windows: {reason}"))


@pytest.fixture(autouse=True)
def _private_omlx(
    monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """oMLX's folder is a temporary one, so no test reads or writes this Mac's oMLX settings."""
    monkeypatch.setenv("OMLX_BASE_PATH", str(tmp_path_factory.mktemp("omlx")))


@pytest.fixture(autouse=True)
def _clear_golem_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GOLEM_HOME", raising=False)
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.delenv("GOLEM_APP", raising=False)
    monkeypatch.delenv("GOLEM_RUN", raising=False)
    monkeypatch.delenv("GOLEM_LOG_LEVEL", raising=False)
    monkeypatch.delenv("GOLEM_MODEL_PROFILE", raising=False)
    monkeypatch.delenv("GOLEM_MODEL_PROVIDER", raising=False)
    monkeypatch.delenv("GOLEM_MODEL_NAME", raising=False)
    monkeypatch.delenv("GOLEM_MODEL_BASE_URL", raising=False)
    monkeypatch.delenv("GOLEM_SESSION_TITLES", raising=False)


@pytest.fixture(autouse=True)
def _write_text_keeps_newlines(monkeypatch: pytest.MonkeyPatch) -> None:
    """On Windows, ``Path.write_text`` writes LF like POSIX, so a test compares what it wrote."""
    if sys.platform != "win32":
        return
    original = Path.write_text

    def write_text(
        self: Path,
        data: str,
        encoding: str | None = None,
        errors: str | None = None,
        newline: str | None = "\n",
    ) -> int:
        return original(self, data, encoding=encoding, errors=errors, newline=newline)

    monkeypatch.setattr(Path, "write_text", write_text)


@pytest.fixture(autouse=True)
def _home_follows_home_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    """On Windows, ``Path.home()`` and ``~`` follow USERPROFILE; the tests set HOME, as on POSIX."""
    if sys.platform != "win32":
        return
    original = os.path.expanduser

    def home_dir() -> Path:
        return Path(os.environ.get("HOME") or os.environ.get("USERPROFILE") or original("~"))

    def expanduser(path: str | os.PathLike[str]) -> str:
        text = os.fspath(path)
        home = os.environ.get("HOME")
        if home and text[:1] == "~" and text[1:2] in ("", "/", "\\"):
            return home + text[1:]
        return original(text)

    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home_dir()))
    monkeypatch.setattr(os.path, "expanduser", expanduser)


@pytest.fixture(autouse=True)
def _no_ollama_is_a_quick_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Windows takes about two seconds to refuse a connection to a closed loopback port.

    Many tests run a chat turn on a local model while no Ollama listens, and every call asks it
    what is loaded. A short wait keeps those turns as quick as on POSIX.
    """
    if sys.platform == "win32":
        monkeypatch.setattr("golem.models.discovery._OLLAMA_TIMEOUT", 0.1)
        monkeypatch.setattr("golem.models.ollama._PROBE_TIMEOUT", 0.1)


@pytest.fixture
async def database(tmp_path: Path) -> AsyncIterator[Database]:
    """A migrated ``golem.db`` in a temporary directory."""
    async with Database.open(tmp_path / "golem.db") as opened:
        yield opened


# Longest path a test builds under a home: "/<8 hex>" + "/run/golem.sock", plus margin.
_SOCKET_SUFFIX_BYTES = 40
_MAX_SOCKET_BYTES = 103  # sockaddr_un is 104 bytes on macOS, including the NUL.


def make_short_home(repo_root: Path) -> Path:
    """A new directory for a test home, under ``<repo_root>/.test-socks`` when sockets fit.

    Falls back to a short ``/var/tmp`` directory when the repo (for example a git worktree
    with a long path) would make the socket path too long.
    """
    base = repo_root / ".test-socks"
    if len(os.fsencode(base)) + _SOCKET_SUFFIX_BYTES <= _MAX_SOCKET_BYTES:
        root = base / uuid.uuid4().hex[:8]
        root.mkdir(parents=True)
        return root
    # Not /tmp: the sandbox tests treat /tmp as a place commands may write to.
    return Path(
        tempfile.mkdtemp(prefix="gt", dir=None if sys.platform == "win32" else "/var/tmp")
    ).resolve()


@pytest.fixture
def short_home() -> Iterator[Path]:
    """A home whose socket path fits in sockaddr_un (104 bytes on macOS)."""
    root = make_short_home(Path(__file__).resolve().parents[3])
    try:
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)


@pytest.fixture
def windows_platform() -> Iterator[None]:
    """Pin the Windows platform: the Run key service and the loopback transport."""
    from golem.platform import use
    from golem.platform.windows import WindowsPlatform

    with use(WindowsPlatform()):
        yield


def _listening_here(platform: Any) -> Any:
    """On Windows, a pinned system's daemon still listens where Windows can: loopback TCP."""
    if sys.platform == "win32":
        from golem.platform.base import Endpoint

        platform.endpoint = lambda socket_path: Endpoint("tcp", str(socket_path))
    return platform


@pytest.fixture
def darwin_platform() -> Iterator[None]:
    """Pin the macOS platform, for tests whose texts and rules are the macOS ones."""
    from golem.platform import use
    from golem.platform.darwin import DarwinPlatform

    with use(_listening_here(DarwinPlatform())):
        yield


@pytest.fixture
def linux_platform() -> Iterator[None]:
    """Pin the Linux platform, with a systemd service whose systemctl is a fake that succeeds."""
    import subprocess

    from golem.platform import use
    from golem.platform.linux import LinuxPlatform
    from golem.systemd import SystemdService

    def runner(args: list[str]) -> "subprocess.CompletedProcess[str]":
        return subprocess.CompletedProcess(args, 0, "", "")

    with use(_listening_here(LinuxPlatform(SystemdService(runner)))):
        yield
