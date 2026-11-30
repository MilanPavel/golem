"""Small edits to ``config.toml`` that keep the user's comments and layout.

The file is edited with ``tomlkit``, written to a temporary file next to it,
and moved into place, so a crash never leaves half a config.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import tomlkit
from tomlkit.items import AoT, Table
from tomlkit.toml_document import TOMLDocument

from golem.config import McpEnabled, PermissionMode, PolicyRule, RuleAction
from golem.models import options as model_options
from golem.paths import guard_definition_write


class RuleIndexError(ValueError):
    """The file has no ``[[rule]]`` with this number."""


class McpTableError(ValueError):
    """The file has no ``[mcp.<name>]`` table."""


class McpExistsError(ValueError):
    """The file already has an ``[mcp.<name>]`` table."""


class DataTableError(ValueError):
    """The file has no ``[data.<name>]`` table."""


class DataExistsError(ValueError):
    """The file already has a ``[data.<name>]`` table."""


class RoutineTableError(ValueError):
    """The file has no ``[[routine]]`` with this name."""


class RoutineExistsError(ValueError):
    """The file already has a ``[[routine]]`` with this name."""


class RawConflictError(ValueError):
    """The file changed on disk since the text being written was read."""


def add_mcp_server(config_file: Path, name: str, table: dict[str, Any]) -> None:
    """Add ``[mcp.<name>]`` with the keys of ``table``. Creates the file when it is missing."""
    document = _read(config_file)
    servers = cast(object, document.get("mcp"))  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(servers, Table):
        servers = tomlkit.table(is_super_table=True)
        document["mcp"] = servers
    if name in servers:
        raise McpExistsError(f"{config_file} already has [mcp.{name}]")
    added = _mcp_table(table)
    servers[name] = added
    _write(config_file, document)


def replace_mcp_server(
    config_file: Path, name: str, table: dict[str, Any], new_name: str | None = None
) -> None:
    """Replace the keys of ``[mcp.<name>]`` with ``table``, keeping its place and comments.

    ``new_name`` renames the table, which then goes last in ``[mcp]``.
    """
    document = _read(config_file)
    servers = cast(object, document.get("mcp"))  # pyright: ignore[reportUnknownMemberType]
    existing = cast(object, servers.get(name)) if isinstance(servers, Table) else None  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(servers, Table) or not isinstance(existing, Table):
        raise McpTableError(f"{config_file} has no [mcp.{name}]")
    if new_name is not None and new_name != name:
        if new_name in servers:
            raise McpExistsError(f"{config_file} already has [mcp.{new_name}]")
        del servers[name]
        servers[new_name] = _mcp_table(table)
    else:
        for key in [str(key) for key in existing]:
            del existing[key]
        for key, value in cast(dict[str, Any], _mcp_table(table)).items():
            existing[key] = value
    _write(config_file, document)


def add_routine(config_file: Path, table: dict[str, Any]) -> None:
    """Append a ``[[routine]]`` with the keys of ``table``. Creates the file when it is missing."""
    document = _read(config_file)
    routines = cast(object, document.get("routine"))  # pyright: ignore[reportUnknownMemberType]
    if isinstance(routines, AoT) and _find_routine(routines, str(table["name"])) is not None:
        raise RoutineExistsError(f"{config_file} already has a routine called {table['name']}")
    added = _mcp_table(table)
    if isinstance(routines, AoT):
        added.add(tomlkit.nl())
        routines.append(added)  # pyright: ignore[reportUnknownMemberType]
    else:
        aot = tomlkit.aot()
        aot.append(added)  # pyright: ignore[reportUnknownMemberType]
        document["routine"] = aot
    _write(config_file, document)


def replace_routine(config_file: Path, name: str, table: dict[str, Any]) -> None:
    """Make ``[[routine]]`` ``name`` hold exactly the keys of ``table``.

    The table keeps its place, and the comments of every key whose value stays.
    ``table["name"]`` renames it.
    """
    document = _read(config_file)
    routines = _routines(document, config_file, name)
    existing = routines[_routine_index(routines, config_file, name)]
    assert isinstance(existing, Table)
    new_name = str(table.get("name", name))
    if new_name != name and _find_routine(routines, new_name) is not None:
        raise RoutineExistsError(f"{config_file} already has a routine called {new_name}")
    wanted = cast(dict[str, Any], _mcp_table(table))
    for key in [str(key) for key in existing]:
        if key not in wanted:
            del existing[key]
    for key, value in wanted.items():
        if key not in existing or _plain(existing[key]) != _plain(value):
            existing[key] = value
    _write(config_file, document)


def remove_routine(config_file: Path, name: str) -> None:
    """Delete ``[[routine]]`` ``name``, and the ``routine`` key once it is the last."""
    document = _read(config_file)
    routines = _routines(document, config_file, name)
    del routines[_routine_index(routines, config_file, name)]
    if len(routines) == 0:
        del document["routine"]
        # The blank line that set the table apart goes with it.
        text = tomlkit.dumps(document).rstrip("\n")
        document = tomlkit.parse(text + "\n" if text else "")
    _write(config_file, document)


def set_routine_enabled(config_file: Path, name: str, enabled: bool) -> None:
    """Set ``enabled`` in routine ``name``. ``true`` is the default, so it removes the key."""
    document = _read(config_file)
    routines = _routines(document, config_file, name)
    table = cast(object, routines[_routine_index(routines, config_file, name)])
    assert isinstance(table, Table)
    if enabled:
        if "enabled" in table:
            del table["enabled"]
    else:
        table["enabled"] = False
    _write(config_file, document)


def _routines(document: TOMLDocument, config_file: Path, name: str) -> AoT:
    routines = cast(object, document.get("routine"))  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(routines, AoT):
        raise RoutineTableError(f"{config_file} has no routine called {name}")
    return routines


def _find_routine(routines: AoT, name: str) -> int | None:
    for index in range(len(routines)):
        table = routines[index]
        if table.get("name") == name:  # pyright: ignore[reportUnknownMemberType]
            return index
    return None


def _routine_index(routines: AoT, config_file: Path, name: str) -> int:
    index = _find_routine(routines, name)
    if index is None:
        raise RoutineTableError(f"{config_file} has no routine called {name}")
    return index


def _plain(value: Any) -> Any:
    """A tomlkit value as plain Python, so two of them compare by what they hold."""
    return value.unwrap() if hasattr(value, "unwrap") else value


def read_raw(config_file: Path) -> tuple[str, int | None]:
    """The file's text and its ``mtime_ns``. A missing file is empty, with no mtime."""
    try:
        text = config_file.read_text("utf-8")
        return text, config_file.stat().st_mtime_ns
    except FileNotFoundError:
        return "", None


