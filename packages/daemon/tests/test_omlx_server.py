"""oMLX: start ``omlx serve`` only when nothing answers, stop only what golem started, install
with a fake brew. No real process, no real brew, no model."""

from __future__ import annotations

import asyncio
import signal
import socket
import subprocess
import tempfile
from pathlib import Path

import httpx
import pytest
from pydantic import BaseModel
from serve_fakes import FakeProcess
from test_install import FakeBrew

from golem.config import OmlxSettings
from golem.models import omlx_server
from golem.models.errors import ModelUnreachable
from golem.models.install import InstallError
from golem.models.install import Process as BrewProcess
from golem.models.omlx_server import OmlxInstaller, OmlxServer, OmlxServers
from golem_protocol.rpc import OllamaInstallDoneNotification, OllamaInstallOutputNotification

URL = "http://127.0.0.1:8000/v1"


def _version(_path: str) -> str | None:
    return "0.3.1"


class FakeOmlx:
    """Answers ``/health`` while ``up``. ``omlx serve`` turns it on."""

    def __init__(self) -> None:
        self.up = False
        self.spawned: list[list[str]] = []
        self.processes: list[FakeProcess] = []
        self.up_on_spawn = True

    def transport(self) -> httpx.MockTransport:
        def answer(request: httpx.Request) -> httpx.Response:
            if not self.up:
                raise httpx.ConnectError("refused", request=request)
            if request.url.path == "/health":
                return httpx.Response(200, json={"status": "healthy"})
            return httpx.Response(404)

        return httpx.MockTransport(answer)

    async def spawn(self, command: list[str], log_file: Path) -> FakeProcess:
        del log_file
        self.spawned.append(command)
        process = FakeProcess(5000 + len(self.processes))
        self.processes.append(process)
        if self.up_on_spawn:
            self.up = True
        return process


def _server(
    fake: FakeOmlx, tmp_path: Path, settings: OmlxSettings | None = None, **options: object
) -> OmlxServer:
    defaults: dict[str, object] = {
        "find_binary": lambda: "/opt/homebrew/bin/omlx",
        "can_run": lambda: True,
        "app_is_running": lambda: False,
        "version_of": _version,
    }
    return OmlxServer(
        URL,
        settings=settings,
        log_file=tmp_path / "logs" / "omlx.log",
        pid_file=tmp_path / "run" / "omlx-8000.pid",
        transport=fake.transport(),
        spawn=fake.spawn,  # pyright: ignore[reportArgumentType]
        poll_seconds=0.01,
        **{**defaults, **options},  # pyright: ignore[reportArgumentType]
    )


async def test_a_server_that_answers_is_used_and_never_started_or_stopped(tmp_path: Path) -> None:
    fake = FakeOmlx()
    fake.up = True
    server = _server(fake, tmp_path)
    assert await server.ensure_running() is True
    assert server.owner == "external"
    assert fake.spawned == []
    await server.stop()
    assert server.owner == "external"


async def test_nothing_answers_so_golem_starts_headless_on_the_port(tmp_path: Path) -> None:
    fake = FakeOmlx()
    server = _server(fake, tmp_path)
    assert await server.ensure_running() is True
    assert fake.spawned == [["/opt/homebrew/bin/omlx", "serve", "--headless", "--port", "8000"]]
    assert (server.owner, server.pid) == ("golem", 5000)
    assert (tmp_path / "run" / "omlx-8000.pid").read_text() == "5000\n"
    await server.ensure_running()
    assert len(fake.spawned) == 1


async def test_it_never_starts_next_to_the_menu_bar_app(tmp_path: Path) -> None:
    fake = FakeOmlx()
    server = _server(fake, tmp_path, app_is_running=lambda: True)
    with pytest.raises(ModelUnreachable, match="app is running"):
        await server.ensure_running()
    assert fake.spawned == []


async def test_manual_start_and_missing_command_start_nothing(tmp_path: Path) -> None:
    fake = FakeOmlx()
    manual = _server(fake, tmp_path, OmlxSettings(start="manual"))
    assert await manual.ensure_running() is False
    assert fake.spawned == []
    assert await manual.start() is True
    assert len(fake.spawned) == 1
    fake.up = False
    manual_app = _server(fake, tmp_path, OmlxSettings(start="manual"), app_is_running=lambda: True)
    with pytest.raises(ModelUnreachable, match="app is running"):
        await manual_app.start()
    fake.spawned.clear()
    missing = _server(fake, tmp_path, find_binary=lambda: None)
    assert await missing.ensure_running() is False
    assert fake.spawned == []


