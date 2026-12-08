"""The oMLX app install: release lookup, download, mount, copy, open. Nothing real runs."""

from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest
from pydantic import BaseModel

from golem.models import omlx
from golem.models.install import InstallError
from golem.models.omlx_app import OmlxAppInstaller, pick_asset
from golem_protocol.rpc import OllamaInstallDoneNotification, OllamaInstallOutputNotification

DMG = b"x" * 3000


def _assets() -> list[dict[str, object]]:
    dmgs: list[dict[str, object]] = [
        {
            "name": f"oMLX-0.8.6rc1-{tail}.dmg",
            "size": 3000,
            "browser_download_url": f"https://dl/{tail}",
        }
        for tail in ("macos15-sequoia", "macos26-27")
    ]
    return [*dmgs, {"name": "notes.txt", "browser_download_url": "https://dl/notes"}]


@pytest.mark.parametrize(
    ("major", "tail"),
    [(15, "macos15-sequoia"), (26, "macos26-27"), (27, "macos26-27"), (28, "macos26-27")],
)
def test_the_asset_follows_the_macos_major(major: int, tail: str) -> None:
    asset = pick_asset(_assets(), major)
    assert asset is not None
    assert str(asset["name"]).endswith(f"-{tail}.dmg")


def test_no_asset_for_an_older_macos() -> None:
    assert pick_asset(_assets(), 14) is None


class Fake:
    def __init__(
        self, tmp_path: Path, *, release_status: int = 200, fail: str | None = None
    ) -> None:
        self.tmp = tmp_path
        self.dest = tmp_path / "Applications"
        self.dest.mkdir()
        self.calls: list[list[str]] = []
        self.sent: list[BaseModel] = []
        self.release_status = release_status
        self.fail = fail
        self.gate: asyncio.Event | None = None
        self.requested: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requested.append(str(request.url))
        if request.url.host == "api.github.com":
            return httpx.Response(self.release_status, json={"assets": _assets()})
        return httpx.Response(200, content=DMG, headers={"content-length": str(len(DMG))})

    async def run(self, args: list[str]) -> tuple[int, str]:
        self.calls.append(args)
        if self.gate is not None and args[0] == "ditto":
            await self.gate.wait()
        if args[:2] == ["hdiutil", "attach"]:
            (Path(args[-2]) / "oMLX.app").mkdir()
        if args[0] == "ditto":
            Path(args[2]).mkdir()
        if self.fail == args[0]:
            return 1, f"{args[0]} broke"
        return 0, ""

    def installer(self, major: int = 26) -> OmlxAppInstaller:
        return OmlxAppInstaller(
            broadcast=self.sent.append,
            transport=httpx.MockTransport(self.handler),
            run=self.run,
            can_run=lambda: True,
            major=lambda: major,
            destination=lambda: self.dest,
            work_dir=self.tmp,
        )

    def done(self) -> OllamaInstallDoneNotification:
        last = self.sent[-1]
        assert isinstance(last, OllamaInstallDoneNotification)
        return last

    def text(self) -> str:
        return "".join(
            m.params.text for m in self.sent if isinstance(m, OllamaInstallOutputNotification)
        )

    def leftovers(self) -> list[str]:
        return [p.name for p in self.tmp.iterdir() if p.name.startswith("golem-omlx-")]

    def detached(self) -> bool:
        return any(c[:2] == ["hdiutil", "detach"] for c in self.calls)


async def _finish(installer: OmlxAppInstaller) -> None:
    for _ in range(300):
        if not installer.running:
            return
        await asyncio.sleep(0.01)


async def test_installs_the_app_and_opens_it(tmp_path: Path) -> None:
    fake = Fake(tmp_path)
    installer = fake.installer()
    assert await installer.start() is True
    await _finish(installer)
    assert fake.requested == [
        "https://api.github.com/repos/jundot/omlx/releases/latest",
        "https://dl/macos26-27",
    ]
    names = [" ".join(c[:2]) if c[0] == "hdiutil" else c[0] for c in fake.calls]
    assert names == ["hdiutil attach", "ditto", "hdiutil detach", "open"]
    assert fake.calls[0][2:5] == ["-nobrowse", "-readonly", "-mountpoint"]
    assert fake.calls[1][2] == str(fake.dest / "oMLX.app")
    assert fake.calls[3] == ["open", str(fake.dest / "oMLX.app")]
    assert fake.done().params.outcome == "installed"
    assert fake.done().params.engine == "omlx"
    assert "Downloading oMLX-0.8.6rc1-macos26-27.dmg" in fake.text()
    assert "/s" in fake.text()
    assert fake.leftovers() == []


async def test_macos_15_gets_the_sequoia_image(tmp_path: Path) -> None:
    fake = Fake(tmp_path)
    installer = fake.installer(major=15)
    await installer.start()
    await _finish(installer)
    assert fake.requested[1] == "https://dl/macos15-sequoia"


@pytest.mark.parametrize("step", ["hdiutil", "ditto", "open"])
async def test_a_failing_step_fails_the_install_and_cleans_up(tmp_path: Path, step: str) -> None:
    fake = Fake(tmp_path, fail=step)
    installer = fake.installer()
    await installer.start()
    await _finish(installer)
    assert fake.done().params.outcome == "failed"
    assert f"{step} " in (fake.done().params.reason or "")
    assert fake.leftovers() == []
    if step != "hdiutil":
        assert fake.detached()


async def test_a_github_error_is_reported(tmp_path: Path) -> None:
    fake = Fake(tmp_path, release_status=403)
    installer = fake.installer()
    await installer.start()
    await _finish(installer)
    assert fake.done().params.outcome == "failed"
    assert "403" in (fake.done().params.reason or "")
    assert fake.calls == []


async def test_cancel_detaches_and_deletes(tmp_path: Path) -> None:
    fake = Fake(tmp_path)
    fake.gate = asyncio.Event()
    installer = fake.installer()
    await installer.start()
    for _ in range(300):
        if any(c[0] == "ditto" for c in fake.calls):
            break
        await asyncio.sleep(0.01)
    assert await installer.cancel() is True
    assert fake.done().params.outcome == "stopped"
    assert fake.detached()
    assert fake.leftovers() == []
    assert await installer.cancel() is False


async def test_a_second_start_is_refused_while_running(tmp_path: Path) -> None:
    fake = Fake(tmp_path)
    fake.gate = asyncio.Event()
    installer = fake.installer()
    assert await installer.start() is True
    assert await installer.start() is False
    await installer.cancel()


async def test_an_unsupported_mac_cannot_install() -> None:
    installer = OmlxAppInstaller(can_run=lambda: False)
    with pytest.raises(InstallError, match="macOS 15"):
        await installer.start()


def test_app_installed_finds_the_user_applications_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(omlx, "app_folders", lambda: (tmp_path / "sys", tmp_path / "Applications"))
    assert omlx.app_installed() is False
    (tmp_path / "Applications" / "oMLX.app").mkdir(parents=True)
    assert omlx.app_installed() is True
