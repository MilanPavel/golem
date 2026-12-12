"""The reader: a model that can see writes what a picture shows, for one that cannot.

A reading is made the first time a model that cannot see needs a picture, kept in the file
store's ``readings`` table, and reused for the rest of the session and after a restart. The call
is a plain model call: one picture block and a prompt that asks to keep every word in the
picture. It takes a slot on the reader's local line like a title or a summary, and is written to
the usage table as a ``reader`` call of the session. A reading that cannot be made (no reader,
a spent cap, a failed call) gives ``None`` and the picture stays a note: a send is never refused.
"""

from __future__ import annotations

import asyncio
import base64
import logging
from collections.abc import Awaitable, Callable, Sequence
from math import ceil
from typing import TYPE_CHECKING

from langchain_core.messages import HumanMessage, SystemMessage

from golem.config import ModelPrice
from golem.graphs.pictures import CHARS_PER_TOKEN, FileRef, Reading
from golem.models.cost import cost_usd
from golem.models.dispatcher import Dispatcher, job_slot
from golem.models.roles import reader_for
from golem.models.router import ModelConfigError, ModelRouter
from golem.models.tiers import Tier
from golem.sessions.titles import token_usage
from golem.sessions.usage import Usage
from golem.store.files import FileError, FileStore

if TYPE_CHECKING:
    from golem.models.discovery import ListedModel

log = logging.getLogger("golem.reader")

KIND = "description"
"""The ``kind`` of the readings of a picture."""

INSTRUCTION = (
    "Describe this picture for someone who cannot see it. Say what it shows, plainly. Keep every "
    "word that is visible in the picture, exactly as written, and say where it is. Keep numbers, "
    "names, code and error messages exactly. Do not guess what is not there, and do not add "
    "advice."
)


class Reader:
    """Writes and keeps the descriptions of pictures, with the model of the role ``reader``."""

    def __init__(
        self,
        router: ModelRouter,
        files: FileStore,
        listed: Callable[[], Sequence[ListedModel]],
        tier_of_ref: Callable[[str], Tier | None],
        *,
        dispatcher: Dispatcher | None = None,
        usage: Usage | None = None,
        price_of: Callable[[str], ModelPrice | None] | None = None,
        tier_of: Callable[[str], Tier | None] | None = None,
        paid_ok: Callable[[str | None], Awaitable[bool]] | None = None,
    ) -> None:
        self._router = router
        self._files = files
        self._listed = listed
        self._tier_of_ref = tier_of_ref
        self._dispatcher = dispatcher
        self._usage = usage
        self._price_of = price_of
        self._tier_of = tier_of
        self._paid_ok = paid_ok
        self._locks: dict[str, asyncio.Lock] = {}
        """One reading of a file at a time, so two turns never describe the same picture twice."""

    def model_for(self, *, local_only: bool = False) -> str | None:
        """The profile that would write a description now, or None when there is no reader."""
        return reader_for(
            self._router.roles(), self._listed(), self._tier_of_ref, local_only=local_only
        )

    async def describe(
        self, ref: FileRef, *, session_id: str | None = None, local_only: bool = False
    ) -> Reading | None:
        """The description of the picture ``ref``: the kept one, else a new one. None when there
        is no reader or the call fails; nothing is raised."""
        kept = await self._files.reading(ref.id, KIND)
        if kept is not None:
            return Reading(kept.text, kept.model, kept.tokens)
        profile = self.model_for(local_only=local_only)
        if profile is None:
            return None
        lock = self._locks.setdefault(ref.id, asyncio.Lock())
        try:
            async with lock:
                kept = await self._files.reading(ref.id, KIND)
                if kept is not None:
                    return Reading(kept.text, kept.model, kept.tokens)
                return await self._make(ref, profile, session_id, local_only)
        except (FileError, ModelConfigError):
            log.warning("no description of %s from %s", ref.id, profile, exc_info=True)
        except Exception:
            log.warning("the reader %s failed on %s", profile, ref.id, exc_info=True)
            await self._record(session_id, profile, None, failed=True)
        finally:
            if not lock.locked():
                self._locks.pop(ref.id, None)
        return None

    async def _make(
        self, ref: FileRef, profile: str, session_id: str | None, local_only: bool
    ) -> Reading | None:
        tier = self._tier_of(profile) if self._tier_of else self._tier_of_ref(profile)
        if (
            tier not in (None, "local")
            and self._paid_ok is not None
            and not await self._paid_ok(session_id)
        ):
            log.info("a budget cap is spent, so there is no paid description")
            return None
        data = await self._files.open(ref.id)
        overrides: dict[str, float | str] = {}
        if self._router.ollama_server(profile) is not None:
            model_id = self._router.resolve(profile).model_id
            if "off" in (self._router.think_values(model_id) or ()):
                overrides["think"] = "off"
        model = self._router.chat_model(profile, overrides, local_only=local_only)
        line = self._router.local_line(profile)
        block: dict[str, object] = {
            "type": "image",
            "base64": base64.b64encode(data).decode("ascii"),
            "mime_type": ref.mime or "image/png",
        }
        async with job_slot(self._dispatcher, line, session_id, "a picture reading job"):
            answer = await model.ainvoke(
                [
                    SystemMessage(content=INSTRUCTION),
                    HumanMessage(content=[{"type": "text", "text": "The picture:"}, block]),
                ]
            )
        text = answer.text.strip()
        await self._record(session_id, profile, answer.usage_metadata)
        if not text:
            return None
        by = self._router.resolve(profile).ref
        tokens = ceil(len(text) / CHARS_PER_TOKEN)
        await self._files.put_reading(ref.id, KIND, by, text, tokens)
        return Reading(text, by, tokens)

    async def _record(
        self, session_id: str | None, profile: str, metadata: object, *, failed: bool = False
    ) -> None:
        if self._usage is None:
            return
        try:
            identity = self._router.identity(profile)
            usage = token_usage(metadata)
            price = None if self._price_of is None else self._price_of(profile)
            tier = None if self._tier_of is None else self._tier_of(profile)
            await self._usage.record_role_call(
                session_id=session_id,
                role="reader",
                provider=identity.provider,
                model=identity.name,
                tier=tier,
                usage=usage,
                cost_usd=None if usage is None else cost_usd(usage.model_dump(), price),
                failed=failed,
            )
        except Exception:
            log.warning("recording the reader call failed", exc_info=True)
