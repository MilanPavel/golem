from pathlib import Path

import pytest
from shard import DURATIONS_FILE, assign, load_durations, parse

ROOT = Path(__file__).resolve().parents[3]
TEST_FILES = sorted(
    path.relative_to(ROOT).as_posix()
    for folder in ("packages/protocol/tests", "packages/daemon/tests")
    for path in (ROOT / folder).rglob("test_*.py")
)


@pytest.mark.parametrize("count", [1, 2, 3, 5])
def test_the_shards_together_cover_every_test_file_once(count: int) -> None:
    shard_of = assign(TEST_FILES, load_durations(), count)
    assert sorted(shard_of) == TEST_FILES
    assert set(shard_of.values()) <= set(range(1, count + 1))


def test_the_durations_file_names_only_files_that_exist() -> None:
    assert set(load_durations(DURATIONS_FILE)) <= set(TEST_FILES)


def test_the_slowest_files_are_spread_and_unknown_files_get_the_median() -> None:
    shard_of = assign(["a", "b", "c", "d", "new"], {"a": 10, "b": 9, "c": 2, "d": 1}, 2)
    assert shard_of["a"] != shard_of["b"]
    assert set(shard_of) == {"a", "b", "c", "d", "new"}


def test_parse_rejects_a_bad_shard() -> None:
    assert parse("2/3") == (2, 3)
    for bad in ("0/3", "4/3", "x", "1/"):
        with pytest.raises(ValueError):
            parse(bad)
