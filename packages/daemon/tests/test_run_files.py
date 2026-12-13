"""Step 27.28: a run starts with files.

A serve app starts a workflow run with pictures (``workflow.start`` with ``images``): they are
checked before anything is made, kept bound to the run's session, and the agent step of the run
gets them with its first message. A routine's ``files`` are read at each run through the file
store; one that is gone becomes a note in the first message.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import asyncio
import base64
import sqlite3
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fakes import ToolCallingChatModel
from langchain_core.messages import HumanMessage
from test_files import gif, png
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import FileSettings, RoutineSettings
from golem.models.router import ModelRouter
from golem.routine_scheduler import Planned
from golem.server.dispatcher import INVALID_PARAMS
from golem.server.routine_launch import SessionLauncher
from golem.sessions.manager import SessionManager
from golem.store.database import Database
from golem.store.files import FileStore
from golem_protocol.commands import RoutineConfig, WorkflowStartParams

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}

LOOK = """
from golem.workflow import workflow, Run

@workflow(description="Looks at what it is given.")
async def look(run: Run):
    result = await run.agent("coach", "describe what you were given")
    return result["answer"]
"""


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _home(home: Path, limits: str = "") -> None:
    serve_home(home)
    (home / "agents").mkdir(parents=True, exist_ok=True)
    (home / "agents" / "coach.md").write_text(
        "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nYou are the coach.\n",
        encoding="utf-8",
    )
    (home / "workflows").mkdir(exist_ok=True)
    (home / "workflows" / "look.py").write_text(LOOK, encoding="utf-8")
    if limits:
        with (home / "config.toml").open("a", encoding="utf-8") as f:
            f.write(f"\n[serve.limits]\n{limits}\n")


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


async def _peer(app_socket: Path, owner: RpcClient) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": "shop"}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app_socket)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


def _start(images: Sequence[str], user: str = "u1", **more: object) -> dict[str, object]:
    params: dict[str, object] = {"name": "look", "principal": user, "inputs": {}, **more}
    if images:
        params["images"] = list(images)
    return params


def _count(db: Path, sql: str) -> int:
    return int(sqlite3.connect(db).execute(sql).fetchone()[0])


async def _until_done(peer: RpcClient, user: str, run_id: str) -> None:
    for _ in range(300):
        got = rpc_result(
            await peer.call("workflow.status", {"workflow_run_id": run_id, "principal": user})
        )
        status = str(cast(dict[str, object], got["run"])["status"])
        if status == "done":
            return
        assert status in ("pending", "running"), status
        await asyncio.sleep(0.05)
    raise AssertionError("the run never ended")


async def _run(
    home: Path, calls: list[dict[str, object]], *, sees: bool = True
) -> tuple[list[dict[str, object]], ToolCallingChatModel, Path]:
    """Start ``calls`` in order as one app. Returns the replies, the model and the database."""
    model = ToolCallingChatModel(replies=["ok"] * 10)
    app, task = await start_daemon(home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        peer = await _peer(app.paths.socket_path, owner)
        assert app.state.sessions is not None
        app.state.sessions._runtime.vision_of = lambda _profile: sees
        replies: list[dict[str, object]] = []
        for call in calls:
            reply = await peer.call("workflow.start", call, timeout=10)
            replies.append(reply)
            if "result" in reply:
                await _until_done(
                    peer, str(call["principal"]), str(rpc_result(reply)["workflow_run_id"])
                )
        await peer.close()
        return replies, model, app.paths.database_file
    finally:
        await owner.close()
        await stop_daemon(app, task)


def _first_user_content(model: ToolCallingChatModel) -> object:
    (seen,) = model.seen
    return next(m for m in seen if isinstance(m, HumanMessage)).content


def _refusal(reply: dict[str, object]) -> tuple[str, str | None]:
    error = cast(dict[str, Any], reply["error"])
    assert error["code"] == INVALID_PARAMS, error
    assert error["data"]["reason"] == "image", error
    return error["data"]["code"], error["data"]["limit"]


async def test_the_agent_step_gets_the_pictures_of_the_start_with_its_brief(
    short_home: Path,
) -> None:
    _home(short_home)
    data = png(40, 30)
    replies, model, db = await _run(short_home, [_start([_b64(data), _b64(gif())])])
    rpc_result(replies[0])
    blocks = cast("list[dict[str, Any]]", _first_user_content(model))
    assert blocks[0]["type"] == "text" and "describe what you were given" in blocks[0]["text"]
    assert blocks[1] == {"type": "image", "base64": _b64(data), "mime_type": "image/png"}
    assert blocks[2]["mime_type"] == "image/gif"
    # one row per picture, bound to the run's session and linked to the helper: no byte copies
    assert _count(db, "SELECT COUNT(*) FROM files") == 2
    assert _count(db, "SELECT COUNT(DISTINCT sha256) FROM files") == 2
    assert _count(db, "SELECT COUNT(*) FROM file_sessions") == 4


async def test_a_run_without_pictures_is_unchanged(short_home: Path) -> None:
    _home(short_home)
    replies, model, db = await _run(short_home, [_start([])])
    rpc_result(replies[0])
    content = _first_user_content(model)
    assert isinstance(content, str) and "describe what you were given" in content
    assert _count(db, "SELECT COUNT(*) FROM files") == 0


async def test_a_refused_picture_creates_no_run_no_session_and_no_file(short_home: Path) -> None:
    _home(short_home)
    replies, model, db = await _run(
        short_home,
        [
            _start(["this is not base64 !!"]),
            _start([_b64(png()), _b64(b"just some words, not a picture")]),
        ],
    )
    assert [_refusal(r)[0] for r in replies] == ["invalid", "invalid"]
    assert model.seen == []
    assert _count(db, "SELECT COUNT(*) FROM workflow_runs") == 0
    assert _count(db, "SELECT COUNT(*) FROM sessions") == 0
    assert _count(db, "SELECT COUNT(*) FROM files") == 0


async def test_the_users_limit_refuses_before_anything_is_made(short_home: Path) -> None:
    _home(short_home, "user_files = 1")
    replies, _model, db = await _run(
        short_home, [_start([_b64(png()), _b64(gif())]), _start([_b64(png())])]
    )
    assert _refusal(replies[0]) == ("quota", "user_files")
    rpc_result(replies[1])
    assert _count(db, "SELECT COUNT(*) FROM workflow_runs") == 1
    assert _count(db, "SELECT COUNT(DISTINCT file_id) FROM file_sessions") == 1


async def test_too_many_pictures_in_one_start_are_refused(short_home: Path) -> None:
    _home(short_home)
    many = [_b64(png(3 + n, 2)) for n in range(11)]
    replies, _model, db = await _run(short_home, [_start(many)])
    assert _refusal(replies[0])[0] == "too_many"
    assert _count(db, "SELECT COUNT(*) FROM workflow_runs") == 0
    assert _count(db, "SELECT COUNT(*) FROM files") == 0


async def test_the_same_key_again_replays_the_run_and_keeps_nothing_more(
    short_home: Path,
) -> None:
    _home(short_home)
    call = _start([_b64(png())], idempotency_key="k1", request_digest="d1")
    replies, _model, db = await _run(short_home, [call, call])
    first, again = rpc_result(replies[0]), rpc_result(replies[1])
    assert again["replayed"] is True and again["workflow_run_id"] == first["workflow_run_id"]
    assert _count(db, "SELECT COUNT(*) FROM workflow_runs") == 1
    assert _count(db, "SELECT COUNT(*) FROM files") == 1


def test_pictures_go_with_a_workflow_name() -> None:
    assert WorkflowStartParams(name="look", images=["AAAA"]).images == ["AAAA"]
    with pytest.raises(ValueError, match="images go with name"):
        WorkflowStartParams(id="w1", images=["AAAA"])


# A routine's files


class _Sent:
    """What the launcher sent: the text and the file ids."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, list[str]]] = []

    async def send(
        self, session_id: str, text: str, *, files: Sequence[str] = (), **_more: object
    ) -> str:
        del session_id
        self.calls.append((text, list(files)))
        return "r1"


