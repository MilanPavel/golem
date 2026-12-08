"""Windows: the Run key service, the loopback transport, and the file lock, tested on any system."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon
from timeouts import scaled

from golem.lock import DaemonAlreadyRunning, DaemonLock
from golem.paths import resolve_paths
from golem.platform import current, filelock, set_platform, use
from golem.platform.base import Endpoint, ServiceError
from golem.platform.fake import FakePlatform
from golem.platform.tcp import ConnectionFileError, listen, open_endpoint, read_connection_file
from golem.platform.windows import RegistryRunKey, RunKeyService, WindowsPlatform, split_command

pytestmark = pytest.mark.usefixtures("windows_platform")


class MemoryRunKey:
    def __init__(self) -> None:
        self.value: str | None = None

    def get(self) -> str | None:
        return self.value

    def set(self, command: str) -> None:
        self.value = command

    def delete(self) -> None:
        self.value = None


def _service(spawned: list[list[str]]) -> tuple[RunKeyService, MemoryRunKey]:
    registry = MemoryRunKey()
    return RunKeyService(registry, spawned.append), registry


def test_current_is_windows_when_sys_platform_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    set_platform(None)  # the fixture's pin goes; its teardown restores the previous one
    monkeypatch.setattr(sys, "platform", "win32")
    assert current().name == "windows"


def test_windows_platform_facts(tmp_path: Path) -> None:
    platform = WindowsPlatform()
    socket = tmp_path / "golem.sock"
    assert platform.notifier == "none"
    assert platform.notifications is False
    assert platform.sandbox_kind == "none"
    assert platform.service.name == "run-key"
    assert platform.endpoint(socket) == Endpoint("tcp", str(socket))
    assert str(platform.default_home()).endswith("golem")
    assert "winget" in platform.ollama_install_hint()


def test_split_command_undoes_list2cmdline() -> None:
    program = [r"C:\Program Files\golem\golem.exe", "run", "--name", "a b"]
    assert split_command(subprocess.list2cmdline(program)) == program


def test_install_writes_the_run_value_and_starts_the_daemon(
    short_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GOLEM_HOME", str(short_home))
    spawned: list[list[str]] = []
    service, registry = _service(spawned)
    assert not service.loaded()
    service.install()
    assert service.loaded()
    assert registry.value is not None
    assert service.installed_program() == service.this_program()
    assert spawned == [service.this_program()]


def test_start_does_nothing_when_a_daemon_answers(
    short_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GOLEM_HOME", str(short_home))
    spawned: list[list[str]] = []
    service, _ = _service(spawned)
    monkeypatch.setattr(service, "_answers", lambda: True)
    service.start()
    assert spawned == []


def test_uninstall_removes_the_value(short_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GOLEM_HOME", str(short_home))
    service, registry = _service([])
    registry.value = "x"
    service.uninstall()
    assert registry.value is None
    assert service.installed_program() is None


def test_same_program_compares_the_words(tmp_path: Path) -> None:
    service, _ = _service([])
    exe = str(tmp_path / "golem.exe")
    assert service.same_program([exe, "run"], [exe, "run"])
    assert not service.same_program([exe, "run"], [exe, "web"])


def test_the_real_registry_refuses_off_windows() -> None:
    if sys.platform == "win32":
        pytest.skip("this is the off-Windows guard")
    with pytest.raises(ServiceError):
        RegistryRunKey().get()


async def test_tcp_round_trip_needs_the_token(tmp_path: Path) -> None:
    seen: list[bytes] = []

    async def echo(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        seen.append(await reader.readline())
        writer.write(b"pong\n")
        await writer.drain()
        writer.close()

    path = tmp_path / "golem.sock"
    server = await listen(path, echo, limit=2**16)
    try:
        host, port, token = read_connection_file(path)
        assert host == "127.0.0.1"
        assert len(token) >= 32

        reader, writer = await open_endpoint(Endpoint("tcp", str(path)))
        writer.write(b"ping\n")
        await writer.drain()
        assert await reader.readline() == b"pong\n"
        assert seen == [b"ping\n"]
        writer.close()

        bad_reader, bad_writer = await asyncio.open_connection(host, port)
        bad_writer.write(b"wrong\n")
        await bad_writer.drain()
        assert await bad_reader.readline() == b""
        assert seen == [b"ping\n"]
        bad_writer.close()
    finally:
        server.close()
        await server.wait_closed()


def test_a_broken_connection_file_is_named(tmp_path: Path) -> None:
    path = tmp_path / "golem.sock"
    with pytest.raises(ConnectionFileError):
        read_connection_file(path)
    path.write_text(json.dumps({"host": "127.0.0.1"}), encoding="utf-8")
    with pytest.raises(ConnectionFileError):
        read_connection_file(path)


async def test_the_daemon_serves_over_the_loopback_transport(short_home: Path) -> None:
    with use(FakePlatform(tcp=True)):
        app, task = await start_daemon(short_home)
        try:
            host, _port, _token = read_connection_file(app.paths.socket_path)
            assert host == "127.0.0.1"
            client = await RpcClient.connect(app.paths.socket_path)
            try:
                assert "result" in await client.call("hello", HELLO)
                assert rpc_result(await client.call("daemon.shutdown")) == {"draining": True}
                await asyncio.wait_for(task, timeout=scaled(10))
            finally:
                await client.close()
            assert not app.paths.socket_path.exists()
        finally:
            await stop_daemon(app, task)


def test_the_windows_file_lock_uses_msvcrt(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[int, int]] = []
    busy = {"on": False}

    def locking(fd: int, mode: int, size: int) -> None:
        del fd
        calls.append((mode, size))
        if busy["on"] and mode == 2:
            raise OSError("locked")

    fake = types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=locking)
    monkeypatch.setitem(sys.modules, "msvcrt", fake)
    monkeypatch.setattr(sys, "platform", "win32")

    def lseek(fd: int, pos: int, how: int) -> int:
        del fd, how
        return pos

    monkeypatch.setattr(os, "lseek", lseek)
    assert filelock.try_lock(7) is True
    busy["on"] = True
    assert filelock.try_lock(7) is False
    filelock.unlock(7)
    assert calls == [(2, 1), (2, 1), (0, 1)]


def test_the_pid_lock_still_excludes_a_second_holder(short_home: Path) -> None:
    paths = resolve_paths(short_home)
    first = DaemonLock(paths)
    first.acquire()
    try:
        with pytest.raises(DaemonAlreadyRunning):
            DaemonLock(paths).acquire()
    finally:
        first.release()
