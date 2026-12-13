"""How a routine firing starts a session: the daemon side of the scheduler's launcher."""

from __future__ import annotations

import logging
import re
from pathlib import Path

from golem.mcp import McpSupervisor
from golem.routine_scheduler import Planned
from golem.server.mcp_model import turn_on
from golem.sessions.manager import SessionManager
from golem.store.files import FileError, FileStore
from golem_protocol.events import SkillCall

log = logging.getLogger(__name__)

_SKILL = re.compile(r"^/(\S+)(?:\s+(.*))?$", re.DOTALL)


def skill_of(prompt: str) -> SkillCall | None:
    """The skill call of a ``/skill args`` prompt, as the composer reads it. None for plain text."""
    found = _SKILL.match(prompt.strip())
    if found is None:
        return None
    return SkillCall(name=found.group(1), args=(found.group(2) or "").strip())


def folder_of(routine: Planned) -> str | None:
    """The folder a routine runs in. A project routine with none runs in the project."""
    given = routine.settings.folder
    if given is None:
        return None if routine.folder is None else str(routine.folder)
    path = Path(given).expanduser()
    if not path.is_absolute() and routine.folder is not None:
        path = routine.folder / path
    return str(path)


class SessionLauncher:
    """Starts a routine's session with the session manager, and sends its prompt."""

    def __init__(
        self, sessions: SessionManager, mcp: McpSupervisor | None, files: FileStore | None = None
    ) -> None:
        self._sessions = sessions
        self._mcp = mcp
        self._files = files

    async def create(self, routine: Planned) -> str:
        settings = routine.settings
        session_id = await self._sessions.create(
            settings.model, cwd=folder_of(routine), origin=f"routine:{settings.name}"
        )
        if settings.mcp:
            scope = await self._sessions.tool_scope(session_id)
            for server in settings.mcp:
                if self._mcp is None:
                    await self._sessions.set_mcp(session_id, server, True)
                else:
                    await turn_on(self._sessions, self._mcp, session_id, scope, server)
        return session_id

    async def send(
        self, routine: Planned, session_id: str, read_folders: tuple[str, ...] = ()
    ) -> None:
        prompt = routine.settings.text
        ids, notes = await self.keep_files(routine, session_id)
        if notes:
            prompt = f"{prompt}\n\n" + "\n".join(notes)
        await self._sessions.send(
            session_id, prompt, skill=skill_of(prompt), read_folders=read_folders, files=ids
        )

    async def keep_files(self, routine: Planned, session_id: str) -> tuple[list[str], list[str]]:
        """Read the routine's ``files`` now, the way ``file.add_path`` does, bound to the session.

        Returns the ids kept and a plain note for each path that could not be: a routine whose
        file is gone still runs, and its first message says so."""
        paths = routine.settings.files
        ids: list[str] = []
        notes: list[str] = []
        if not paths:
            return ids, notes
        store = self._files
        if store is None:
            return ids, ["Note: this daemon keeps no files, so the routine's files were not added."]
        base = folder_of(routine)
        for text in paths:
            path = Path(text).expanduser()
            if not path.is_absolute() and base is not None:
                path = Path(base) / path
            if not path.is_absolute():
                notes.append(f"Note: {text} was not added: it is not an absolute path.")
                continue
            try:
                store.ensure_count(len(ids) + 1)
                stored = await store.put_path(path, session_id)
            except FileError as error:
                notes.append(f"Note: {path.name} was not added: {error.reason}")
            except OSError as error:
                notes.append(
                    f"Note: {path.name} was not added: {error.strerror or 'it cannot be read'}"
                )
            else:
                ids.append(stored.file_id)
        for note in notes:
            log.info("routine %s: %s", routine.name, note)
        return ids, notes
