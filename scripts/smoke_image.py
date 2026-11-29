#!/usr/bin/env python3
"""Run the golem image against a stub model and check it, from the outside.

Standard library only; needs a running Docker. ``just smoke-image <image>`` runs this.
The stub model is the one of ``smoke_dist.py``, served from this machine. The container gets
``/app`` read-only (a ``config.toml`` that points at the stub) and a ``/data`` volume. The check:

* the container's health check turns healthy,
* ``golem ask`` inside the container, through the socket, answers ``smoke-ok``,
* a run of the example workflow, started over HTTP with a key from ``golem serve keys create``,
  is followed to its end and gives its output,
* ``golem serve measure`` runs a small set against the stub, on a state folder of its own,
  and exits 0,
* ``docker diff`` shows nothing changed outside ``/data`` and ``/run/golem``,
* ``docker stop`` ends it with exit code 0 (SIGTERM reaches golem),
* and it prints the image size and the idle memory.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_dist import EXAMPLE_WORKFLOW, REPLY, StubHandler, check_run_over_http

NAME = "golem-smoke"
VOLUME = "golem-smoke-data"
HEALTH_LIMIT_S = 120.0
# Paths golem may write: its state and its socket. Everything else must stay as the image was.
ALLOWED = ("/data", "/run/golem")


def docker(
    *args: str, check: bool = True, timeout: float = 120
) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["docker", *args], capture_output=True, text=True, timeout=timeout, check=check
        )
    except subprocess.CalledProcessError as exc:
        print(f"docker {' '.join(args)} failed: {exc.stderr}", file=sys.stderr)
        raise


def logs() -> str:
    result = docker("logs", NAME, check=False)
    return result.stdout + result.stderr


def wait_healthy() -> bool:
    started = time.monotonic()
    state = ""
    while time.monotonic() - started < HEALTH_LIMIT_S:
        state = docker(
            "inspect",
            "--format",
            "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
            NAME,
        ).stdout.strip()
        if state.endswith("healthy") and not state.endswith("unhealthy"):
            print(f"healthy after {time.monotonic() - started:.0f}s")
            return True
        if state.startswith(("exited", "dead")):
            break
        time.sleep(2)
    print(f"the container is not healthy: {state}", file=sys.stderr)
    print(logs(), file=sys.stderr)
    print(
        docker("inspect", "--format", "{{json .State.Health}}", NAME, check=False).stdout,
        file=sys.stderr,
    )
    return False


def check_chat() -> bool:
    result = docker("exec", NAME, "golem", "ask", "ping", check=False, timeout=90)
    if REPLY not in result.stdout:
        print(f"golem ask printed {result.stdout!r}, stderr {result.stderr!r}", file=sys.stderr)
        print(logs(), file=sys.stderr)
        return False
    print(f"chat ok: {REPLY}")
    return True


def check_run() -> bool:
    made = docker("exec", NAME, "golem", "serve", "keys", "create", "--name", "smoke", check=False)
    key = made.stdout.strip()
    if made.returncode != 0 or not key.startswith("gk_app_"):
        print(f"golem serve keys create failed: {made.stderr!r}", file=sys.stderr)
        return False
    problems = check_run_over_http("http://127.0.0.1:8080", key)
    for problem in problems:
        print(f"run over HTTP: {problem}", file=sys.stderr)
    if problems:
        print(logs(), file=sys.stderr)
        return False
    print("run over HTTP ok")
    return True


def check_measure() -> bool:
    """The deploy gate: one set with one case, run by a daemon of its own under /data."""
    done = docker(
        "exec", NAME, "golem", "serve", "measure", "--home", "/data/measure-smoke", "--json",
        check=False, timeout=180,
    )  # fmt: skip
    try:
        report = json.loads(done.stdout)
    except ValueError:
        report = {}
    if done.returncode != 0 or report.get("verdict") != "pass":
        print(
            f"golem serve measure: exit {done.returncode}, {done.stdout!r} {done.stderr!r}",
            file=sys.stderr,
        )
        print(logs(), file=sys.stderr)
        return False
    print("serve measure ok")
    return True


def check_diff() -> bool:
    lines = [line for line in docker("diff", NAME).stdout.splitlines() if line.strip()]
    print(f"docker diff: {len(lines)} changed paths")
    for line in lines:
        print(f"  {line}")

    def allowed(line: str) -> bool:
        path = line[2:]
        if any(path == root or path.startswith(root + "/") for root in ALLOWED):
            return True
        # A folder above an allowed one is listed as changed (C) when the folder under it is.
        return line[0] == "C" and any(root.startswith(path + "/") for root in ALLOWED)

    stray = [line for line in lines if not allowed(line)]
    for line in stray:
        print(f"written outside /data and /run/golem: {line}", file=sys.stderr)
    return not stray


def report(image: str) -> None:
    size = int(docker("image", "inspect", "--format", "{{.Size}}", image).stdout.strip())
    print(f"image size: {size / 1_000_000:.1f} MB")
    stats = docker(
        "stats", "--no-stream", "--format", "{{.MemUsage}} ({{.MemPerc}}), cpu {{.CPUPerc}}", NAME
    )
    print(f"idle memory: {stats.stdout.strip()}")


def main() -> int:
    image = sys.argv[1] if len(sys.argv) > 1 else "golem:ci"
    server = ThreadingHTTPServer(("0.0.0.0", 0), StubHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, name="smoke-stub", daemon=True).start()
    app = Path(tempfile.mkdtemp(prefix="gimg"))
    app.chmod(0o755)
    config = app / "config.toml"
    config.write_text(
        "\n".join(
            [
                "session_titles = false",
                'default_model = "deepseek/fake"',
                "",
                "[providers.deepseek]",
                'kind = "openai_compat"',
                f'base_url = "http://host.docker.internal:{port}/v1"',
                'api_key_env = "GOLEM_SMOKE_KEY"',
                "",
            ]
        ),
        encoding="utf-8",
    )
    config.chmod(0o644)
    (app / "workflows").mkdir()
    (app / "workflows").chmod(0o755)
    shipped = app / "workflows" / EXAMPLE_WORKFLOW.name
    shipped.write_text(EXAMPLE_WORKFLOW.read_text(encoding="utf-8"), encoding="utf-8")
    shipped.chmod(0o644)
    (app / "agents").mkdir()
    (app / "agents").chmod(0o755)
    (app / "agents" / "echo.md").write_text(
        "---\ndescription: Answers ping.\n---\nAnswer in one short line.\n", encoding="utf-8"
    )
    (app / "measure").mkdir()
    (app / "measure" / "smoke.toml").write_text(
        f'description = "the image gate"\n\n[[case]]\nname = "answers"\nagent = "echo"\n'
        f'ask = "ping"\ncontains = ["{REPLY}"]\n',
        encoding="utf-8",
    )
    for path in (app / "agents" / "echo.md", app / "measure", app / "measure" / "smoke.toml"):
        path.chmod(0o755 if path.is_dir() else 0o644)
    docker("rm", "-f", NAME, check=False)
    docker("volume", "rm", "-f", VOLUME, check=False)
    ok = False
    try:
        docker(
            "run", "-d", "--name", NAME,
            "--add-host", "host.docker.internal:host-gateway",
            "-v", f"{app}:/app:ro",
            "-v", f"{VOLUME}:/data",
            "-e", "GOLEM_SMOKE_KEY=smoke",
            "-p", "127.0.0.1:8080:8080",
            image,
        )  # fmt: skip
        ok = wait_healthy() and check_chat() and check_run() and check_measure() and check_diff()
        if ok:
            report(image)
            stopped = docker("stop", "-t", "15", NAME, check=False)
            code = docker("inspect", "--format", "{{.State.ExitCode}}", NAME).stdout.strip()
            print(f"docker stop: exit code {code}")
            if stopped.returncode != 0 or code != "0":
                print(logs(), file=sys.stderr)
                ok = False
    finally:
        server.shutdown()
        docker("rm", "-f", NAME, check=False)
        docker("volume", "rm", "-f", VOLUME, check=False)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
