#!/usr/bin/env python3
"""Start a built daemon against a stub model and check one chat.

Standard library only. ``just smoke-dist`` runs this. After one untimed start,
the fastest of five starts must open the socket within 2 seconds; if none does,
five more starts are timed and the fastest of all ten is judged. The assistant's
``message.completed`` text is ``smoke-ok``.
"""

from __future__ import annotations

import json
import os
import plistlib
import queue
import re
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import cast

REPLY = "smoke-ok"
# Measured for the same build: normal CI Macs start in 1.1-1.4s, and slow CI
# Macs take 1.7-1.9s, with every start on a slow machine slow (slowness is
# per machine, so retries do not help). 2.0s covers both and still catches a
# start that doubles from about 1.1s. If the fastest of five misses it, five
# more starts are timed and the fastest of all ten decides, for borderline
# runners.
#
# The Linux CI runners are another kind of machine: normal ones start in about
# 1.5-1.6s and slow ones in 2.2-2.5s, again with every start slow. 2.8s covers
# both and still catches a start that doubles from about 1.5s.
START_LIMIT_S = 2.8 if sys.platform == "linux" and os.environ.get("CI") else 2.0
TIMED_STARTS = 5
FIRST_START_LIMIT_S = 30.0
CHAT_TIMEOUT_S = 60.0
WEB_START_LIMIT_S = 15.0
ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    given = sys.argv[1] if len(sys.argv) > 1 else ""
    tree = Path(given).resolve() if given else newest_tree()
    daemon = tree / "libexec" / "golem-daemon" / "golem-daemon"
    if not daemon.is_file():
        print(f"daemon executable not found: {daemon}", file=sys.stderr)
        return 1
    major, minor = protocol_version()
    server = ThreadingHTTPServer(("127.0.0.1", 0), StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, name="smoke-stub", daemon=True)
    thread.start()
    home = Path(tempfile.mkdtemp(prefix="gs", dir="/tmp"))
    (home / "run").mkdir()
    (home / "config.toml").write_text(
        "\n".join(
            [
                "session_titles = false",
                'default_model = "deepseek/fake"',
                "",
                "[providers.deepseek]",
                'kind = "openai_compat"',
                f'base_url = "http://127.0.0.1:{port}/v1"',
                'api_key_env = "GOLEM_SMOKE_KEY"',
                "",
            ]
        ),
        encoding="utf-8",
    )
    env = os.environ.copy()
    env["GOLEM_HOME"] = str(home)
    env["GOLEM_SMOKE_KEY"] = "smoke"
    env.pop("VIRTUAL_ENV", None)
    sock_path = home / "run" / "golem.sock"
    try:
        # macOS verifies each new library on its first load, so the first
        # start of a fresh tree is slow. The later starts are the ones timed.
        if run_daemon(daemon, env, home, "first start", FIRST_START_LIMIT_S) is None:
            return 1

        def check_chat() -> bool:
            text = chat(sock_path, major, minor)
            if text != REPLY:
                print(f"assistant text was {text!r}", file=sys.stderr)
                return False
            print(f"chat ok: {text}")
            return True

        # A shared CI machine sometimes stalls one start, so the budget is
        # checked against the fastest of a few. Every start must still succeed.
        times: list[float] = []
        if not time_starts(daemon, env, home, times, 1, TIMED_STARTS, check_chat):
            return 1
        if min(times) >= START_LIMIT_S:
            print(f"slow runner? fastest {min(times):.3f}s, timing {TIMED_STARTS} more starts")
            if not time_starts(daemon, env, home, times, TIMED_STARTS + 1, TIMED_STARTS):
                return 1
            if min(times) >= START_LIMIT_S:
                fastest = min(times)
                print(
                    f"no start was under {START_LIMIT_S:g}s "
                    f"(fastest of {len(times)}: {fastest:.3f}s)",
                    file=sys.stderr,
                )
                return 1
        if not check_memory_db(home):
            return 1

        # `golem web --json` exits 1 with no daemon, so the page is checked with one running.
        def web() -> bool:
            return (
                check_skills(tree, env)
                and check_web(tree, env, home)
                and check_web_serve(tree, env, home)
            )

        if run_daemon(daemon, env, home, "web", FIRST_START_LIMIT_S, web) is None:
            return 1
        if not check_golem_serve(tree, env, home):
            return 1
        if sys.platform == "darwin" and not check_web_job(tree, env):
            return 1
    finally:
        server.shutdown()
    return 0


