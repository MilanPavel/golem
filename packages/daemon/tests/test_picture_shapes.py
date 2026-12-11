"""How each model adapter puts a picture on the wire. No network, no model.

These pin the behaviour of ``langchain-core``, ``langchain-openai``, ``langchain-anthropic`` and
``langchain-ollama`` that the picture work relies on (issue #2489). When a library upgrade changes
one of them, the test that names it fails first.
"""

from __future__ import annotations

from typing import Any, cast

import pytest
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_openai import ChatOpenAI

from golem.models.ollama_chat import OllamaChat

DATA = "iVBORw0KGgo="
"""Not a real picture. No adapter decodes the bytes."""
URI = f"data:image/png;base64,{DATA}"

STANDARD: dict[str, Any] = {"type": "image", "base64": DATA, "mime_type": "image/png"}
"""The langchain-core standard block."""
URL_BLOCK: dict[str, Any] = {"type": "image_url", "image_url": {"url": URI}}
"""The OpenAI chat-completions block."""
TEXT: dict[str, Any] = {"type": "text", "text": "what is this?"}

CALL = AIMessage(content="", tool_calls=[{"name": "look", "args": {}, "id": "call_1"}])


def _user(*blocks: dict[str, Any]) -> list[BaseMessage]:
    return [HumanMessage(content=list(blocks))]


def _tool(*blocks: dict[str, Any]) -> list[BaseMessage]:
    result = ToolMessage(content=list(blocks), tool_call_id="call_1")
    return [HumanMessage(content="look"), CALL, result]


def _openai(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    model: Any = ChatOpenAI.model_validate({"model": "gpt-x", "api_key": "k"})
    payload = model._get_request_payload(messages)
    return cast("list[dict[str, Any]]", payload["messages"])


def _anthropic(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    model: Any = ChatAnthropic.model_validate({"model": "claude-x", "api_key": "k"})
    payload = model._get_request_payload(messages)
    return cast("list[dict[str, Any]]", payload["messages"])


def _ollama(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    model = OllamaChat(model="m")
    params = model._chat_params(messages)  # pyright: ignore[reportPrivateUsage]
    return cast("list[dict[str, Any]]", params["messages"])


@pytest.mark.parametrize("block", [STANDARD, URL_BLOCK], ids=["standard", "image_url"])
def test_openai_user_picture(block: dict[str, Any]) -> None:
    """Both block shapes become one ``image_url`` part with a data URI."""
    [sent] = _openai(_user(TEXT, block))
    assert sent["role"] == "user"
    assert sent["content"] == [TEXT, URL_BLOCK]


@pytest.mark.parametrize("block", [STANDARD, URL_BLOCK], ids=["standard", "image_url"])
def test_anthropic_user_picture(block: dict[str, Any]) -> None:
    """Both block shapes become an ``image`` block with a ``base64`` source."""
    [sent] = _anthropic(_user(TEXT, block))
    assert sent["role"] == "user"
    assert sent["content"][1] == {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/png", "data": DATA},
    }


@pytest.mark.parametrize("block", [STANDARD, URL_BLOCK], ids=["standard", "image_url"])
def test_ollama_user_picture(block: dict[str, Any]) -> None:
    """Both block shapes end as bare base64 in the message's ``images`` list."""
    [sent] = _ollama(_user(TEXT, block))
    assert sent["role"] == "user"
    assert sent["images"] == [DATA]
    assert "what is this?" in sent["content"]
    assert DATA not in sent["content"]


def test_one_block_shape_reaches_all_three() -> None:
    """The standard block gives the same picture on every adapter."""
    messages = _user(TEXT, STANDARD)
    assert _openai(messages)[0]["content"][1]["image_url"]["url"] == URI
    assert _anthropic(messages)[0]["content"][1]["source"]["data"] == DATA
    assert _ollama(messages)[0]["images"] == [DATA]


def test_anthropic_tool_result_keeps_picture() -> None:
    """A picture in a tool result is sent inside the ``tool_result`` block."""
    sent = _anthropic(_tool(STANDARD))
    result = sent[-1]["content"][0]
    assert result["type"] == "tool_result"
    assert result["tool_use_id"] == "call_1"
    assert result["content"] == [
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": DATA}}
    ]


def test_openai_tool_message_carries_the_part_unchecked() -> None:
    """The adapter keeps the part on the ``tool`` message. Whether the API takes it is unknown."""
    sent = _openai(_tool(TEXT, STANDARD))[-1]
    assert sent["role"] == "tool"
    assert sent["tool_call_id"] == "call_1"
    assert sent["content"] == [TEXT, URL_BLOCK]


def test_ollama_tool_message_carries_the_picture_unchecked() -> None:
    """The adapter puts ``images`` on the ``tool`` message. Whether the model sees it is unknown."""
    sent = _ollama(_tool(TEXT, STANDARD))[-1]
    assert sent["role"] == "tool"
    assert sent["images"] == [DATA]


def test_ollama_refuses_a_picture_by_url() -> None:
    """Ollama takes inline base64 only. A ``url`` block raises here, before any request."""
    with pytest.raises(ValueError, match="in-line base64"):
        _ollama(_user({"type": "image", "url": "https://example.com/a.png"}))


def test_openai_does_not_check_the_model_can_see() -> None:
    """The payload is the same for any model name. A model that cannot see fails at the server."""
    model: Any = ChatOpenAI.model_validate({"model": "a-text-only-model", "api_key": "k"})
    payload = model._get_request_payload(_user(STANDARD))
    assert payload["messages"][0]["content"] == [URL_BLOCK]


def test_text_of_a_message_with_a_picture_is_the_text_only() -> None:
    """``message.text`` joins the text blocks and leaves the picture out."""
    message = HumanMessage(content=[TEXT, STANDARD])
    assert message.text == "what is this?"
    assert not isinstance(message.content, str)
