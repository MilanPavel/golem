"""golem's own oMLX download over plain HTTPS, through a fake Hugging Face and a fake oMLX."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from pydantic import BaseModel

from golem.config import GolemSettings
from golem.models import omlx
from golem.models.pulls import PullManager
from golem.models.router import ModelRouter

pytestmark = pytest.mark.usefixtures("darwin_platform")

REPO = "mlx-community/Qwen3-8B-4bit"
SHA = "a" * 40
FILES = {"config.json": b'{"model_type": "qwen3"}', "model.safetensors": b"x" * 3000}


class FakeHub:
    """Hugging Face and oMLX in one fake: the listing, ``/resolve`` behind a redirect, reload."""

    def __init__(self, files: dict[str, bytes] | None = None) -> None:
        self.files = FILES if files is None else files
        self.seen: list[tuple[str, str, str | None]] = []
        self.omlx_up = True
        self.listing_status = 200
        self.fail: str | None = None
        self.hold: asyncio.Event | None = None
        self.reload_status = 200

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.seen.append((request.method, path, request.headers.get("range")))
        host = request.url.host
        if path == "/health":
            if not self.omlx_up:
                raise httpx.ConnectError("refused", request=request)
            return httpx.Response(200, json={"status": "healthy"})
        if path == "/admin/api/reload":
            return httpx.Response(self.reload_status, json={"success": True})
        if self.fail is not None and host in ("huggingface.co", "cdn.example"):
            raise httpx.ConnectError(self.fail, request=request)
        if path == f"/api/models/{REPO}":
            if self.listing_status != 200:
                return httpx.Response(self.listing_status)
            siblings = [{"rfilename": n, "size": len(b)} for n, b in self.files.items()]
            return httpx.Response(200, json={"sha": SHA, "siblings": siblings})
        prefix = f"/{REPO}/resolve/{SHA}/"
        if host == "huggingface.co" and path.startswith(prefix):
            target = f"https://cdn.example/blob/{path[len(prefix) :]}"
            return httpx.Response(302, headers={"location": target})
        if host == "cdn.example" and path.startswith("/blob/"):
            data = self.files[path[len("/blob/") :]]
            if self.hold is not None:
                return httpx.Response(200, content=self._held(data))
            rng = request.headers.get("range")
            if rng:
                start = int(rng.removeprefix("bytes=").removesuffix("-"))
                return httpx.Response(206, content=data[start:])
            return httpx.Response(200, content=data)
        return httpx.Response(404)

    async def _held(self, data: bytes) -> AsyncIterator[bytes]:
        """Headers at once, then no bytes until released: a stalled network."""
        assert self.hold is not None
        await self.hold.wait()
        yield data

    def count(self, path: str) -> int:
        return sum(1 for _, p, _ in self.seen if p == path)


def _manager(fake: FakeHub, sent: list[BaseModel], tmp_path: Path, **extra: Any) -> PullManager:
    return PullManager(
        ModelRouter(GolemSettings()),
        transport=httpx.MockTransport(fake),
        broadcast=sent.append,
        models_dir=tmp_path,
        clock=lambda: 0.0,
        hf_token=lambda: None,
        **extra,
    )


def _dest() -> Path:
    return omlx.model_dirs()[0] / REPO


def _notes(sent: list[BaseModel]) -> list[dict[str, Any]]:
    return [cast(dict[str, Any], json.loads(item.model_dump_json())) for item in sent]


async def _until_done(manager: PullManager, ref: str) -> None:
    for _ in range(500):
        if ref not in manager.pulling():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the pull did not end")


def test_the_models_folder_is_the_temp_folder_of_the_test_run() -> None:
    assert str(omlx.model_dirs()[0]).startswith(os.environ["OMLX_BASE_PATH"])


async def test_every_file_is_downloaded_through_the_redirect_then_omlx_rescans(
    tmp_path: Path,
) -> None:
    fake = FakeHub()
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, started = await manager.start("omlx/Qwen3-8B-4bit")
    assert (ref, started) == ("omlx/Qwen3-8B-4bit", True)
    await _until_done(manager, ref)
    for name, data in FILES.items():
        assert (_dest() / name).read_bytes() == data
    assert not list(_dest().glob("*.part"))
    assert fake.count("/admin/api/reload") == 1
    notes = _notes(sent)
    progress = [n["params"] for n in notes if n["method"] == "model.pull.progress"]
    total = sum(len(b) for b in FILES.values())
    assert progress[0]["status"] == "downloading" and progress[0]["total"] == total
    assert progress[-1] == {
        "ref": ref,
        "status": "success",
        "completed": total,
        "total": total,
        "progress": 1.0,
    }
    assert notes[-1]["method"] == "model.pull.done" and notes[-1]["params"]["ok"] is True
    await manager.aclose()


async def test_config_json_is_fetched_last(tmp_path: Path) -> None:
    fake = FakeHub()
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    blobs = [p for _, p, _ in fake.seen if p.startswith("/blob/")]
    assert blobs == ["/blob/model.safetensors", "/blob/config.json"]
    await manager.aclose()


async def test_a_part_file_is_resumed_with_range(tmp_path: Path) -> None:
    fake = FakeHub()
    _dest().mkdir(parents=True, exist_ok=True)
    (_dest() / "model.safetensors.part").write_bytes(b"x" * 1000)
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    ranges = [r for _, p, r in fake.seen if p == "/blob/model.safetensors"]
    assert ranges == ["bytes=1000-"]
    assert (_dest() / "model.safetensors").read_bytes() == FILES["model.safetensors"]
    await manager.aclose()


async def test_a_finished_file_is_not_fetched_again(tmp_path: Path) -> None:
    fake = FakeHub()
    _dest().mkdir(parents=True, exist_ok=True)
    (_dest() / "model.safetensors").write_bytes(FILES["model.safetensors"])
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    assert fake.count("/blob/model.safetensors") == 0
    assert (_dest() / "config.json").is_file()
    await manager.aclose()


async def test_cancel_stops_without_a_rescan(tmp_path: Path) -> None:
    fake = FakeHub({"model.safetensors": b"y" * 100})
    fake.hold = asyncio.Event()
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await asyncio.sleep(0.05)
    assert await manager.cancel(ref) == (ref, True)
    done = _notes(sent)[-1]["params"]
    assert done["ok"] is False and done["error"] == "cancelled"
    assert fake.count("/admin/api/reload") == 0
    assert not (_dest() / "model.safetensors").exists()
    await manager.aclose()


async def test_a_stall_is_said_in_plain_words_then_the_download_gives_up(tmp_path: Path) -> None:
    fake = FakeHub({"model.safetensors": b"y" * 100})
    fake.hold = asyncio.Event()
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path, omlx_stall=0.05, omlx_give_up=0.15)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    notes = _notes(sent)
    statuses = [n["params"]["status"] for n in notes if n["method"] == "model.pull.progress"]
    assert any("blocking Hugging Face" in s for s in statuses)
    done = notes[-1]["params"]
    assert done["ok"] is False and done["error"].startswith("No data for")
    await manager.aclose()


async def test_an_unreachable_hugging_face_says_why_in_one_line(tmp_path: Path) -> None:
    fake = FakeHub()
    fake.fail = "tls handshake failed\nsecond line"
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    done = _notes(sent)[-1]["params"]
    assert done["error"] == "Hugging Face could not be reached: tls handshake failed"
    await manager.aclose()


@pytest.mark.parametrize(
    ("status", "words"),
    [(404, "There is no model"), (401, "HF_TOKEN"), (500, "HTTP 500")],
)
async def test_a_refused_listing_is_said_plainly(tmp_path: Path, status: int, words: str) -> None:
    fake = FakeHub()
    fake.listing_status = status
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    done = _notes(sent)[-1]["params"]
    assert done["ok"] is False and words in done["error"]
    await manager.aclose()


async def test_omlx_not_running_skips_the_rescan_and_still_succeeds(tmp_path: Path) -> None:
    fake = FakeHub()
    fake.omlx_up = False
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    assert fake.count("/admin/api/reload") == 0
    assert _notes(sent)[-1]["params"]["ok"] is True
    await manager.aclose()


async def test_a_refused_rescan_does_not_fail_the_download(tmp_path: Path) -> None:
    fake = FakeHub()
    fake.reload_status = 401
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await _until_done(manager, ref)
    assert _notes(sent)[-1]["params"]["ok"] is True
    await manager.aclose()


async def test_a_full_repo_id_is_used_as_it_is(tmp_path: Path) -> None:
    fake = FakeHub()
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/someone/Other-MLX")
    await _until_done(manager, ref)
    assert ref == "omlx/someone/Other-MLX"
    assert any(p == "/api/models/someone/Other-MLX" for _, p, _ in fake.seen)
    await manager.aclose()