async def test_a_mac_that_cannot_run_omlx_gets_a_clear_error_on_start(tmp_path: Path) -> None:
    fake = FakeOmlx()
    server = _server(fake, tmp_path, can_run=lambda: False)
    with pytest.raises(ModelUnreachable, match="Apple Silicon and macOS 15"):
        await server.start()
    assert await server.ensure_running() is False
    assert fake.spawned == []


async def test_a_server_that_dies_is_a_clear_error(tmp_path: Path) -> None:
    fake = FakeOmlx()
    fake.up_on_spawn = False
    server = _server(fake, tmp_path)
    heard: list[tuple[str, str | None]] = []
    server.listener = lambda state, message: heard.append((state, message))
    original = fake.spawn

    async def dying(command: list[str], log_file: Path) -> FakeProcess:
        process = await original(command, log_file)
        process.exit(3)
        return process

    server._spawn = dying  # pyright: ignore[reportPrivateUsage]
    with pytest.raises(ModelUnreachable, match="exited with code 3"):
        await server.ensure_running()
    assert heard[-1][0] == "failed"
    assert server.owner is None


async def test_a_server_that_never_answers_times_out_and_is_stopped(tmp_path: Path) -> None:
    fake = FakeOmlx()
    fake.up_on_spawn = False
    ticks = iter(range(0, 100000, 30))
    server = _server(fake, tmp_path, clock=lambda: float(next(ticks)), start_timeout=60.0)
    with pytest.raises(ModelUnreachable, match="did not answer"):
        await server.ensure_running()
    assert fake.processes[-1].signals == ["term"]


async def test_idle_stop_stops_only_what_golem_started(tmp_path: Path) -> None:
    now = [1000.0]
    fake = FakeOmlx()
    server = _server(fake, tmp_path, OmlxSettings(idle_stop_minutes=10), clock=lambda: now[0])
    async with server.hold():
        now[0] += 3600
        assert await server.stop_if_idle() is False
    now[0] += 5 * 60
    assert await server.stop_if_idle() is False
    now[0] += 6 * 60
    assert await server.stop_if_idle() is True
    assert fake.processes[0].signals == ["term"]
    assert not (tmp_path / "run" / "omlx-8000.pid").exists()

    other = FakeOmlx()
    other.up = True
    outside = _server(other, tmp_path, OmlxSettings(idle_stop_minutes=1), clock=lambda: now[0])
    await outside.ensure_running()
    now[0] += 3600
    assert await outside.stop_if_idle() is False

    zero = _server(FakeOmlx(), tmp_path, OmlxSettings(idle_stop_minutes=0), clock=lambda: now[0])
    await zero.ensure_running()
    now[0] += 99999
    assert await zero.stop_if_idle() is False


async def test_shutdown_stops_the_server_golem_started(tmp_path: Path) -> None:
    fake = FakeOmlx()

    def make(url: str, **options: object) -> OmlxServer:
        del url
        return _server(fake, tmp_path, options["settings"])  # pyright: ignore[reportArgumentType]

    servers = OmlxServers(
        OmlxSettings(), log_file=tmp_path / "omlx.log", run_dir=tmp_path / "run", make=make
    )
    server = servers.get("omlx", URL)
    assert server is not None
    await server.ensure_running()
    await servers.aclose()
    assert fake.processes[0].signals == ["term"]
    assert servers.get("omlx", "https://example.com/v1") is None


def _is_7777(pid: int) -> bool:
    return pid == 7777


def _never(_pid: int) -> bool:
    return False


async def test_a_restarted_daemon_takes_back_a_server_golem_started(tmp_path: Path) -> None:
    fake = FakeOmlx()
    fake.up = True
    pid_file = tmp_path / "run" / "omlx-8000.pid"
    pid_file.parent.mkdir()
    pid_file.write_text("7777\n")
    alive = {7777}
    sent: list[tuple[int, int]] = []

    def kill(pid: int, sig: int) -> None:
        sent.append((pid, sig))
        if pid not in alive:
            raise ProcessLookupError
        if sig == signal.SIGTERM:
            alive.discard(pid)

    server = _server(fake, tmp_path, is_omlx=_is_7777, kill=kill)
    assert await server.probe() is True
    assert (server.owner, server.pid) == ("golem", 7777)
    await server.stop()
    assert sent[0] == (7777, signal.SIGTERM)

    stale = _server(fake, tmp_path, is_omlx=_never)
    pid_file.write_text("7777\n")
    assert await stale.probe() is True
    assert stale.owner == "external"
    assert not pid_file.exists()


async def test_version_comes_from_the_command_or_is_none(tmp_path: Path) -> None:
    fake = FakeOmlx()
    assert await _server(fake, tmp_path).version() == "0.3.1"
    assert await _server(fake, tmp_path, find_binary=lambda: None).version() is None