def _routine(files: list[str], folder: Path | None = None) -> Planned:
    return Planned(
        RoutineSettings(name="scans", schedule="daily 08:00", prompt="read the scans", files=files),
        folder,
    )


@pytest.fixture
def store(database: Database, tmp_path: Path) -> FileStore:
    return FileStore(database, tmp_path / "files", lambda: FileSettings(max_per_message=2))


async def test_a_routine_hands_its_files_to_the_first_message(
    store: FileStore, tmp_path: Path
) -> None:
    (tmp_path / "in").mkdir()
    (tmp_path / "in" / "a.png").write_bytes(png())
    (tmp_path / "in" / "b.csv").write_text("x,y\n1,2\n", encoding="utf-8")
    sent = _Sent()
    launcher = SessionLauncher(cast(SessionManager, sent), None, store)
    await launcher.send(_routine([str(tmp_path / "in" / "a.png"), "in/b.csv"], tmp_path), "s1")
    ((text, ids),) = sent.calls
    assert text == "read the scans"
    assert [f.name for f in await store.list("s1")] == ["a.png", "b.csv"]
    assert ids == [f.file_id for f in await store.list("s1")]


async def test_a_missing_file_is_a_note_and_the_run_still_starts(
    store: FileStore, tmp_path: Path
) -> None:
    (tmp_path / "ok.png").write_bytes(png())
    (tmp_path / "folder").mkdir()
    sent = _Sent()
    launcher = SessionLauncher(cast(SessionManager, sent), None, store)
    gone = str(tmp_path / "gone.png")
    await launcher.send(_routine([gone, str(tmp_path / "ok.png"), str(tmp_path / "folder")]), "s1")
    ((text, ids),) = sent.calls
    assert text.startswith("read the scans\n\n")
    assert "Note: gone.png was not added" in text and "Note: folder was not added" in text
    assert len(ids) == 1
    assert [f.name for f in await store.list("s1")] == ["ok.png"]


