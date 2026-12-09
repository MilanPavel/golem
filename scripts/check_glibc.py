"""Fail if an ELF file in a built tree needs a newer glibc than the Linux app supports.

    python3 scripts/check_glibc.py <tree> [--max 2.35]

The Linux trees are built on Ubuntu 22.04 (glibc 2.35). A tree built on a newer base, or with a
system Python built for one, needs a newer glibc and does not start on 22.04. Reads the versions
each file asks for with `objdump -T` (binutils, on every runner).
"""

import argparse
import re
import subprocess
import sys
from pathlib import Path

VERSION = re.compile(r"\bGLIBC_(\d+(?:\.\d+)*)\b")


def is_elf(path: Path) -> bool:
    try:
        with path.open("rb") as f:
            return f.read(4) == b"\x7fELF"
    except OSError:
        return False


def needed(path: Path) -> set[tuple[int, ...]]:
    out = subprocess.run(
        ["objdump", "-T", str(path)], capture_output=True, text=True, check=False
    ).stdout
    return {tuple(int(p) for p in m.split(".")) for m in VERSION.findall(out)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("tree", type=Path)
    parser.add_argument("--max", default="2.35")
    args = parser.parse_args()
    limit = tuple(int(p) for p in args.max.split("."))
    files = [
        p for p in sorted(args.tree.rglob("*")) if p.is_file() and not p.is_symlink() and is_elf(p)
    ]
    if not files:
        print(f"no ELF files under {args.tree}", file=sys.stderr)
        return 1
    highest: tuple[int, ...] = (0,)
    bad = []
    for path in files:
        versions = needed(path)
        top = max(versions, default=(0,))
        highest = max(highest, top)
        if top > limit:
            bad.append((path, top))
    for path, top in bad:
        print(
            f"{path.relative_to(args.tree)} needs GLIBC_{'.'.join(map(str, top))}", file=sys.stderr
        )
    shown = ".".join(map(str, highest))
    if bad:
        print(
            f"{len(bad)} of {len(files)} ELF files need glibc newer than {args.max}",
            file=sys.stderr,
        )
        return 1
    print(f"{len(files)} ELF files, the newest glibc any needs is {shown} (limit {args.max})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
