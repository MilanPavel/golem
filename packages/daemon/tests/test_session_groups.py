"""Session groups (step 28.4): the commands, the name rules, delete with sessions inside, the
events, the summary field, and a Claude Code session in a group."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from typing import Any, cast

from fakes import ScriptedChatModel
from test_server import HELLO, RpcClient, error_code, start_daemon, stop_daemon
from test_server import rpc_result as _rpc_result

from golem.models.router import ModelRouter
from golem.server.dispatcher import INVALID_PARAMS, SESSION_NOT_FOUND


def rpc_result(reply: dict[str, object]) -> dict[str, Any]:
    return cast(dict[str, Any], _rpc_result(reply))


FIXTURE = Path(__file__).parent / "fixtures" / "claude_code" / "coding_turn.jsonl"


async def _start(short_home: Path) -> tuple[Any, Any, RpcClient]:
    app, task = await start_daemon(
        short_home, router=ModelRouter(model=ScriptedChatModel(replies=[]))
    )
    client = await RpcClient.connect(app.paths.socket_path)
    await client.call("hello", HELLO)
    return app, task, client


async def _create(client: RpcClient, name: str) -> dict[str, Any]:
    return cast(
        dict[str, Any], rpc_result(await client.call("group.create", {"name": name}))["group"]
    )


async def _session(client: RpcClient) -> str:
    return cast(str, rpc_result(await client.call("session.create", {}))["session_id"])


async def _listed(client: RpcClient) -> dict[str, dict[str, Any]]:
    result = rpc_result(await client.call("session.list", {}))
    return {s["session_id"]: s for s in cast(list[dict[str, Any]], result["sessions"])}


async def _changes(client: RpcClient, count: int) -> list[list[dict[str, Any]]]:
    async with asyncio.timeout(2):
        while True:
            await client.take_events()
            found = [
                cast(list[dict[str, Any]], cast(dict[str, Any], n["params"])["groups"])
                for n in client.notices
                if n.get("method") == "group.changed"
            ]
            if len(found) >= count:
                return found
            await asyncio.sleep(0.01)


async def test_create_rename_list_keep_the_order(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        assert rpc_result(await client.call("group.list", {})) == {"groups": []}
        one = await _create(client, "  Work  ")
        two = await _create(client, "Home")
        assert one["name"] == "Work" and (one["position"], two["position"]) == (0, 1)
        renamed = rpc_result(
            await client.call("group.rename", {"group_id": one["id"], "name": "Office"})
        )["group"]
        assert renamed == {"id": one["id"], "name": "Office", "position": 0}
        listed = rpc_result(await client.call("group.list", {}))["groups"]
        assert [g["name"] for g in listed] == ["Office", "Home"]
        changes = await _changes(client, 3)
        assert [g["name"] for g in changes[-1]] == ["Office", "Home"]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_names_are_trimmed_1_to_60_and_unique_without_case(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        work = await _create(client, "Work")
        for bad in ("", "   ", "x" * 61):
            reply = await client.call("group.create", {"name": bad})
            assert error_code(reply) == INVALID_PARAMS
        assert (await _create(client, "y" * 60))["name"] == "y" * 60
        taken = await client.call("group.create", {"name": " wORK "})
        assert error_code(taken) == INVALID_PARAMS
        assert cast(dict[str, Any], cast(dict[str, Any], taken["error"])["data"])["reason"] == (
            "name_taken"
        )
        other = await _create(client, "Other")
        clash = await client.call("group.rename", {"group_id": other["id"], "name": "WORK"})
        assert error_code(clash) == INVALID_PARAMS
        # Renaming a group to its own name in another case is allowed.
        same = await client.call("group.rename", {"group_id": work["id"], "name": "WORK"})
        assert rpc_result(same)["group"]["name"] == "WORK"
        gone = await client.call("group.rename", {"group_id": "g_none", "name": "Z"})
        assert error_code(gone) == INVALID_PARAMS
        assert cast(dict[str, Any], cast(dict[str, Any], gone["error"])["data"])["reason"] == (
            "group_not_found"
        )
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_move_sets_the_summary_and_a_watcher_hears_it(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        group = await _create(client, "Work")
        sid = await _session(client)
        assert (await _listed(client))[sid]["group_id"] is None
        await client.call("session.list", {"watch": True})
        await client.take_summaries()
        client.summaries.clear()

        assert (
            rpc_result(
                await client.call("session.move", {"session_id": sid, "group_id": group["id"]})
            )
            == {}
        )
        assert (await _listed(client))[sid]["group_id"] == group["id"]
        async with asyncio.timeout(2):
            while not any(
                cast(dict[str, Any], s["params"])["group_id"] == group["id"]
                for s in await client.take_summaries()
            ):
                await asyncio.sleep(0.01)

        # Moving it where it already is says nothing more.
        client.summaries.clear()
        await client.call("session.move", {"session_id": sid, "group_id": group["id"]})
        assert await client.take_summaries() == []

        await client.call("session.move", {"session_id": sid, "group_id": None})
        assert (await _listed(client))[sid]["group_id"] is None

        missing = await client.call("session.move", {"session_id": "s_none", "group_id": None})
        assert error_code(missing) == SESSION_NOT_FOUND
        nogroup = await client.call("session.move", {"session_id": sid, "group_id": "g_none"})
        assert error_code(nogroup) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_deleting_a_group_puts_its_sessions_back_in_no_group(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        group = await _create(client, "Work")
        keep = await _create(client, "Keep")
        inside, kept, outside = (
            await _session(client),
            await _session(client),
            await _session(client),
        )
        await client.call("session.move", {"session_id": inside, "group_id": group["id"]})
        await client.call("session.move", {"session_id": kept, "group_id": keep["id"]})
        await client.call("session.list", {"watch": True})
        await client.take_summaries()
        client.summaries.clear()

        assert rpc_result(await client.call("group.delete", {"group_id": group["id"]})) == {}
        listed = await _listed(client)
        assert listed[inside]["group_id"] is None
        assert listed[kept]["group_id"] == keep["id"] and listed[outside]["group_id"] is None
        assert [g["name"] for g in rpc_result(await client.call("group.list", {}))["groups"]] == [
            "Keep"
        ]
        heard = [cast(dict[str, Any], s["params"]) for s in await client.take_summaries()]
        assert [s["session_id"] for s in heard] == [inside]
        assert (await _changes(client, 3))[-1] == [
            {"id": keep["id"], "name": "Keep", "position": 1}
        ]
        again = await client.call("group.delete", {"group_id": group["id"]})
        assert error_code(again) == INVALID_PARAMS
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_closing_a_session_in_a_group_needs_no_step(short_home: Path) -> None:
    app, task, client = await _start(short_home)
    try:
        group = await _create(client, "Work")
        sid = await _session(client)
        await client.call("session.move", {"session_id": sid, "group_id": group["id"]})
        await client.call("session.close", {"session_id": sid})
        assert sid not in await _listed(client)
        gone = await client.call("session.move", {"session_id": sid, "group_id": None})
        assert error_code(gone) == SESSION_NOT_FOUND
        assert [g["id"] for g in rpc_result(await client.call("group.list", {}))["groups"]] == [
            group["id"]
        ]
    finally:
        await client.close()
        await stop_daemon(app, task)


async def test_a_claude_code_session_can_be_in_a_group(short_home: Path) -> None:
    projects = short_home / ".claude" / "projects" / "-Users-me-shop"
    projects.mkdir(parents=True)
    shutil.copy(FIXTURE, projects / "c0ffee.jsonl")
    app, task, client = await _start(short_home)
    try:
        group = await _create(client, "Reading")
        sid = ""
        async with asyncio.timeout(30):
            while not sid:
                found = await _listed(client)
                sid = next(iter(found), "")
                await asyncio.sleep(0.05)
        moved = await client.call("session.move", {"session_id": sid, "group_id": group["id"]})
        assert rpc_result(moved) == {}
        one = (await _listed(client))[sid]
        assert one["origin"] == "claude-code" and one["group_id"] == group["id"]
    finally:
        await client.close()
        await stop_daemon(app, task)
