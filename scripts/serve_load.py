#!/usr/bin/env python3
"""Load a local ``golem serve`` with the fake model and print what it took.

Standard library only. ``just serve-load`` runs this against a built tree (the newest under
``dist/``, or the path you pass). It starts ``golem serve`` on a free port with the stub model of
``smoke_dist.py`` (never a real model), then starts runs of the example workflow, N at once, until
TOTAL are done. Each run is started over HTTP, followed on its event stream to the end, and read
once. It prints requests per second, the p50, p95 and p99 of start to finish, the errors, and the
peak memory of the gateway and the daemon. Any error is exit code 1.

Not part of ``just check``. CI runs it once with a small N as a smoke test.
"""

from __future__ import annotations

import argparse
import os
import platform
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import cast

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_dist import EXAMPLE_WORKFLOW, StubHandler, call_json, free_port, newest_tree

START_LIMIT_S = 60.0
RUN_TIMEOUT_S = 120.0
SAMPLE_EVERY_S = 0.1


def rss_by_process() -> dict[int, tuple[int, int]]:
    """Every process as pid to (parent pid, resident memory in KiB)."""
    out = subprocess.run(
        ["ps", "-A", "-o", "pid=,ppid=,rss="], capture_output=True, text=True, check=False
    ).stdout
    found: dict[int, tuple[int, int]] = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 3 and all(p.isdigit() for p in parts):
            found[int(parts[0])] = (int(parts[1]), int(parts[2]))
    return found


def descendants(table: dict[int, tuple[int, int]], root: int) -> list[int]:
    kids: dict[int, list[int]] = {}
    for pid, (parent, _) in table.items():
        kids.setdefault(parent, []).append(pid)
    found: list[int] = []
    todo = list(kids.get(root, []))
    while todo:
        pid = todo.pop()
        found.append(pid)
        todo.extend(kids.get(pid, []))
    return found


class MemoryWatch:
    """Samples the memory of ``golem serve`` (the gateway) and what it started (the daemon)."""

    def __init__(self, root: int) -> None:
        self.root = root
        self.gateway_kib = 0
        self.daemon_kib = 0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def _run(self) -> None:
        while not self._stop.is_set():
            table = rss_by_process()
            if self.root in table:
                self.gateway_kib = max(self.gateway_kib, table[self.root][1])
                below = sum(table[pid][1] for pid in descendants(table, self.root))
                self.daemon_kib = max(self.daemon_kib, below)
            self._stop.wait(SAMPLE_EVERY_S)


def one_run(base: str, key: str, n: int) -> tuple[float, int, list[str]]:
    """One run, start to finish: its seconds, the requests it made, and its problems."""
    user = f"load-user-{n}"
    began = time.monotonic()
    requests = 1
    status, headers, run = call_json(
        "POST",
        f"{base}/v1/workflows/count_words/runs",
        key,
        {"input": {"text": "one two three four"}, "user": user},
    )
    if status != 202:
        return time.monotonic() - began, requests, [f"start answered {status}: {run!r}"]
    place = headers["location"]
    problems: list[str] = []
    request = urllib.request.Request(
        f"{base}{place}/events?user={user}", headers={"Authorization": f"Bearer {key}"}
    )
    requests += 1
    try:
        with urllib.request.urlopen(request, timeout=RUN_TIMEOUT_S) as res:
            stream = res.read().decode()
        if not stream.rstrip().endswith('data: {"status":"completed"}'):
            problems.append(f"the stream did not end completed: {stream[-120:]!r}")
    except (OSError, urllib.error.URLError) as exc:
        problems.append(f"the stream failed: {exc}")
    seconds = time.monotonic() - began
    requests += 1
    status, _, done = call_json("GET", f"{base}{place}?user={user}", key)
    output = done.get("output")
    result = cast(dict[str, object], output).get("result") if isinstance(output, dict) else None
    if status != 200 or done.get("status") != "completed" or result != {"words": 4}:
        problems.append(f"the run did not end with its output: {status} {done!r}")
    return seconds, requests, problems


def scrape(base: str, key: str) -> dict[str, float]:
    request = urllib.request.Request(f"{base}/metrics", headers={"Authorization": f"Bearer {key}"})
    with urllib.request.urlopen(request, timeout=10) as res:
        text = res.read().decode()
    samples: dict[str, float] = {}
    for line in text.splitlines():
        if line and not line.startswith("#"):
            name, _, value = line.rpartition(" ")
            samples[name] = float(value)
    return samples


def percentile(sorted_values: list[float], p: float) -> float:
    if not sorted_values:
        return 0.0
    index = min(len(sorted_values) - 1, max(0, round(p / 100 * len(sorted_values) + 0.5) - 1))
    return sorted_values[index]


