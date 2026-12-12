"""What filled one model call's context, worked out from what was sent.

Pure: no I/O, no clock, no logging. Each thing sent is weighed in characters.
The weights give the shape; the tokens the provider counted give the size.
Shares are whole numbers that add up to the total exactly.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping, Sequence
from typing import Literal, get_args

from golem.graphs.context_view import stub_text
from golem.mcp.tools import server_of
from golem.tokens import CHARS_PER_TOKEN
from golem_protocol.commands import (
    TraceContext,
    TraceContextCleared,
    TraceContextItem,
    TraceContextPart,
    TraceMessage,
)
from golem_protocol.events import CallInput, PromptSectionInfo

Key = Literal["system", "tools", "user", "assistant", "tool_results", "summary"]
_KEYS: tuple[Key, ...] = get_args(Key)
_ROLE_KEY: dict[str, Key] = {"user": "user", "assistant": "assistant", "tool": "tool_results"}


def _split(total: int, weights: Sequence[int]) -> list[int]:
    """Share ``total`` in proportion to ``weights``, in whole numbers adding up to ``total``.

    The tokens left after rounding down go one each to the largest remainders,
    the earlier weight first on a tie. All weights 0 gives all shares 0.
    """
    whole = sum(weights)
    if whole == 0:
        return [0 for _ in weights]
    shares = [total * w // whole for w in weights]
    left = total - sum(shares)
    order = sorted(range(len(weights)), key=lambda i: (-(total * weights[i] % whole), i))
    for i in order[:left]:
        shares[i] += 1
    return shares


def _compact(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _tool_name(schema: Mapping[str, object]) -> str:
    function = schema.get("function")
    if isinstance(function, dict):
        name = function.get("name")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
        if isinstance(name, str) and name:
            return name
    return "?"


def _as_sent(messages: Sequence[TraceMessage], inputs: Sequence[CallInput]) -> list[TraceMessage]:
    """``messages`` with the pictures counted as the call sent them (#2503): a picture that went
    as words counts as those words, not as the picture. Without ``inputs`` nothing changes."""
    forms = {i.file: i for i in inputs}
    if not forms:
        return list(messages)
    shown: list[TraceMessage] = []
    for m in messages:
        if not m.files or m.picture_chars == 0 or not any(f in forms for f in m.files):
            shown.append(m)
            continue
        each = m.picture_chars // len(m.files)
        chars = 0
        for file in m.files:
            sent = forms.get(file)
            chars += (
                each if sent is None or sent.form == "picture" else sent.tokens * CHARS_PER_TOKEN
            )
        shown.append(m.model_copy(update={"picture_chars": chars}))
    return shown


def _message_weight(message: TraceMessage) -> int:
    weight = len(message.text) + message.picture_chars
    if message.tool_calls:
        weight += len(_compact(message.tool_calls))
    return weight


def _stubbed(
    messages: Sequence[TraceMessage], cleared_ids: Collection[str]
) -> tuple[list[TraceMessage], list[int]]:
    """``messages`` with each cleared result as its stub, and the characters each one saved."""
    names = {
        str(call.get("call_id")): str(call.get("name")) for m in messages for call in m.tool_calls
    }
    shown: list[TraceMessage] = []
    saved: list[int] = []
    for m in messages:
        if m.role == "tool" and m.id is not None and m.id in cleared_ids:
            note = stub_text(names.get(m.call_id or ""), len(m.text))
            shown.append(m.model_copy(update={"text": note, "original": m.text}))
            saved.append(max(0, len(m.text) - len(note)))
        else:
            shown.append(m)
            saved.append(0)
    return shown, saved


def context_breakdown(
    *,
    used: int | None,
    window: int | None,
    window_estimated: bool,
    num_ctx: int | None,
    system_prompt: str | None,
    sections: Sequence[PromptSectionInfo] | None,
    tools: Sequence[Mapping[str, object]] | None,
    messages: Sequence[TraceMessage],
    cleared_ids: Collection[str] = (),
    summary_chars: int = 0,
    window_planned: bool = False,
    reserve: int | None = None,
    inputs: Sequence[CallInput] = (),
) -> tuple[TraceContext, list[TraceMessage]]:
    """The context of one model call, and ``messages`` with ``tokens`` set on each.

    The parts add up to ``used`` when it is known, else to the estimate of
    four characters a token. Items add up to their part, and the messages of
    one role to theirs. A result in ``cleared_ids`` counts as its stub, and its
    message comes back as the stub; ``cleared`` has their number and the tokens saved.
    ``summary_chars`` is the summary of old turns sent as the first message. It is its own part.
    """
    messages, saved = _stubbed(_as_sent(messages, inputs), cleared_ids)
    prompt_chars = 0 if system_prompt is None else len(system_prompt)
    section_list = list(sections or [])
    schemas = list(tools or [])
    tool_weights = [len(_compact(schema)) for schema in schemas]
    message_weights = [_message_weight(m) for m in messages]
    by_key: dict[Key, list[int]] = {key: [] for key in _KEYS}
    for i, message in enumerate(messages):
        by_key[_ROLE_KEY[message.role]].append(i)

    chars: dict[Key, int] = {
        "system": prompt_chars,
        "tools": sum(tool_weights),
        "user": 0,
        "assistant": 0,
        "tool_results": 0,
        "summary": summary_chars,
    }
    for key in ("user", "assistant", "tool_results"):
        chars[key] = sum(message_weights[i] for i in by_key[key])
    all_chars = sum(chars.values())
    total = used if used is not None else round(all_chars / CHARS_PER_TOKEN)
    tokens = dict(zip(_KEYS, _split(total, [chars[k] for k in _KEYS]), strict=True))

    items: dict[Key, list[TraceContextItem]] = {key: [] for key in _KEYS}
    if section_list:
        shares = _split(tokens["system"], [s.chars for s in section_list])
        items["system"] = [
            TraceContextItem(name=s.name, tokens=t)
            for s, t in zip(section_list, shares, strict=True)
        ]
    if schemas:
        shares = _split(tokens["tools"], tool_weights)
        tool_items = [
            TraceContextItem(name=name, group=server_of(name), tokens=t)
            for name, t in zip((_tool_name(s) for s in schemas), shares, strict=True)
        ]
        items["tools"] = sorted(tool_items, key=lambda item: (-item.tokens, item.name))

    sized: list[TraceMessage] = list(messages)
    for key in ("user", "assistant", "tool_results"):
        indexes = by_key[key]
        shares = _split(tokens[key], [message_weights[i] for i in indexes])
        for i, share in zip(indexes, shares, strict=True):
            sized[i] = messages[i].model_copy(update={"tokens": share})

    parts = [
        TraceContextPart(key=key, tokens=tokens[key], chars=chars[key], items=items[key])
        for key in _KEYS
    ]
    per_char = total / all_chars if all_chars else 0.0
    context = TraceContext(
        cleared=TraceContextCleared(
            count=sum(1 for n in saved if n > 0), tokens=round(sum(saved) * per_char)
        ),
        used=used,
        window=window,
        window_estimated=window_estimated,
        num_ctx=num_ctx,
        estimated=True,
        parts=parts,
        window_planned=window_planned,
        reserve=None if window is None else reserve,
    )
    return context, sized
