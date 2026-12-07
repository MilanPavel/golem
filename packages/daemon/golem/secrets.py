"""Every secret golem keeps, in the OS credential store and nowhere else.

On macOS that is the login Keychain, through ``/usr/bin/security``, under the
service ``golem``; elsewhere it is whatever ``keyring`` finds. A secret has a name in a namespace:

- ``provider/<name>``: a model provider's API key. Its Keychain account is
  the provider name alone, as before namespaces, so stored keys keep working.
- ``mcp/<name>``: an MCP server's token, named as ``keychain:mcp/<name>`` in ``[mcp.*]``.
- ``data/<name>``: a database source's password, named as ``keychain:data/<name>`` in ``[data.*]``.
- ``hook/<name>``: a hook endpoint's token, such as ``hook/token`` (plan step 4.5).
- ``webhook/<name>``: the signing secret of ``[serve.webhooks]``, ``whsec_`` and base64
  (ADR-064, step 21.13). A serve golem reads it from a file or a variable.
- ``relay/<name>``: the Mac's keys for the phone relay, ``relay/identity`` and ``relay/noise``
  (ADR-051). The daemon makes them and never returns them.

A setting that needs a secret holds a :data:`SecretRef`, ``secret:<name>``
(``keychain:<name>`` means the same),
and the daemon resolves it when it uses it. A config file never holds the
secret itself.
"""

from __future__ import annotations

import contextlib
import os
import re
import subprocess
import sys
import threading
from collections.abc import Callable, Generator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal, Protocol

from pydantic import AfterValidator

from golem.paths import resolve_paths
from golem.platform import current

SERVICE = "golem"
# A Keychain read that takes longer than this is waiting on macOS: most likely
# its dialog asking whether golem may use the item. A build signed without an
# Apple Team ID gets a new partition each release, so macOS asks after every
# upgrade (ADR-021).
WAIT_NOTICE_SECONDS = 0.5
KEYCHAIN_PREFIX = "keychain:"
SECRET_PREFIX = "secret:"
"""The neutral prefix. It means the same as :data:`KEYCHAIN_PREFIX` wherever one is read."""
PREFIXES = (SECRET_PREFIX, KEYCHAIN_PREFIX)
PREFIX_PATTERN = r"(?:secret|keychain):"
"""The prefixes as a regular expression, for settings that hold a reference inside a text."""

_NAME = re.compile(r"^(provider|mcp|data|hook|relay|webhook)/[A-Za-z0-9][A-Za-z0-9._-]*$")
"""Provider accounts have no ``/``, so they never meet the other namespaces' accounts."""


class SecretStoreError(Exception):
    """The credential store could not be read or written."""


class SecretMissingError(Exception):
    """A setting names a secret the store does not have."""


def check_name(name: str) -> str:
    """``name`` when it is in a known namespace: provider, mcp, data, hook or relay."""
    if _NAME.fullmatch(name) is None:
        raise ValueError(
            f"{name!r} is not a secret name: "
            "use provider/<name>, mcp/<server>, data/<source>, hook/<name>, relay/<name>, "
            "or webhook/<name>"
        )
    return name


def account(name: str) -> str:
    """The Keychain account for ``name``. A provider key keeps its provider name."""
    check_name(name)
    return name.removeprefix("provider/")


def _ref(value: str) -> str:
    prefix = next((p for p in PREFIXES if value.startswith(p)), None)
    if prefix is None:
        raise ValueError(
            f"a secret is set as {SECRET_PREFIX}<name>, never inline; store it with golem auth"
        )
    check_name(value.removeprefix(prefix))
    return value


def ref_name(ref: str) -> str:
    """The secret name in a :data:`SecretRef`, with either prefix."""
    prefix = next(p for p in PREFIXES if _ref(ref).startswith(p))
    return ref.removeprefix(prefix)


SecretRef = Annotated[str, AfterValidator(_ref)]
"""A setting that points at a secret: ``secret:mcp/github`` or ``keychain:mcp/github``."""


class SecretStore(Protocol):
    def get(self, name: str) -> str | None: ...

    def set(self, name: str, value: str) -> None: ...

    def delete(self, name: str) -> bool:
        """Remove the secret. Returns False when there was none."""
        ...


def is_stored(store: object, name: str) -> bool:
    """Whether ``store`` has ``name``, without reading the value where the store can tell.

    A list or a status only needs this. A store with ``has`` answers from the item's
    attributes (the macOS Keychain never asks for a password then); a store without
    one is read, as before.
    """
    has = getattr(store, "has", None)
    if callable(has):
        return bool(has(name))
    return bool(store.get(name))  # type: ignore[attr-defined]