def write_config(home: Path, stub_port: int, total: int) -> None:
    # The limits are raised: this measures the gateway and the daemon, not the limits.
    (home / "config.toml").write_text(
        "\n".join(
            [
                "session_titles = false",
                'default_model = "deepseek/fake"',
                "",
                "[providers.deepseek]",
                'kind = "openai_compat"',
                f'base_url = "http://127.0.0.1:{stub_port}/v1"',
                'api_key_env = "GOLEM_SMOKE_KEY"',
                "",
                "[serve]",
                "metrics = true",
                "",
                "[serve.limits]",
                f"requests_per_minute = {max(600, total * 20)}",
                f"streams_at_once = {max(64, total)}",
                f"runs_at_once = {max(4, total)}",
                f"runs_at_once_total = {max(32, total)}",
                "",
            ]
        ),
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Load a local golem serve with the fake model.")
    parser.add_argument(
        "tree", nargs="?", default="", help="a built tree; default the newest in dist/"
    )
    parser.add_argument("--concurrency", "-c", type=int, default=20, help="runs at once")
    parser.add_argument("--total", "-n", type=int, default=200, help="runs in all")
    args = parser.parse_args()
    if args.concurrency < 1 or args.total < args.concurrency:
        print("--total must be at least --concurrency, and both at least 1", file=sys.stderr)
        return 2
    tree = Path(args.tree).resolve() if args.tree else newest_tree()
    golem = tree / "bin" / "golem"
    if not golem.is_file():
        print(f"golem executable not found: {golem}", file=sys.stderr)
        return 1

    stub = ThreadingHTTPServer(("127.0.0.1", 0), StubHandler)
    threading.Thread(target=stub.serve_forever, name="load-stub", daemon=True).start()
    home = Path(tempfile.mkdtemp(prefix="gl", dir="/tmp"))
    (home / "run").mkdir()
    (home / "workflows").mkdir()
    (home / "workflows" / EXAMPLE_WORKFLOW.name).write_text(
        EXAMPLE_WORKFLOW.read_text(encoding="utf-8"), encoding="utf-8"
    )
    write_config(home, stub.server_address[1], args.total)
    port = free_port()
    env = {
        **os.environ,
        "GOLEM_HOME": str(home),
        "GOLEM_LISTEN": f"127.0.0.1:{port}",
        "GOLEM_SMOKE_KEY": "load",
    }
    for name in ("VIRTUAL_ENV", "GOLEM_APP", "GOLEM_RUN"):
        env.pop(name, None)
    base = f"http://127.0.0.1:{port}"
    log_path = home / "serve.log"
    problems: list[str] = []
    proc = subprocess.Popen(
        [str(golem), "serve"], env=env, stdout=log_path.open("wb"), stderr=subprocess.STDOUT
    )
    watch = MemoryWatch(proc.pid)
    try:
        deadline = time.monotonic() + START_LIMIT_S
        up = False
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                with urllib.request.urlopen(f"{base}/readyz", timeout=5) as res:
                    up = res.status == 200
            except OSError:
                up = False
            if up:
                break
            time.sleep(0.2)
        if not up:
            print("golem serve did not become ready", file=sys.stderr)
            print(log_path.read_text(encoding="utf-8", errors="replace"), file=sys.stderr)
            return 1
        made = subprocess.run(
            [str(golem), "serve", "keys", "create", "--name", "load"],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        key = made.stdout.strip()
        if made.returncode != 0 or not key.startswith("gk_app_"):
            print(f"golem serve keys create failed: {made.stderr.strip()}", file=sys.stderr)
            return 1

        watch.start()
        durations: list[float] = []
        requests = 0
        began = time.monotonic()
        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            for seconds, made_requests, found in pool.map(
                partial(one_run, base, key), range(args.total)
            ):
                durations.append(seconds)
                requests += made_requests
                problems.extend(found)
        wall = time.monotonic() - began
        watch.stop()

        samples = scrape(base, key)
        started = samples.get('golem_runs_started_total{workflow="count_words"}', 0)
        finished = samples.get(
            'golem_runs_finished_total{workflow="count_words",status="completed"}', 0
        )
        if started != args.total or finished != args.total:
            problems.append(f"/metrics counted {started:g} started and {finished:g} finished")
        if samples.get("golem_runs_in_flight", -1) != 0:
            problems.append(f"/metrics says {samples.get('golem_runs_in_flight')} runs in flight")
        if samples.get("golem_sse_streams_open", -1) != 0:
            problems.append(f"/metrics says {samples.get('golem_sse_streams_open')} streams open")

        durations.sort()
        print(f"golem serve load: {args.total} runs, {args.concurrency} at once, fake model")
        cpus = os.cpu_count()
        print(f"machine:        {platform.system()} {platform.machine()}, {cpus} cpus")
        print(f"wall time:      {wall:.1f} s")
        rate = f"{requests} requests, {args.total / wall:.1f} runs/s"
        print(f"requests/s:     {requests / wall:.1f} ({rate})")
        for p in (50, 95, 99):
            print(f"start to end p{p}: {percentile(durations, p) * 1000:.0f} ms")
        print(f"errors:         {len(problems)}")
        gateway_mib = watch.gateway_kib / 1024
        daemon_mib = watch.daemon_kib / 1024
        print(f"peak memory:    gateway {gateway_mib:.0f} MiB, daemon {daemon_mib:.0f} MiB")
    finally:
        watch.stop()
        if proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=40)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        stub.shutdown()
    for problem in problems[:20]:
        print(f"error: {problem}", file=sys.stderr)
    if problems:
        print(log_path.read_text(encoding="utf-8", errors="replace")[-3000:], file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