def text_version(text: str) -> str:
    """The version of a file's text: its SHA-256, as hex.

    A page holds this exactly. A nanosecond time does not fit in a JavaScript number.
    A missing file has the version of the empty text.
    """
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def write_raw(
    config_file: Path,
    text: str,
    base_mtime_ns: int | None = None,
    *,
    base_version: str | None = None,
) -> int:
    """Write ``text`` when the file is still as it was read, and return the new ``mtime_ns``.

    The file is as it was read when its text has the version ``base_version``. Without
    that, when its ``mtime_ns`` is ``base_mtime_ns`` (None for a file that did not
    exist). Raises :class:`RawConflictError` otherwise.
    """
    current_text, current = read_raw(config_file)
    if base_version is not None:
        stale = text_version(current_text) != base_version
    else:
        stale = current != base_mtime_ns
    if stale:
        raise RawConflictError("config.toml changed on disk; reload")
    _write(config_file, tomlkit.parse(text))
    return config_file.stat().st_mtime_ns


def _mcp_table(table: dict[str, Any]) -> Table:
    added = tomlkit.table()
    for key, value in table.items():
        if isinstance(value, dict):
            inline = tomlkit.inline_table()
            for inner_key, inner in cast(dict[str, Any], value).items():
                inline[inner_key] = inner
            added[key] = inline
        else:
            added[key] = value
    return added


