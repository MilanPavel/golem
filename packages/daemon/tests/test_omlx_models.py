"""oMLX models: the list, load, unload, pin and delete, against a fake oMLX and a tmp folder."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from test_server import HELLO, RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import GolemSettings
from golem.models import omlx
from golem.models.catalog import CatalogEntry
from golem.models.discovery import ModelDiscovery
from golem.models.facts import facts_of
from golem.models.omlx_models import (
    DELETE_NEEDS_KEY,
    PIN_NEEDS_KEY,
    OmlxModelError,
    OmlxModels,
    parse_models,
    parse_status,
    scan_folders,
)
from golem.models.prices import PriceBook
from golem.models.pulls import PullManager
from golem.models.router import ModelRouter
from golem.models.speed import SpeedBook

STATUS = {
    "final_ceiling": 30_000_000_000,
    "current_model_memory": 4_600_000_000,
    "model_count": 3,
    "loaded_count": 1,
    "models": [
        {
            "id": "Qwen3-8B-4bit",
            "model_path": "/m/Qwen3-8B-4bit",
            "loaded": True,
            "is_loading": False,
            "estimated_size": 4_000_000_000,
            "actual_size": 4_600_000_000,
            "pinned": True,
            "model_context_length": 32768,
            "model_type": "llm",
            "engine_type": "batched",
        },
        {
            "id": "gemma-3-12b",
            "loaded": False,
            "is_loading": False,
            "estimated_size": 7_600_000_000,
            "actual_size": None,
            "pinned": False,
            "max_context_window": 131072,
            "model_type": "vlm",
            "engine_type": "vlm",
        },
        {"id": "bare", "loaded": False, "pinned": False},
    ],
}
LIST = {"object": "list", "data": [{"id": "Qwen3-8B-4bit", "max_model_len": 8192}, {"id": "x"}]}


class Fake:
    """A fake oMLX. Records each request as ``METHOD path`` and the Bearer key."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.keys: list[str | None] = []
        self.bodies: list[str] = []
        self.down = False
        self.status_works = True
        self.health: tuple[int, dict[str, Any]] = (200, {"status": "healthy"})
        self.replies: dict[str, httpx.Response] = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(f"{request.method} {request.url.path}")
        self.keys.append(request.headers.get("authorization"))
        self.bodies.append(request.content.decode())
        if self.down:
            raise httpx.ConnectError("refused", request=request)
        path = request.url.path
        if path == "/health":
            return httpx.Response(self.health[0], json=self.health[1])
        found = self.replies.get(f"{request.method} {path}")
        if found is not None:
            return found
        if path == "/v1/models/status" and self.status_works:
            return httpx.Response(200, json=STATUS)
        if path == "/v1/models":
            return httpx.Response(200, json=LIST)
        if request.method in ("POST", "PUT", "DELETE"):
            return httpx.Response(200, json={"status": "ok", "success": True})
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


def test_the_status_parser_reads_the_real_shape() -> None:
    found = {m.model_id: m for m in parse_status(STATUS) or []}
    qwen = found["Qwen3-8B-4bit"]
    assert (qwen.in_memory, qwen.pinned, qwen.size_bytes, qwen.ctx) == (
        True,
        True,
        4_600_000_000,
        32768,
    )
    gemma = found["gemma-3-12b"]
    assert (gemma.in_memory, gemma.size_bytes, gemma.ctx) == (False, 7_600_000_000, 131072)
    assert (found["bare"].size_bytes, found["bare"].ctx) == (None, None)


@pytest.mark.parametrize("body", [None, "x", 3, {"models": "no"}, {"data": []}])
def test_the_status_parser_gives_up_quietly_on_other_shapes(body: object) -> None:
    assert parse_status(body) is None


def test_the_plain_list_has_ids_and_the_context_only() -> None:
    found = {m.model_id: m for m in parse_models(LIST) or []}
    assert found["Qwen3-8B-4bit"].ctx == 8192
    assert (found["x"].in_memory, found["x"].pinned, found["x"].size_bytes) == (None, None, None)


def test_the_folder_gives_size_context_and_quantization(tmp_path: Path) -> None:
    config = {"model_type": "qwen3", "max_position_embeddings": 40960, "quantization": {"bits": 4}}
    folder = _folder(tmp_path, "Qwen3-8B-4bit", config=config)
    (tmp_path / ".omlx" / "models" / "stray").mkdir()
    found = scan_folders([tmp_path / ".omlx" / "models"])
    size = 1000 + (folder / "config.json").stat().st_size
    assert [(m.model_id, m.size_bytes, m.ctx, m.family, m.quant) for m in found] == [
        ("Qwen3-8B-4bit", size, 40960, "qwen3", "4-bit")
    ]


