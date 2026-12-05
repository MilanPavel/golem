"""The platform seam: one implementation per OS, and a fake for tests."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from golem import platform as seam
from golem.config import PolicyRule
from golem.paths import resolve_paths
from golem.permissions.engine import Call, Rule, check
from golem.platform import ServiceError, current, use
from golem.platform.fake import FakePlatform
from golem.platform.home import default_home


def test_default_home_per_system(tmp_path: Path) -> None:
    assert default_home("darwin", {}, tmp_path) == tmp_path / ".golem"
    assert default_home("linux", {}, tmp_path) == tmp_path / ".golem"
    local = {"LOCALAPPDATA": "C:\\Users\\me\\AppData\\Local"}
    assert str(default_home("win32", local, tmp_path)).endswith("golem")
    assert "AppData" in str(default_home("win32", {}, tmp_path))


def test_current_follows_sys_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")
    assert current().name == "darwin"
    assert current().sandbox_kind == "sandbox-exec"
    monkeypatch.setattr(sys, "platform", "linux")
    assert current().name == "linux"
    assert current().sandbox_kind == "none"


def test_linux_stub_has_no_service(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(ServiceError, match="macOS-only"):
        current().service.install()
    assert current().service.installed_program() is None


def test_fake_platform_drives_home_endpoint_and_service(tmp_path: Path) -> None:
    fake = FakePlatform(home=tmp_path / "h", pipe="\\\\.\\pipe\\golem-me")
    with use(fake):
        paths = resolve_paths()
        assert paths.home == tmp_path / "h"
        assert paths.endpoint.uri == "pipe:\\\\.\\pipe\\golem-me"
        current().service.install()
    assert fake.fake_service.calls == ["install"]
    assert seam.current() is not fake


def test_shell_allow_asks_without_a_sandbox(tmp_path: Path) -> None:
    rules = [Rule(PolicyRule(tool="shell", action="allow"), "test")]
    call = Call(tool="shell", subject="ls")
    with use(FakePlatform(sandbox_kind="sandbox-exec")):
        assert check(call, rules, home=tmp_path).action == "allow"
    with use(FakePlatform(sandbox_kind="none")):
        assert check(call, rules, home=tmp_path).action == "ask"
        other = Call(tool="file_read")
        rules.append(Rule(PolicyRule(tool="file_read", action="allow"), "test"))
        assert check(other, rules, home=tmp_path).action == "allow"
