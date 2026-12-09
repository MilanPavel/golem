#!/usr/bin/env python3
"""Print the updater feed (`latest.json`) for one release, as the Tauri updater plugin reads it.

    update_feed.py <version> <owner/repo> <archive> <archive.sig> [--notes <file>] [--platform <key> ...]
    update_feed.py --merge <feed.json> <feed.json> ...

The first form makes the part of the feed one build knows: the signed update file of the release (the Mac's
`.app.tar.gz`, the Linux `.AppImage`) under the platform keys it serves. The default keys are the Mac's
(`darwin-aarch64`). The release uploads the file next to the DMG or the AppImage; the app fetches
`releases/latest/download/latest.json`, and GitHub's "latest" never points at a prerelease, so a prerelease's
feed is only reached by its own address.

The second form joins the parts of every build into the one `latest.json`. They must name the same version.
"""

# Python 3.10 or newer: the Linux app is made on Ubuntu 22.04 (release.yml, app-linux).
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

MAC = ("darwin-aarch64", "darwin-aarch64-app")


def feed(
    version: str,
    repo: str,
    archive: str,
    signature: str,
    notes: str,
    platforms: tuple[str, ...] = MAC,
) -> dict:
    entry = {
        "signature": signature.strip(),
        "url": f"https://github.com/{repo}/releases/download/v{version}/{archive}",
    }
    return {
        "version": version,
        "notes": notes,
        "pub_date": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),  # noqa: UP017 (3.10)
        # The plugin looks for `<os>-<arch>-<bundle>` first, then `<os>-<arch>`.
        "platforms": {key: dict(entry) for key in platforms},
    }


def merge(parts: list[dict]) -> dict:
    """The parts as one feed. Raises ValueError when there is none, or they name different versions."""
    if not parts:
        raise ValueError("no feed to merge")
    versions = {part["version"] for part in parts}
    if len(versions) != 1:
        raise ValueError(f"the feeds name different versions: {sorted(versions)}")
    platforms: dict = {}
    for part in parts:
        for key, entry in part["platforms"].items():
            if key in platforms:
                raise ValueError(f"two feeds both serve {key}")
            platforms[key] = entry
    return {**parts[0], "platforms": dict(sorted(platforms.items()))}


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--merge":
        parts = [json.loads(Path(p).read_text()) for p in sys.argv[2:]]
        try:
            document = merge(parts)
        except ValueError as e:
            print(f"update_feed.py: {e}", file=sys.stderr)
            return 1
    else:
        parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
        parser.add_argument("version")
        parser.add_argument("repo")
        parser.add_argument("archive", type=Path)
        parser.add_argument("signature", type=Path)
        parser.add_argument("--notes", type=Path)
        parser.add_argument("--platform", action="append", dest="platforms")
        args = parser.parse_args()
        notes = args.notes.read_text() if args.notes else ""
        document = feed(
            args.version,
            args.repo,
            args.archive.name,
            args.signature.read_text(),
            notes,
            tuple(args.platforms) if args.platforms else MAC,
        )
    json.dump(document, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
