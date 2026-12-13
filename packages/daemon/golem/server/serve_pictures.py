"""Pictures in ``serve.chat.run`` (step 27.27): checked before the session is made, kept after.

The gateway passes the base64 of each picture of the last user message. Here each is decoded,
read by its first bytes (the type the caller declared is never trusted: only PNG, JPEG, GIF and
WebP pass), counted against the limits, and then kept in the file store, bound to the new session.
A refusal is ``invalid params`` with ``data.reason`` ``image``, ``data.code`` one of ``invalid``
(400), ``too_many`` or ``quota`` (413), or ``full`` (503), ``data.limit`` the setting that was
reached when there is one, and words a person can read.
"""

from __future__ import annotations

import base64
import binascii
import io
from collections.abc import Sequence
from dataclasses import dataclass

from golem.server.dispatcher import INVALID_PARAMS, RequestContext, RpcCallError
from golem.store.files import MB, FileError, FileLimitError, FileStore, Sniffed, sniff

EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}


@dataclass(frozen=True)
class Picture:
    """One decoded picture and what its bytes say it is."""

    data: bytes
    kind: Sniffed


def refused(reason: str, code: str, limit: str | None = None) -> RpcCallError:
    return RpcCallError(INVALID_PARAMS, reason, {"reason": "image", "code": code, "limit": limit})


def _of_file_error(error: FileError) -> RpcCallError:
    code = "full" if error.limit == "max_total_gb" else "invalid"
    return refused(error.reason, code, error.limit)


def _store(ctx: RequestContext) -> FileStore:
    store = ctx.state.files
    if store is None:
        raise RpcCallError(INVALID_PARAMS, "this daemon keeps no files")
    return store


def _decode(text: str, label: str, store: FileStore) -> Picture:
    try:
        data = base64.b64decode("".join(text.split()), validate=True)
    except (binascii.Error, ValueError) as error:
        raise refused(f"{label} is not valid base64", "invalid") from error
    if not data:
        raise refused(f"{label} is empty", "invalid")
    try:
        store.ensure_size(len(data))
        kind = sniff(io.BytesIO(data))
    except FileError as error:
        raise _of_file_error(error) from error
    return Picture(data, kind)


async def check(ctx: RequestContext, principal: str, images: Sequence[str]) -> list[Picture]:
    """Decode and check ``images``, before anything is made. Raises :class:`RpcCallError`."""
    if not images:
        return []
    store = _store(ctx)
    try:
        store.ensure_count(len(images))
    except FileLimitError as error:
        raise refused(error.reason, "too_many", error.limit) from error
    found = [_decode(text, f"picture {n}", store) for n, text in enumerate(images, 1)]
    limits = ctx.state.serve_limits
    if limits is not None:
        settings = limits.settings()
        held_bytes, held_files = await store.held_by(principal)
        if held_files + len(found) > settings.user_files:
            raise refused(
                f"this user keeps {held_files} pictures and {len(found)} more would pass the "
                f"limit of {settings.user_files} (user_files)",
                "quota",
                "user_files",
            )
        added = sum(len(p.data) for p in found)
        if held_bytes + added > int(settings.user_file_mb * MB):
            raise refused(
                f"this user keeps {held_bytes / MB:.1f} MB of pictures and {added / MB:.1f} MB "
                f"more would pass the limit of {settings.user_file_mb:g} MB (user_file_mb)",
                "quota",
                "user_file_mb",
            )
    return found


async def keep(ctx: RequestContext, session_id: str, pictures: Sequence[Picture]) -> list[str]:
    """Keep each picture bound to ``session_id``. Returns the file ids, in order."""
    store = _store(ctx)
    ids: list[str] = []
    for number, picture in enumerate(pictures, 1):
        name = f"picture-{number}.{EXTENSIONS[picture.kind.mime]}"
        try:
            stored = await store.put(name, picture.data, session_id)
        except FileError as error:
            raise _of_file_error(error) from error
        ids.append(stored.file_id)
    return ids
