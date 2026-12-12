"""``file.begin``, ``file.chunk``, ``file.commit``, ``file.abort``, ``file.add_path`` and
``file.fetch``: a client gives golem a picture or file in pieces and reads one back.

The pieces wait in :class:`~golem.server.uploads.UploadBook`; ``file.commit`` hands the bytes to
the file store, which checks the kind and the limits. A refusal is ``invalid params`` with
``data.reason`` (``file``, with ``data.limit`` naming the ``[files]`` setting when a limit was
hit, or ``upload`` with ``data.code``) and words a person can read.
"""

from __future__ import annotations

import base64
from pathlib import Path

from golem.server.dispatcher import INVALID_PARAMS, NOT_LOCAL, RequestContext, RpcCallError
from golem.server.uploads import UploadError
from golem.store.files import FileError, FileStore, StoredFile
from golem_protocol.commands import (
    FileAbortParams,
    FileAbortResult,
    FileAddPathParams,
    FileAddPathResult,
    FileBeginParams,
    FileBeginResult,
    FileChunkParams,
    FileChunkResult,
    FileCommitParams,
    FileCommitResult,
    FileFetchParams,
    FileFetchResult,
    FileUsageParams,
    FileUsageResult,
)
from golem_protocol.events import FileInfo


def info_of(stored: StoredFile) -> FileInfo:
    """What a client is told of a kept file."""
    return FileInfo(
        id=stored.file_id,
        name=stored.name,
        mime=stored.mime,
        size=stored.size,
        width=stored.width,
        height=stored.height,
    )


def file_failed(error: FileError) -> RpcCallError:
    """The error a client gets for a file golem cannot take."""
    return RpcCallError(INVALID_PARAMS, error.reason, {"reason": "file", "limit": error.limit})


def _store(ctx: RequestContext) -> FileStore:
    store = ctx.state.files
    if store is None:
        raise RpcCallError(INVALID_PARAMS, "this daemon keeps no files")
    return store


def _upload_failed(error: UploadError) -> RpcCallError:
    return RpcCallError(INVALID_PARAMS, error.reason, {"reason": "upload", "code": error.code})


async def file_begin(ctx: RequestContext, params: FileBeginParams) -> FileBeginResult:
    store = _store(ctx)
    try:
        store.ensure_size(params.size)
        upload_id = ctx.state.uploads.begin(params.name, params.size, params.session_id)
    except FileError as error:
        raise file_failed(error) from error
    except UploadError as error:
        raise _upload_failed(error) from error
    return FileBeginResult(upload_id=upload_id)


async def file_chunk(ctx: RequestContext, params: FileChunkParams) -> FileChunkResult:
    try:
        received = ctx.state.uploads.chunk(params.upload_id, params.seq, params.data)
    except UploadError as error:
        raise _upload_failed(error) from error
    return FileChunkResult(received=received)


async def file_commit(ctx: RequestContext, params: FileCommitParams) -> FileCommitResult:
    store = _store(ctx)
    try:
        upload = ctx.state.uploads.commit(params.upload_id)
    except UploadError as error:
        raise _upload_failed(error) from error
    try:
        stored = await store.put(upload.name, bytes(upload.data), upload.session_id)
    except FileError as error:
        raise file_failed(error) from error
    return FileCommitResult(file=info_of(stored))


async def file_abort(ctx: RequestContext, params: FileAbortParams) -> FileAbortResult:
    return FileAbortResult(aborted=ctx.state.uploads.abort(params.upload_id))


async def file_add_path(ctx: RequestContext, params: FileAddPathParams) -> FileAddPathResult:
    if ctx.connection.device is not None or ctx.connection.app is not None:
        raise RpcCallError(
            NOT_LOCAL,
            "A file is added by its path only from this Mac.",
            {"reason": "not_local"},
        )
    path = Path(params.path)
    if not path.is_absolute():
        raise RpcCallError(INVALID_PARAMS, "path must be an absolute path")
    store = _store(ctx)
    try:
        stored = await store.put_path(path, params.session_id)
    except FileError as error:
        raise file_failed(error) from error
    except OSError as error:
        raise RpcCallError(
            INVALID_PARAMS, f"cannot read {path.name}: {error.strerror or 'unreadable'}"
        ) from error
    return FileAddPathResult(file=info_of(stored))


async def file_usage(ctx: RequestContext, params: FileUsageParams) -> FileUsageResult:
    del params
    size, count = await _store(ctx).usage()
    return FileUsageResult(bytes=size, files=count)


async def file_fetch(ctx: RequestContext, params: FileFetchParams) -> FileFetchResult:
    store = _store(ctx)
    try:
        found = await store.get(params.file_id)
        if found is None:
            raise RpcCallError(INVALID_PARAMS, f"there is no file {params.file_id}")
        data = await store.open(params.file_id, params.offset, params.length)
    except FileError as error:
        raise file_failed(error) from error
    return FileFetchResult(
        data=base64.b64encode(data).decode("ascii"),
        eof=params.offset + params.length >= found.size,
    )