def time_starts(
    daemon: Path,
    env: dict[str, str],
    home: Path,
    times: list[float],
    first: int,
    count: int,
    body: Callable[[], bool] | None = None,
) -> bool:
    """Run ``count`` timed starts numbered from ``first``, appending each time to ``times``.

    ``body`` runs only after the first of them. Returns False if any start fails.
    """
    for attempt in range(first, first + count):
        elapsed = run_daemon(
            daemon,
            env,
            home,
            f"start {attempt}",
            FIRST_START_LIMIT_S,
            body if attempt == first else None,
        )
        if elapsed is None:
            return False
        times.append(elapsed)
    return True


def check_memory_db(home: Path) -> bool:
    """The daemon made ``memory.db`` with its FTS5 search table.

    Without the table the packaged Python has no FTS5 and memory search falls back to LIKE,
    which a release should not do by accident.
    """
    path = home / "memory.db"
    if not path.is_file():
        print(f"the daemon did not make {path}", file=sys.stderr)
        return False
    with closing(sqlite3.connect(path)) as raw:
        found = raw.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'"
        ).fetchone()
    if found is None:
        print("memory.db has no memory_fts table: this Python has no FTS5", file=sys.stderr)
        return False
    print("memory.db ok: FTS5 search table present")
    return True


def http_get(url: str) -> tuple[int, dict[str, str], bytes]:
    with urllib.request.urlopen(url, timeout=10) as res:
        headers = {key.lower(): value for key, value in res.headers.items()}
        return res.status, headers, res.read()


EXAMPLE_WORKFLOW = (
    Path(__file__).resolve().parent.parent
    / "examples"
    / "serve"
    / "app"
    / "workflows"
    / "count_words.py"
)


def call_json(
    method: str, url: str, key: str, body: dict[str, object] | None = None
) -> tuple[int, dict[str, str], dict[str, object]]:
    """One JSON call to the serve API; an error status is returned, not raised."""
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as res:
            headers = {k.lower(): v for k, v in res.headers.items()}
            return res.status, headers, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as exc:
        headers = {k.lower(): v for k, v in exc.headers.items()}
        return exc.code, headers, json.loads(exc.read() or b"{}")


def check_run_over_http(base: str, key: str) -> list[str]:
    """Start a run of the example workflow over HTTP, follow its events and read its output.

    Returns the problems found; an empty list is a pass. The workflow counts four words."""
    problems: list[str] = []
    status, headers, run = call_json(
        "POST",
        f"{base}/v1/workflows/count_words/runs",
        key,
        {"input": {"text": "one two three four"}, "user": "smoke-user"},
    )
    if status != 202 or not str(headers.get("location", "")).startswith("/v1/runs/"):
        return [f"starting a run answered {status} {headers.get('location')!r}: {run!r}"]
    place = headers["location"]
    request = urllib.request.Request(
        f"{base}{place}/events?user=smoke-user", headers={"Authorization": f"Bearer {key}"}
    )
    with urllib.request.urlopen(request, timeout=60) as res:
        stream = res.read().decode()
    ids = [int(n) for n in re.findall(r"^id: (\d+)$", stream, re.M)]
    if not ids or ids != list(range(1, len(ids) + 1)):
        problems.append(f"the events were not numbered from 1 without a gap: {ids}")
    if not stream.rstrip().endswith('data: {"status":"completed"}'):
        problems.append(f"the stream did not end with the run completed: {stream[-200:]!r}")
    status, _, done = call_json("GET", f"{base}{place}?user=smoke-user", key)
    output = done.get("output")
    result = output.get("result") if isinstance(output, dict) else None
    if status != 200 or done.get("status") != "completed" or result != {"words": 4}:
        problems.append(f"the run did not end with its output: {status} {done!r}")
    status, _, _ = call_json("GET", f"{base}{place}?user=someone-else", key)
    if status != 404:
        problems.append(f"another user's run answered {status}, not 404")
    return problems