def resolve(ref: str, store: SecretStore) -> str:
    """The secret a :data:`SecretRef` names. Raises :class:`SecretMissingError`."""
    name = ref_name(ref)
    value = store.get(name)
    if not value:
        raise SecretMissingError(f"no secret {name} in the Keychain")
    return value


SECURITY = "/usr/bin/security"
_NOT_FOUND = 44
"""``security`` exits with this when an item does not exist."""

SecurityRunner = Callable[[str], tuple[int, str, str]]
"""Runs ``security -i`` with a text on stdin. Returns ``(exit code, stdout, stderr)``."""


def _run_security(commands: str) -> tuple[int, str, str]:
    try:
        done = subprocess.run(  # fixed program; the commands go on stdin
            [SECURITY, "-i", "-p", ""],
            input=commands,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as exc:
        raise SecretStoreError(f"keychain is unavailable: {exc}") from exc
    return done.returncode, done.stdout, done.stderr


def _quote(text: str) -> str:
    """``text`` as one ``security -i`` word.

    ``security -i`` splits its line like a shell. Inside double quotes only
    ``"`` and ``\\`` are special, so those two are escaped and everything else,
    spaces, ``$``, quotes and ``#`` included, stays literal. A newline would
    end the command and start another, so only printable ASCII passes. It is
    also all ``security -w`` prints back as text: anything else comes back as hex.
    """
    if not all(" " <= ch <= "~" for ch in text):
        raise SecretStoreError("the Keychain holds only printable ASCII text")
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _uses_security() -> bool:
    return current().native_secrets


class KeychainSecrets:
    """The OS credential store with a read cache. Golem changes secrets only through this object.

    On macOS it talks to ``/usr/bin/security``, which Apple signs and which does
    not change between golem releases, so an upgrade never asks to unlock an
    item again (ADR-021). Elsewhere it uses ``keyring``.
    """

    def __init__(
        self,
        service: str = SERVICE,
        *,
        wait_notice_seconds: float = WAIT_NOTICE_SECONDS,
        use_security: bool | None = None,
        runner: SecurityRunner | None = None,
    ) -> None:
        self._service = service
        self._cache: dict[str, str | None] = {}
        self._wait_notice_seconds = wait_notice_seconds
        self._security = _uses_security() if use_security is None else use_security
        self._runner = runner or _run_security
        self.on_wait: Callable[[str, bool], None] | None = None
        """Called with ``(name, True)`` when a read is slow, then ``(name, False)`` when it ends.

        It runs on whatever thread reads the Keychain.
        """

    # -- the two stores -------------------------------------------------

    def _security_run(self, command: str, *, secret: bool = False) -> tuple[int, str]:
        """``(0, stdout)`` or ``(44, "")`` for a missing item; other failures raise.

        ``secret`` keeps the command, and so any echo of it, out of the error.
        """
        code, out, err = self._runner(command + "\n")
        if code == 0:
            return 0, out
        if code == _NOT_FOUND or "could not be found" in err:
            return _NOT_FOUND, ""
        detail = "" if secret else f": {err.strip().splitlines()[-1] if err.strip() else ''}"
        raise SecretStoreError(f"keychain is unavailable (security exit {code}){detail}")

    def _item(self, name: str) -> str:
        return f"-s {_quote(self._service)} -a {_quote(account(name))}"

    def _security_get(self, name: str) -> str | None:
        code, out = self._security_run(f"find-generic-password {self._item(name)} -w")
        if code == _NOT_FOUND:
            return None
        return out.removesuffix("\n")

    def _security_has(self, name: str) -> bool:
        # No ``-w``: ``security`` prints the item's attributes, never its secret, and
        # macOS never asks for a password for that, whichever build stored the item.
        code, _ = self._security_run(f"find-generic-password {self._item(name)}")
        return code != _NOT_FOUND

    def _security_set(self, name: str, value: str) -> None:
        command = f"add-generic-password -U {self._item(name)} -w {_quote(value)}"
        self._security_run(command, secret=True)

    def _security_delete(self, name: str) -> bool:
        code, _ = self._security_run(f"delete-generic-password {self._item(name)}")
        return code == 0

    def _keyring_get(self, name: str) -> str | None:
        import keyring
        from keyring.errors import KeyringError

        try:
            return keyring.get_password(self._service, account(name))
        except KeyringError as exc:
            raise SecretStoreError(f"keychain is unavailable: {exc}") from exc

    # -- the API --------------------------------------------------------

    def get(self, name: str) -> str | None:
        if name in self._cache:
            return self._cache[name]
        with self._watch(name):
            if self._security and self._needs_claim(name):
                if not self._security_has(name):
                    # Nothing to claim, and nothing to ask the user about.
                    self._cache[name] = None
                    return None
                # An item an earlier build stored belongs to that build. Read it
                # once the old way, then move it to ``security``.
                value = self._keyring_get(name)
                self._cache[name] = value
                if value:
                    self._claim(name, value)
            else:
                value = self._security_get(name) if self._security else self._keyring_get(name)
                self._cache[name] = value
        return value

    def has(self, name: str) -> bool:
        """Whether the store has ``name``. On macOS this never reads the secret.

        It does not claim an old item either: that waits for the first real read.
        Off macOS ``keyring`` has no attribute-only lookup, so it reads there.
        """
        if name in self._cache:
            return bool(self._cache[name])
        if self._security:
            return self._security_has(name)
        return bool(self.get(name))

    @contextlib.contextmanager
    def _watch(self, name: str) -> Generator[None]:
        """Tell :attr:`on_wait` when the read inside takes a moment, and when it ends."""
        listener = self.on_wait
        if listener is None:
            yield
            return
        fired = threading.Event()

        def slow() -> None:
            fired.set()
            listener(name, True)

        timer = threading.Timer(self._wait_notice_seconds, slow)
        timer.daemon = True
        timer.start()
        try:
            yield
        finally:
            timer.cancel()
            # Timer.cancel can't stop a callback that already began, so wait for it.
            if timer.is_alive():
                timer.join()
            if fired.is_set():
                listener(name, False)

    def set(self, name: str, value: str) -> None:
        if self._security:
            if self._needs_claim(name):
                # Replace, not update: an update keeps the old owner of the item.
                self._security_delete(name)
            self._security_set(name, value)
            self._mark_claimed(name)
        else:
            import keyring
            from keyring.errors import KeyringError

            try:
                keyring.set_password(self._service, account(name), value)
            except KeyringError as exc:
                raise SecretStoreError(f"keychain is unavailable: {exc}") from exc
        self._cache[name] = value

    def delete(self, name: str) -> bool:
        if self._security:
            found = self._security_delete(name)
            self._mark_claimed(name)
            self._cache[name] = None
            return found
        import keyring
        from keyring.errors import KeyringError, PasswordDeleteError

        try:
            keyring.delete_password(self._service, account(name))
        except PasswordDeleteError:
            self._cache[name] = None
            return False
        except KeyringError as exc:
            raise SecretStoreError(f"keychain is unavailable: {exc}") from exc
        self._cache[name] = None
        return True

    # -- moving items from ``keyring`` to ``security`` -------------------

    @staticmethod
    def _marker() -> Path:
        return resolve_paths().run_dir / "keychain-security"

    def _needs_claim(self, name: str) -> bool:
        """A frozen macOS build has not yet moved ``name`` to ``security``."""
        return (
            self._security
            and bool(getattr(sys, "frozen", False))
            and name not in _read_claimed(self._marker())
        )

    def _mark_claimed(self, name: str) -> None:
        if self._security and getattr(sys, "frozen", False):
            marker = self._marker()
            claimed = _read_claimed(marker)
            if name not in claimed:
                claimed.add(name)
                _write_claimed(marker, claimed)

    def _claim(self, name: str, value: str) -> None:
        """A frozen build stores an item again through ``security``, once.

        The read through ``keyring`` may have prompted: it is the last prompt.
        Deleting and adding the item makes ``security`` its owner, so no later
        build is a new program to the Keychain. ``run/keychain-security``
        records the name. A value ``security`` cannot hold stays where it is.
        """
        if not self._needs_claim(name):
            return
        try:
            _quote(value)
        except SecretStoreError:
            return
        self._security_delete(name)
        self._security_set(name, value)
        self._mark_claimed(name)


def _read_claimed(path: Path) -> set[str]:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return set()
    return {line for line in text.splitlines() if line}


def _write_claimed(path: Path, names: set[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(f"{name}\n" for name in sorted(names)), encoding="utf-8")


class MemorySecrets:
    """A store that lives in this process. For tests."""

    def __init__(self, secrets: dict[str, str] | None = None) -> None:
        self.secrets: dict[str, str] = dict(secrets or {})

    def get(self, name: str) -> str | None:
        return self.secrets.get(check_name(name))

    def has(self, name: str) -> bool:
        return bool(self.secrets.get(check_name(name)))

    def set(self, name: str, value: str) -> None:
        self.secrets[check_name(name)] = value

    def delete(self, name: str) -> bool:
        return self.secrets.pop(check_name(name), None) is not None


SECRETS_DIR = "/run/secrets"
SECRETS_DIR_VARIABLE = "GOLEM_SECRETS_DIR"
SECRETS_CHOICE_VARIABLE = "GOLEM_SECRETS"
READ_ONLY_MESSAGE = "this golem reads secrets from the environment"

SecretSource = Literal["file", "variable", "keychain", "missing"]


@dataclass(frozen=True, slots=True)
class Located:
    """Where a secret came from. Never the value. ``problem`` names a file that was skipped."""

    source: SecretSource
    problem: str | None = None


class EnvSecrets:
    """A read-only store for a golem without a Keychain: files first, then variables.

    ``mcp/github`` is read from the file ``$GOLEM_SECRETS_DIR/mcp_github`` (the
    name lower-cased, every character outside ``a-z0-9`` made ``_``; the folder
    is ``/run/secrets`` unless set), then from ``GOLEM_SECRET_MCP_GITHUB`` (upper
    case). A file's trailing newline is dropped. A file that is unreadable, or
    that resolves outside the folder, is skipped.
    """

    def __init__(
        self, environ: Mapping[str, str] | None = None, secrets_dir: Path | str | None = None
    ) -> None:
        self._environ = os.environ if environ is None else environ
        self._dir = secrets_dir

    @staticmethod
    def variable(name: str) -> str:
        return "GOLEM_SECRET_" + re.sub(r"[^A-Za-z0-9]", "_", check_name(name)).upper()

    @staticmethod
    def filename(name: str) -> str:
        return re.sub(r"[^a-z0-9]", "_", check_name(name).lower())

    @property
    def directory(self) -> Path:
        return Path(self._dir or self._environ.get(SECRETS_DIR_VARIABLE) or SECRETS_DIR)

    def _read_file(self, name: str) -> tuple[str | None, str | None]:
        """``(value, problem)``. Neither is set when there is no such file."""
        folder = self.directory
        path = folder / self.filename(name)
        try:
            if not path.exists() and not path.is_symlink():
                return None, None
            real = path.resolve(strict=True)
            if not real.is_relative_to(folder.resolve(strict=True)):
                return None, f"{path} points outside {folder}, so it is ignored"
            if not real.is_file():
                return None, f"{path} is not a file, so it is ignored"
            text = real.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            reason = exc.strerror if isinstance(exc, OSError) and exc.strerror else "not text"
            return None, f"{path} cannot be read ({reason}), so it is ignored"
        text = text.removesuffix("\n").removesuffix("\r")
        return (text, None) if text else (None, None)

    def locate(self, name: str) -> Located:
        """Where ``name`` is found, for ``golem doctor``."""
        value, problem = self._read_file(name)
        if value is not None:
            return Located("file")
        if self._environ.get(self.variable(name)):
            return Located("variable", problem)
        return Located("missing", problem)

    def get(self, name: str) -> str | None:
        value, _ = self._read_file(name)
        if value is not None:
            return value
        return self._environ.get(self.variable(name)) or None

    def has(self, name: str) -> bool:
        return self.locate(name).source != "missing"

    def set(self, name: str, value: str) -> None:
        check_name(name)
        raise SecretStoreError(
            f"{READ_ONLY_MESSAGE}: put {name} in {self.directory}/{self.filename(name)} "
            f"or in {self.variable(name)}"
        )

    def delete(self, name: str) -> bool:
        check_name(name)
        raise SecretStoreError(
            f"{READ_ONLY_MESSAGE}: remove {name} from {self.directory}/{self.filename(name)} "
            f"or from {self.variable(name)}"
        )


def reads_environment(environ: Mapping[str, str] | None = None) -> bool:
    """True when ``GOLEM_SECRETS=env`` asks for the read-only store."""
    env = os.environ if environ is None else environ
    return env.get(SECRETS_CHOICE_VARIABLE, "").strip().lower() == "env"


__all__ = [
    "KEYCHAIN_PREFIX",
    "PREFIXES",
    "PREFIX_PATTERN",
    "READ_ONLY_MESSAGE",
    "SECRET_PREFIX",
    "SERVICE",
    "EnvSecrets",
    "KeychainSecrets",
    "Located",
    "MemorySecrets",
    "SecretMissingError",
    "SecretRef",
    "SecretSource",
    "SecretStore",
    "SecretStoreError",
    "SecurityRunner",
    "account",
    "check_name",
    "is_stored",
    "reads_environment",
    "ref_name",
    "resolve",
]
