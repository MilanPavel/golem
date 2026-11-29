"""Step 21.17: the guide "Serve your agent" cannot rot.

Every command and snippet of ``docs/guide/serve.md`` comes from a file under ``examples/serve/``
(``<<<`` includes). This file checks those files:

* the guide includes only files and regions that exist, and shows no code of its own;
* the example app folder passes ``golem serve check`` (with the webhook table added, too);
* ``compose.yaml`` and ``fly.toml`` parse and say what the guide says (the Fly example is not
  deployed here: its test only parses it);
* the Python snippets compile and the TypeScript ones run, and the webhook check in both languages
  agrees with the signature golem makes;
* with ``bun``, ``curl`` and the SDKs, every client runs against the real daemon and gateway with
  the fake model: ``run.sh``, ``answer.sh``, ``users.sh``, ``run.py``, ``run.ts``, ``chat.py`` and
  the ``/v1`` commands of ``commands.sh``. No real model is called.
"""

from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import time
import tomllib
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest
import yaml
from fakes import ScriptedChatModel
from test_modes import serve_home
from test_server import RpcClient, rpc_result, start_daemon, stop_daemon

from golem.config import load_settings
from golem.models.router import ModelRouter
from golem.paths import resolve_paths
from golem.serve_check import check_app, warnings_of
from golem.serve_webhooks import sign

REPO = Path(__file__).resolve().parents[3]
EXAMPLES = REPO / "examples" / "serve"
GUIDE = REPO / "docs" / "guide" / "serve.md"
HELLO = {"protocol_major": 2, "protocol_minor": 0, "client": "t"}
SECRET = "whsec_" + base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()


def region(path: Path, name: str) -> str:
    """The lines between ``region NAME`` and ``endregion NAME``, as the docs site shows them."""
    lines = path.read_text(encoding="utf-8").split("\n")
    start = next(
        (i for i, line in enumerate(lines) if re.fullmatch(rf"\s*(#|//) ?#?region {name}", line)),
        None,
    )
    end = next(
        (
            i
            for i, line in enumerate(lines)
            if re.fullmatch(rf"\s*(#|//) ?#?endregion {name}", line)
        ),
        None,
    )
    assert start is not None and end is not None and start < end, f"{path.name}: no region {name}"
    return "\n".join(lines[start + 1 : end])


