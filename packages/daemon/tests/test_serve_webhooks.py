"""Step 21.13: webhooks for a run that ended or needs an answer (``[serve.webhooks]``).

The real daemon runs workflows and a local receiver answers. A run that completes, one that fails,
one that is canceled and one that waits for a review each make one delivery whose signature the
reference check of Standard Webhooks accepts. A receiver that answers ``500`` twice then ``200``
gets three tries with the same ``webhook-id``, and a restart between tries loses nothing.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import time
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.secrets import MemorySecrets
from golem.serve_webhooks import Outbox, delay_after, is_private_name, sign, stamp, url_problem
from golem.server.app import DaemonApp
from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}
SECRET = "whsec_" + base64.b64encode(b"a-test-signing-key-of-32-bytes!!").decode()

WORKFLOWS = """\
import asyncio
import os
from golem.workflow import workflow, Run


async def gate():
    while not os.path.exists({gate!r}):
        await asyncio.sleep(0.02)
    return "open"


async def explode():
    raise RuntimeError("the draft step broke")


@workflow(description="Finishes.")
async def fine(run: Run):
    return "done"


@workflow(description="Fails.")
async def boom(run: Run):
    await run.step("explode", explode)


@workflow(description="Holds until a file appears.")
async def slow(run: Run):
    await run.step("gate", gate)
    return "done"


@workflow(description="Waits for a review.")
async def review(run: Run):
    answer = await run.review("draft", ask="Send it?", key="review:reply")
    return answer["verdict"]