def test_the_settings_keys_are_the_real_ones(tmp_path: Path) -> None:
    base = tmp_path / ".omlx"
    base.mkdir()
    assert omlx.model_dirs(tmp_path) == [base / "models"]
    settings = base / "settings.json"
    settings.write_text(json.dumps({"model": {"model_dir": "/old"}}), "utf-8")
    assert omlx.model_dirs(tmp_path) == [Path("/old")]
    body = {
        "model": {"model_dirs": ["/a", "/b"], "model_dir": "/old"},
        "scheduler": {"max_concurrent_requests": 6},
    }
    settings.write_text(json.dumps(body), "utf-8")
    assert omlx.model_dirs(tmp_path) == [Path("/a"), Path("/b")]
    assert omlx.read_own_settings(settings) == (6, "/a")
    assert omlx.read_own_settings(base / "nope.json") == (None, None)


def test_the_base_path_follows_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OMLX_BASE_PATH", "/somewhere")
    assert omlx.base_path() == Path("/somewhere")
    assert omlx.own_settings_file() == Path("/somewhere/settings.json")


async def test_the_list_has_size_context_loaded_and_pinned(tmp_path: Path) -> None:
    discovery = _discovery(tmp_path, httpx.MockTransport(Fake()))
    listing = await discovery.list()
    by_ref = {m.ref: m for m in listing.models}
    qwen = by_ref["omlx/Qwen3-8B-4bit"]
    assert (qwen.in_memory, qwen.pinned, qwen.ctx, qwen.status) == (True, True, 32768, "ready")
    assert (qwen.source, qwen.tier, qwen.size_gb) == ("installed", "local", 4.6)
    assert by_ref["omlx/gemma-3-12b"].size_gb == 7.6
    assert by_ref["omlx/bare"].in_memory is False
    assert {p.provider: p.status for p in listing.providers}["omlx"] == "ready"
    await discovery.aclose()


async def test_the_plain_list_is_the_fallback(tmp_path: Path) -> None:
    fake = Fake()
    fake.status_works = False
    fake.replies["GET /v1/models/status"] = httpx.Response(500)
    discovery = _discovery(tmp_path, httpx.MockTransport(fake))
    by_ref = {m.ref: m for m in (await discovery.list()).models}
    assert by_ref["omlx/Qwen3-8B-4bit"].ctx == 8192
    assert (by_ref["omlx/x"].in_memory, by_ref["omlx/x"].pinned) == (None, None)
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


async def test_a_server_that_refuses_the_key_lists_the_folders_but_is_up(tmp_path: Path) -> None:
    _folder(tmp_path / "home", "Qwen3-8B-4bit")
    fake = Fake()
    fake.replies["GET /v1/models/status"] = httpx.Response(401)
    fake.replies["GET /v1/models"] = httpx.Response(401)
    discovery = _discovery(tmp_path, httpx.MockTransport(fake))
    model = {m.ref: m for m in (await discovery.list()).models}["omlx/Qwen3-8B-4bit"]
    assert model.status == "ready"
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


async def test_the_documented_statuses_have_plain_messages(tmp_path: Path) -> None:
    fake = Fake()
    models = _models(tmp_path, fake)
    fake.replies["POST /v1/models/a/load"] = httpx.Response(507)
    with pytest.raises(OmlxModelError, match="doesn't fit in memory"):
        await models.load("omlx/a")
    fake.replies["POST /v1/models/a/load"] = httpx.Response(409)
    with pytest.raises(OmlxModelError, match="busy loading"):
        await models.load("omlx/a")
    fake.replies["POST /v1/models/a/load"] = httpx.Response(404)
    with pytest.raises(OmlxModelError, match="does not know a"):
        await models.load("omlx/a")
    fake.replies["POST /v1/models/a/unload"] = httpx.Response(202, json={"status": "unloading"})
    assert (await models.unload("omlx/a")).ref == "omlx/a"
    fake.replies["POST /v1/models/a/unload"] = httpx.Response(400)
    assert (await models.unload("omlx/a")).ref == "omlx/a"
    fake.replies["POST /v1/models/a/unload"] = httpx.Response(409)
    with pytest.raises(OmlxModelError, match="still loading"):
        await models.unload("omlx/a")