def _data_sources(document: TOMLDocument, *, create: bool) -> Table | None:
    found = cast(object, document.get("data"))  # pyright: ignore[reportUnknownMemberType]
    if isinstance(found, Table):
        return found
    if not create:
        return None
    created = tomlkit.table(is_super_table=True)
    document["data"] = created
    return created


def has_data_source(config_file: Path, name: str) -> bool:
    """True when the file has a ``[data.<name>]`` table."""
    sources = _data_sources(_read(config_file), create=False)
    return sources is not None and isinstance(sources.get(name), Table)  # pyright: ignore[reportUnknownMemberType]


def add_data_source(config_file: Path, name: str, table: dict[str, Any]) -> None:
    """Add ``[data.<name>]`` with the keys of ``table``. Creates the file when it is missing."""
    document = _read(config_file)
    sources = _data_sources(document, create=True)
    assert sources is not None
    if name in sources:
        raise DataExistsError(f"{config_file} already has [data.{name}]")
    sources[name] = _mcp_table(table)
    _write(config_file, document)


def update_data_source(config_file: Path, name: str, changes: dict[str, Any]) -> None:
    """Set keys of ``[data.<name>]``; a value of None removes the key. Comments stay."""
    document = _read(config_file)
    sources = _data_sources(document, create=False)
    table = cast(object, sources.get(name)) if sources is not None else None  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(table, Table):
        raise DataTableError(f"{config_file} has no [data.{name}]")
    for key, value in changes.items():
        if value is None:
            if key in table:
                del table[key]
        elif isinstance(value, dict):
            table[key] = _mcp_table({"x": value})["x"]
        else:
            table[key] = value
    _write(config_file, document)


def remove_data_source(config_file: Path, name: str) -> None:
    """Delete ``[data.<name>]``, and ``[data]`` itself once it holds nothing else."""
    document = _read(config_file)
    sources = _data_sources(document, create=False)
    if sources is None or not isinstance(sources.get(name), Table):  # pyright: ignore[reportUnknownMemberType]
        raise DataTableError(f"{config_file} has no [data.{name}]")
    del sources[name]
    if len(sources) == 0:
        del document["data"]
        text = tomlkit.dumps(document).rstrip("\n")
        document = tomlkit.parse(text + "\n" if text else "")
    _write(config_file, document)


def has_mcp_server(config_file: Path, name: str) -> bool:
    """True when the file has an ``[mcp.<name>]`` table, valid or not."""
    servers = cast(object, _read(config_file).get("mcp"))  # pyright: ignore[reportUnknownMemberType]
    return isinstance(servers, Table) and name in servers


def remove_mcp_server(config_file: Path, name: str) -> None:
    """Delete ``[mcp.<name>]``, and ``[mcp]`` itself once it holds no other server."""
    document = _read(config_file)
    servers = cast(object, document.get("mcp"))  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(servers, Table) or not isinstance(servers.get(name), Table):  # pyright: ignore[reportUnknownMemberType]
        raise McpTableError(f"{config_file} has no [mcp.{name}]")
    del servers[name]
    if len(servers) == 0:
        del document["mcp"]
        # The blank line that set the table apart goes with it.
        text = tomlkit.dumps(document).rstrip("\n")
        document = tomlkit.parse(text + "\n" if text else "")
    _write(config_file, document)


def set_mcp_enabled(config_file: Path, name: str, enabled: McpEnabled) -> None:
    """Set ``enabled`` in ``[mcp.<name>]``. ``true`` is the default, so it removes the key."""
    document = _read(config_file)
    servers = cast(object, document.get("mcp"))  # pyright: ignore[reportUnknownMemberType]
    table = cast(object, servers.get(name)) if isinstance(servers, Table) else None  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(table, Table):
        raise McpTableError(f"{config_file} has no [mcp.{name}]")
    if enabled is True:
        if "enabled" in table:
            del table["enabled"]
    else:
        table["enabled"] = enabled
    _write(config_file, document)


