"""Routing knows a turn has a picture (#2495): auto picks a model that can see, asks the paid
question with the picture count, and never refuses when no model can see."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

from fakes import ScriptedChatModel
from langchain_core.language_models import BaseChatModel
from test_files import png
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import GolemSettings, ModelPrice, RoutingSettings
from golem.models.facts import ModelFacts
from golem.models.router import ModelRouter
from golem.models.tiers import Tier, blended

LOCAL = "ollama/small"
SEEING = "ollama/eyes"
BIG = "anthropic/big"


def _facts(
    ref: str, tier: Tier, window: int, *, vision: bool, price: float | None = None
) -> ModelFacts:
    model_price = None if price is None else ModelPrice(input=price, output=price)
    return ModelFacts(
        ref=ref,
        profile=ref,
        tier=tier,
        ready=True,
        why_not_ready=None,
        window=window,
        window_exact=True,
        tools=True,
        vision=vision,
        price=model_price,
        blended=None if model_price is None else blended(model_price),
        prompt_tps=None,
        reply_tps=None,
        tool_score=None,
    )


class _Facts:
    def __init__(self, *models: ModelFacts) -> None:
        self.models = list(models)

    async def facts(
        self, refs: Sequence[str], *, overrides: Mapping[str, float | str] | None = None
    ) -> list[ModelFacts]:
        del refs, overrides
        return list(self.models)


class _Router(ModelRouter):
    def __init__(self, settings: GolemSettings) -> None:
        super().__init__(settings)
        self.models: dict[str, ScriptedChatModel] = {}

    def chat_model(
        self,
        profile: str,
        overrides: Mapping[str, float | str] | None = None,
        *,
        local_only: bool = False,
    ) -> BaseChatModel:
        del local_only
        ref = self.resolve(profile).ref
        return self.models.setdefault(ref, ScriptedChatModel(replies=["done"] * 4))


def _router(folder: Path | None = None) -> _Router:
    return _Router(
        GolemSettings(
            routing=RoutingSettings.model_validate(
                {
                    "mode": "auto",
                    "local_only": [] if folder is None else [str(folder)],
                    "ladder": {"frontier": BIG},
                }
            )
        )
    )


def _data(event: Mapping[str, object]) -> dict[str, Any]:
    return cast(dict[str, Any], cast(dict[str, object], event["params"])["data"])


def _of(client: RpcClient, kind: str) -> list[dict[str, Any]]:
    return [_data(e) for e in client.events if cast(dict[str, Any], e["params"])["type"] == kind]


async def _start(
    home: Path, router: _Router, *models: ModelFacts, folder: Path | None = None
) -> tuple[Any, Any, RpcClient, str, dict[str, Any]]:
    app, task = await start_daemon(home, router=router, facts=_Facts(*models))
    client = await RpcClient.connect(app.paths.socket_path)
    await client.call("hello", HELLO)
    params: dict[str, object] = {"model_profile": LOCAL}
    if folder is not None:
        params["cwd"] = str(folder)
    created = rpc_result(await client.call("session.create", params))
    session_id = cast(str, created["session_id"])
    rpc_result(await client.call("session.attach", {"session_id": session_id, "after_seq": 0}))
    rpc_result(await client.call("session.set_route", {"session_id": session_id, "mode": "auto"}))
    data = png(40, 30)
    begun = rpc_result(await client.call("file.begin", {"name": "cat.png", "size": len(data)}))
    await client.call(
        "file.chunk",
        {"upload_id": begun["upload_id"], "seq": 0, "data": base64.b64encode(data).decode()},
    )
    done = rpc_result(await client.call("file.commit", {"upload_id": begun["upload_id"]}))
    return app, task, client, session_id, cast(dict[str, Any], done["file"])


async def _send_picture(client: RpcClient, session_id: str, info: dict[str, Any]) -> str:
    result = rpc_result(
        await client.call(
            "message.send",
            {"session_id": session_id, "text": "what is this?", "files": [info["id"]]},
        )
    )
    return cast(str, result["run_id"])


async def _ended(client: RpcClient) -> None:
    for _ in range(300):
        await client.take_events()
        if _of(client, "run.completed") or _of(client, "run.failed"):
            return
        await asyncio.sleep(0.01)
    raise TimeoutError


def _called(router: _Router) -> list[str]:
    return [ref for ref, model in router.models.items() if model.seen]


async def test_auto_sends_a_picture_to_a_local_model_that_can_see(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(SEEING, "local", 8000, vision=True),
    )
    try:
        await _send_picture(client, sid, info)
        await _ended(client)
        assert _called(router) == [SEEING]
        detail = cast(str, _of(client, "model.routed")[0]["detail"])
        assert "can read pictures" in detail
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_auto_with_only_a_paid_vision_model_asks_and_names_the_picture(
    short_home: Path,
) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(BIG, "frontier", 200000, vision=True, price=5.0),
    )
    try:
        run_id = await _send_picture(client, sid, info)
        asked = _data(await client.wait_for_event("route.consent.needed"))
        assert asked["model_profile"] == BIG
        assert "1 picture" in cast(str, asked["why"])
        assert _called(router) == []
        # "local" runs the turn on the normal local pick, the picture in note form.
        rpc_result(
            await client.call(
                "route.consent.answer", {"session_id": sid, "run_id": run_id, "answer": "local"}
            )
        )
        await _ended(client)
        assert _called(router) == [LOCAL]
        assert not _of(client, "run.failed")
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_local_only_folder_never_sends_a_picture_off_this_mac(short_home: Path) -> None:
    work = short_home / "work"
    work.mkdir()
    router = _router(work)
    app, task, client, sid, info = await _start(
        short_home,
        router,
        _facts(LOCAL, "local", 32000, vision=False),
        _facts(BIG, "frontier", 200000, vision=True, price=5.0),
        folder=work,
    )
    try:
        await _send_picture(client, sid, info)
        await _ended(client)
        assert not _of(client, "route.consent.needed")
        assert _called(router) == [LOCAL]
        assert not _of(client, "run.failed")
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_no_vision_model_at_all_still_runs_the_turn(short_home: Path) -> None:
    router = _router()
    app, task, client, sid, info = await _start(
        short_home, router, _facts(LOCAL, "local", 32000, vision=False)
    )
    try:
        await _send_picture(client, sid, info)
        await _ended(client)
        assert _called(router) == [LOCAL]
        assert _of(client, "run.completed")
    finally:
        await client.close()
        await stop_daemon(app, task)
