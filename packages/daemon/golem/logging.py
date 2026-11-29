"""Logging for the daemon.

The ``golem`` logger writes JSON lines to ``logs/golem.jsonl`` and a short
text line to stderr. Child loggers (``golem.server``, …) propagate here.
"""

from __future__ import annotations

import json
import logging
import sys
from datetime import UTC, datetime

from golem.config import GolemSettings
from golem.paths import GolemPaths

_LOGGER_NAME = "golem"
LOG_FORMAT_ENV = "GOLEM_LOG_FORMAT"
"""``json`` makes the daemon log JSON lines on stdout. ``golem serve`` sets it."""


def _add_audit(record: logging.LogRecord, payload: dict[str, object]) -> None:
    """A record with an ``audit`` dict (``golem.serve.audit``: who, which user, how many; never the
    content) has its fields in the line."""
    audit = getattr(record, "audit", None)
    if isinstance(audit, dict):
        for name, value in audit.items():  # pyright: ignore[reportUnknownVariableType]
            if isinstance(name, str) and isinstance(value, str | int):
                payload[name] = value


class JsonFormatter(logging.Formatter):
    """One JSON object per line."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        routine = getattr(record, "routine", None)
        if isinstance(routine, str):
            payload["routine"] = routine
        _add_audit(record, payload)
        if record.exc_info:
            payload["exc_info"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


class ServeFormatter(logging.Formatter):
    """One JSON object per line for a container's stdout: ``ts``, ``level``, ``msg``.

    ``request_id`` is added when the record carries one. A record's ``exc_info`` is the
    exception's type name only: a traceback can hold a message or a secret.
    """

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname.lower(),
            "msg": record.getMessage(),
            "logger": record.name,
        }
        request_id = getattr(record, "request_id", None)
        if isinstance(request_id, str):
            payload["request_id"] = request_id
        _add_audit(record, payload)
        if record.exc_info and record.exc_info[0] is not None:
            payload["error"] = record.exc_info[0].__name__
        return json.dumps(payload, ensure_ascii=False)


class PrettyFormatter(logging.Formatter):
    """Short text for a terminal."""

    def __init__(self) -> None:
        super().__init__(fmt="%(asctime)s %(levelname)s %(name)s: %(message)s", datefmt="%H:%M:%S")


def configure_logging(
    settings: GolemSettings, paths: GolemPaths, *, json_stdout: bool = False
) -> None:
    """Attach stderr and JSON-file handlers to the ``golem`` logger.

    With ``json_stdout`` (``golem serve``) the stderr handler is replaced by JSON lines on stdout.

    Calling this again replaces the previous handlers.
    """
    paths.logs_dir.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger(_LOGGER_NAME)
    for handler in list(logger.handlers):
        handler.close()
        logger.removeHandler(handler)
    logger.setLevel(settings.log_level)
    logger.propagate = False

    if json_stdout:
        stdout_handler = logging.StreamHandler(sys.stdout)
        stdout_handler.setFormatter(ServeFormatter())
        logger.addHandler(stdout_handler)
    else:
        stderr_handler = logging.StreamHandler(sys.stderr)
        stderr_handler.setFormatter(PrettyFormatter())
        logger.addHandler(stderr_handler)

    file_handler = logging.FileHandler(paths.log_file, encoding="utf-8")
    file_handler.setFormatter(JsonFormatter())
    logger.addHandler(file_handler)
