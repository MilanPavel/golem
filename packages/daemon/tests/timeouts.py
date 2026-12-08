"""One scale factor for the short waits in the tests, raised on a slow runner (Windows CI)."""

import os

SCALE = float(os.environ.get("GOLEM_TEST_TIMEOUT_SCALE", "1"))


def scaled(seconds: float) -> float:
    """`seconds` times GOLEM_TEST_TIMEOUT_SCALE (default 1)."""
    return seconds * SCALE
