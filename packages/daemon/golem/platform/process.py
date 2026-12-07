"""Stopping processes: what ``os.killpg`` and ``os.kill`` do on POSIX, and the Windows answers.

Windows has no process groups, no ``SIGKILL``, and ``os.kill(pid, 0)`` there ends the process
instead of probing it. These functions give the callers one spelling for all systems.
"""

from __future__ import annotations

import os
import signal
import subprocess
import sys

FORCE_SIGNAL: signal.Signals = getattr(signal, "SIGKILL", signal.SIGTERM)
"""``SIGKILL``, which nothing can ignore; ``SIGTERM`` on Windows, where it ends the process."""


def kill_group(pid: int, sig: signal.Signals) -> None:
    """Send ``sig`` to the process group led by ``pid`` (the whole tree on Windows).

    Raises ``ProcessLookupError`` when nothing is there, as ``os.killpg`` does.
    """
    if sys.platform == "win32":
        result = subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            capture_output=True,
            check=False,
            creationflags=0x08000000,  # CREATE_NO_WINDOW
        )
        if result.returncode == 128:  # "the process was not found"
            raise ProcessLookupError(pid)
        return
    os.killpg(pid, sig)


def send_signal(pid: int, sig: int) -> None:
    """``os.kill``, where signal 0 only asks whether the process exists (also on Windows)."""
    if sys.platform == "win32" and sig == 0:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED_INFORMATION
        if not handle:
            raise ProcessLookupError(pid)
        try:
            # A process that ended stays openable while anyone holds a handle to it.
            code = ctypes.c_ulong()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(code)) and code.value != 259:
                raise ProcessLookupError(pid)  # 259 is STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
        return
    os.kill(pid, sig)
