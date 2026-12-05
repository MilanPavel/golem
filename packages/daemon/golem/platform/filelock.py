"""A non-blocking exclusive lock on an open file: ``flock`` on POSIX, ``msvcrt.locking`` on Windows.

Either lock goes away when the process exits, so a crash never leaves a stale lock.
"""

from __future__ import annotations

import os
import sys

# Windows locks a byte range, and a locked range cannot be read by anyone else. The lock sits far
# past the pid text, so the process that loses the race can still read the holder's pid.
_LOCK_OFFSET = 1 << 20


def try_lock(fd: int) -> bool:
    """Take the lock; False when another process holds it."""
    if sys.platform == "win32":
        import msvcrt

        os.lseek(fd, _LOCK_OFFSET, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError:
            return False
        finally:
            os.lseek(fd, 0, os.SEEK_SET)
        return True
    import fcntl

    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def unlock(fd: int) -> None:
    """Drop the lock :func:`try_lock` took."""
    if sys.platform == "win32":
        import msvcrt

        os.lseek(fd, _LOCK_OFFSET, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        finally:
            os.lseek(fd, 0, os.SEEK_SET)
        return
    import fcntl

    fcntl.flock(fd, fcntl.LOCK_UN)
