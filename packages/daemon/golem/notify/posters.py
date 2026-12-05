"""The things that show a notice: macOS ``osascript``, Linux ``notify-send``, or nothing."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from golem.notify.notifier import Notice, Poster
from golem.platform import current

log = logging.getLogger("golem.notify")

_SCRIPT = (
    "on run argv",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "end run",
)
_TIMEOUT_SECONDS = 10.0


def with_open_hint(notice: Notice) -> str:
    """The body, plus the command that opens the session. A click on this banner opens
    Script Editor, not golem, so the way in is written on it (ADR-050's fallback)."""
    if notice.session_id == "test" or notice.session_id.startswith("run:"):
        return notice.body
    return f"{notice.body}\ngolem open {notice.session_id}"


class NullPoster:
    """Shows nothing. Used in tests, off macOS, and under a temporary ``GOLEM_HOME``."""

    name = "none"

    async def post(self, notice: Notice) -> bool:
        return False


class OsascriptPoster:
    """The fallback of ADR-050: ``osascript display notification``, with no click.

    The body ends with ``golem open <id>``, since the banner cannot open the session itself.

    The text goes in as script arguments, never into the script source.
    """

    name = "osascript"

    async def post(self, notice: Notice) -> bool:
        args = ["osascript"]
        for line in _SCRIPT:
            args += ["-e", line]
        args += ["--", notice.title, with_open_hint(notice)]
        try:
            process = await asyncio.create_subprocess_exec(
                *args,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            async with asyncio.timeout(_TIMEOUT_SECONDS):
                return await process.wait() == 0
        except (OSError, TimeoutError):
            log.warning("osascript could not post a notification", exc_info=True)
            return False


class NotifySendPoster:
    """Linux: ``notify-send`` (libnotify), with no click: the body ends with ``golem open <id>``."""

    name = "notify-send"

    async def post(self, notice: Notice) -> bool:
        try:
            process = await asyncio.create_subprocess_exec(
                "notify-send",
                "--app-name=golem",
                "--",
                notice.title,
                with_open_hint(notice),
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            async with asyncio.timeout(_TIMEOUT_SECONDS):
                return await process.wait() == 0
        except (OSError, TimeoutError):
            log.warning("notify-send could not post a notification", exc_info=True)
            return False


def default_poster(home: Path) -> Poster:
    """The platform's poster for the real golem home, and nothing anywhere else.

    A home other than ``~/.golem`` is a test or a sandbox: it never posts.
    """
    platform = current()
    if not platform.notifications or home != platform.default_home().resolve():
        return NullPoster()
    if platform.notifier == "osascript":
        return OsascriptPoster()
    if platform.notifier == "notify-send":
        return NotifySendPoster()
    return NullPoster()


__all__ = ["NotifySendPoster", "NullPoster", "OsascriptPoster", "default_poster", "with_open_hint"]