async def test_pin_uses_the_admin_settings_route(tmp_path: Path) -> None:
    fake = Fake()
    fake.replies["PUT /admin/api/models/a/settings"] = httpx.Response(200, json={})
    models = _models(tmp_path, fake)
    await models.pin("omlx/a", True)
    await models.pin("omlx/a", False)
    assert fake.calls == ["PUT /admin/api/models/a/settings"] * 2
    assert [json.loads(b) for b in fake.bodies] == [{"is_pinned": True}, {"is_pinned": False}]
    settings = tmp_path / ".omlx" / "settings.json"
    assert not settings.exists()


async def test_pin_without_admin_rights_says_so_and_writes_nothing(tmp_path: Path) -> None:
    settings = tmp_path / ".omlx" / "settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"port": 8000}), "utf-8")
    for reply in (
        httpx.Response(401),
        httpx.Response(403),
        httpx.Response(303, headers={"location": "/admin"}),
    ):
        fake = Fake()
        fake.replies["PUT /admin/api/models/a/settings"] = reply
        with pytest.raises(OmlxModelError) as raised:
            await _models(tmp_path, fake).pin("omlx/a", True)
        assert str(raised.value) == PIN_NEEDS_KEY
    assert json.loads(settings.read_text("utf-8")) == {"port": 8000}


async def test_the_key_goes_out_as_a_bearer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMLX_KEY_TEST", "secret")
    router = ModelRouter(GolemSettings(omlx={"api_key_env": "OMLX_KEY_TEST"}))  # type: ignore[arg-type]
    fake = Fake()
    models = OmlxModels(router, transport=httpx.MockTransport(fake), home=tmp_path)
    await models.load("omlx/a")
    assert fake.keys == ["Bearer secret"]


async def test_delete_goes_through_omlx_while_it_runs(tmp_path: Path) -> None:
    folder = _folder(tmp_path, "gone")
    fake = Fake()
    target, removed = await _models(tmp_path, fake).delete("omlx/gone")
    assert (target.ref, removed) == ("omlx/gone", True)
    assert fake.calls == ["GET /health", "DELETE /admin/api/hf/models/gone"]
    assert folder.exists()  # oMLX removes it, not golem


async def test_delete_behind_a_running_server_without_rights_keeps_the_folder(
    tmp_path: Path,
) -> None:
    folder = _folder(tmp_path, "gone")
    fake = Fake()
    fake.replies["DELETE /admin/api/hf/models/gone"] = httpx.Response(401)
    with pytest.raises(OmlxModelError) as raised:
        await _models(tmp_path, fake).delete("omlx/gone")
    assert str(raised.value) == DELETE_NEEDS_KEY
    assert folder.exists()


async def test_a_server_that_is_still_loading_counts_as_running(tmp_path: Path) -> None:
    folder = _folder(tmp_path, "gone")
    fake = Fake()
    fake.health = (503, {"status": "loading"})
    await _models(tmp_path, fake).delete("omlx/gone")
    assert "DELETE /admin/api/hf/models/gone" in fake.calls
    assert folder.exists()


async def test_delete_with_omlx_stopped_removes_only_the_folder(tmp_path: Path) -> None:
    keep = _folder(tmp_path, "keep")
    gone = _folder(tmp_path, "gone")
    fake = Fake()
    fake.down = True
    target, removed = await _models(tmp_path, fake).delete("omlx/gone")
    assert (target.ref, removed) == ("omlx/gone", True)
    assert not gone.exists() and keep.exists()
    assert (await _models(tmp_path, fake).delete("omlx/gone"))[1] is False


async def test_delete_never_leaves_the_models_folder(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "precious.txt").write_text("keep", "utf-8")
    root = tmp_path / ".omlx" / "models"
    root.mkdir(parents=True)
    (root / "link").symlink_to(outside, target_is_directory=True)
    fake = Fake()
    fake.down = True
    models = _models(tmp_path, fake)
    for name in ("omlx/link", "omlx/../outside", "omlx/a/../../../outside", "omlx//etc"):
        with pytest.raises(OmlxModelError):
            await models.delete(name)
    assert (outside / "precious.txt").read_text("utf-8") == "keep"
    assert (root / "link").is_symlink()


async def test_the_models_folders_come_from_omlx_own_settings(tmp_path: Path) -> None:
    first, second = tmp_path / "first", tmp_path / "second"
    gone = second / "gone"
    gone.mkdir(parents=True)
    first.mkdir()
    settings = tmp_path / ".omlx" / "settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"model": {"model_dirs": [str(first), str(second)]}}), "utf-8")
    fake = Fake()
    fake.down = True
    assert (await _models(tmp_path, fake).delete("omlx/gone"))[1] is True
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
        assert "error" in await client.call("model.load", {"name": "ollama/qwen3:8b"})
    finally:
        await client.close()
        await stop_daemon(app, task)


