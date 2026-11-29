"""Step 21.10, end to end: a review over the API. The real daemon, the real gateway (a ``bun``
process) and HTTP. The workflows have a ``run.review`` and no model call. Skipped without ``bun``.
"""

from __future__ import annotations

import asyncio
import json
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from test_modes import serve_home
from test_serve_runs_http import (
    _read_until,  # pyright: ignore[reportPrivateUsage]
    gateway,
)
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}

pytestmark = pytest.mark.skipif(shutil.which("bun") is None, reason="bun is not installed")

REVIEWS = """\
from golem.workflow import workflow, Run


def draft(name):
    return "Hello " + name


@workflow(inputs={"name": str}, description="One review.")
async def solo(run: Run, name: str = "Ana"):
    text = await run.step("draft", draft, name)
    answer = await run.review(
        text, ask="Send it?", key="review:reply", title="Send this reply?"
    )
    await run.output(answer["text"], title="Reply", summary=answer["verdict"])
    return answer


@workflow(inputs={"name": str}, description="Fails.")
async def boom(run: Run, name: str = "Ana"):
    raise RuntimeError("it broke")


@workflow(inputs={"name": str}, description="Two reviews at once.")
async def pair(run: Run, name: str = "Ana"):
    text = await run.step("draft", draft, name)
    first, second = await run.parallel([
        run.review(text, ask="First?", key="review:a"),
        run.review({"body": text}, ask="Second?", key="review:b"),
    ])
    return [first["verdict"], second["verdict"]]
"""


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


def _home(home: Path, ask: str | None) -> None:
    serve_home(home)
    if ask is not None:
        with (home / "config.toml").open("a", encoding="utf-8") as f:
            f.write(f'\n[serve]\nask = "{ask}"\n')
    _write(home / "workflows", "reviews.py", REVIEWS)


async def _status(
    http: httpx.AsyncClient, base: str, auth: dict[str, str], run_id: str, want: str, user: str
) -> dict[str, Any]:
    got: dict[str, Any] = {}
    for _ in range(200):
        got = (await http.get(f"{base}/v1/runs/{run_id}?user={user}", headers=auth)).json()
        if got["status"] == want:
            return got
        await asyncio.sleep(0.05)
    raise AssertionError(f"run never became {want}: {got}")


async def _start(
    http: httpx.AsyncClient, base: str, auth: dict[str, str], name: str, user: str
) -> str:
    started = await http.post(
        f"{base}/v1/workflows/{name}/runs", headers=auth, json={"input": {}, "user": user}
    )
    assert started.status_code == 202, started.text
    return str(started.json()["id"])


def _answer(
    http: httpx.AsyncClient, base: str, auth: dict[str, str], run_id: str, user: str, body: Any
) -> Any:
    return http.post(f"{base}/v1/runs/{run_id}/resume?user={user}", headers=auth, json=body)