async def test_a_relative_path_with_no_folder_and_files_over_the_limit_are_notes(
    store: FileStore, tmp_path: Path
) -> None:
    for name in ("a.png", "b.png", "c.png"):
        (tmp_path / name).write_bytes(png(3, 2, name.encode()))
    sent = _Sent()
    launcher = SessionLauncher(cast(SessionManager, sent), None, store)
    paths = ["rel.png", *(str(tmp_path / n) for n in ("a.png", "b.png", "c.png"))]
    await launcher.send(_routine(paths), "s1")
    ((text, ids),) = sent.calls
    assert "rel.png was not added: it is not an absolute path" in text
    assert "c.png was not added" in text
    assert len(ids) == 2


async def test_a_routine_without_files_sends_its_prompt_alone(store: FileStore) -> None:
    sent = _Sent()
    launcher = SessionLauncher(cast(SessionManager, sent), None, store)
    await launcher.send(_routine([]), "s1")
    assert sent.calls == [("read the scans", [])]


async def test_a_daemon_with_no_file_store_says_so_in_a_note() -> None:
    sent = _Sent()
    await SessionLauncher(cast(SessionManager, sent), None, None).send(_routine(["/x.png"]), "s1")
    ((text, ids),) = sent.calls
    assert "keeps no files" in text and ids == []


def test_files_belong_to_a_prompt_routine_and_round_trip_to_the_protocol() -> None:
    settings = RoutineSettings(name="r", schedule="daily 08:00", prompt="go", files=["~/in/a.png"])
    assert RoutineConfig.model_validate(settings.model_dump(mode="json")).files == ["~/in/a.png"]
    with pytest.raises(ValueError, match="files belong to a routine that starts with a prompt"):
        RoutineSettings(name="r", schedule="daily 08:00", workflow="w", files=["a.png"])
