"""How much memory this machine has, and whether a local model fits in it.

The fit is an estimate for unified memory on Apple silicon, where the GPU
can use most of RAM. It leaves room for the system, an IDE, and a browser.
"""

from __future__ import annotations

import os
import subprocess
import sys
from typing import Literal

Fit = Literal["fits", "tight", "too_big"]

# KV cache for a mid-size model at 16-bit, per 1024 tokens of context.
KV_GB_PER_1K_TOKENS = 0.06
DEFAULT_CTX = 8192
OVERHEAD_GB = 1.0
FITS_SHARE = 0.5
TIGHT_SHARE = 0.75


def total_ram_gb() -> float | None:
    """Physical memory in GiB, or None when the OS does not say."""
    if sys.platform == "win32":
        return _windows_ram_gb()
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
    except (ValueError, OSError, AttributeError):
        pages = page_size = -1
    if pages > 0 and page_size > 0:
        return pages * page_size / 2**30
    try:
        out = subprocess.run(
            ["sysctl", "-n", "hw.memsize"], capture_output=True, text=True, timeout=2, check=True
        )
        return int(out.stdout.strip()) / 2**30
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _windows_ram_gb() -> float | None:
    """Windows has no ``sysconf`` or ``sysctl``: ``GlobalMemoryStatusEx`` knows."""
    import ctypes

    class MemoryStatus(ctypes.Structure):
        _fields_ = [
            ("length", ctypes.c_ulong),
            ("load", ctypes.c_ulong),
            ("total_physical", ctypes.c_ulonglong),
            ("available_physical", ctypes.c_ulonglong),
            ("total_page_file", ctypes.c_ulonglong),
            ("available_page_file", ctypes.c_ulonglong),
            ("total_virtual", ctypes.c_ulonglong),
            ("available_virtual", ctypes.c_ulonglong),
            ("available_extended", ctypes.c_ulonglong),
        ]

    status = MemoryStatus()
    status.length = ctypes.sizeof(MemoryStatus)
    try:
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):  # type: ignore[attr-defined]
            return None
    except (AttributeError, OSError):
        return None
    return status.total_physical / 2**30


def kv_gb(ctx: int, slots: int = 1) -> float:
    """The KV-cache memory in GB for ``ctx`` tokens in each of ``slots``, at one rate."""
    return ctx * max(slots, 1) / 1024 * KV_GB_PER_1K_TOKENS


def fit(size_gb: float, ram_gb: float, ctx: int | None = None, slots: int = 1) -> Fit:
    """``fits`` within half of RAM, ``tight`` within three quarters, else ``too_big``.

    The KV cache is ``ctx`` tokens for each of ``slots``.
    """
    tokens = ctx if ctx is not None and ctx > 0 else DEFAULT_CTX
    need = size_gb + kv_gb(tokens, slots) + OVERHEAD_GB
    if need <= ram_gb * FITS_SHARE:
        return "fits"
    if need <= ram_gb * TIGHT_SHARE:
        return "tight"
    return "too_big"
