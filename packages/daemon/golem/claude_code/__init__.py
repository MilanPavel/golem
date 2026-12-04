"""Claude Code support: read its session transcripts. golem only reads them, never writes."""

from golem.claude_code.transcript import (
    ClaudeMeta,
    ReadState,
    TranscriptEvent,
    read_lines,
)

__all__ = ["ClaudeMeta", "ReadState", "TranscriptEvent", "read_lines"]