def load(path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(path.stem + "_example", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    for name in ("GOLEM_MODE", "GOLEM_RUN", "GOLEM_APP_KEY", "GOLEM_SECRET_WEBHOOK_APP"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("GOLEM_APP", str(EXAMPLES / "app"))


# the guide's includes


INCLUDE = re.compile(
    r"^<<< @/\.\./examples/serve/(?P<file>[\w./-]+?)"
    r"(?:#(?P<region>[\w-]+))?(?: ?\{(?P<lang>\w+)\})?(?: ?\[[^\]]+\])?$"
)


def includes() -> list[tuple[str, str | None]]:
    found: list[tuple[str, str | None]] = []
    for line in GUIDE.read_text(encoding="utf-8").splitlines():
        if line.startswith("<<<"):
            match = INCLUDE.match(line)
            assert match is not None, f"an include the test cannot read: {line}"
            found.append((match["file"], match["region"]))
    return found


def test_every_include_of_the_guide_names_a_file_and_a_region_that_exist() -> None:
    found = includes()
    assert len(found) >= 20
    for file, name in found:
        path = EXAMPLES / file
        assert path.is_file(), f"{file} is included by the guide and does not exist"
        if name is not None:
            region(path, name)


def test_the_guide_has_no_code_block_of_its_own_for_a_command() -> None:
    """A command or a snippet is included from a file. Only output (``text``, ``json``, ``http``)
    may be written in the page."""
    open_with: str | None = None
    for line in GUIDE.read_text(encoding="utf-8").splitlines():
        if not line.startswith("```"):
            continue
        if open_with is None:
            open_with = line[3:].strip()
            assert open_with in {"text", "json", "http"}, (
                f"a code block in {open_with or 'no language'}: include it from examples/serve"
            )
        else:
            open_with = None


def test_every_region_of_commands_is_in_the_guide_or_marked_so() -> None:
    used = {name for file, name in includes() if file == "commands.sh"}
    text = (EXAMPLES / "commands.sh").read_text(encoding="utf-8")
    declared = set(re.findall(r"^# region ([\w-]+)$", text, re.M))
    assert declared == used, f"unused: {declared - used}, missing: {used - declared}"


# the app folder


def test_the_example_app_passes_serve_check() -> None:
    assert check_app(resolve_paths()) == []
    assert warnings_of(resolve_paths()) == []


def test_the_app_folder_has_what_the_guide_says() -> None:
    settings = load_settings(home=EXAMPLES / "app", project_dir=EXAMPLES / "app")
    assert settings.serve.ask == "app"
    assert settings.serve.metrics is True
    assert settings.serve.keep_days == 90 and settings.serve.keep_events_days <= 90
    assert settings.serve.limits.user_usd_per_day == 2.0
    assert sorted(p.name for p in (EXAMPLES / "app" / "workflows").glob("*.py")) == [
        "count_words.py",
        "review_reply.py",
    ]
    assert [p.name for p in (EXAMPLES / "app" / "agents").glob("*.md")] == ["support.md"]


def test_the_webhook_table_passes_serve_check_when_the_secret_is_set(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = tmp_path / "app"
    shutil.copytree(EXAMPLES / "app", app)
    with (app / "config.toml").open("a", encoding="utf-8") as config:
        config.write("\n" + region(EXAMPLES / "webhooks.toml", "webhooks") + "\n")
    monkeypatch.setenv("GOLEM_APP", str(app))
    [missing] = check_app(resolve_paths())
    assert ("webhook" in missing and "not set" in missing) or "no secret" in missing

    # the command of the guide makes a secret golem accepts
    made = subprocess.run(
        [
            "sh",
            "-c",
            region(EXAMPLES / "commands.sh", "webhook-secret")
            + '\nprintf %s "$GOLEM_SECRET_WEBHOOK_APP"',
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    monkeypatch.setenv("GOLEM_SECRET_WEBHOOK_APP", made)
    assert check_app(resolve_paths()) == []
    [warning] = warnings_of(resolve_paths())
    assert "plain http" in warning


# compose and Fly


def test_compose_runs_the_image_with_app_read_only_and_a_data_volume() -> None:
    compose = yaml.safe_load((EXAMPLES / "compose.yaml").read_text(encoding="utf-8"))
    golem = compose["services"]["golem"]
    assert golem["image"].startswith("ghcr.io/milanpavel/golem")
    assert "./app:/app:ro" in golem["volumes"] and "golem-data:/data" in golem["volumes"]
    assert golem["ports"] == ["127.0.0.1:8080:8080"]
    assert set(golem["environment"]) == {"ANTHROPIC_API_KEY", "GOLEM_SECRET_WEBHOOK_APP"}
    assert "golem-data" in compose["volumes"]
    # the stub app reaches golem by its service name, on the shared network
    assert "http://golem:8080/readyz" in " ".join(compose["services"]["app"]["command"])
    assert golem["networks"] == compose["services"]["app"]["networks"]
    # a stop gives the drain time: 25 s of drain and up to 20 s for the daemon
    assert int(str(golem["stop_grace_period"]).removesuffix("s")) >= 45


def test_the_compose_commands_name_the_service_that_exists() -> None:
    compose = yaml.safe_load((EXAMPLES / "compose.yaml").read_text(encoding="utf-8"))
    services = set(compose["services"])
    text = (EXAMPLES / "commands.sh").read_text(encoding="utf-8")
    for line in text.splitlines():
        found = re.match(
            r"docker compose (?:exec|run --rm --entrypoint golem|logs -f|pull|up -d) ?(\w+)?", line
        )
        if found and found[1] and not line.startswith("docker compose up -d\n"):
            assert found[1] in services, line
    assert subprocess.run(["sh", "-n", str(EXAMPLES / "commands.sh")]).returncode == 0


def test_fly_toml_is_the_minimal_documented_shape() -> None:
    """Parsed only. It is not deployed from CI."""
    fly = tomllib.loads((EXAMPLES / "fly.toml").read_text(encoding="utf-8"))
    assert fly["build"]["dockerfile"] == "Dockerfile"
    [mount] = fly["mounts"]
    assert mount["destination"] == "/data"  # GOLEM_HOME of the image
    service = fly["http_service"]
    assert service["internal_port"] == 8080  # GOLEM_PORT of the image
    [check] = service["checks"]
    assert check["path"] == "/healthz" and check["method"] == "GET"
    assert service["auto_stop_machines"] == "off"
    assert (
        not (EXAMPLES / "fly.toml").read_text(encoding="utf-8").count("ANTHROPIC")
    )  # no secret in it


def test_the_fly_image_copies_the_app_and_drops_to_the_golem_user() -> None:
    dockerfile = (EXAMPLES / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY app /app" in dockerfile
    assert "COPY --chmod=755 fly-entrypoint.sh" in dockerfile
    base = (REPO / "packaging" / "docker" / "Dockerfile").read_text(encoding="utf-8")
    assert "useradd --uid 10001 --user-group" in base and "--home-dir /data" in base
    assert "golem-entrypoint" in dockerfile or "golem-entrypoint" in (
        EXAMPLES / "fly-entrypoint.sh"
    ).read_text("utf-8")
    assert subprocess.run(["sh", "-n", str(EXAMPLES / "fly-entrypoint.sh")]).returncode == 0
    assert "chown golem:golem /data" in (EXAMPLES / "fly-entrypoint.sh").read_text("utf-8")


# the snippets


def test_the_scripts_and_the_python_snippets_parse() -> None:
    for script in ("run.sh", "answer.sh", "users.sh", "commands.sh", "fly-entrypoint.sh"):
        assert subprocess.run(["sh", "-n", str(EXAMPLES / script)]).returncode == 0, script
    for name in ("run.py", "chat.py", "webhook.py"):
        compile((EXAMPLES / "clients" / name).read_text(encoding="utf-8"), name, "exec")


def headers_for(body: str, secret: str = SECRET, age: int = 0) -> dict[str, str]:
    stamp = int(time.time()) - age
    key = base64.b64decode(secret.removeprefix("whsec_"))
    return {
        "webhook-id": "msg_1",
        "webhook-timestamp": str(stamp),
        "webhook-signature": sign(key, "msg_1", stamp, body),
    }


BODY = (
    '{"type":"run.completed","timestamp":"2026-12-01T09:00:00+00:00","data":{"run":{"id":"run_1"}}}'
)


def test_the_python_verify_snippet_accepts_golems_signature_and_refuses_the_rest() -> None:
    verify = cast(
        Callable[[str, dict[str, str], bytes], bool],
        load(EXAMPLES / "clients" / "webhook.py").verify,
    )
    good = headers_for(BODY)
    assert verify(SECRET, good, BODY.encode())
    assert not verify(SECRET, good, BODY.replace("run_1", "run_2").encode())
    assert not verify(
        "whsec_" + base64.b64encode(b"another secret key!!").decode(), good, BODY.encode()
    )
    assert not verify(SECRET, headers_for(BODY, age=400), BODY.encode())
    both = {**good, "webhook-signature": "v1,AAAA " + good["webhook-signature"]}
    assert verify(SECRET, both, BODY.encode())


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_typescript_verify_snippet_agrees_with_golem() -> None:
    script = (
        'import { verify } from "./webhook.ts";\n'
        "const [secret, id, stamp, signature, body] = process.argv.slice(2);\n"
        "const headers = new Headers({ 'webhook-id': id, 'webhook-timestamp': stamp,"
        " 'webhook-signature': signature });\n"
        "console.log(verify(secret, headers, body));\n"
    )
    runner = EXAMPLES / "clients" / "_check_webhook.ts"
    runner.write_text(script, encoding="utf-8")
    try:

        def run(body: str, age: int = 0) -> str:
            h = headers_for(BODY, age=age)
            done = subprocess.run(
                [
                    "node",
                    "--experimental-strip-types",
                    str(runner),
                    SECRET,
                    h["webhook-id"],
                    h["webhook-timestamp"],
                    h["webhook-signature"],
                    body,
                ],
                capture_output=True,
                text=True,
                cwd=EXAMPLES / "clients",
            )
            assert done.returncode == 0, done.stderr
            return done.stdout.strip()

        assert run(BODY) == "true"
        assert run(BODY.replace("run_1", "run_2")) == "false"
        assert run(BODY, age=400) == "false"
    finally:
        runner.unlink()


# the real thing: a daemon, the gateway, and each client


needs_bun = pytest.mark.skipif(
    shutil.which("bun") is None or shutil.which("curl") is None, reason="needs bun and curl"
)


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


async def _gateway(socket_path: Path) -> tuple[asyncio.subprocess.Process, int]:
    port = _free_port()
    process = await asyncio.create_subprocess_exec(
        "bun",
        "run",
        str(Path(__file__).with_name("serve_gateway.ts")),
        str(socket_path),
        str(port),
        stdout=asyncio.subprocess.PIPE,
        cwd=str(REPO),
    )
    assert process.stdout is not None
    assert (await asyncio.wait_for(process.stdout.readline(), timeout=30)).strip() == b"ready"
    return process, port


def sh(script: str, env: dict[str, str], cwd: Path) -> str:
    done = subprocess.run(
        ["sh", "-c", script],
        capture_output=True,
        text=True,
        env={**os.environ, **env},
        cwd=cwd,
        timeout=60,
    )
    assert done.returncode == 0, f"{script}\n{done.stdout}\n{done.stderr}"
    return done.stdout


@pytest.fixture
def home(short_home: Path) -> Iterator[Path]:
    """A serve home with the example app's config, workflows and agent in it."""
    serve_home(short_home)
    app = EXAMPLES / "app"
    (short_home / "config.toml").write_text(
        'mode = "serve"\n' + (app / "config.toml").read_text(encoding="utf-8"), encoding="utf-8"
    )
    shutil.copytree(app / "workflows", short_home / "workflows", dirs_exist_ok=True)
    shutil.copytree(app / "agents", short_home / "agents", dirs_exist_ok=True)
    yield short_home


@needs_bun
async def test_every_client_of_the_guide_runs_against_the_daemon_and_the_gateway(
    home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GOLEM_APP", raising=False)
    model = ScriptedChatModel(replies=["It shipped yesterday.", "It shipped yesterday."])
    app, task = await start_daemon(home, router=ModelRouter(model=model))
    owner = await RpcClient.connect(app.paths.socket_path)
    gateway: asyncio.subprocess.Process | None = None
    try:
        await owner.call("hello", HELLO)
        await owner.call("workflow.list", {}, timeout=20)
        key = str(rpc_result(await owner.call("serve.key.create", {"name": "my-app"}))["key"])
        gateway, port = await _gateway(app.paths.socket_path)
        base = f"http://127.0.0.1:{port}"
        env = {"KEY": key, "GOLEM": base, "USER_ID": "u_demo"}
        work = tmp_path / "work"
        work.mkdir()

        # the curl scripts
        shown = await asyncio.to_thread(sh, str(EXAMPLES / "run.sh"), env, work)
        assert "HTTP/1.1 202" in shown and "event: run.output" in shown
        assert '"status":"completed"' in shown and '"words":4' in shown
        asked = await asyncio.to_thread(sh, str(EXAMPLES / "answer.sh"), env, work)
        assert '"status":"input-required"' in asked and '"id":"review:reply"' in asked
        assert "Hello Ana, your refund arrives on Friday." in asked.split("input-required")[-1]
        assert asked.rstrip().endswith("}") and '"status":"completed"' in asked.splitlines()[-1]

        # the same from Python and from TypeScript
        run_py = load(EXAMPLES / "clients" / "run.py")
        finished = await asyncio.to_thread(
            run_py.run_workflow, base, key, "u_py", "count_words", {"text": "a b c"}
        )
        assert finished["status"] == "completed" and finished["output"]["result"] == {"words": 3}
        ts = await asyncio.to_thread(sh, f"bun run {EXAMPLES / 'clients' / 'run.ts'}", env, work)
        assert 'completed {"words":4}' in ts and "event: " not in ts and "run.output" in ts

        # chat with the OpenAI SDK
        openai = pytest.importorskip("openai")
        del openai
        chat_py = load(EXAMPLES / "clients" / "chat.py")
        answer = await asyncio.to_thread(
            chat_py.ask_support, base, key, "u_demo", "Where is my order?"
        )
        assert answer == "It shipped yesterday."
        streamed = await asyncio.to_thread(chat_py.stream_support, base, key, "u_demo", "And now?")
        assert streamed == "It shipped yesterday."

        # the curl commands of commands.sh, pointed at this gateway
        def command(name: str) -> str:
            text = region(EXAMPLES / "commands.sh", name).replace("http://127.0.0.1:8080", base)
            return sh(text, env, work)

        models = json.loads(await asyncio.to_thread(command, "models"))
        assert [m["id"] for m in models["data"]] == ["support"]
        usage = json.loads(await asyncio.to_thread(command, "usage"))
        assert usage["user"] == "u_demo" and usage["limits"]["user_usd_per_day"] == 2
        deliveries = json.loads(await asyncio.to_thread(command, "deliveries"))
        assert deliveries == {"data": []}

        # export, then delete, a user
        first = await asyncio.to_thread(sh, f"{EXAMPLES / 'users.sh'} u_demo", env, work)
        assert json.loads(first.strip().splitlines()[-1]) == {"user": "u_demo", "deleted": True}
        exported = json.loads((work / "u_demo.json").read_text(encoding="utf-8"))
        assert exported["user"] == "u_demo" and len(exported["runs"]) >= 2 and exported["chats"]
        second = await asyncio.to_thread(sh, f"{EXAMPLES / 'users.sh'} u_demo", env, work)
        assert json.loads(second.strip().splitlines()[-1]) == {"user": "u_demo", "deleted": True}
        again = json.loads((work / "u_demo.json").read_text(encoding="utf-8"))
        assert again["runs"] == [] and again["chats"] == []
        # the other user of the app is untouched
        other = await asyncio.to_thread(
            sh,
            f'curl -sS "{base}/v1/runs?user=u_py" -H "Authorization: Bearer {key}"',
            env,
            work,
        )
        assert len(json.loads(other)["data"]) == 1
    finally:
        if gateway is not None:
            gateway.terminate()
            await gateway.wait()
        await owner.close()
        await stop_daemon(app, task)
