from __future__ import annotations

import pytest

from golem.config import HOSTED_PROVIDERS
from golem.models.catalog import (
    CATEGORIES,
    HostedEntry,
    hosted_problems,
    load_hosted_catalog,
    load_local_catalog,
)
from golem.models.prices import PriceBook


def test_every_hosted_provider_has_current_entries_and_the_schema_check_passes() -> None:
    entries = load_hosted_catalog()
    assert hosted_problems(entries) == []
    for provider in HOSTED_PROVIDERS:
        assert sum(entry.provider == provider for entry in entries) >= 2


def test_each_hosted_entry_has_a_label_a_blurb_and_known_categories() -> None:
    for entry in load_hosted_catalog():
        assert entry.label and entry.blurb
        assert entry.categories
        assert set(entry.categories) <= set(CATEGORIES)


def test_each_hosted_entry_is_a_chat_model_that_calls_tools_in_the_bundled_prices() -> None:
    book = PriceBook.bundled()
    for entry in load_hosted_catalog():
        provider, _, model = entry.ref.partition("/")
        info = book.lookup(provider, model)
        assert info is not None, f"{entry.ref} has no price entry"
        assert info.mode == "chat", entry.ref
        assert info.tools is True, entry.ref
        assert info.ctx is not None, entry.ref


def test_the_schema_check_names_what_is_wrong() -> None:
    good = load_hosted_catalog()
    bad = [
        HostedEntry("openrouter/x", "X", "one line", ("general",)),
        HostedEntry("openai/gpt", "G", "", ("magic",)),
        HostedEntry("openai/gpt", "G", "one line", ()),
    ]
    problems = hosted_problems([*good, *bad])
    assert any("openrouter/x" in line and "hosted provider" in line for line in problems)
    assert any("openai/gpt" in line and "blurb" in line for line in problems)
    assert any("unknown category 'magic'" in line for line in problems)
    assert any("openai/gpt: listed twice" in line for line in problems)
    assert any("openai/gpt: no categories" in line for line in problems)
    without = [entry for entry in good if entry.provider != "anthropic"]
    assert "anthropic: no entries" in hosted_problems(without)


def test_local_and_hosted_entries_share_one_file_without_mixing() -> None:
    assert all(entry.ref.startswith(("ollama/", "omlx/")) for entry in load_local_catalog())
    assert not any(entry.ref.startswith("ollama/") for entry in load_hosted_catalog())


def test_no_catalog_model_is_marked_retired_in_the_bundled_prices() -> None:
    book = PriceBook.bundled()
    for entry in load_hosted_catalog():
        provider, _, model = entry.ref.partition("/")
        info = book.lookup(provider, model)
        assert info is not None and info.deprecation_date is None, entry.ref


def test_every_local_entry_has_known_categories() -> None:
    for entry in load_local_catalog():
        assert entry.categories, entry.ref
        assert set(entry.categories) <= set(CATEGORIES), entry.ref


def test_the_protocol_and_the_catalog_agree_on_the_categories() -> None:
    from typing import get_args

    from golem_protocol.commands import ModelCategory

    assert get_args(ModelCategory) == CATEGORIES


def test_think_values_follow_capabilities_the_catalog_and_the_name() -> None:
    from golem.models.catalog import think_values

    assert think_values("qwen3.5:4b", ["completion", "thinking"]) == ["off", "on"]
    assert think_values("gpt-oss:20b", ["completion", "thinking"]) == ["low", "medium", "high"]
    assert think_values("gpt-oss:7b", ["thinking"]) == ["low", "medium", "high"]
    assert think_values("llama3.2:3b", ["completion", "tools"]) == []
    assert think_values("gpt-oss:20b", ["completion"]) == []
    assert think_values("qwen3.5:4b", None) == []


def test_a_hosted_entry_may_set_a_tier_and_a_wrong_one_is_a_problem() -> None:
    good = load_hosted_catalog()
    ok = HostedEntry("openai/gpt", "G", "one line", ("general",), tier="budget")
    assert not any("openai/gpt" in line for line in hosted_problems([*good, ok]))
    bad = HostedEntry("openai/gpt-x", "G", "one line", ("general",), tier="cheap")  # type: ignore[arg-type]
    assert any("openai/gpt-x" in line and "tier" in line for line in hosted_problems([*good, bad]))


def test_each_mlx_pick_has_a_label_a_size_and_no_starter_tag() -> None:
    picks = [entry for entry in load_local_catalog() if entry.ref.startswith("omlx/")]
    assert picks
    for entry in picks:
        assert entry.label and entry.size_gb > 0 and entry.min_ram_gb is not None
        assert "starter" not in entry.tags
        assert not entry.ref.removeprefix("omlx/").startswith("mlx-community/")


def test_mlx_picks_show_only_where_oMLX_runs_and_come_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from golem.models import omlx
    from golem.models.discovery import _for_this_mac  # pyright: ignore[reportPrivateUsage]

    entries = load_local_catalog()
    monkeypatch.setattr(omlx, "available", lambda: False)
    assert not any(entry.ref.startswith("omlx/") for entry in _for_this_mac(entries))
    monkeypatch.setattr(omlx, "available", lambda: True)
    ordered = _for_this_mac(entries)
    mlx = sum(entry.ref.startswith("omlx/") for entry in ordered)
    assert mlx and all(entry.ref.startswith("omlx/") for entry in ordered[:mlx])
    assert len(ordered) == len(entries)