def read_first_line(proc: subprocess.Popen[bytes], limit: float) -> bytes:
    """The first stdout line of ``proc``, or b"" when none comes within ``limit`` seconds."""
    assert proc.stdout is not None
    lines: queue.Queue[bytes] = queue.Queue()
    threading.Thread(target=lambda: lines.put(proc.stdout.readline()), daemon=True).start()  # type: ignore[union-attr]
    try:
        return lines.get(timeout=limit)
    except queue.Empty:
        return b""


def check_skills(tree: Path, env: dict[str, str]) -> bool:
    """The tarball carries the bundled skills, and the daemon lists each one as bundled."""
    folder = tree / "libexec" / "golem-daemon" / "skills"
    names = sorted(path.parent.name for path in folder.glob("*/SKILL.md"))
    if not names:
        print(f"no bundled skill in {folder}", file=sys.stderr)
        return False
    result = subprocess.run(
        [str(tree / "bin" / "golem"), "skills"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    rows = [line.split() for line in result.stdout.splitlines()]
    listed = {row[1] for row in rows if len(row) > 2 and row[2] == "bundled"}
    missing = [name for name in names if name not in listed]
    if result.returncode != 0 or missing:
        print(
            f"golem skills (exit {result.returncode}) did not list as bundled: {missing}",
            file=sys.stderr,
        )
        print(result.stdout + result.stderr, file=sys.stderr)
        return False
    print(f"skills ok: {', '.join(names)}")
    return True


def check_web(tree: Path, env: dict[str, str], home: Path) -> bool:
    """``golem web`` serves the embedded page, answers /healthz, and removes its run file."""
    golem = tree / "bin" / "golem"
    proc = subprocess.Popen(
        [str(golem), "web", "--json", "--port", "0"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    ok = False
    try:
        line = read_first_line(proc, WEB_START_LIMIT_S)
        if not line:
            print(f"golem web printed nothing within {WEB_START_LIMIT_S:g}s", file=sys.stderr)
        else:
            ok = check_web_page(json.loads(line))
    except (OSError, ValueError) as exc:
        print(f"golem web check failed: {exc}", file=sys.stderr)
    finally:
        if proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
    if proc.stderr is not None and not ok:
        print(proc.stderr.read().decode("utf-8", "replace"), file=sys.stderr)
    if ok and (home / "run" / "web.json").exists():
        print("golem web left run/web.json behind", file=sys.stderr)
        return False
    return ok


def check_manifest(base: str) -> list[str]:
    """Problems with the web app manifest and the icons it lists."""
    try:
        status, headers, body = http_get(f"{base}/manifest.webmanifest")
    except OSError as exc:
        return [f"GET /manifest.webmanifest failed: {exc}"]
    problems: list[str] = []
    if status != 200:
        problems.append(f"GET /manifest.webmanifest was {status}")
    if headers.get("content-type") != "application/manifest+json":
        problems.append(f"manifest content-type was {headers.get('content-type')!r}")
    if headers.get("cache-control") != "no-cache":
        problems.append(f"manifest cache-control was {headers.get('cache-control')!r}")
    try:
        icons = json.loads(body)["icons"]
        sources = [icon["src"] for icon in icons]
    except (ValueError, KeyError, TypeError):
        return [*problems, "the manifest is not JSON with icons[].src"]
    for src in sources:
        try:
            i_status, i_headers, _ = http_get(f"{base}{src}")
        except OSError as exc:
            problems.append(f"GET {src} failed: {exc}")
            continue
        if i_status != 200 or i_headers.get("content-type") != "image/png":
            problems.append(f"{src} was {i_status} {i_headers.get('content-type')!r}")
    return problems


def check_web_job(tree: Path, env: dict[str, str]) -> bool:
    """``golem web install`` writes the job and ``uninstall`` removes it, with a fake ``launchctl``.

    ``HOME`` and ``GOLEM_HOME`` are temp dirs and ``PATH`` starts with a ``launchctl`` that only
    records its arguments, so no real job is loaded.
    """
    golem = tree / "bin" / "golem"
    root = Path(tempfile.mkdtemp(prefix="gj", dir="/tmp"))
    fake_bin = root / "bin"
    fake_bin.mkdir()
    record = root / "launchctl.log"
    fake = fake_bin / "launchctl"
    # `print` fails, so the job counts as not loaded.
    fake.write_text(
        f'#!/bin/sh\necho "$@" >> "{record}"\n[ "$1" = print ] && exit 1\nexit 0\n',
        encoding="utf-8",
    )
    fake.chmod(0o755)
    job_env = env.copy()
    job_env["HOME"] = str(root / "home")
    job_env["GOLEM_HOME"] = str(root / "golem")
    job_env["PATH"] = f"{fake_bin}{os.pathsep}{env.get('PATH', '')}"
    (root / "home").mkdir()
    plist = root / "home" / "Library" / "LaunchAgents" / "dev.golem.web.plist"
    problems: list[str] = []
    try:
        install = subprocess.run(
            [str(golem), "web", "install"], env=job_env, capture_output=True, text=True, timeout=30
        )
        if install.returncode != 0:
            problems.append(
                f"golem web install exited {install.returncode}: {install.stderr.strip()}"
            )
        elif not plist.is_file():
            problems.append("golem web install wrote no plist")
        else:
            program = plistlib.loads(plist.read_bytes()).get("ProgramArguments", [])
            if len(program) != 3 or program[1:] != ["web", "serve"]:
                problems.append(f"ProgramArguments was {program!r}")
            elif Path(program[0]).resolve() != golem.resolve():
                problems.append(f"the job runs {program[0]}, not {golem}")
            calls = record.read_text(encoding="utf-8") if record.exists() else ""
            if f"bootstrap gui/{os.getuid()} {plist}" not in calls:
                problems.append(f"launchctl bootstrap was not called: {calls!r}")
        uninstall = subprocess.run(
            [str(golem), "web", "uninstall"],
            env=job_env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if uninstall.returncode != 0:
            problems.append(
                f"golem web uninstall exited {uninstall.returncode}: {uninstall.stderr.strip()}"
            )
        if plist.exists():
            problems.append("golem web uninstall left the plist behind")
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        problems.append(f"golem web install check failed: {exc}")
    for problem in problems:
        print(f"web install: {problem}", file=sys.stderr)
    if not problems:
        print("web install ok")
    return not problems


def free_port() -> int:
    with closing(socket.socket()) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def check_golem_serve(tree: Path, env: dict[str, str], config_home: Path) -> bool:
    """``golem serve``: /healthz, a key for /v1, key making, a run over HTTP, and SIGTERM."""
    golem = tree / "bin" / "golem"
    home = Path(tempfile.mkdtemp(prefix="gv", dir="/tmp"))
    (home / "run").mkdir()
    (home / "config.toml").write_text(
        (config_home / "config.toml").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (home / "workflows").mkdir()
    (home / "workflows" / EXAMPLE_WORKFLOW.name).write_text(
        EXAMPLE_WORKFLOW.read_text(encoding="utf-8"), encoding="utf-8"
    )
    port = free_port()
    serve_env = {**env, "GOLEM_HOME": str(home), "GOLEM_LISTEN": f"127.0.0.1:{port}"}
    serve_env.pop("GOLEM_APP", None)
    serve_env.pop("GOLEM_RUN", None)
    base = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        [str(golem), "serve"], env=serve_env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
    )
    problems: list[str] = []
    try:
        deadline = time.monotonic() + FIRST_START_LIMIT_S
        up = False
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                up = http_get(f"{base}/healthz")[0] == 200
            except OSError:
                up = False
            if up:
                break
            time.sleep(0.2)
        if not up:
            problems.append("golem serve did not answer /healthz")
        else:
            try:
                http_get(f"{base}/v1/models")
                problems.append("/v1/models without a key was not refused")
            except urllib.error.HTTPError as exc:
                if exc.code != 401 or exc.headers.get("WWW-Authenticate") != "Bearer":
                    problems.append(f"/v1/models without a key answered {exc.code}")
            made = subprocess.run(
                [str(golem), "serve", "keys", "create", "--name", "smoke"],
                env=serve_env,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            key = made.stdout.strip()
            if made.returncode != 0 or not key.startswith("gk_app_"):
                problems.append(f"golem serve keys create failed: {made.stderr.strip()}")
            else:
                request = urllib.request.Request(
                    f"{base}/v1/models", headers={"Authorization": f"Bearer {key}"}
                )
                with urllib.request.urlopen(request, timeout=10) as response:
                    listed = json.loads(response.read())
                if listed.get("object") != "list":
                    problems.append(f"/v1/models with a key answered {listed!r}")
                problems.extend(check_run_over_http(base, key))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        problems.append(f"golem serve check failed: {exc}")
    finally:
        if proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
        try:
            code = proc.wait(timeout=40)
            if code != 0:
                problems.append(f"golem serve exited {code} on SIGTERM")
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
            problems.append("golem serve did not stop on SIGTERM")
    for problem in problems:
        print(f"golem serve: {problem}", file=sys.stderr)
    if not problems:
        print("golem serve ok")
    return not problems


def check_web_serve(tree: Path, env: dict[str, str], home: Path) -> bool:
    """``golem web serve`` runs a kept gateway, prints no link, and drops run files on SIGTERM."""
    golem = tree / "bin" / "golem"
    proc = subprocess.Popen(
        [str(golem), "web", "serve", "--port", "0"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    run = home / "run"
    problems: list[str] = []
    try:
        line = read_first_line(proc, WEB_START_LIMIT_S)
        if not line:
            problems.append(f"golem web serve printed nothing within {WEB_START_LIMIT_S:g}s")
        elif b"#t=" in line:
            problems.append("golem web serve printed a link with a token")
        else:
            record = json.loads((run / "web.json").read_text())
            _, _, body = http_get(f"http://127.0.0.1:{record['port']}/healthz")
            health = json.loads(body)
            if health.get("kept") is not True:
                problems.append(f"/healthz kept was {health.get('kept')!r}, not true")
            if not isinstance(health.get("version"), str):
                problems.append(f"/healthz version was {health.get('version')!r}")
    except (OSError, ValueError, KeyError) as exc:
        problems.append(f"golem web serve check failed: {exc}")
    finally:
        if proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
    for name in ("web.json", "web.token"):
        if (run / name).exists():
            problems.append(f"golem web serve left run/{name} behind")
    for problem in problems:
        print(f"web serve: {problem}", file=sys.stderr)
    if not problems:
        print("web serve ok")
    return not problems


def check_web_page(info: object) -> bool:
    if not isinstance(info, dict):
        print(f"golem web --json printed {info!r}", file=sys.stderr)
        return False
    fields = cast(dict[str, object], info)
    port = fields.get("port")
    pid = fields.get("pid")
    if not isinstance(port, int) or not isinstance(pid, int):
        print(f"golem web --json has no port and pid: {fields!r}", file=sys.stderr)
        return False
    base = f"http://127.0.0.1:{port}"
    status, headers, body = http_get(f"{base}/")
    problems: list[str] = []
    if status != 200:
        problems.append(f"GET / was {status}")
    if not headers.get("content-type", "").startswith("text/html"):
        problems.append(f"content-type was {headers.get('content-type')!r}")
    if headers.get("cache-control") != "no-cache":
        problems.append(f"cache-control was {headers.get('cache-control')!r}")
    if "content-security-policy" not in headers:
        problems.append("no content-security-policy header")
    if b'<div id="root">' not in body:
        problems.append('the page has no <div id="root">')
    match = re.search(rb'<script[^>]*\ssrc="(/assets/[^"]+\.js)"', body)
    if match is None:
        problems.append("the page has no module script under /assets/")
    else:
        script = match.group(1).decode()
        try:
            s_status, s_headers, _ = http_get(f"{base}{script}")
        except OSError as exc:
            problems.append(f"GET {script} failed: {exc}")
        else:
            kind = s_headers.get("content-type", "")
            if s_status != 200:
                problems.append(f"GET {script} was {s_status}")
            if not kind.startswith(("text/javascript", "application/javascript")):
                problems.append(f"{script} content-type was {kind!r}")
            if "immutable" not in s_headers.get("cache-control", ""):
                problems.append(f"{script} cache-control was {s_headers.get('cache-control')!r}")
    problems.extend(check_manifest(base))
    try:
        http_get(f"{base}/sw.js")
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            problems.append(f"GET /sw.js was {exc.code}, not 404")
    else:
        problems.append("GET /sw.js was served, there must be no service worker")
    _, _, health = http_get(f"{base}/healthz")
    reported = json.loads(health).get("pid")
    if reported != pid:
        problems.append(f"/healthz pid was {reported!r}, not {pid}")
    for problem in problems:
        print(f"web: {problem}", file=sys.stderr)
    if problems:
        return False
    print(f"web ok: {port}")
    return True


def run_daemon(
    daemon: Path,
    env: dict[str, str],
    home: Path,
    label: str,
    limit: float,
    body: Callable[[], bool] | None = None,
) -> float | None:
    """Start ``daemon run``, run ``body``, then SIGTERM. Returns seconds to the socket."""
    log_path = home / "stderr.txt"
    sock_path = home / "run" / "golem.sock"
    ok = False
    elapsed = 0.0
    with log_path.open("w", encoding="utf-8") as log_file:
        started = time.perf_counter()
        proc = subprocess.Popen(
            [str(daemon), "run"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=log_file,
        )
        try:
            if wait_for_socket(sock_path, proc, started, limit):
                elapsed = time.perf_counter() - started
                print(f"{label}: socket in {elapsed:.3f}s")
                ok = body() if body is not None else True
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
            try:
                code = proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                code = proc.wait(timeout=5)
    if code != 0 or not ok:
        print(log_path.read_text(encoding="utf-8"), file=sys.stderr)
        if code != 0:
            print(f"{label}: daemon exited {code}", file=sys.stderr)
        return None
    return elapsed


def newest_tree() -> Path:
    dist = ROOT / "dist"
    found = [
        path
        for path in dist.glob("golem-*")
        if (path / "libexec" / "golem-daemon" / "golem-daemon").is_file()
    ]
    if not found:
        print("no built tree under dist/; run just dist", file=sys.stderr)
        raise SystemExit(1)
    return max(found, key=lambda path: path.stat().st_mtime)


def protocol_version() -> tuple[int, int]:
    text = (ROOT / "packages" / "protocol" / "golem_protocol" / "version.py").read_text(
        encoding="utf-8"
    )
    major = re.search(r"PROTOCOL_MAJOR = (\d+)", text)
    minor = re.search(r"PROTOCOL_MINOR = (\d+)", text)
    if major is None or minor is None:
        print("could not read the protocol version", file=sys.stderr)
        raise SystemExit(1)
    return int(major.group(1)), int(minor.group(1))


def wait_for_socket(
    path: Path, proc: subprocess.Popen[bytes], started: float, limit: float
) -> bool:
    while time.perf_counter() - started < limit:
        if path.exists():
            return True
        if proc.poll() is not None:
            print(f"daemon exited {proc.returncode} before the socket", file=sys.stderr)
            return False
        time.sleep(0.01)
    print(f"daemon socket did not appear within {limit:g}s", file=sys.stderr)
    return False


class StubHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        stream = True
        if raw:
            try:
                loaded = json.loads(raw)
            except json.JSONDecodeError:
                loaded = {}
            # json.loads is Any. Only an object can carry a stream flag.
            if isinstance(loaded, dict):
                body = cast(dict[str, object], loaded)
                stream = body.get("stream", True) is not False
        payload = sse(REPLY) if stream else json.dumps(completion(REPLY)).encode()
        self.send_response(200)
        kind = "text/event-stream" if stream else "application/json"
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: object) -> None:
        del format, args


def sse(text: str) -> bytes:
    # An empty dict has unknown key and value types, so name both deltas.
    delta: dict[str, str] = {"role": "assistant", "content": text}
    done: dict[str, str] = {}
    chunks: list[dict[str, object]] = [
        {
            "id": "s",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "fake",
            "choices": [{"index": 0, "delta": delta, "finish_reason": None}],
        },
        {
            "id": "s",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "fake",
            "choices": [{"index": 0, "delta": done, "finish_reason": "stop"}],
        },
    ]
    lines = [f"data: {json.dumps(chunk)}\n\n" for chunk in chunks]
    lines.append("data: [DONE]\n\n")
    return "".join(lines).encode()


def completion(text: str) -> dict[str, object]:
    return {
        "id": "s",
        "object": "chat.completion",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": text},
                "finish_reason": "stop",
            }
        ],
    }


def chat(sock_path: Path, major: int, minor: int) -> str:
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.connect(os.fspath(sock_path))
    messages: queue.Queue[dict[str, object]] = queue.Queue()
    reader = threading.Thread(target=_read_lines, args=(sock, messages), daemon=True)
    reader.start()
    events: list[dict[str, object]] = []
    next_id = 0

    def call(method: str, params: dict[str, object], timeout: float) -> dict[str, object]:
        nonlocal next_id
        next_id += 1
        request_id = next_id
        body = {"jsonrpc": "2.0", "method": method, "params": params, "id": request_id}
        sock.sendall(json.dumps(body).encode() + b"\n")
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                message = messages.get(timeout=0.2)
            except queue.Empty:
                continue
            if message.get("id") == request_id:
                if "error" in message:
                    raise RuntimeError(json.dumps(message["error"]))
                result = message.get("result")
                if not isinstance(result, dict):
                    raise RuntimeError(f"{method} returned {result!r}")
                return cast(dict[str, object], result)
            _keep(message, events)
        raise TimeoutError(method)

    try:
        call("hello", {"protocol_major": major, "protocol_minor": minor, "client": "smoke"}, 5)
        created = call("session.create", {}, 5)
        session_id = created["session_id"]
        if not isinstance(session_id, str):
            raise RuntimeError(f"session id {session_id!r}")
        call("session.attach", {"session_id": session_id, "after_seq": 0}, 5)
        call("message.send", {"session_id": session_id, "text": "ping"}, CHAT_TIMEOUT_S)
        return wait_for_reply(messages, events)
    finally:
        sock.close()


def wait_for_reply(
    messages: queue.Queue[dict[str, object]],
    events: list[dict[str, object]],
) -> str:
    deadline = time.monotonic() + CHAT_TIMEOUT_S
    while time.monotonic() < deadline:
        text = _assistant_text(events)
        if text is not None:
            return text
        try:
            message = messages.get(timeout=0.2)
        except queue.Empty:
            continue
        _keep(message, events)
    raise TimeoutError("no assistant message.completed")


def _assistant_text(events: list[dict[str, object]]) -> str | None:
    for event in events:
        if event.get("type") == "run.failed":
            raise RuntimeError(json.dumps(event))
        if event.get("type") != "message.completed":
            continue
        data = event.get("data")
        if isinstance(data, dict):
            fields = cast(dict[str, object], data)
            if fields.get("role") == "assistant":
                text = fields.get("text")
                if isinstance(text, str):
                    return text
    return None


def _keep(message: dict[str, object], events: list[dict[str, object]]) -> None:
    if message.get("method") != "event":
        return
    params = message.get("params")
    if isinstance(params, dict):
        events.append(cast(dict[str, object], params))


def _read_lines(sock: socket.socket, messages: queue.Queue[dict[str, object]]) -> None:
    buf = b""
    while True:
        try:
            chunk = sock.recv(65536)
        except OSError:
            return
        if not chunk:
            return
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            if not line:
                continue
            try:
                loaded = json.loads(line)
            except json.JSONDecodeError:
                continue
            # json.loads is Any. A JSON object is a dict with string keys.
            if isinstance(loaded, dict):
                messages.put(cast(dict[str, object], loaded))


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, TimeoutError, OSError) as exc:
        print(exc, file=sys.stderr)
        raise SystemExit(1) from exc
