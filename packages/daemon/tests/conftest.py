import os
import shutil
import sys
import tempfile
import uuid
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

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
    return Path(tempfile.mkdtemp(prefix="gt", dir="/var/tmp")).resolve()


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


@pytest.fixture
def darwin_platform() -> Iterator[None]:
    """Pin the macOS platform, for tests whose texts and rules are the macOS ones."""
    from golem.platform import use
    from golem.platform.darwin import DarwinPlatform

    with use(DarwinPlatform()):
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

    with use(LinuxPlatform(SystemdService(runner))):
        yield
