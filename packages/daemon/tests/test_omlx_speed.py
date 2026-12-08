"""Speed notes for an oMLX model: the numbers of an OpenAI-style usage block."""

from __future__ import annotations

from langchain_core.messages import AIMessage

from golem.graphs.chat import _timings  # pyright: ignore[reportPrivateUsage]


def test_ollama_numbers_are_read_as_before() -> None:
    meta = {"eval_count": 30, "eval_duration": 1_000_000_000}
    assert _timings(AIMessage("x", response_metadata=meta)) == {
        "reply_ms": 1000,
        "reply_tokens": 30,
    }


def test_omlx_usage_with_rates_gives_milliseconds() -> None:
    usage = {
        "prompt_tokens": 400,
        "completion_tokens": 50,
        "prompt_tokens_per_second": 800.0,
        "generation_tokens_per_second": 25.0,
        "model_load_duration": 1.5,
    }
    found = _timings(AIMessage("x", response_metadata={"token_usage": usage}))
    assert found == {
        "prompt_tokens": 400,
        "prompt_ms": 500,
        "reply_tokens": 50,
        "reply_ms": 2000,
        "load_ms": 1500,
    }


def test_durations_win_over_rates_and_the_first_token_fills_in() -> None:
    usage = {
        "prompt_tokens": 400,
        "completion_tokens": 50,
        "prompt_eval_duration": 0.4,
        "generation_duration": 1.0,
        "prompt_tokens_per_second": 1.0,
    }
    found = _timings(AIMessage("x", response_metadata={"token_usage": usage}))
    assert (found["prompt_ms"], found["reply_ms"]) == (400, 1000)
    late = {"completion_tokens": 50, "time_to_first_token": 0.5, "total_time": 2.5}
    found = _timings(AIMessage("x", response_metadata={"usage": late}))
    assert (found["prompt_ms"], found["reply_ms"], found["reply_tokens"]) == (500, 2000, 50)


def test_a_plain_openai_usage_gives_no_timings() -> None:
    usage = {"prompt_tokens": 400, "completion_tokens": 50}
    assert _timings(AIMessage("x", response_metadata={"token_usage": usage})) == {}
