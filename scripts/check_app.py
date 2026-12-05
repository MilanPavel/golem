#!/usr/bin/env python3
"""Checks on a built Golem.app. Standard library only.

    check_app.py size <Golem.app> [--max-extra-mb 15] [--dmg <file>]
    check_app.py verify <Golem.app> [--team-id <id>] [--identity-hash <sha1>] [--version <x.y.z>]

``size`` fails when the app is more than ``--max-extra-mb`` MB larger than the golem tree inside it,
and prints both sizes. The app is the tree plus a Tauri shell of about 3 MB, so a bigger gap means
something else got in (a second copy of the tree, a debug build, an unstripped binary). Sizes are
the sum of the files' sizes, so the tree and the app are counted the same way.

``verify`` checks the bundle's signature, the signatures inside the tree (sign_dist.py), the
Team ID of the app with ``--team-id``, and that ``golem --version`` of the tree inside names
``--version``. It does not open the window.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent


def tree_of(app: Path) -> Path:
    return app / "Contents" / "Resources" / "golem"


def size_of(root: Path) -> int:
    total = 0
    for directory, _dirs, files in os.walk(root):
        for name in files:
            path = Path(directory, name)
            if not path.is_symlink():
                total += path.stat().st_size
    return total


def mb(size: int) -> str:
    return f"{size / 1_000_000:.1f} MB"


def run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, check=False)


def size(app: Path, max_extra_mb: float, dmg: Path | None) -> int:
    app_size, tree_size = size_of(app), size_of(tree_of(app))
    extra = app_size - tree_size
    print(f"{app.name}: {mb(app_size)}")
    print(f"golem tree inside: {mb(tree_size)}")
    print(f"the shell adds: {mb(extra)} (budget {max_extra_mb:g} MB)")
    if dmg is not None:
        print(f"{dmg.name}: {mb(dmg.stat().st_size)}")
    if extra > max_extra_mb * 1_000_000:
        print(
            f"the app is {mb(extra)} larger than its tree, over the budget of {max_extra_mb:g} MB",
            file=sys.stderr,
        )
        return 1
    return 0


def verify(app: Path, team_id: str | None, identity_hash: str | None, version: str | None) -> int:
    failed = 0
    result = run(["codesign", "--verify", "--deep", "--strict", str(app)])
    if result.returncode != 0:
        print(f"{app.name}: {result.stderr.strip()}", file=sys.stderr)
        failed += 1
    details = run(["codesign", "--display", "--verbose=4", "-r-", str(app)])
    text = details.stdout + details.stderr
    if "Identifier=dev.heygolem.desktop" not in text:
        print(f"{app.name}: identifier is not dev.heygolem.desktop", file=sys.stderr)
        failed += 1
    if team_id:
        if f"TeamIdentifier={team_id}" not in text:
            print(f"{app.name}: Team ID is not {team_id}", file=sys.stderr)
            failed += 1
        flags = next((line for line in text.splitlines() if "flags=" in line), "")
        if "runtime" not in flags:
            print(f"{app.name}: no hardened runtime", file=sys.stderr)
            failed += 1
    if identity_hash and f'certificate leaf = h"{identity_hash}"'.lower() not in text.lower():
        print(f"{app.name}: not signed by certificate {identity_hash}", file=sys.stderr)
        failed += 1
    tree_args = [sys.executable, "-I", str(SCRIPTS / "sign_dist.py"), "check", str(tree_of(app))]
    if team_id:
        tree_args += ["--team-id", team_id]
    if identity_hash:
        tree_args += ["--identity-hash", identity_hash]
    inner = run(tree_args)
    sys.stdout.write(inner.stdout)
    if inner.returncode != 0:
        sys.stderr.write(inner.stderr)
        failed += 1
    if version:
        said = run([str(tree_of(app) / "bin" / "golem"), "--version"])
        if f"golem {version}" not in said.stdout.splitlines():
            print(
                f"golem --version in the app says {said.stdout.strip()!r}, not golem {version}",
                file=sys.stderr,
            )
            failed += 1
    return 1 if failed else 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="check_app.py")
    sub = parser.add_subparsers(dest="command", required=True)
    size_cmd = sub.add_parser("size")
    size_cmd.add_argument("app", type=Path)
    size_cmd.add_argument("--max-extra-mb", type=float, default=15.0)
    size_cmd.add_argument("--dmg", type=Path)
    verify_cmd = sub.add_parser("verify")
    verify_cmd.add_argument("app", type=Path)
    verify_cmd.add_argument("--team-id")
    verify_cmd.add_argument("--identity-hash")
    verify_cmd.add_argument("--version")
    args = parser.parse_args(argv)
    if not tree_of(args.app).is_dir():
        print(f"not a Golem.app with a tree inside: {args.app}", file=sys.stderr)
        return 1
    if args.command == "size":
        return size(args.app, args.max_extra_mb, args.dmg)
    return verify(args.app, args.team_id, args.identity_hash, args.version)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
