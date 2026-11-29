"""Split the test files into shards that take about the same time (the `--shard=I/N` option)."""

import json
import statistics
from collections import defaultdict
from collections.abc import Iterable, Mapping
from pathlib import Path

import pytest

DURATIONS_FILE = Path(__file__).parent / ".test-durations.json"


def load_durations(path: Path = DURATIONS_FILE) -> dict[str, float]:
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}


def assign(files: Iterable[str], durations: Mapping[str, float], count: int) -> dict[str, int]:
    """Give every file a shard from 1 to `count`: longest first, each to the lightest shard.

    A file missing from `durations` counts as the median of the known ones.
    """
    unique = sorted(set(files))
    known = [durations[name] for name in unique if name in durations]
    default = statistics.median(known) if known else 1.0
    weighted = sorted(
        ((durations.get(name, default), name) for name in unique),
        key=lambda pair: (-pair[0], pair[1]),
    )
    loads = [0.0] * count
    result: dict[str, int] = {}
    for weight, name in weighted:
        lightest = min(range(count), key=lambda index: (loads[index], index))
        loads[lightest] += weight
        result[name] = lightest + 1
    return result


def parse(spec: str) -> tuple[int, int]:
    index, _, count = spec.partition("/")
    if not (index.isdecimal() and count.isdecimal() and 1 <= int(index) <= int(count)):
        raise ValueError(f"--shard wants I/N with 1 <= I <= N, such as 2/3, not {spec!r}")
    return int(index), int(count)


class RecordDurations:
    """A plugin that sums the setup, call and teardown seconds per test file, as JSON."""

    def __init__(self, target: Path) -> None:
        self.target = target
        self.seconds: dict[str, float] = defaultdict(float)

    def pytest_runtest_logreport(self, report: pytest.TestReport) -> None:
        self.seconds[report.nodeid.split("::")[0]] += report.duration

    def pytest_sessionfinish(self) -> None:
        rounded = {name: round(total, 2) for name, total in sorted(self.seconds.items())}
        self.target.write_text(json.dumps(rounded, indent=2) + "\n")


# The pytest hooks. pyproject.toml loads this module as a plugin (`-p shard`), so the options work
# for the protocol tests too; a root conftest.py would shadow packages/daemon/tests/conftest.py.
def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("golem")
    group.addoption(
        "--shard", default=None, metavar="I/N", help="run only the test files of shard I of N"
    )
    group.addoption(
        "--record-durations",
        default=None,
        metavar="FILE",
        help="write the seconds per test file as JSON",
    )


def pytest_configure(config: pytest.Config) -> None:
    target = config.getoption("--record-durations")
    if target:
        config.pluginmanager.register(RecordDurations(Path(target)), "record-durations")


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    spec = config.getoption("--shard")
    if not spec:
        return
    index, count = parse(spec)
    shard_of = assign({item.nodeid.split("::")[0] for item in items}, load_durations(), count)
    kept = [item for item in items if shard_of[item.nodeid.split("::")[0]] == index]
    dropped = [item for item in items if shard_of[item.nodeid.split("::")[0]] != index]
    if dropped:
        config.hook.pytest_deselected(items=dropped)
    items[:] = kept
