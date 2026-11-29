"""With GOLEM_APP read-only and a separate GOLEM_HOME, a chat writes only state and run."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest
from conftest import make_short_home
from fakes import ScriptedChatModel
from test_chat_server import _open  # pyright: ignore[reportPrivateUsage]
from test_server import HELLO, RpcClient, start_daemon, stop_daemon

from golem.models.router import ModelRouter


def _tree(root: Path) -> dict[str, tuple[int, int]]:
    return {
        str(p.relative_to(root)): (p.stat().st_mtime_ns, p.stat().st_size)
        for p in sorted(root.rglob("*"))
    }


async def test_chat_writes_nothing_under_the_definition_root(
    monkeypatch: pytest.MonkeyPatch, short_home: Path
) -> None:
    app_root = short_home / "app"
    (app_root / "agents").mkdir(parents=True)
    (app_root / "config.toml").write_text("", encoding="utf-8")
    run_root = make_short_home(Path(__file__).resolve().parents[3])
    state = short_home / "state"
    state.mkdir()
    monkeypatch.setenv("GOLEM_APP", str(app_root))
    monkeypatch.setenv("GOLEM_RUN", str(run_root))
    before = _tree(app_root)
    for path in (app_root, app_root / "agents"):
        path.chmod(stat.S_IRUSR | stat.S_IXUSR)
    model = ScriptedChatModel(replies=["Hi"])
    app, task = await start_daemon(state, router=ModelRouter(model=model))
    client = await RpcClient.connect(app.paths.socket_path)
    try:
        assert app.paths.socket_path.parent == run_root.resolve()
        assert "result" in await client.call("hello", HELLO)
        session_id = await _open(client)
        await client.call("message.send", {"session_id": session_id, "text": "hello"})
        await client.wait_for_event("run.completed")
    finally:
        await client.close()
        await stop_daemon(app, task)
        for path in (app_root, app_root / "agents"):
            path.chmod(stat.S_IRWXU)
    assert _tree(app_root) == before
    assert (state / "golem.db").is_file()
    assert not os.path.lexists(state / "run")