def set_default_model(config_file: Path, model: str) -> None:
    """Set the top-level ``default_model``. Creates the file when it is missing."""
    document = _read(config_file)
    document["default_model"] = model
    _write(config_file, document)


def set_permission_mode(config_file: Path, mode: PermissionMode) -> int:
    """Set ``[permissions] mode``, keeping the file's comments, and return the new ``mtime_ns``.

    Creates the file when it is missing. Raises :class:`RawConflictError` when the
    file changed on disk between reading it and writing it.
    """
    text, mtime = read_raw(config_file)
    document = tomlkit.parse(text)
    table = _sub_table(document, "permissions", create=True)
    table["mode"] = mode
    return write_raw(config_file, tomlkit.dumps(document), mtime)


def set_keys(config_file: Path, changes: dict[str, dict[str, Any]]) -> int:
    """Set keys in tables of the file, keeping its comments, and return the new ``mtime_ns``.

    ``changes`` maps a table path such as ``routing.ladder`` to its keys. A value of None
    removes the key, so the default applies again. A table that ends up empty is removed.
    Creates the file when it is missing. Raises :class:`RawConflictError` when the file
    changed on disk between reading it and writing it, and ``ValueError`` when a path
    names something that is not a table.
    """
    text, mtime = read_raw(config_file)
    document = tomlkit.parse(text)
    for path, keys in changes.items():
        chain = _table_chain(
            document, path, create=any(value is not None for value in keys.values())
        )
        if chain is None:
            continue
        table = chain[-1]
        removed = False
        for key, value in keys.items():
            if value is None:
                if key in table:
                    del table[key]
                    removed = True
            else:
                table[key] = value
        if removed or len(table) == 0:
            _prune(chain, path.split("."))
    return write_raw(config_file, tomlkit.dumps(document), mtime)


def _table_chain(document: TOMLDocument, path: str, *, create: bool) -> list[Any] | None:
    """The document, then each table down ``path``. None when one is missing and not ``create``."""
    chain: list[Any] = [document]
    for part in path.split("."):
        child = cast(object, chain[-1].get(part))
        if child is None:
            if not create:
                return None
            child = tomlkit.table()
            chain[-1][part] = child
            child = chain[-1][part]
        if not isinstance(child, Table):
            raise ValueError(f"[{path}] in the file is not a table")
        chain.append(child)
    return chain


def _prune(chain: list[Any], parts: list[str]) -> None:
    """Remove the tables down ``parts`` that are empty now, the deepest first."""
    for depth in range(len(chain) - 1, 0, -1):
        if len(chain[depth]) > 0:
            return
        del chain[depth - 1][parts[depth - 1]]


def set_skill_disabled(config_file: Path, name: str, disabled: bool) -> None:
    """Add ``name`` to ``[skills] disabled``, or take it out. Creates the file when it is missing.

    A list left empty is removed, and so is ``[skills]`` once it is empty.
    """
    document = _read(config_file)
    skills = _sub_table(document, "skills", create=disabled)
    current = cast(object, skills.get("disabled")) if skills is not None else None  # pyright: ignore[reportUnknownMemberType]
    names = [str(item) for item in cast(list[object], current)] if isinstance(current, list) else []
    if disabled == (name in names):
        return
    if disabled:
        assert skills is not None
        if isinstance(current, list):
            current.append(name)  # pyright: ignore[reportUnknownMemberType]
        else:
            skills["disabled"] = [name]
    else:
        assert skills is not None
        assert isinstance(current, list)
        current.remove(name)  # pyright: ignore[reportUnknownMemberType]
        if not current:
            del skills["disabled"]
        if not skills:
            del document["skills"]
    _write(config_file, document)


