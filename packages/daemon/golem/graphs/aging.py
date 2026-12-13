"""Old pictures age into text when the window is tight (#2503).

A long chat with pictures would fill a small window with pictures nobody is looking at. When the
prompt reaches the line summarising works by (``compact_at`` of the room), the oldest pictures
are sent as words, one by one, until it is under the line, before any text is summarised.

This module is the one place that decides which pictures a call sends in full. The rule:

- Only a model that sees has pictures to age.
- The pictures of the newest user message are never aged, and neither are the ids in ``keep``
  (the hook for "Look again"). A picture a tool result carried (``read_file``) ages like a user's
  one, once a newer user message exists; the results of the turn the model is in stay in full.
- Oldest first. A picture whose words would cost as much as the picture is left as it is.
- The decision reads the stored history and nothing else: no reply's token count, no earlier
  call. The same history gives the same pictures, and a longer one gives the same ones and more,
  so the choice does not flap between the calls of a turn.

An aged picture is the description the reader gives (a kept one is reused), else the words the
recogniser finds, else a short note naming the file. The message is copied for this call only;
the stored one keeps its ids. The copy lists what each aged file became (``AGED_KEY``), so the
call reports the real form of every picture.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Any, cast

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from golem.graphs.adapter import message_text
from golem.graphs.context_view import SUMMARY_ID
from golem.graphs.estimate import TokenRatios
from golem.graphs.notes import is_note
from golem.graphs.pictures import (
    AGED_KEY,
    FILES_KEY,
    INFO_KEY,
    Describe,
    FileRef,
    Input,
    aged_inputs,
    aged_line,
    picture_tokens,
    refs_of,
    text_form,
)
from golem.graphs.texts import sent_chars


@dataclass(frozen=True, slots=True)
class Aged:
    """The copies of the messages that have aged pictures, by message id, and the tokens saved."""

    messages: dict[str, BaseMessage]
    saved: int


def newest_user_message(history: Sequence[BaseMessage]) -> BaseMessage | None:
    """The last message the user wrote: not golem's own note, not the summary."""
    for message in reversed(history):
        if isinstance(message, HumanMessage) and not is_note(message) and message.id != SUMMARY_ID:
            return message
    return None


def estimate_with_pictures(
    ratios: TokenRatios,
    model: str,
    kind: str | None,
    history: Sequence[BaseMessage],
    fixed_chars: int,
) -> int:
    """The tokens of a call that sends ``history`` with every picture in full.

    The text counts by the ratio; each picture counts its own ``picture_tokens``."""
    chars = fixed_chars
    pictures = 0
    for message in history:
        chars += len(message_text(message))
        if isinstance(message, AIMessage) and message.tool_calls:
            chars += len(json.dumps(message.tool_calls, ensure_ascii=False, default=str))
        for ref in refs_of(message):
            if ref.picture:
                pictures += picture_tokens(kind, ref.width, ref.height)
            else:
                chars += sent_chars(ref.size)
    return ratios.estimate(model, chars, len(history)) + pictures


async def age_pictures(
    history: Sequence[BaseMessage],
    *,
    ratios: TokenRatios,
    model: str,
    kind: str | None,
    fixed_chars: int,
    limit: int,
    describe: Describe | None,
    recognize: Describe | None,
    keep: Collection[str] = (),
) -> Aged:
    """The messages of ``history`` whose oldest pictures are sent as words so that the prompt
    comes under ``limit`` tokens. Nothing when it is under already, or no picture can be aged."""
    used = estimate_with_pictures(ratios, model, kind, history, fixed_chars)
    if used < limit:
        return Aged({}, 0)
    newest = newest_user_message(history)
    changed: dict[str, BaseMessage] = {}
    saved = 0
    current = False
    for message in history:
        if message is newest:
            current = True
        if current or not message.id:
            continue
        gone: list[tuple[FileRef, str, Input]] = []
        for ref in refs_of(message):
            if not ref.picture or ref.id in keep:
                continue
            if used - saved < limit:
                break
            line, made = await text_form(ref, describe, recognize, aged_line)
            gain = picture_tokens(kind, ref.width, ref.height) - made.tokens
            if gain <= 0:
                continue
            gone.append((ref, line, made))
            saved += gain
        if gone:
            changed[message.id] = _aged_copy(message, gone)
        if used - saved < limit:
            break
    return Aged(changed, saved)


def _aged_copy(message: BaseMessage, gone: Sequence[tuple[FileRef, str, Input]]) -> BaseMessage:
    """``message`` with ``gone`` files out of its pictures and their words in its text."""
    out = {ref.id for ref, _, _ in gone}
    kwargs: dict[str, Any] = dict(message.additional_kwargs)
    ids = kwargs.get(FILES_KEY)
    if isinstance(ids, list):
        kwargs[FILES_KEY] = [i for i in cast("list[object]", ids) if i not in out]
    info = kwargs.get(INFO_KEY)
    if isinstance(info, list):
        kwargs[INFO_KEY] = [
            i
            for i in cast("list[object]", info)
            if not (isinstance(i, dict) and cast("dict[str, object]", i).get("id") in out)
        ]
    kwargs[AGED_KEY] = [
        {"id": i.file, "form": i.form, "tokens": i.tokens, "by": i.by}
        for i in [*aged_inputs(message), *(made for _, _, made in gone)]
    ]
    text = message.text
    lines = [line for _, line, _ in gone]
    content = "\n".join([text, *lines] if text else lines)
    return message.model_copy(update={"content": content, "additional_kwargs": kwargs})