async def test_ask_app_waits_across_a_restart_and_each_verdict_continues(
    short_home: Path,
) -> None:
    _home(short_home, "app")
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    runs: dict[str, str] = {}
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            for verdict in ("approve", "edit", "reject"):
                runs[verdict] = await _start(http, base, auth, "solo", f"u_{verdict}")
            waiting: dict[str, dict[str, Any]] = {}
            for verdict, run_id in runs.items():
                waiting[verdict] = await _status(
                    http, base, auth, run_id, "input-required", f"u_{verdict}"
                )
                assert waiting[verdict]["interrupts"] == [
                    {
                        "id": "review:reply",
                        "kind": "review",
                        "title": "Send this reply?",
                        "ask": "Send it?",
                        "draft": "Hello Ana",
                    }
                ]
            # the stream names the interrupt, then the state, and stays open
            text = await _read_until(
                http,
                f"{base}/v1/runs/{runs['approve']}/events?user=u_approve",
                auth,
                '\nevent: run.status\ndata: {"status":"input-required"}',
            )
            assert text.startswith('event: run.status\ndata: {"status":"input-required"}\n\n')
            assert 'event: run.interrupt\ndata: {"id":"review:reply","kind":"review"' in text
            assert text.index("run.interrupt") < text.rindex("input-required")
    finally:
        await owner.close()
        await stop_daemon(app, task)

    # the daemon restarts: the runs are still waiting, with the same interrupt
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "again"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            for verdict, run_id in runs.items():
                again = await _status(http, base, auth, run_id, "input-required", f"u_{verdict}")
                assert [i["id"] for i in again["interrupts"]] == ["review:reply"]
                assert again["interrupts"][0]["draft"] == "Hello Ana"

            sent = {
                "approve": {"verdict": "approve"},
                "edit": {"verdict": "edit", "text": "shorter, please"},
                "reject": {"verdict": "reject", "text": "wrong tone"},
            }
            for verdict, run_id in runs.items():
                reply = await _answer(
                    http,
                    base,
                    auth,
                    run_id,
                    f"u_{verdict}",
                    {"answers": [{"id": "review:reply", **sent[verdict]}]},
                )
                assert reply.status_code == 202, reply.text
                assert reply.headers["location"] == f"/v1/runs/{run_id}"
                assert reply.json()["id"] == run_id
            results: dict[str, Any] = {}
            for verdict, run_id in runs.items():
                done = await _status(http, base, auth, run_id, "completed", f"u_{verdict}")
                assert done["interrupts"] == []
                results[verdict] = done["output"]["result"]
            assert results["approve"] == {"verdict": "approve", "text": "Hello Ana"}
            assert results["edit"] == {"verdict": "edit", "text": "shorter, please"}
            assert results["reject"] == {"verdict": "reject", "text": "wrong tone"}

            # a second identical call finds the run going on or done: it is not waiting
            second = await _answer(
                http,
                base,
                auth,
                runs["approve"],
                "u_approve",
                {"answers": [{"id": "review:reply", "verdict": "approve"}]},
            )
            assert second.status_code == 409 and second.json()["code"] == "run_not_waiting"
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_every_refusal_and_two_users(short_home: Path) -> None:
    _home(short_home, "app")
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            run_id = await _start(http, base, auth, "pair", "u1")
            run = await _status(http, base, auth, run_id, "input-required", "u1")
            assert sorted(i["id"] for i in run["interrupts"]) == ["review:a", "review:b"]
            by_id = {i["id"]: i for i in run["interrupts"]}
            assert by_id["review:b"]["draft"] == {"body": "Hello Ana"}
            assert by_id["review:b"]["title"] == "Second?"

            # the stream carries each whole interrupt, all before the status that waits
            text = await _read_until(
                http,
                f"{base}/v1/runs/{run_id}/events?user=u1",
                auth,
                '\nevent: run.status\ndata: {"status":"input-required"}',
            )
            frames = [f for f in text.split("\n\n") if f.strip()]
            kinds = [next(ln for ln in f.splitlines() if ln.startswith("event: ")) for f in frames]
            waiting_at = max(i for i, f in enumerate(frames) if '"input-required"' in f)
            interrupts = [
                json.loads(f.split("data: ", 1)[1]) for f in frames if "event: run.interrupt" in f
            ]
            assert kinds.count("event: run.interrupt") == 2
            assert all("event: run.interrupt" not in f for f in frames[waiting_at + 1 :])
            assert sorted(interrupts, key=lambda i: i["id"]) == sorted(
                run["interrupts"], key=lambda i: i["id"]
            )

            ok_a = {"id": "review:a", "verdict": "approve"}
            ok_b = {"id": "review:b", "verdict": "reject"}

            async def refused(body: Any, status: int, code: str, user: str = "u1") -> None:
                reply = await _answer(http, base, auth, run_id, user, body)
                assert reply.status_code == status, reply.text
                assert reply.json()["code"] == code, reply.text

            incomplete = await _answer(http, base, auth, run_id, "u1", {"answers": [ok_a]})
            assert incomplete.status_code == 422
            assert incomplete.json()["code"] == "answers_incomplete"
            assert incomplete.json()["missing"] == ["review:b"]
            await refused({"answers": [ok_a, ok_a]}, 422, "answer_invalid")
            await refused(
                {"answers": [ok_a, {"id": "review:zzz", "verdict": "approve"}]},
                422,
                "answer_invalid",
            )
            await refused(
                {"answers": [ok_a, {"id": "review:b", "verdict": "maybe"}]}, 422, "answer_invalid"
            )
            await refused(
                {"answers": [ok_a, {"id": "review:b", "verdict": "edit"}]}, 422, "answer_invalid"
            )
            await refused(
                {"answers": [ok_a, {"id": "review:b", "verdict": "edit", "text": ""}]},
                422,
                "answer_invalid",
            )
            # another user's run is an unknown one, whatever the body says
            await refused({"answers": [ok_a, ok_b]}, 404, "not_found", user="u2")
            await refused(
                {"answers": [{"id": "x", "verdict": "maybe"}]}, 404, "not_found", user="u2"
            )
            # a body that is not the shape at all
            bad_bodies: list[Any] = [
                {},
                {"answers": []},
                {"answers": "a"},
                {"answers": [{"id": "review:a"}]},
                {"answers": [ok_a], "extra": 1},
                {"answers": [{**ok_a, "more": 1}]},
            ]
            for bad in bad_bodies:
                await refused(bad, 400, "invalid_request")
            missing_user = await http.post(
                f"{base}/v1/runs/{run_id}/resume", headers=auth, json={"answers": [ok_a, ok_b]}
            )
            assert (
                missing_user.status_code == 400 and missing_user.json()["code"] == "user_required"
            )

            # nothing above answered anything: both interrupts are still open
            still = await _status(http, base, auth, run_id, "input-required", "u1")
            assert sorted(i["id"] for i in still["interrupts"]) == ["review:a", "review:b"]

            # the list shows the state, and u2 sees none of it
            listed = (
                await http.get(f"{base}/v1/runs?user=u1&status=input-required", headers=auth)
            ).json()
            assert [r["id"] for r in listed["data"]] == [run_id]
            assert (await http.get(f"{base}/v1/runs?user=u2", headers=auth)).json()["data"] == []

            # all of them in one call: the run goes on once and finishes
            good = await _answer(http, base, auth, run_id, "u1", {"answers": [ok_a, ok_b]})
            assert good.status_code == 202, good.text
            done = await _status(http, base, auth, run_id, "completed", "u1")
            assert done["output"]["result"] == ["approve", "reject"]

            # a run that is not waiting
            again = await _answer(http, base, auth, run_id, "u1", {"answers": [ok_a, ok_b]})
            assert again.status_code == 409 and again.json()["code"] == "run_not_waiting"
            unknown = await _answer(http, base, auth, "wr_nonesuch", "u1", {"answers": [ok_a]})
            assert unknown.status_code == 404
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_half_answer_is_never_saved(short_home: Path) -> None:
    """The daemon saves the answers in one transaction: a review answered meanwhile undoes it."""
    _home(short_home, "app")
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        started = rpc_result(
            await owner.call("workflow.start", {"name": "pair", "inputs": {}, "principal": "u1"})
        )
        run_id = str(started["workflow_run_id"])
        for _ in range(200):
            got = rpc_result(
                await owner.call("workflow.status", {"workflow_run_id": run_id, "principal": "u1"})
            )
            if len(got["reviews"]) == 2:  # type: ignore[arg-type]
                break
            await asyncio.sleep(0.05)
        service = app.state.workflows
        assert service is not None
        saved = await service.runs.answer_reviews(
            run_id, [("review:a", '{"verdict":"reject","text":""}'), ("review:nope", "{}")], "now"
        )
        assert saved is False
        assert [r.step_key for r in await service.runs.list_open_reviews(run_id)] == [
            "review:a",
            "review:b",
        ]
    finally:
        await owner.close()
        await stop_daemon(app, task)