def add_rule(config_file: Path, rule: PolicyRule) -> None:
    """Put ``rule`` first in the file's ``[[rule]]`` list, so it wins over the others."""
    document = _read(config_file)
    table = tomlkit.table()
    table["tool"] = rule.tool
    if rule.match is not None:
        table["match"] = rule.match
    if rule.path is not None:
        table["path"] = rule.path
    table["action"] = rule.action
    rules = cast(object, document.get("rule"))  # pyright: ignore[reportUnknownMemberType]
    if isinstance(rules, AoT):
        table.add(tomlkit.nl())
        rules.insert(0, table)
    else:
        aot = tomlkit.aot()
        aot.append(table)  # pyright: ignore[reportUnknownMemberType]
        document["rule"] = aot
    _write(config_file, document)


def remove_rule(config_file: Path, index: int) -> None:
    """Delete rule number ``index``, counting from 1."""
    document = _read(config_file)
    rules = _rules(document, index)
    del rules[index - 1]
    if len(rules) == 0:
        del document["rule"]
    _write(config_file, document)


def set_rule_action(config_file: Path, index: int, action: RuleAction) -> None:
    """Change the ``action`` of rule number ``index``, counting from 1."""
    document = _read(config_file)
    table = _rules(document, index)[index - 1]
    assert isinstance(table, Table)
    table["action"] = action
    _write(config_file, document)


def set_model_options(
    config_file: Path,
    model: str,
    values: dict[str, float | str | None],
    think_values: Sequence[str] | None = None,
) -> dict[str, float | str]:
    """Save options in ``[ollama.models."<model>"]`` and return what that table now holds.

    A value of None removes the option, so the model's own default applies
    again. A table left empty is removed, and so is ``[ollama.models]`` once it
    is empty. ``think_values`` is what ``think`` takes for this model, or None to accept
    every value. Raises ``ValueError`` for an unknown option or a value out of range,
    before anything is written.
    """
    for name, value in values.items():
        if value is not None:
            model_options.validate(name, value, think_values if name == "think" else None)
    document = _read(config_file)
    ollama = _sub_table(document, "ollama", create=True)
    models = _sub_table(ollama, "models", create=True)
    table = _sub_table(models, model, create=True)
    for name, value in values.items():
        if value is None:
            if name in table:
                del table[name]
        else:
            table[name] = value
    saved = {key: cast(float | str, value) for key, value in table.items()}
    if not table:
        del models[model]
    if not models:
        del ollama["models"]
    if not ollama:
        del document["ollama"]
    _write(config_file, document)
    return saved


def read_model_options(config_file: Path, model: str) -> dict[str, float | str]:
    """The options saved for ``model``. Empty when there are none."""
    ollama = _sub_table(_read(config_file), "ollama", create=False)
    models = _sub_table(ollama, "models", create=False) if ollama is not None else None
    table = _sub_table(models, model, create=False) if models is not None else None
    if table is None:
        return {}
    return {key: cast(float | str, value) for key, value in table.items()}


def _sub_table(parent: Any, key: str, *, create: bool) -> Any:
    child = cast(object, parent.get(key))
    if isinstance(child, Table):
        return child
    if not create:
        return None
    added = tomlkit.table()
    parent[key] = added
    return added


def _rules(document: TOMLDocument, index: int) -> AoT:
    rules = cast(object, document.get("rule"))  # pyright: ignore[reportUnknownMemberType]
    if not isinstance(rules, AoT) or not 1 <= index <= len(rules):
        raise RuleIndexError(f"there is no rule {index}")
    return rules


def _read(config_file: Path) -> TOMLDocument:
    text = config_file.read_text("utf-8") if config_file.is_file() else ""
    return tomlkit.parse(text)


def _write(config_file: Path, document: TOMLDocument) -> None:
    guard_definition_write(config_file)
    config_file.parent.mkdir(parents=True, exist_ok=True)
    temp = config_file.with_name(f".{config_file.name}.tmp")
    temp.write_text(tomlkit.dumps(document), "utf-8")
    if config_file.exists():
        os.chmod(temp, config_file.stat().st_mode & 0o777)
    temp.replace(config_file)
