"""Stopping processes: the POSIX calls, and the Windows answers tested with a fake ``taskkill``."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
from typing import Any

import pytest

from golem.platform import process


def test_force_signal_is_sigkill_where_it_exists() -> None:
    assert getattr(signal, "SIGKILL", signal.SIGTERM) == process.FORCE_SIGNAL


def test_kill_group_on_windows_runs_taskkill_for_the_tree(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def fake_run(argv: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0)

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(subprocess, "run", fake_run)
    process.kill_group(4242, signal.SIGTERM)
    assert calls == [["taskkill", "/PID", "4242", "/T", "/F"]]


def test_kill_group_on_windows_says_when_nothing_is_there(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def fake_run(argv: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        return subprocess.CompletedProcess(argv, 128)

    monkeypatch.setattr(subprocess, "run", fake_run)
    with pytest.raises(ProcessLookupError):
        process.kill_group(4242, signal.SIGTERM)


@pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX")
def test_kill_group_signals_the_group(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[int, int]] = []

    def fake(pid: int, sig: int) -> None:
        seen.append((pid, sig))

    monkeypatch.setattr(os, "killpg", fake)
    process.kill_group(7, signal.SIGTERM)
    assert seen == [(7, signal.SIGTERM)]


@pytest.mark.skipif(sys.platform == "win32", reason="the fake replaces os.kill")
def test_send_signal_passes_signals_to_os_kill(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[int, int]] = []

    def fake(pid: int, sig: int) -> None:
        seen.append((pid, sig))

    monkeypatch.setattr(os, "kill", fake)
    process.send_signal(7, 0)
    assert seen == [(7, 0)]


def test_send_signal_zero_finds_this_process_and_not_a_missing_one() -> None:
    process.send_signal(os.getpid(), 0)
    with pytest.raises(ProcessLookupError):
        process.send_signal(2**22 + 12345, 0)
