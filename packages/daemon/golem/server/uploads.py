"""Files on their way in: the uploads a client has begun and not yet committed.

``file.begin`` opens one, ``file.chunk`` adds the next piece, ``file.commit`` hands the bytes to
the :class:`~golem.store.files.FileStore`. They wait in memory, so there are caps: a count, and
the bytes all of them said they would hold (the ``size`` of ``file.begin``, counted when it is
called). An upload nobody touched for ``timeout`` seconds is dropped; the book looks at the
clock whenever it is called, so there is no timer to keep. The clock is injected so a test does
not sleep.
"""

from __future__ import annotations

import base64
import binascii
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from golem.sessions.ids import new_id

MAX_UPLOADS = 8
"""Uploads in progress at once."""

MAX_HELD_BYTES = 256 * 1024 * 1024
"""The bytes all uploads in progress said they would hold, in all."""

TIMEOUT_SECONDS = 600.0
"""How long an upload may sit without a chunk before it is dropped."""


class UploadError(Exception):
    """An upload call that cannot be done. ``reason`` is plain words; ``code`` names the case:
    ``unknown``, ``order``, ``size``, ``data``, ``too_many`` or ``too_big``."""

    def __init__(self, reason: str, code: str) -> None:
        super().__init__(reason)
        self.reason = reason
        self.code = code


@dataclass(slots=True)
class Upload:
    """One upload in progress."""

    upload_id: str
    name: str
    size: int
    session_id: str | None
    touched: float
    next_seq: int = 0
    data: bytearray = field(default_factory=bytearray)


class UploadBook:
    """The uploads in progress, in memory."""

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        max_uploads: int = MAX_UPLOADS,
        max_bytes: int = MAX_HELD_BYTES,
        timeout: float = TIMEOUT_SECONDS,
    ) -> None:
        self._clock = clock
        self._max_uploads = max_uploads
        self._max_bytes = max_bytes
        self._timeout = timeout
        self._uploads: dict[str, Upload] = {}

    def __len__(self) -> int:
        self._expire()
        return len(self._uploads)

    def begin(self, name: str, size: int, session_id: str | None) -> str:
        """Open an upload of ``size`` bytes and return its id.

        Raises :class:`UploadError` when too many are open or they would hold too much."""
        self._expire()
        if len(self._uploads) >= self._max_uploads:
            raise UploadError(
                f"{self._max_uploads} uploads are in progress; finish or abort one first",
                "too_many",
            )
        held = sum(upload.size for upload in self._uploads.values())
        if held + size > self._max_bytes:
            raise UploadError(
                "the uploads in progress would hold more than "
                f"{self._max_bytes // (1024 * 1024)} MB in all; finish or abort one first",
                "too_big",
            )
        upload = Upload(new_id("u"), name, size, session_id, self._clock())
        self._uploads[upload.upload_id] = upload
        return upload.upload_id

    def chunk(self, upload_id: str, seq: int, data: str) -> int:
        """Add chunk ``seq`` (base64) and return the bytes held now.

        Raises :class:`UploadError` for an unknown upload, a ``seq`` that is not the next one,
        data that is not base64, or bytes past the size ``file.begin`` named. The upload stays
        open after the last three, so the client may send the right chunk."""
        upload = self._find(upload_id)
        if seq != upload.next_seq:
            raise UploadError(
                f"chunk {seq} is out of order; the next chunk is {upload.next_seq}", "order"
            )
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as error:
            raise UploadError("the chunk is not base64", "data") from error
        if len(upload.data) + len(raw) > upload.size:
            raise UploadError(f"the chunks pass the {upload.size} bytes file.begin named", "size")
        upload.data.extend(raw)
        upload.next_seq += 1
        upload.touched = self._clock()
        return len(upload.data)

    def commit(self, upload_id: str) -> Upload:
        """Close the upload and return it, bytes and all. The book forgets it, also when the size
        is wrong: raises :class:`UploadError` for that, and for an unknown upload."""
        upload = self._find(upload_id)
        del self._uploads[upload_id]
        if len(upload.data) != upload.size:
            raise UploadError(
                f"{len(upload.data)} bytes arrived and file.begin named {upload.size}", "size"
            )
        return upload

    def abort(self, upload_id: str) -> bool:
        """Drop the upload. False when there was none."""
        self._expire()
        return self._uploads.pop(upload_id, None) is not None

    def _find(self, upload_id: str) -> Upload:
        self._expire()
        upload = self._uploads.get(upload_id)
        if upload is None:
            raise UploadError("there is no such upload; it may have timed out", "unknown")
        return upload

    def _expire(self) -> None:
        now = self._clock()
        for upload_id in [
            key for key, value in self._uploads.items() if now - value.touched >= self._timeout
        ]:
            del self._uploads[upload_id]
