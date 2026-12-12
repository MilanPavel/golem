"""Text from a picture with no model: the words a Mac's own text recognition finds (#2502).

Used for a model that cannot see when no reader gave a description. The recogniser is Apple's
Vision framework (``VNRecognizeTextRequest``), called through JXA with ``/usr/bin/osascript``,
which ships with every Mac: nothing to install, no Python package. It runs as a subprocess with a
timeout, off the event loop, with the file path as an argument (never a shell string).

The words are kept in the file store as a reading of kind ``text``. A picture with no words is
kept too (as empty text), so the tool is not run again on it. Another system, a missing tool, a
failure or a timeout gives None and logs at debug: the note stays, and nothing is raised.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from collections.abc import Awaitable, Callable
from math import ceil

from golem.graphs.pictures import CHARS_PER_TOKEN, FileRef, Reading
from golem.store.files import FileError, FileStore, StoredReading

log = logging.getLogger("golem.recognizer")

KIND = "text"
"""The ``kind`` of the readings this makes."""
MODEL = "macos-vision"
"""The name kept as ``model`` of a reading, and shown in the trace."""
TIMEOUT_S = 20.0
"""How long the tool may run on one picture."""
OSASCRIPT = "/usr/bin/osascript"

SCRIPT = """
ObjC.import('Vision');
ObjC.import('Foundation');
function run(argv) {
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(
    $.NSURL.fileURLWithPath(argv[0]), $({}));
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0;
  req.usesLanguageCorrection = true;
  if (!handler.performRequestsError($([req]), null)) throw new Error('vision failed');
  const lines = [];
  const found = req.results;
  for (let i = 0; i < found.count; i++) {
    const top = found.objectAtIndex(i).topCandidates(1);
    if (top.count > 0) lines.push(ObjC.unwrap(top.objectAtIndex(0).string));
  }
  return lines.join('\\n');
}
"""
"""JXA that prints the recognised lines of the picture at ``argv[0]``, one per line."""

Run = Callable[[str], Awaitable[str | None]]
"""Gives the words found in the picture at a path, or None when the tool cannot be used."""


async def vision(path: str) -> str | None:
    """Run the system recogniser on the file at ``path``. None on any failure."""
    try:
        process = await asyncio.create_subprocess_exec(
            OSASCRIPT,
            "-l",
            "JavaScript",
            "-e",
            SCRIPT,
            path,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        log.debug("text recognition cannot start: %s", error)
        return None
    try:
        out, err = await asyncio.wait_for(process.communicate(), TIMEOUT_S)
    except TimeoutError:
        process.kill()
        await process.wait()
        log.debug("text recognition timed out after %ss", TIMEOUT_S)
        return None
    if process.returncode != 0:
        log.debug("text recognition failed: %s", err.decode("utf-8", "replace").strip())
        return None
    return out.decode("utf-8", "replace").strip()


class Recognizer:
    """Finds and keeps the words of pictures, on a Mac."""

    def __init__(self, files: FileStore, *, run: Run = vision, platform: str | None = None) -> None:
        self._files = files
        self._run = run
        self._platform = sys.platform if platform is None else platform
        self._locks: dict[str, asyncio.Lock] = {}

    @property
    def available(self) -> bool:
        return self._platform == "darwin"

    async def read(self, ref: FileRef) -> Reading | None:
        """The words in the picture ``ref``: the kept ones, else found now. None when there are
        none or the tool cannot be used; nothing is raised."""
        if not self.available:
            return None
        try:
            kept = await self._files.reading(ref.id, KIND)
            if kept is None:
                lock = self._locks.setdefault(ref.id, asyncio.Lock())
                try:
                    async with lock:
                        kept = await self._files.reading(ref.id, KIND)
                        if kept is None:
                            kept = await self._make(ref)
                finally:
                    if not lock.locked():
                        self._locks.pop(ref.id, None)
            if kept is None or not kept.text.strip():
                return None
            return Reading(kept.text, kept.model, kept.tokens)
        except FileError:
            log.debug("no text reading of %s", ref.id, exc_info=True)
        except Exception:
            log.debug("text recognition of %s failed", ref.id, exc_info=True)
        return None

    async def _make(self, ref: FileRef) -> StoredReading | None:
        found = await self._files.get(ref.id)
        if found is None:
            return None
        text = await self._run(str(self._files.path_of(found.sha256)))
        if text is None:
            return None
        tokens = ceil(len(text) / CHARS_PER_TOKEN)
        return await self._files.put_reading(ref.id, KIND, MODEL, text, tokens)
