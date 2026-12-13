"""Read-only file tools: ``read_file``, ``list_dir``, ``glob``, and ``grep``.

Every path is resolved inside the session folder first, or inside the folder
of a skill the session ran. File reads run in a
thread so a large folder does not stall the event loop.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import os
import re
from collections.abc import Iterator
from fnmatch import fnmatch
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from golem.store.files import FileError, sniff
from golem.tools.paths import (
    Readable,
    in_secret_dir,
    is_secret_tree,
    readable,
    secret_folders,
    session_root,
)
from golem.tools.registry import Tool, ToolContext, ToolError, ToolResult

SKIPPED_DIRS = frozenset(
    {
        ".git",
        ".hg",
        ".svn",
        ".venv",
        "venv",
        "node_modules",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".next",
        ".turbo",
        "dist",
        "build",
    }
)
"""Folders ``glob`` and ``grep`` never walk into. ``list_dir`` still shows them."""

MAX_READ_BYTES = 5_000_000
DEFAULT_READ_LINES = 2_000
MAX_LINE_CHARS = 2_000
MAX_ENTRIES = 500
MAX_MATCHES = 200
MAX_GREP_FILE_BYTES = 1_000_000

_ARGS = ConfigDict(extra="forbid")


class ReadFileArgs(BaseModel):
    model_config = _ARGS

    path: str = Field(
        min_length=1,
        description="File path, relative to the project folder, or absolute in a skill folder.",
    )
    offset: int = Field(default=1, ge=1, description="First line to read, from 1.")
    limit: int = Field(
        default=DEFAULT_READ_LINES, ge=1, le=DEFAULT_READ_LINES, description="Lines to read."
    )


class ListDirArgs(BaseModel):
    model_config = _ARGS

    path: str = Field(
        default=".", description="Folder, relative to the project. Empty is the project."
    )


class GlobArgs(BaseModel):
    model_config = _ARGS

    pattern: str = Field(min_length=1, description="Glob such as **/*.py, matched under path.")
    path: str = Field(default=".", description="Folder to search from. Empty is the project.")


class GrepArgs(BaseModel):
    model_config = _ARGS

    pattern: str = Field(min_length=1, description="Python regular expression.")
    path: str = Field(default=".", description="File or folder to search. Empty is the project.")
    include: str | None = Field(
        default=None, description="Only files whose name matches this glob, such as *.ts."
    )
    ignore_case: bool = False


async def _read_file(args: ReadFileArgs, ctx: ToolContext) -> ToolResult:
    where = readable(ctx)
    path = await asyncio.to_thread(_picture_path, where, args)
    if path is None:
        return await asyncio.to_thread(read_file, where, args)
    return await _read_picture(path, args.path, ctx)


def _picture_path(where: Readable, args: ReadFileArgs) -> Path | None:
    """The resolved path when the file is a picture by its bytes (the name does not matter),
    else None. The path rules apply first: a path out of bounds raises as for any read."""
    path = where.resolve(args.path)
    try:
        if not path.is_file():
            return None
        with path.open("rb") as source:
            sniff(source)
    except (OSError, FileError):
        return None
    return path


async def _read_picture(path: Path, shown: str, ctx: ToolContext) -> ToolResult:
    """Keep the picture in the file store, bound to the session, and name it in the result.

    A picture the store will not take (over a ``[files]`` limit) is a plain note, not an error."""
    if ctx.files is None:
        return ToolResult(
            output=f"{shown} is a picture, and pictures cannot be read in this session.",
            summary="picture not read",
        )
    try:
        stored = await ctx.files.put_path(path, ctx.session_id)
    except FileError as exc:
        return ToolResult(
            output=f"{shown} is a picture that was not read: {exc.reason}",
            summary="picture not read",
        )
    except OSError as exc:
        raise ToolError(f"cannot read {shown}: {exc.strerror or exc}") from exc
    size = f"{stored.width}x{stored.height}" if stored.width and stored.height else stored.mime
    return ToolResult(
        output=(
            f"Read the picture {shown} ({stored.mime}, {size}, {stored.size} bytes), "
            f"file {stored.file_id}."
        ),
        summary=f"picture {size}",
        files=(stored,),
    )


async def _list_dir(args: ListDirArgs, ctx: ToolContext) -> ToolResult:
    return await asyncio.to_thread(list_dir, readable(ctx), args)


async def _glob(args: GlobArgs, ctx: ToolContext) -> ToolResult:
    where = readable(ctx)
    ignored = await _git_ignored(ctx, where.resolve(args.path))
    return await asyncio.to_thread(glob_files, where, args, ignored)


async def _grep(args: GrepArgs, ctx: ToolContext) -> ToolResult:
    where = readable(ctx)
    ignored = await _git_ignored(ctx, where.resolve(args.path))
    return await asyncio.to_thread(grep, where, args, ignored)


# Untracked files git ignores under the folder in "$1", ignored folders collapsed to one entry.
# Base64 keeps every file name intact; the final ``E`` shows git finished (it is absent outside
# a checkout).
_IGNORED = (
    '{ git -C "$1" ls-files -z --others --ignored --exclude-standard --directory '
    '&& printf E; } | base64 | tr -d "\\n"'
)


async def _git_ignored(ctx: ToolContext, base: Path) -> frozenset[str] | None:
    """What git ignores under ``base``, as paths relative to it (a folder ends in ``/``).

    None outside a git checkout, or when git cannot run: the caller then walks everything.
    """
    from golem.tools import sandbox, shell  # shell imports this module through coding

    if not base.is_dir() or not sandbox.available():
        return None
    try:
        run = shell.git_runner(ctx, session_root(ctx))
        output = await run(_IGNORED, (str(base),))
    except ToolError:
        return None
    if not output:
        return None
    try:
        raw = base64.b64decode(output.strip(), validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw.endswith(b"E"):
        return None
    names = raw[:-1].decode("utf-8", errors="replace").split("\0")
    return frozenset(name for name in names if name)


def read_file(where: Readable, args: ReadFileArgs) -> ToolResult:
    path = where.resolve(args.path)
    if not path.is_file():
        raise ToolError(f"{args.path} is not a file")
    if path.stat().st_size > MAX_READ_BYTES:
        raise ToolError(f"{args.path} is larger than {MAX_READ_BYTES // 1_000_000} MB")
    raw = _read_bytes(path, args.path)
    if b"\0" in raw[:8192]:
        raise ToolError(f"{args.path} looks like a binary file")
    lines = raw.decode("utf-8", errors="replace").splitlines()
    start = args.offset - 1
    chosen = lines[start : start + args.limit]
    numbered = [f"{start + index + 1:>6}|{_clip(line)}" for index, line in enumerate(chosen)]
    if not lines:
        return ToolResult(output="(empty file)", summary="empty")
    if not chosen:
        raise ToolError(f"{args.path} has {len(lines)} lines; offset {args.offset} is past the end")
    if len(chosen) == len(lines):
        summary = _count(len(lines), "line")
    else:
        summary = f"lines {start + 1}-{start + len(chosen)} of {len(lines)}"
    return ToolResult(output="\n".join(numbered), summary=summary)


def list_dir(where: Readable, args: ListDirArgs) -> ToolResult:
    path = where.resolve(args.path)
    if not path.is_dir():
        raise ToolError(f"{args.path} is not a folder")
    try:
        children = sorted(path.iterdir(), key=lambda child: child.name)
    except OSError as exc:
        raise ToolError(f"cannot list {args.path}: {exc.strerror or exc}") from exc
    children = [child for child in children if not in_secret_dir(child, where.home)]
    names = [f"{child.name}/" if child.is_dir() else child.name for child in children]
    shown = names[:MAX_ENTRIES]
    output = "\n".join(shown) if shown else "(empty folder)"
    if len(names) > len(shown):
        output += f"\n[{len(names) - len(shown)} more entries]"
    return ToolResult(output=output, summary=_count(len(names), "entry", "entries"))


def glob_files(
    where: Readable, args: GlobArgs, ignored: frozenset[str] | None = None
) -> ToolResult:
    base = where.resolve(args.path)
    if not base.is_dir():
        raise ToolError(f"{args.path} is not a folder")
    if Path(args.pattern).is_absolute() or ".." in Path(args.pattern).parts:
        raise ToolError("the pattern must be relative and stay under path")
    found: list[str] = []
    for match in _glob_matches(base, args.pattern, ignored):
        if not match.is_file() or in_skipped_dir(match.relative_to(base)):
            continue
        try:
            resolved = where.resolve(str(match))
        except ToolError:
            continue
        found.append(where.show(resolved))
        if len(found) > MAX_ENTRIES:
            break
    shown = found[:MAX_ENTRIES]
    output = "\n".join(shown) if shown else "(no files match)"
    if len(found) > len(shown):
        output += f"\n[more than {MAX_ENTRIES} files; narrow the pattern]"
    return ToolResult(output=output, summary=_count(len(shown), "file"))


def _glob_matches(base: Path, pattern: str, ignored: frozenset[str] | None) -> Iterator[Path]:
    """Paths under ``base`` that match ``pattern``, never walking into what git ignores."""
    if not ignored:
        yield from sorted(base.glob(pattern))
        return
    regex = _glob_regex(pattern)
    for path in walk_files(base, ignored=ignored):
        if regex.fullmatch(path.relative_to(base).as_posix()):
            yield path


def _glob_regex(pattern: str) -> re.Pattern[str]:
    """``pattern`` as a regex: ``**/`` is any folders, ``*`` and ``?`` stay in one name."""
    out: list[str] = []
    i = 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        elif pattern[i] == "[" and (end := pattern.find("]", i + 2)) != -1:
            body = pattern[i + 1 : end]
            body = "^" + body[1:] if body[:1] == "!" else body
            out.append("[" + body.replace("\\", "\\\\") + "]")
            i = end + 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out))


def grep(where: Readable, args: GrepArgs, ignored: frozenset[str] | None = None) -> ToolResult:
    base = where.resolve(args.path)
    try:
        regex = re.compile(args.pattern, re.IGNORECASE if args.ignore_case else 0)
    except re.error as exc:
        raise ToolError(f"invalid regular expression: {exc}") from exc
    if base.is_file():
        files: Iterator[Path] = iter([base])
    elif base.is_dir():
        files = walk_files(base, where.home, ignored=ignored)
    else:
        raise ToolError(f"{args.path} does not exist")
    matches: list[str] = []
    files_hit = 0
    for path in files:
        if args.include is not None and not fnmatch(path.name, args.include):
            continue
        hits = _grep_file(where, path, regex)
        if hits:
            files_hit += 1
            matches.extend(hits)
        if len(matches) >= MAX_MATCHES:
            break
    shown = matches[:MAX_MATCHES]
    if not shown:
        return ToolResult(output="(no matches)", summary="no matches")
    output = "\n".join(shown)
    if len(matches) > len(shown) or len(matches) == MAX_MATCHES:
        output += f"\n[stopped at {MAX_MATCHES} matches; narrow the pattern or path]"
    summary = f"{_count(len(shown), 'match', 'matches')} in {_count(files_hit, 'file')}"
    return ToolResult(output=output, summary=summary)


def _grep_file(where: Readable, path: Path, regex: re.Pattern[str]) -> list[str]:
    try:
        shown = where.show(where.resolve(str(path)))
    except ToolError:
        return []
    try:
        if path.stat().st_size > MAX_GREP_FILE_BYTES:
            return []
        raw = path.read_bytes()
    except OSError:
        return []
    if b"\0" in raw[:8192]:
        return []
    hits: list[str] = []
    for number, line in enumerate(raw.decode("utf-8", errors="replace").splitlines(), start=1):
        if regex.search(line):
            hits.append(f"{shown}:{number}: {_clip(line)}")
    return hits


def walk_files(
    base: Path,
    home: Path | None = None,
    *,
    hidden: bool = True,
    ignored: frozenset[str] | None = None,
) -> Iterator[Path]:
    """Files under ``base``, less :data:`SKIPPED_DIRS` and the credentials folders of ``home``.

    With ``hidden`` false, dot folders and dot files are left out too. ``ignored`` is what git
    ignores under ``base`` (see ``_git_ignored``); those files and folders are left out as well.
    """
    secret = secret_folders(home)
    for folder, dirs, names in os.walk(base):
        here = Path(folder)
        prefix = "" if here == base else here.relative_to(base).as_posix() + "/"
        dirs[:] = sorted(
            name
            for name in dirs
            if name not in SKIPPED_DIRS
            and (hidden or not name.startswith("."))
            and not (ignored and f"{prefix}{name}/" in ignored)
            and not is_secret_tree((here / name).resolve(), home, secret)
        )
        for name in sorted(names):
            if not hidden and name.startswith("."):
                continue
            if ignored and f"{prefix}{name}" in ignored:
                continue
            path = here / name
            if not in_secret_dir(path, home, secret):
                yield path


def in_skipped_dir(rel: Path) -> bool:
    return any(part in SKIPPED_DIRS for part in rel.parts[:-1])


def _read_bytes(path: Path, shown: str) -> bytes:
    try:
        return path.read_bytes()
    except OSError as exc:
        raise ToolError(f"cannot read {shown}: {exc.strerror or exc}") from exc


def _clip(line: str) -> str:
    if len(line) <= MAX_LINE_CHARS:
        return line
    return f"{line[:MAX_LINE_CHARS]}… [line cut]"


def _count(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


READ_FILE = Tool(
    name="read_file",
    description=(
        "Read a text file in the project folder, or in the folder of a skill this "
        "session ran. Lines come numbered. A PNG, JPEG, GIF or WebP picture comes back as a "
        "picture (as words, for a model that cannot see). "
        f"Reads up to {DEFAULT_READ_LINES} lines from offset."
    ),
    args=ReadFileArgs,
    run=_read_file,
    read_only=True,
    path_arg="path",
)
LIST_DIR = Tool(
    name="list_dir",
    description="List a folder in the project. Folders end with /.",
    args=ListDirArgs,
    run=_list_dir,
    read_only=True,
    path_arg="path",
)
GLOB = Tool(
    name="glob",
    description="Find files in the project by glob pattern, such as **/*.py.",
    args=GlobArgs,
    run=_glob,
    read_only=True,
    path_arg="path",
    match_arg="pattern",
)
GREP = Tool(
    name="grep",
    description="Search file contents in the project with a regular expression.",
    args=GrepArgs,
    run=_grep,
    read_only=True,
    path_arg="path",
    match_arg="pattern",
)

READ_ONLY_TOOLS = (READ_FILE, LIST_DIR, GLOB, GREP)

__all__ = [
    "GLOB",
    "GREP",
    "LIST_DIR",
    "READ_FILE",
    "READ_ONLY_TOOLS",
    "SKIPPED_DIRS",
    "GlobArgs",
    "GrepArgs",
    "ListDirArgs",
    "ReadFileArgs",
    "glob_files",
    "grep",
    "list_dir",
    "read_file",
]
