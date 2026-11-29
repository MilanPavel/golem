"""The keys of an app (ADR-064): ``gk_app_<random>_<checksum>``.

``random`` is 32 random bytes in base62 (43 characters), ``checksum`` the CRC32 of everything
before it, in base62 (6 characters). A typo is therefore refused before any lookup, and a secret
scanner can find the prefix. Only the SHA-256 digest of a key is ever stored or compared.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import zlib

from golem.secrets import EnvSecrets
from golem.store.app_keys import AppKeyStore

__all__ = [
    "ENV_FILE",
    "ENV_KEY_ID",
    "ENV_VARIABLE",
    "KIND_APP",
    "PREFIX",
    "digest",
    "is_env_key",
    "key_active",
    "matches",
    "new_key",
    "well_formed",
]

KIND_APP = "app"
"""The only kind of key there is for now. It names the methods an app may call."""
PREFIX = "gk_app_"
_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
_RANDOM_LENGTH = 43
_CHECKSUM_LENGTH = 6
_SHAPE = re.compile(
    rf"gk_app_([0-9A-Za-z]{{{_RANDOM_LENGTH}}})_([0-9A-Za-z]{{{_CHECKSUM_LENGTH}}})"
)


def _base62(value: int, width: int) -> str:
    out: list[str] = []
    while value:
        value, rest = divmod(value, 62)
        out.append(_ALPHABET[rest])
    return "".join(reversed(out)).rjust(width, "0")


def _checksum(body: str) -> str:
    return _base62(zlib.crc32(body.encode("ascii")), _CHECKSUM_LENGTH)


def new_key() -> str:
    """A fresh key. Shown once; the caller keeps only :func:`digest`."""
    body = PREFIX + _base62(int.from_bytes(secrets.token_bytes(32), "big"), _RANDOM_LENGTH)
    return f"{body}_{_checksum(body)}"


def well_formed(key: str) -> bool:
    """Whether ``key`` has the shape and the right checksum. No lookup is made."""
    found = _SHAPE.fullmatch(key)
    if found is None:
        return False
    body = PREFIX + found.group(1)
    return hmac.compare_digest(_checksum(body), found.group(2))


def digest(key: str) -> bytes:
    return hashlib.sha256(key.encode("utf-8")).digest()


def matches(key: str, other_digest: bytes) -> bool:
    """Constant-time: whether the digest of ``key`` is ``other_digest``."""
    return hmac.compare_digest(digest(key), other_digest)


ENV_KEY_ID = "key_env"
"""The id of the key the environment holds (``GOLEM_APP_KEY``). It cannot be revoked."""
ENV_VARIABLE = "GOLEM_APP_KEY"
ENV_FILE = "golem_app_key"
"""The file of the read-only secret store (``/run/secrets/golem_app_key``) for the same key."""


def env_key() -> str | None:
    """The key of ``GOLEM_APP_KEY``, or of the file ``golem_app_key`` of the secrets folder."""
    value = os.environ.get(ENV_VARIABLE, "").strip()
    if value:
        return value
    try:
        text = (EnvSecrets().directory / ENV_FILE).read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return text or None


def is_env_key(presented: str) -> bool:
    configured = env_key()
    return configured is not None and matches(presented, digest(configured))


async def key_active(store: AppKeyStore | None, key_id: str) -> bool:
    """Whether the key a connection speaks for still works."""
    if key_id == ENV_KEY_ID:
        return env_key() is not None
    return store is not None and await store.active(key_id)
