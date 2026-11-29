"""Step 21.12, end to end: the real daemon, the real gateway (a ``bun`` process) and HTTP.

A user at ``runs_at_once`` gets ``429 rate_limited`` with ``Retry-After`` and the limit's name while
another user starts; a user over the money limit gets ``429 budget_exceeded``; ``GET /v1/usage``
shows what is left. No model is called. Skipped when ``bun`` is not installed.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from test_modes import serve_home
from test_serve_runs_http import GATED, gateway
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon
from test_workflows_server import _write as _write  # pyright: ignore[reportPrivateUsage]

HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}

pytestmark = pytest.mark.skipif(shutil.which("bun") is None, reason="bun is not installed")


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.delenv("GOLEM_MODE", raising=False)
    monkeypatch.delenv("GOLEM_APP_KEY", raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    yield


async def test_a_second_run_of_one_user_is_429_and_another_user_is_not_touched(
    short_home: Path, tmp_path: Path
) -> None:
    serve_home(short_home)
    with (short_home / "config.toml").open("a", encoding="utf-8") as f:
        f.write("\n[serve.limits]\nruns_at_once = 1\nuser_usd_per_day = 1.0\n")
    gate = tmp_path / "gate"
    _write(short_home / "workflows", "gated.py", GATED.format(gate=str(gate)))
    app, task = await start_daemon(short_home)
    owner = await RpcClient.connect(app.paths.socket_path)
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "newmonday"}))["key"])
        auth = {"Authorization": f"Bearer {key}"}
        url = "/v1/workflows/gated/runs"
        async with gateway(app.paths.socket_path) as base, httpx.AsyncClient() as http:
            first = await http.post(f"{base}{url}", headers=auth, json={"input": {}, "user": "u1"})
            assert first.status_code == 202, first.text
            refused = await http.post(
                f"{base}{url}", headers=auth, json={"input": {}, "user": "u1"}
            )
            assert refused.status_code == 429, refused.text
            assert refused.headers["content-type"].startswith("application/problem+json")
            assert int(refused.headers["retry-after"]) >= 1
            body = refused.json()
            assert (body["code"], body["limit"]) == ("rate_limited", "runs_at_once")
            # a retry with the first request's Idempotency-Key is a replay, never refused
            keyed = {**auth, "Idempotency-Key": "once"}
            again = await http.post(f"{base}{url}", headers=keyed, json={"input": {}, "user": "u2"})
            assert again.status_code == 202
            replay = await http.post(
                f"{base}{url}", headers=keyed, json={"input": {}, "user": "u2"}
            )
            assert replay.status_code == 200 and replay.json()["id"] == again.json()["id"]

            # money: u1's spend for the day is over its limit, so a start is refused up front
            usage = app.state.usage
            assert usage is not None
            async with usage._database.transaction() as tx:
                await tx.execute(
                    "INSERT INTO sessions (session_id, model_profile, created_at, updated_at,"
                    " principal, origin) VALUES ('s_spent', 'm', '2026-12-01', '2026-12-01', 'u3',"
                    " 'app:x')"
                )
            await usage.record_role_call(
                session_id="s_spent",
                role="titles",
                provider="p",
                model="m",
                tier="budget",
                usage=None,
                cost_usd=1.5,
            )
            over = await http.post(f"{base}{url}", headers=auth, json={"input": {}, "user": "u3"})
            assert over.status_code == 429, over.text
            assert 1 <= int(over.headers["retry-after"]) <= 86_401
            assert (over.json()["code"], over.json()["limit"]) == (
                "budget_exceeded",
                "user_usd_per_day",
            )

            shown = await http.get(f"{base}/v1/usage?user=u3", headers=auth)
            assert shown.status_code == 200, shown.text
            assert shown.json()["user"] == "u3" and shown.json()["cost_usd"] == 1.5
            assert shown.json()["remaining_usd"] == 0.0
            assert shown.json()["limits"]["user_usd_per_day"] == 1.0
            quiet = await http.get(f"{base}/v1/usage?user=u4", headers=auth)
            assert quiet.json()["cost_usd"] == 0.0 and quiet.json()["remaining_usd"] == 1.0
            whole = await http.get(f"{base}/v1/usage", headers=auth)
            assert (
                "user" not in whole.json() and whole.json()["limits"]["requests_per_minute"] == 600
            )
    finally:
        gate.write_text("go")
        await owner.close()
        await stop_daemon(app, task)