@pytest.mark.parametrize("ask", [None, "deny"])
async def test_ask_deny_answers_a_review_reject_at_once(short_home: Path, ask: str | None) -> None:
    _home(short_home, ask)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            run_id = await _start(http, base, auth, "solo", "u1")
            done = await _status(http, base, auth, run_id, "completed", "u1")
            assert done["interrupts"] == []
            result = done["output"]["result"]
            assert result["verdict"] == "reject"
            assert "[serve] ask is deny" in result["text"]

            # the reason is in the run's events, and the run was never input-required
            stream = await http.get(
                f"{base}/v1/runs/{run_id}/events?user=u1&starting_after=0", headers=auth, timeout=10
            )
            assert "input-required" not in stream.text
            assert "run.interrupt" not in stream.text
            assert '"status":"done","error":null' in stream.text.replace(" ", "")
            replay = rpc_result(
                await owner.call("workflow.events", {"workflow_run_id": run_id, "after_seq": 0})
            )
            texts = [
                str(e["params"]["result"])  # type: ignore[index]
                for e in replay["events"]  # type: ignore[union-attr]
                if e["name"] == "workflow.step.done"  # type: ignore[index]
            ]
            assert any("[serve] ask is deny" in t for t in texts)
            assert not any(
                e["name"] == "workflow.step.waiting"  # type: ignore[index]
                for e in replay["events"]  # type: ignore[union-attr]
            )

            nothing = await _answer(
                http,
                base,
                auth,
                run_id,
                "u1",
                {"answers": [{"id": "review:reply", "verdict": "approve"}]},
            )
            assert nothing.status_code == 409 and nothing.json()["code"] == "run_not_waiting"

            # two reviews at once are both rejected, and the run finishes
            pair = await _start(http, base, auth, "pair", "u1")
            ended = await _status(http, base, auth, pair, "completed", "u1")
            assert ended["output"]["result"] == ["reject", "reject"]
    finally:
        await owner.close()
        await stop_daemon(app, task)


async def test_a_failed_run_sends_the_error_before_the_status(short_home: Path) -> None:
    _home(short_home, None)
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            run_id = await _start(http, base, auth, "boom", "u1")
            await _status(http, base, auth, run_id, "failed", "u1")
            text = await _read_until(
                http, f"{base}/v1/runs/{run_id}/events?user=u1&starting_after=0", auth, None
            )
            assert text.index("event: run.error") < text.index('{"status":"failed"}')
            assert text.rstrip().endswith('{"status":"failed"}')
    finally:
        await owner.close()
        await stop_daemon(app, task)
