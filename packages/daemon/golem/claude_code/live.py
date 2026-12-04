"""What Claude Code's hooks last said about each session: working, idle or ended (ADR-065).

Kept in memory, by Claude Code's session id. After a restart nothing is known, and the summary
falls back to the transcript's age (``golem.sessions.summaries.claude_live``). ``waiting`` is not
kept here: it is read from the open question of the mirrored session.
"""

from __future__ import annotations

import time
from typing import Literal

HookState = Literal["working", "idle", "ended"]

_STATES: dict[str, tuple[HookState, float]] = {}
_KEEP = 7 * 86400.0
_MAX = 2000


def set_state(source_id: str, state: HookState, at: float | None = None) -> None:
    now = time.time() if at is None else at
    _STATES[source_id] = (state, now)
    if len(_STATES) > _MAX:
        for key in [k for k, (_, seen) in _STATES.items() if now - seen > _KEEP]:
            del _STATES[key]


def get_state(source_id: str | None) -> tuple[HookState, float] | None:
    return None if source_id is None else _STATES.get(source_id)


def clear() -> None:
    _STATES.clear()


__all__ = ["HookState", "clear", "get_state", "set_state"]
