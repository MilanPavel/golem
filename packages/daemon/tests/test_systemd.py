"""The systemd user unit: the file it writes and the systemctl calls, with a fake systemctl."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from golem import systemd
from golem.cli import main
from golem.paths import resolve_paths
from golem.platform import ServiceError
from golem.systemd import SystemdService, render_unit, unit_program


class Fake:
    """A systemctl that records its calls. ``active`` is what ``is-active`` answers."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.active = False
        self.fail: dict[str, str] = {}

    def __call__(self, args: list[str]) -> subprocess.CompletedProcess[str]:
        self.calls.append(args)
        if args[0] in self.fail:
            return subprocess.CompletedProcess(args, 1, "", self.fail[args[0]])
        if args[0] == "is-active":
            return subprocess.CompletedProcess(args, 0 if self.active else 3, "", "")
        return subprocess.CompletedProcess(args, 0, "", "")

    def verbs(self) -> list[str]:
        return [call[0] for call in self.calls]


@pytest.fixture
def unit_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "golem"))
    return tmp_path


@pytest.mark.posix_only(reason="systemd is Linux only, and the unit quotes POSIX paths")
def test_unit_text(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    program = ["/home/me/.local/bin/golem-daemon", "run"]
    text = render_unit(paths, program)
    assert 'ExecStart="/home/me/.local/bin/golem-daemon" "run"' in text
    assert f'Environment="GOLEM_HOME={paths.home}"' in text
    assert "Restart=always" in text
    assert "WantedBy=default.target" in text
    assert "User=" not in text


def test_program_survives_quoting(tmp_path: Path) -> None:
    program = ["/opt/my dir/golem 100%", 'a"b', "$HOME", "run"]
    assert unit_program(render_unit(resolve_paths(tmp_path), program)) == program
    assert unit_program("[Service]\n") is None


def test_unit_dir_follows_xdg(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    assert systemd.unit_path() == tmp_path / "systemd" / "user" / "golem-daemon.service"
    monkeypatch.setenv("XDG_CONFIG_HOME", "relative")
    assert systemd.unit_path() == Path.home() / ".config/systemd/user/golem-daemon.service"


def test_install_writes_the_unit_and_enables_it(unit_home: Path) -> None:
    fake = Fake()
    SystemdService(fake).install()
    unit = systemd.unit_path()
    assert unit.is_file()
    assert unit_program(unit.read_text(encoding="utf-8")) == systemd.run_command()
    assert fake.verbs() == ["daemon-reload", "enable"]
    assert ["enable", "--now", "golem-daemon.service"] in fake.calls


def test_install_again_restarts_a_running_daemon(unit_home: Path) -> None:
    fake = Fake()
    service = SystemdService(fake)
    service.install()
    fake.active = True
    fake.calls.clear()
    service.install()
    assert fake.verbs() == ["is-active", "daemon-reload", "enable", "restart"]


def test_uninstall_disables_and_deletes(
    unit_home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fake = Fake()
    service = SystemdService(fake)
    service.uninstall()
    assert "not installed" in capsys.readouterr().err
    assert fake.calls == []
    service.install()
    fake.calls.clear()
    service.uninstall()
    assert not systemd.unit_path().exists()
    assert fake.verbs() == ["disable", "daemon-reload"]


def test_start_stop_restart(unit_home: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fake = Fake()
    service = SystemdService(fake)
    with pytest.raises(ServiceError, match="run golem daemon install"):
        service.start()
    service.install()
    fake.calls.clear()
    service.start()
    service.stop()
    assert "not running" in capsys.readouterr().err
    fake.active = True
    service.stop()
    service.restart()
    assert fake.verbs() == ["start", "is-active", "is-active", "stop", "restart"]


def test_restart_says_when_the_unit_runs_another_golem(
    unit_home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    unit = systemd.unit_path()
    unit.parent.mkdir(parents=True)
    unit.write_text('[Service]\nExecStart="/elsewhere/golem" "run"\n', encoding="utf-8")
    SystemdService(Fake()).restart()
    assert "systemd runs /elsewhere/golem, not this golem" in capsys.readouterr().err


def test_loaded_installed_program(unit_home: Path) -> None:
    fake = Fake()
    service = SystemdService(fake)
    assert service.installed_program() is None
    assert service.loaded() is False
    service.install()
    assert service.installed_program() == systemd.run_command()
    fake.active = True
    assert service.loaded() is True


def test_a_failed_systemctl_names_the_command_and_the_bus(unit_home: Path) -> None:
    fake = Fake()
    fake.fail["daemon-reload"] = "Failed to connect to bus: No medium found"
    with pytest.raises(ServiceError) as caught:
        SystemdService(fake).install()
    assert "daemon-reload failed: Failed to connect to bus" in str(caught.value)
    assert "user's systemd is not running" in str(caught.value)


def test_no_systemctl_is_a_service_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def missing(*_args: object, **_kwargs: object) -> None:
        raise FileNotFoundError

    monkeypatch.setattr(subprocess, "run", missing)
    with pytest.raises(ServiceError, match="systemctl not found"):
        systemd.real_runner(["status"])


def test_run_command(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delattr(sys, "frozen", raising=False)
    assert systemd.run_command() == [sys.executable, "-m", "golem", "run"]
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert systemd.run_command() == [sys.executable, "run"]


@pytest.mark.usefixtures("linux_platform")
def test_daemon_install_goes_through_the_linux_platform(
    unit_home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["daemon", "install"]) == 0
    assert systemd.unit_path().is_file()
