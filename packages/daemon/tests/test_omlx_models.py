"""oMLX models: the list, load, unload, pin and delete, against a fake oMLX and a tmp folder."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import GolemSettings
from golem.models.catalog import CatalogEntry
from golem.models.discovery import ModelDiscovery
from golem.models.omlx_models import (
    OmlxModelError,
    OmlxModels,
    merge,
    parse_models,
    scan_folder,
)
from golem.models.prices import PriceBook
from golem.models.pulls import PullManager
from golem.models.router import ModelRouter
from golem.models.speed import SpeedBook

BODY = {
    "object": "list",
    "data": [
        {"id": "Qwen3-8B-4bit", "object": "model", "loaded": True, "pinned": True},
        {"id": "gemma-3-12b", "object": "model", "status": "unloaded", "size": 7_600_000_000},
        {"id": "bare"},
    ],
}


class Fake:
    """A fake oMLX. Records each request as ``METHOD path``."""

    def __init__(self, body: object = BODY, *, pin_route: bool = True) -> None:
        self.body = body
        self.pin_route = pin_route
        self.calls: list[str] = []
        self.down = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(f"{request.method} {request.url.path}")
        if self.down:
            raise httpx.ConnectError("refused", request=request)
        path = request.url.path
        if path == "/v1/models":
            return httpx.Response(200, json=self.body)
        if path.endswith(("/pin", "/unpin")) and not self.pin_route:
            return httpx.Response(404)
        if path.endswith(("/load", "/unload", "/pin", "/unpin")):
            return httpx.Response(200, json={"ok": True})
        return httpx.Response(404)


def _folder(home: Path, name: str, *, config: dict[str, Any] | None = None) -> Path:
    path = home / ".omlx" / "models" / name
    path.mkdir(parents=True)
    (path / "config.json").write_text(json.dumps(config or {}), "utf-8")
    (path / "weights.safetensors").write_bytes(b"x" * 1000)
    return path


def _models(home: Path, fake: Fake) -> OmlxModels:
    return OmlxModels(ModelRouter(GolemSettings()), transport=httpx.MockTransport(fake), home=home)


def _discovery(
    tmp_path: Path, transport: httpx.MockTransport, *, installed: bool = True
) -> ModelDiscovery:
    discovery = ModelDiscovery(
        ModelRouter(GolemSettings()),
        tmp_path / "cache",
        transport=transport,
        ram_gb=36.0,
        catalog=[CatalogEntry(ref="ollama/small:1b", label="S", size_gb=1.0, tags=())],
        hosted=[],
        price_book=PriceBook({}),
        fetch_prices=False,
        ollama_installed=lambda: False,
        omlx_installed=lambda: installed,
        speeds=SpeedBook(None),
    )
    discovery.omlx_home = tmp_path / "home"
    return discovery


def test_the_parser_reads_the_openai_shape_and_the_extras() -> None:
    found = {m.model_id: m for m in parse_models(BODY) or []}
    assert found["Qwen3-8B-4bit"].in_memory is True and found["Qwen3-8B-4bit"].pinned is True
    assert found["gemma-3-12b"].in_memory is False
    assert found["gemma-3-12b"].size_bytes == 7_600_000_000
    assert (found["bare"].in_memory, found["bare"].pinned, found["bare"].ctx) == (None, None, None)


@pytest.mark.parametrize("body", [None, "x", 3, {"data": "no"}, {"data": [3, {"id": ""}, {}]}])
def test_the_parser_gives_up_quietly_on_other_shapes(body: object) -> None:
    assert parse_models(body) in (None, [])


def test_the_parser_accepts_other_spellings() -> None:
    body = {"models": [{"name": "m", "is_loaded": False, "is_pinned": True, "max_model_len": 4096}]}
    [model] = parse_models(body) or []
    assert (model.in_memory, model.pinned, model.ctx) == (False, True, 4096)


def test_the_folder_gives_size_context_and_quantization(tmp_path: Path) -> None:
    config = {"model_type": "qwen3", "max_position_embeddings": 40960, "quantization": {"bits": 4}}
    folder = _folder(tmp_path, "Qwen3-8B-4bit", config=config)
    (tmp_path / ".omlx" / "models" / "stray").mkdir()
    found = scan_folder(tmp_path / ".omlx" / "models")
    size = 1000 + (folder / "config.json").stat().st_size
    assert [(m.model_id, m.size_bytes, m.ctx, m.family, m.quant) for m in found] == [
        ("Qwen3-8B-4bit", size, 40960, "qwen3", "4-bit")
    ]
    live = parse_models({"data": [{"id": "Qwen3-8B-4bit"}]}) or []
    assert merge(live, found)[0].ctx == 40960


async def test_the_list_has_size_context_loaded_and_pinned(tmp_path: Path) -> None:
    _folder(tmp_path / "home", "Qwen3-8B-4bit", config={"max_position_embeddings": 32768})
    discovery = _discovery(tmp_path, httpx.MockTransport(Fake()))
    listing = await discovery.list()
    by_ref = {m.ref: m for m in listing.models}
    qwen = by_ref["omlx/Qwen3-8B-4bit"]
    assert (qwen.in_memory, qwen.pinned, qwen.ctx, qwen.status) == (True, True, 32768, "ready")
    assert (qwen.source, qwen.tier) == ("installed", "local")
    assert by_ref["omlx/gemma-3-12b"].size_gb == 7.6
    assert by_ref["omlx/bare"].in_memory is None
    assert {p.provider: p.status for p in listing.providers}["omlx"] == "ready"
    await discovery.aclose()


async def test_the_same_model_in_ollama_and_omlx_is_two_refs(tmp_path: Path) -> None:
    fake = Fake()

    def network(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": "bare", "size": 1}]})
        if request.url.path == "/api/show":
            return httpx.Response(200, json={})
        return fake(request)

    discovery = _discovery(tmp_path, httpx.MockTransport(network))
    discovery._ollama_installed = lambda: True  # pyright: ignore[reportPrivateUsage]
    refs = {m.ref for m in (await discovery.list()).models}
    assert {"ollama/bare", "omlx/bare"} <= refs
    await discovery.aclose()


async def test_a_stopped_omlx_lists_the_folders_it_last_had_as_down(tmp_path: Path) -> None:
    _folder(tmp_path / "home", "Qwen3-8B-4bit")
    fake = Fake()
    fake.down = True
    discovery = _discovery(tmp_path, httpx.MockTransport(fake))
    listing = await discovery.list()
    model = {m.ref: m for m in listing.models}["omlx/Qwen3-8B-4bit"]
    assert (model.status, model.in_memory, model.pinned) == ("server_down", None, None)
    assert {p.provider: p.status for p in listing.providers}["omlx"] == "server_down"
    await discovery.aclose()


async def test_omlx_that_is_not_installed_and_not_used_stays_unlisted(tmp_path: Path) -> None:
    discovery = _discovery(tmp_path, httpx.MockTransport(Fake()), installed=False)
    listing = await discovery.list()
    assert {p.provider: p.status for p in listing.providers}["omlx"] == "unlisted"
    assert not [m for m in listing.models if m.provider == "omlx"]
    await discovery.aclose()


async def test_load_and_unload_call_the_routes(tmp_path: Path) -> None:
    fake = Fake()
    models = _models(tmp_path, fake)
    assert (await models.load("omlx/Qwen3-8B-4bit")).ref == "omlx/Qwen3-8B-4bit"
    await models.unload("omlx/Qwen3-8B-4bit")
    assert fake.calls == [
        "POST /v1/models/Qwen3-8B-4bit/load",
        "POST /v1/models/Qwen3-8B-4bit/unload",
    ]
    with pytest.raises(OmlxModelError, match="not an oMLX model"):
        await models.load("ollama/qwen3:8b")
    fake.down = True
    with pytest.raises(OmlxModelError, match="does not answer"):
        await models.load("omlx/x")


async def test_pin_uses_the_route_and_falls_back_to_the_settings_file(tmp_path: Path) -> None:
    fake = Fake()
    await _models(tmp_path, fake).pin("omlx/a", True)
    assert fake.calls == ["POST /v1/models/a/pin"]
    await _models(tmp_path, fake).pin("omlx/a", False)
    assert fake.calls[-1] == "POST /v1/models/a/unpin"

    settings = tmp_path / ".omlx" / "settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"port": 8000, "pinned_models": ["b"]}), "utf-8")
    models = _models(tmp_path, Fake(pin_route=False))
    await models.pin("omlx/a", True)
    assert json.loads(settings.read_text("utf-8")) == {"port": 8000, "pinned_models": ["b", "a"]}
    await models.pin("omlx/b", False)
    assert json.loads(settings.read_text("utf-8"))["pinned_models"] == ["a"]


async def test_delete_unloads_then_removes_only_the_folder(tmp_path: Path) -> None:
    keep = _folder(tmp_path, "keep")
    gone = _folder(tmp_path, "gone")
    fake = Fake()
    target, removed = await _models(tmp_path, fake).delete("omlx/gone")
    assert (target.ref, removed) == ("omlx/gone", True)
    assert fake.calls == ["POST /v1/models/gone/unload"]
    assert not gone.exists() and keep.exists()
    assert (await _models(tmp_path, fake).delete("omlx/gone"))[1] is False


async def test_delete_works_with_omlx_stopped(tmp_path: Path) -> None:
    gone = _folder(tmp_path, "gone")
    fake = Fake()
    fake.down = True
    assert (await _models(tmp_path, fake).delete("omlx/gone"))[1] is True
    assert not gone.exists()


async def test_delete_never_leaves_the_models_folder(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "precious.txt").write_text("keep", "utf-8")
    root = tmp_path / ".omlx" / "models"
    root.mkdir(parents=True)
    (root / "link").symlink_to(outside, target_is_directory=True)
    models = _models(tmp_path, Fake())
    for name in ("omlx/link", "omlx/../outside", "omlx/a/../../../outside", "omlx//etc"):
        with pytest.raises(OmlxModelError):
            await models.delete(name)
    assert (outside / "precious.txt").read_text("utf-8") == "keep"
    assert (root / "link").is_symlink()


async def test_the_models_folder_comes_from_omlx_own_settings(tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    gone = elsewhere / "gone"
    gone.mkdir(parents=True)
    settings = tmp_path / ".omlx" / "settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"model": {"model_dir": str(elsewhere)}}), "utf-8")
    assert (await _models(tmp_path, Fake()).delete("omlx/gone"))[1] is True
    assert not gone.exists()


async def test_the_methods_work_over_the_wire(short_home: Path) -> None:
    fake = Fake()
    _folder(short_home, "gone")

    def pulls(router: ModelRouter, ram: float | None) -> PullManager:
        return PullManager(router, transport=httpx.MockTransport(fake), ram_gb=ram)

    app, task = await start_daemon(short_home, pulls=pulls, user_home=short_home)
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        await client.call("hello", HELLO)
        loaded = rpc_result(await client.call("model.load", {"name": "omlx/a"}))
        assert loaded == {"ref": "omlx/a", "in_memory": True}
        unloaded = rpc_result(await client.call("model.unload", {"name": "omlx/a"}))
        assert unloaded == {"ref": "omlx/a", "in_memory": False}
        pinned = rpc_result(await client.call("model.pin", {"name": "omlx/a", "pinned": True}))
        assert pinned == {"ref": "omlx/a", "pinned": True}
        deleted = rpc_result(await client.call("model.delete", {"name": "omlx/gone"}))
        assert deleted == {"ref": "omlx/gone", "deleted": True}
        assert not (short_home / ".omlx" / "models" / "gone").exists()
        assert "error" in await client.call("model.load", {"name": "ollama/qwen3:8b"})
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_speed_notes_are_kept_per_ref_so_both_engines_have_their_own() -> None:
    book = SpeedBook(None)
    book.note("omlx/m", reply_tokens=100, reply_ms=1000)
    book.note("ollama/m", reply_tokens=100, reply_ms=2000)
    omlx, ollama = book.speed("omlx/m"), book.speed("ollama/m")
    assert omlx is not None and ollama is not None
    assert (omlx.reply_tps, ollama.reply_tps) == (100.0, 50.0)