def test_speed_notes_are_kept_per_ref_so_both_engines_have_their_own() -> None:
    book = SpeedBook(None)
    book.note("omlx/m", reply_tokens=100, reply_ms=1000)
    book.note("ollama/m", reply_tokens=100, reply_ms=2000)
    omlx_speed, ollama_speed = book.speed("omlx/m"), book.speed("ollama/m")
    assert omlx_speed is not None and ollama_speed is not None
    assert (omlx_speed.reply_tps, ollama_speed.reply_tps) == (100.0, 50.0)


def test_the_status_says_which_model_is_a_vision_model() -> None:
    found = {m.model_id: m for m in parse_status(STATUS) or []}
    assert found["gemma-3-12b"].vision is True
    assert found["Qwen3-8B-4bit"].vision is False
    assert found["bare"].vision is None  # oMLX did not say


def test_the_plain_list_says_it_too_when_it_carries_a_type() -> None:
    body = {
        "data": [{"id": "v", "model_type": "vlm"}, {"id": "t", "model_type": "llm"}, {"id": "n"}]
    }
    found = {m.model_id: m.vision for m in parse_models(body) or []}
    assert found == {"v": True, "t": False, "n": None}


def test_a_folder_with_a_vision_part_is_a_vision_model(tmp_path: Path) -> None:
    _folder(tmp_path, "seer", config={"model_type": "qwen3_vl", "vision_config": {"depth": 4}})
    _folder(tmp_path, "plain", config={"model_type": "qwen3"})
    found = {m.model_id: m.vision for m in scan_folders([tmp_path / ".omlx" / "models"])}
    assert found == {"seer": True, "plain": False}


async def _vision_of_listing(tmp_path: Path, fake: Fake) -> dict[str, bool]:
    discovery = _discovery(tmp_path, httpx.MockTransport(fake))
    try:
        models = (await discovery.list()).models
    finally:
        await discovery.aclose()
    return {m.ref: "vision" in m.categories for m in models if m.provider == "omlx"}


async def test_a_vision_model_a_text_model_and_one_that_cannot_be_told(tmp_path: Path) -> None:
    seen = await _vision_of_listing(tmp_path, Fake())
    assert seen == {
        "omlx/gemma-3-12b": True,
        "omlx/Qwen3-8B-4bit": False,
        "omlx/bare": False,  # oMLX does not say: treated as unable to see
    }


async def test_the_facts_of_an_omlx_model_carry_vision(tmp_path: Path) -> None:
    discovery = _discovery(tmp_path, httpx.MockTransport(Fake()))
    try:
        models = {m.ref: m for m in (await discovery.list()).models}
    finally:
        await discovery.aclose()
    facts = {
        ref: facts_of(models[ref], window=None, speed=None, ollama=False)
        for ref in ("omlx/gemma-3-12b", "omlx/Qwen3-8B-4bit", "omlx/bare")
    }
    assert {ref: f.vision for ref, f in facts.items()} == {
        "omlx/gemma-3-12b": True,
        "omlx/Qwen3-8B-4bit": False,
        "omlx/bare": False,
    }


async def test_the_live_fact_beats_the_catalog_for_an_installed_pick(tmp_path: Path) -> None:
    fake = Fake()
    catalog = [
        CatalogEntry(
            ref="omlx/Qwen3-8B-4bit",
            label="Q",
            size_gb=4.0,
            tags=(),
            categories=("general", "vision"),
        ),
        CatalogEntry(
            ref="omlx/gemma-3-12b", label="G", size_gb=7.0, tags=(), categories=("general",)
        ),
        CatalogEntry(
            ref="omlx/not-installed",
            label="N",
            size_gb=7.0,
            tags=(),
            categories=("general", "vision"),
        ),
    ]
    discovery = _discovery(tmp_path, httpx.MockTransport(fake))
    discovery._catalog = catalog  # pyright: ignore[reportPrivateUsage]
    try:
        models = {m.ref: m for m in (await discovery.list()).models}
    finally:
        await discovery.aclose()
    assert "vision" not in models["omlx/Qwen3-8B-4bit"].categories
    assert "vision" in models["omlx/gemma-3-12b"].categories
    # Not installed: nothing live to ask, the catalog's word stands.
    assert "vision" in models["omlx/not-installed"].categories