def _installer(*brews: FakeBrew) -> tuple[OmlxInstaller, list[BaseModel], list[list[str]]]:
    """An installer whose brew runs are ``brews`` in turn: the tap first, then the install."""
    sent: list[BaseModel] = []
    calls: list[list[str]] = []
    queue = list(brews)

    async def spawn(command: str, args: list[str], env: object) -> BrewProcess:
        del env
        calls.append([command, *args])
        return queue.pop(0)

    installer = OmlxInstaller(
        broadcast=sent.append,
        find=lambda: "/opt/homebrew/bin/brew",
        installed=lambda: True,
        can_run=lambda: True,
        spawn=spawn,  # pyright: ignore[reportArgumentType]
        env={"HOME": "/Users/me"},
    )
    return installer, sent, calls


async def _until_done(installer: OmlxInstaller) -> None:
    for _ in range(100):
        if not installer.running:
            return
        await asyncio.sleep(0.01)


async def test_brew_taps_omlx_from_its_repository_then_installs() -> None:
    installer, sent, calls = _installer(
        FakeBrew([b"==> Tapping jundot/omlx\n"]), FakeBrew([b"==> Pouring omlx\n"])
    )
    assert await installer.start() is True
    await _until_done(installer)
    assert calls == [
        ["/opt/homebrew/bin/brew", "tap", "jundot/omlx", "https://github.com/jundot/omlx"],
        ["/opt/homebrew/bin/brew", "install", "jundot/omlx/omlx"],
    ]
    tap_out, install_out, done = sent
    assert isinstance(tap_out, OllamaInstallOutputNotification)
    assert (tap_out.params.text, tap_out.params.engine) == ("==> Tapping jundot/omlx\n", "omlx")
    assert isinstance(install_out, OllamaInstallOutputNotification)
    assert isinstance(done, OllamaInstallDoneNotification)
    assert (done.params.outcome, done.params.engine) == ("installed", "omlx")


async def test_a_failed_tap_stops_before_the_install_and_says_so() -> None:
    installer, sent, calls = _installer(FakeBrew([b"fatal: not found\n"], code=1))
    await installer.start()
    await _until_done(installer)
    assert [call[1] for call in calls] == ["tap"]
    done = sent[-1]
    assert isinstance(done, OllamaInstallDoneNotification)
    assert done.params.outcome == "failed"
    assert done.params.reason is not None
    assert done.params.reason.startswith("brew tap jundot/omlx")
    assert done.params.reason.endswith("fatal: not found")


async def test_omlx_install_can_be_cancelled() -> None:
    installer, sent, calls = _installer(FakeBrew([b"x"], hang=True))
    await installer.start()
    assert await installer.cancel() is True
    assert [call[1] for call in calls] == ["tap"]
    done = sent[-1]
    assert isinstance(done, OllamaInstallDoneNotification)
    assert (done.params.outcome, done.params.engine) == ("stopped", "omlx")


async def test_without_homebrew_the_error_points_at_the_app() -> None:
    installer = OmlxInstaller(find=lambda: None, can_run=lambda: True)
    with pytest.raises(InstallError, match=r"omlx\.ai") as caught:
        await installer.start()
    assert caught.value.no_brew


async def test_an_unsupported_mac_cannot_install() -> None:
    installer, _sent, calls = _installer(FakeBrew([]))
    installer._can_run = lambda: False  # pyright: ignore[reportPrivateUsage]
    with pytest.raises(InstallError, match="Apple Silicon and macOS 15"):
        await installer.start()
    assert calls == []


def _no_app_process(monkeypatch: pytest.MonkeyPatch) -> None:
    def pgrep(*_a: object, **_k: object) -> subprocess.CompletedProcess[bytes]:
        return subprocess.CompletedProcess([], 1)

    monkeypatch.setattr(omlx_server.subprocess, "run", pgrep)


def test_app_running_ignores_a_stale_control_socket(monkeypatch: pytest.MonkeyPatch) -> None:
    _no_app_process(monkeypatch)
    # A short path: unix socket paths are limited in length.
    with tempfile.TemporaryDirectory(dir="/var/tmp") as tmp:
        path = Path(tmp) / "c.sock"
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.bind(str(path))
        sock.close()  # the file stays, nobody listens
        monkeypatch.setattr(omlx_server.omlx, "app_socket", lambda: path)
        assert path.exists()
        assert omlx_server.app_running() is False


def test_app_running_sees_a_listening_control_socket(monkeypatch: pytest.MonkeyPatch) -> None:
    _no_app_process(monkeypatch)
    with tempfile.TemporaryDirectory(dir="/var/tmp") as tmp:
        path = Path(tmp) / "c.sock"
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
            server.bind(str(path))
            server.listen(1)
            monkeypatch.setattr(omlx_server.omlx, "app_socket", lambda: path)
            assert omlx_server.app_running() is True
