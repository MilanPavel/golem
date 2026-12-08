"""oMLX downloads through a fake admin API: start, follow, stop, retry, and the errors."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from pydantic import BaseModel

from golem.config import GolemSettings
from golem.models.pulls import PullError, PullManager
from golem.models.router import ModelRouter

pytestmark = pytest.mark.usefixtures("darwin_platform")

REPO = "mlx-community/Qwen3-8B-4bit"


def _task(**fields: Any) -> dict[str, Any]:
    return {"task_id": "t1", "repo_id": REPO, "status": "pending", **fields}


class FakeAdmin:
    """oMLX's admin download routes.

    The first ``GET tasks`` (golem's look before it starts) answers ``known``; every later one
    answers the next of ``steps``, the last one again and again.
    """

    def __init__(
        self, known: list[dict[str, Any]] | None = None, steps: list[dict[str, Any]] | None = None
    ) -> None:
        self.known = known or []
        self.steps = steps or [_task(status="downloading", progress=1)]
        self.seen: list[tuple[str, str, object]] = []
        self.auth = 200
        self.gets = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        path = request.url.path
        self.seen.append((request.method, path, body))
        if not path.startswith("/admin/api/hf/"):
            return httpx.Response(404)
        if self.auth != 200:
            return httpx.Response(self.auth, json={"detail": "nope"})
        if path == "/admin/api/hf/tasks":
            self.gets += 1
            if self.gets == 1:
                return httpx.Response(200, json={"tasks": self.known})
            step = self.steps.pop(0) if len(self.steps) > 1 else self.steps[0]
            return httpx.Response(200, json={"tasks": [step]})
        if path == "/admin/api/hf/download" or path.startswith("/admin/api/hf/retry/"):
            return httpx.Response(200, json={"success": True, "task": _task()})
        if path.startswith("/admin/api/hf/cancel/"):
            return httpx.Response(200, json={"success": True})
        return httpx.Response(404)

    def calls(self, path: str) -> list[object]:
        return [body for _, p, body in self.seen if p == path]


def _manager(
    fake: FakeAdmin, sent: list[BaseModel], tmp_path: Path, token: str | None = None
) -> PullManager:
    return PullManager(
        ModelRouter(GolemSettings()),
        transport=httpx.MockTransport(fake),
        broadcast=sent.append,
        models_dir=tmp_path,
        clock=lambda: 0.0,
        omlx_poll=0.0,
        hf_token=lambda: token,
    )


def _notes(sent: list[BaseModel]) -> list[dict[str, Any]]:
    return [cast(dict[str, Any], json.loads(item.model_dump_json())) for item in sent]


async def _until_done(manager: PullManager, ref: str) -> None:
    for _ in range(300):
        if ref not in manager.pulling():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the pull did not end")


async def test_a_download_posts_the_repo_and_maps_the_task_into_pull_events(
    tmp_path: Path,
) -> None:
    running = _task(
        status="downloading",
        progress=25.0,
        downloaded_size=250,
        total_size=1000,
        speed_bps=5_000_000,
        eta_seconds=90,
    )
    done = {**running, "progress": 100.0, "downloaded_size": 1000, "status": "completed"}
    fake = FakeAdmin(steps=[running, done])
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path, token="hf_x")
    ref, started = await manager.start("omlx/Qwen3-8B-4bit")
    assert (ref, started) == ("omlx/Qwen3-8B-4bit", True)
    await _until_done(manager, ref)
    assert fake.calls("/admin/api/hf/download") == [{"repo_id": REPO, "hf_token": "hf_x"}]
    notes = _notes(sent)
    progress = [n["params"] for n in notes if n["method"] == "model.pull.progress"]
    assert progress[0] == {
        "ref": ref,
        "status": "downloading · 5.0 MB/s · 1 min 30 s left",
        "completed": 250,
        "total": 1000,
        "progress": 0.25,
    }
    assert progress[-1]["progress"] == 1.0
    assert notes[-1]["method"] == "model.pull.done"
    assert notes[-1]["params"]["ok"] is True
    await manager.aclose()


async def test_a_running_task_is_joined_and_a_failure_ends_the_pull(tmp_path: Path) -> None:
    fake = FakeAdmin(
        known=[_task(status="downloading")],
        steps=[_task(status="failed", error="no space")],
    )
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, started = await manager.start("omlx/Qwen3-8B-4bit")
    assert started is True
    await _until_done(manager, ref)
    done = _notes(sent)[-1]["params"]
    assert done["ok"] is False and done["error"] == "no space"
    assert fake.calls("/admin/api/hf/download") == []
    await manager.aclose()


async def test_a_failed_earlier_task_is_retried_not_posted_again(tmp_path: Path) -> None:
    fake = FakeAdmin(known=[_task(status="failed", error="reset")])
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    assert fake.calls("/admin/api/hf/retry/t1") == [{}]
    assert fake.calls("/admin/api/hf/download") == []
    await manager.cancel(ref)
    await manager.aclose()


async def test_cancel_stops_the_task_in_omlx(tmp_path: Path) -> None:
    fake = FakeAdmin()
    sent: list[BaseModel] = []
    manager = _manager(fake, sent, tmp_path)
    ref, _ = await manager.start("omlx/Qwen3-8B-4bit")
    await asyncio.sleep(0.02)
    assert await manager.cancel(ref) == (ref, True)
    assert fake.calls("/admin/api/hf/cancel/t1") == [None]
    done = _notes(sent)[-1]["params"]
    assert done["ok"] is False and done["error"] == "cancelled"
    await manager.aclose()


@pytest.mark.parametrize("status", [401, 403])
async def test_a_refused_key_says_what_to_do(tmp_path: Path, status: int) -> None:
    fake = FakeAdmin()
    fake.auth = status
    manager = _manager(fake, [], tmp_path)
    with pytest.raises(PullError, match="main API key"):
        await manager.start("omlx/Qwen3-8B-4bit")
    await manager.aclose()


async def test_omlx_not_running_says_to_start_it(tmp_path: Path) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    manager = PullManager(
        ModelRouter(GolemSettings()),
        transport=httpx.MockTransport(refuse),
        models_dir=tmp_path,
        omlx_poll=0.0,
    )
    with pytest.raises(PullError, match="oMLX does not answer"):
        await manager.start("omlx/Qwen3-8B-4bit")
    await manager.aclose()


async def test_a_full_repo_id_is_used_as_it_is(tmp_path: Path) -> None:
    fake = FakeAdmin()
    manager = _manager(fake, [], tmp_path)
    ref, _ = await manager.start("omlx/someone/Other-MLX")
    assert fake.calls("/admin/api/hf/download") == [{"repo_id": "someone/Other-MLX"}]
    assert ref == "omlx/someone/Other-MLX"
    await manager.cancel(ref)
    await manager.aclose()