"""


class Receiver:
    """A local web server that answers what it is told and keeps what it was sent."""

    def __init__(self) -> None:
        self.answers: list[int] = []
        self.requests: list[tuple[dict[str, str], bytes]] = []
        self._server: asyncio.Server | None = None
        self.port = 0

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}/hooks/golem"

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            head = (await reader.readuntil(b"\r\n\r\n")).decode()
            lines = head.split("\r\n")
            headers = {
                k.lower(): v for k, _, v in (line.partition(": ") for line in lines[1:] if line)
            }
            body = await reader.readexactly(int(headers.get("content-length", "0")))
            self.requests.append(({"request-line": lines[0], **headers}, body))
            status = self.answers.pop(0) if self.answers else 200
            writer.write(
                f"HTTP/1.1 {status} A\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode()
            )
            await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    async def until(self, count: int, seconds: float = 20) -> None:
        deadline = time.monotonic() + seconds
        while len(self.requests) < count:
            if time.monotonic() > deadline:
                raise AssertionError(f"{len(self.requests)} requests, wanted {count}")
            await asyncio.sleep(0.02)


def verify(secret: str, headers: dict[str, str], body: bytes) -> bool:
    """The reference check of the spec, written out here and not taken from golem."""
    key = base64.b64decode(secret.removeprefix("whsec_"))
    if abs(time.time() - int(headers["webhook-timestamp"])) > 300:
        return False
    signed = f"{headers['webhook-id']}.{headers['webhook-timestamp']}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return any(
        hmac.compare_digest(expected, part.removeprefix("v1,"))
        for part in headers["webhook-signature"].split()
        if part.startswith("v1,")
    )


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


@pytest.fixture
async def receiver() -> AsyncIterator[Receiver]:
    got = Receiver()
    await got.start()
    try:
        yield got
    finally:
        await got.stop()


def _setup(home: Path, receiver: Receiver, tmp_path: Path, events: str = "") -> None:
    serve_home(home)
    with (home / "config.toml").open("a", encoding="utf-8") as f:
        f.write(
            f'\n[serve]\nask = "app"\n\n[serve.webhooks]\nurl = "{receiver.url}"\n'
            f'secret = "secret:webhook/app"\n{events}\n'
        )
    (home / "workflows").mkdir(exist_ok=True)
    (home / "workflows" / "wf.py").write_text(WORKFLOWS.format(gate=str(tmp_path / "gate")))


def _secrets() -> MemorySecrets:
    return MemorySecrets({"webhook/app": SECRET})


async def _open(home: Path) -> tuple[DaemonApp, asyncio.Task[None], RpcClient]:
    app, task = await start_daemon(home, secrets=_secrets())
    owner = await RpcClient.connect(app.paths.socket_path)
    await owner.call("hello", HELLO)
    await owner.call("workflow.list", {}, timeout=20)
    return app, task, owner


async def _app_client(app: DaemonApp, owner: RpcClient, name: str) -> RpcClient:
    made = rpc_result(await owner.call("serve.key.create", {"name": name}))
    info = cast(dict[str, object], made["info"])
    peer = await RpcClient.connect(app.paths.socket_path)
    assert "error" not in await peer.call("connection.identify_app", {"key_id": info["id"]})
    await peer.call("hello", HELLO)
    return peer


async def _start(peer: RpcClient, user: str, name: str) -> str:
    got = rpc_result(
        await peer.call("workflow.start", {"name": name, "principal": user, "inputs": {}})
    )
    return str(got["workflow_run_id"])


async def _status(peer: RpcClient, user: str, run_id: str) -> str:
    got = rpc_result(
        await peer.call("workflow.status", {"workflow_run_id": run_id, "principal": user})
    )
    return str(cast(dict[str, object], got["run"])["status"])


async def _until(peer: RpcClient, user: str, run_id: str, status: str) -> None:
    for _ in range(300):
        if await _status(peer, user, run_id) == status:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"run never became {status}")


async def _deliveries(peer: RpcClient, **params: object) -> list[dict[str, Any]]:
    got = rpc_result(await peer.call("serve.webhook.deliveries", params))
    return cast("list[dict[str, Any]]", got["deliveries"])


async def _due_now(app: DaemonApp) -> None:
    """Make every waiting retry due, so a test does not wait out the back-off."""
    runs = app.state.workflows.runs  # type: ignore[union-attr]
    async with runs.database.transaction() as tx:
        await tx.execute(
            "UPDATE webhook_deliveries SET next_try_at = ? WHERE state = 'pending'",
            (stamp(datetime.now(UTC) - timedelta(seconds=1)),),
        )
    assert app.state.webhooks is not None
    app.state.webhooks.wake()


def _event(body: bytes) -> dict[str, Any]:
    return cast("dict[str, Any]", json.loads(body))


# The pieces


def test_the_signature_is_the_one_of_the_spec() -> None:
    key = base64.b64decode(SECRET.removeprefix("whsec_"))
    body = '{"type":"run.completed"}'
    headers = {
        "webhook-id": "msg_1",
        "webhook-timestamp": str(int(time.time())),
        "webhook-signature": sign(key, "msg_1", int(time.time()), body),
    }
    assert headers["webhook-signature"].startswith("v1,")
    assert verify(SECRET, headers, body.encode())
    assert not verify(SECRET, headers, body.encode() + b" ")
    assert not verify(SECRET, {**headers, "webhook-id": "msg_2"}, body.encode())


def test_the_back_off_is_5s_30s_2min_10min_1h_then_every_6h() -> None:
    assert [delay_after(n) for n in range(1, 8)] == [5, 30, 120, 600, 3600, 6 * 3600, 6 * 3600]


def test_https_is_needed_except_for_private_names() -> None:
    assert url_problem("https://app.example/hooks") is None
    assert url_problem("http://localhost:3000/hooks") is None
    assert url_problem("http://app:3000/hooks") is None  # a compose name
    assert url_problem("http://app.internal/hooks") is None
    assert url_problem("http://10.1.2.3/hooks") is None
    assert url_problem("http://127.0.0.1:9/hooks") is None
    for bad in (
        "http://app.example/hooks",
        "http://8.8.8.8/hooks",
        "ftp://app.example/hooks",
        "https://user:pw@app.example/hooks",
        "app.example/hooks",
    ):
        assert url_problem(bad) is not None, bad
    assert is_private_name("localhost") and not is_private_name("example.com")


async def test_the_row_is_written_with_the_state_and_a_repeat_or_an_own_run_writes_none(
    database: Database,
) -> None:
    runs = WorkflowRuns(database)
    runs.outbox = Outbox(database, frozenset({"run.completed", "run.input_required"}))
    now = datetime.now(UTC).isoformat()
    app_run = await runs.create_run("w", "w", "/w.py", now, principal="u1", app_key_id="key_1")
    own_run = await runs.create_run("w", "w", "/w.py", now)
    for run_id in (app_run, own_run):
        await runs.set_run_status(run_id, "running", now)
        await runs.set_run_status(run_id, "failed", now, "boom")  # not an event that is named
        await runs.set_run_status(run_id, "done", now)
        await runs.set_run_status(run_id, "done", now)  # a repeat
    rows = await database.fetch_all("SELECT workflow_run_id, type, state FROM webhook_deliveries")
    assert [(r["workflow_run_id"], r["type"], r["state"]) for r in rows] == [
        (app_run, "run.completed", "pending")
    ]


# The daemon


async def test_each_end_of_a_run_makes_one_signed_delivery(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    _setup(short_home, receiver, tmp_path)
    app, task, owner = await _open(short_home)
    gate = tmp_path / "gate"
    try:
        peer = await _app_client(app, owner, "newmonday")
        own = rpc_result(await owner.call("workflow.start", {"name": "fine", "inputs": {}}))
        done = await _start(peer, "u1", "fine")
        failed = await _start(peer, "u2", "boom")
        waiting = await _start(peer, "u3", "review")
        slow = await _start(peer, "u4", "slow")
        await _until(peer, "u4", slow, "running")
        rpc_result(await peer.call("workflow.cancel", {"workflow_run_id": slow, "principal": "u4"}))
        await receiver.until(4)
        await asyncio.sleep(0.3)
        # one delivery for each, and none for the run you started yourself
        assert len(receiver.requests) == 4, own
        seen: dict[str, dict[str, Any]] = {}
        ids: set[str] = set()
        for headers, body in receiver.requests:
            assert headers["request-line"].startswith("POST /hooks/golem ")
            assert headers["content-type"] == "application/json"
            assert verify(SECRET, headers, body)
            ids.add(headers["webhook-id"])
            event = _event(body)
            seen[event["data"]["run"]["id"]] = event
        assert len(ids) == 4
        want = {
            done: ("run.completed", "completed", "u1", "fine"),
            failed: ("run.failed", "failed", "u2", "boom"),
            waiting: ("run.input_required", "input-required", "u3", "review"),
            slow: ("run.canceled", "canceled", "u4", "slow"),
        }
        assert set(seen) == set(want)
        for run_id, (kind, status, user, name) in want.items():
            event = seen[run_id]
            assert set(event) == {"type", "timestamp", "data"}  # thin: nothing else leaves golem
            assert event["type"] == kind
            assert datetime.fromisoformat(event["timestamp"]).tzinfo is not None
            assert event["data"] == {
                "run": {"id": run_id, "workflow": name, "status": status, "user": user}
            }
        # the listing says all four went through
        shown: list[dict[str, Any]] = []
        for _ in range(100):
            shown = await _deliveries(peer, status="delivered")
            if len(shown) == 4:
                break
            await asyncio.sleep(0.05)
        assert sorted(d["run_id"] for d in shown) == sorted(want)
        assert {d["id"] for d in shown} == ids
        assert all(d["attempts"] == 1 and d["last_status"] == 200 for d in shown)
        assert await _deliveries(peer, status="failed") == []
        await peer.close()
    finally:
        gate.write_text("go")
        await owner.close()
        await stop_daemon(app, task)


async def test_a_run_answered_and_waiting_again_says_so_again(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    _setup(short_home, receiver, tmp_path)
    app, task, owner = await _open(short_home)
    try:
        peer = await _app_client(app, owner, "newmonday")
        run_id = await _start(peer, "u1", "review")
        await receiver.until(1)
        answered = await peer.call(
            "workflow.review.answer_all",
            {
                "workflow_run_id": run_id,
                "principal": "u1",
                "answers": [{"key": "review:reply", "verdict": "approve"}],
            },
        )
        assert "error" not in answered
        await receiver.until(2)
        assert [_event(b)["type"] for _, b in receiver.requests] == [
            "run.input_required",
            "run.completed",
        ]
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_only_the_events_that_are_named_are_sent(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    _setup(short_home, receiver, tmp_path, events='events = ["run.failed"]')
    app, task, owner = await _open(short_home)
    try:
        peer = await _app_client(app, owner, "newmonday")
        await _start(peer, "u1", "fine")
        failed = await _start(peer, "u1", "boom")
        await receiver.until(1)
        await asyncio.sleep(0.3)
        assert [_event(b)["data"]["run"]["id"] for _, b in receiver.requests] == [failed]
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_500_twice_then_200_is_three_tries_with_one_id_across_a_restart(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    _setup(short_home, receiver, tmp_path)
    receiver.answers[:] = [500, 500, 200]
    app, task, owner = await _open(short_home)
    peer = await _app_client(app, owner, "newmonday")
    run_id = await _start(peer, "u1", "fine")
    await receiver.until(1)
    stuck: list[dict[str, Any]] = []
    for _ in range(100):
        stuck = await _deliveries(peer, status="failed")
        if stuck:
            break
        await asyncio.sleep(0.05)
    [first] = stuck
    assert (first["attempts"], first["last_status"], first["gave_up"]) == (1, 500, False)
    assert first["run_id"] == run_id and first["next_try"] is not None
    assert await _deliveries(peer, status="delivered") == []
    # a restart between the tries: the delivery is in the database, not in memory
    await peer.close()
    await owner.close()
    await stop_daemon(app, task)

    app, task, owner = await _open(short_home)
    try:
        peer = await _app_client(app, owner, "newmonday-2")
        assert await _deliveries(peer) == []  # the other key's deliveries are not this key's
        await _due_now(app)
        await receiver.until(2)
        await asyncio.sleep(0.3)
        assert len(receiver.requests) == 2
        await _due_now(app)
        await receiver.until(3)
        await asyncio.sleep(0.3)
        assert len(receiver.requests) == 3
        ids = {headers["webhook-id"] for headers, _ in receiver.requests}
        assert ids == {first["id"]}
        assert all(verify(SECRET, headers, body) for headers, body in receiver.requests)
        assert len({body for _, body in receiver.requests}) == 1
        # the third try went through: nothing is left to send
        await _due_now(app)
        await asyncio.sleep(0.3)
        assert len(receiver.requests) == 3
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_410_stops_the_deliveries_until_a_restart(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    _setup(short_home, receiver, tmp_path)
    receiver.answers[:] = [410]
    app, task, owner = await _open(short_home)
    peer = await _app_client(app, owner, "newmonday")
    first = await _start(peer, "u1", "fine")
    await receiver.until(1)
    for _ in range(100):
        if app.state.webhooks is not None and app.state.webhooks.gone:
            break
        await asyncio.sleep(0.05)
    second = await _start(peer, "u1", "fine")
    await asyncio.sleep(0.5)
    assert len(receiver.requests) == 1  # nothing more goes to the URL
    shown = {d["run_id"]: d for d in await _deliveries(peer)}
    assert shown[first]["gave_up"] is True and shown[first]["status"] == "failed"
    assert shown[second]["status"] == "pending" and shown[second]["attempts"] == 0
    await peer.close()
    await owner.close()
    await stop_daemon(app, task)

    app, task, owner = await _open(short_home)  # a restart tries again
    try:
        await receiver.until(2)
        assert _event(receiver.requests[1][1])["data"]["run"]["id"] == second
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_receiver_that_does_not_answer_is_a_failed_try(
    short_home: Path, tmp_path: Path
) -> None:
    receiver = Receiver()
    await receiver.start()
    port = receiver.port
    await receiver.stop()  # nothing listens: the connection is refused
    _setup(short_home, receiver, tmp_path)
    app, task, owner = await _open(short_home)
    try:
        peer = await _app_client(app, owner, "newmonday")
        await _start(peer, "u1", "fine")
        stuck: list[dict[str, Any]] = []
        for _ in range(200):
            stuck = await _deliveries(peer, status="failed")
            if stuck:
                break
            await asyncio.sleep(0.05)
        [one] = stuck
        assert one["attempts"] == 1 and one["last_status"] is None
        assert one["last_error"] and "secret" not in one["last_error"].lower()
        assert port > 0
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_without_the_section_nothing_is_written_or_sent(
    short_home: Path, tmp_path: Path, receiver: Receiver
) -> None:
    serve_home(short_home)
    (short_home / "workflows").mkdir(exist_ok=True)
    (short_home / "workflows" / "wf.py").write_text(WORKFLOWS.format(gate=str(tmp_path / "gate")))
    app, task, owner = await _open(short_home)
    try:
        peer = await _app_client(app, owner, "newmonday")
        await _start(peer, "u1", "fine")
        await asyncio.sleep(0.5)
        assert receiver.requests == []
        assert app.state.webhooks is None
        assert await _deliveries(peer) == []
        await peer.close()
    finally:
        await owner.close()
        await stop_daemon(app, task)
