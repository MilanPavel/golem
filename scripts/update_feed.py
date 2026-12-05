#!/usr/bin/env python3
"""Print the updater feed (`latest.json`) for one release, as the Tauri updater plugin reads it.

    update_feed.py <version> <owner/repo> <app.tar.gz> <app.tar.gz.sig> [--notes <file>]

The feed names the signed `.app.tar.gz` of the release for the Mac (`darwin-aarch64`). The release
uploads it next to the DMG; the app fetches `releases/latest/download/latest.json`, and GitHub's
"latest" never points at a prerelease, so a prerelease's feed is only reached by its own address.
"""

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path


def feed(version: str, repo: str, archive: str, signature: str, notes: str) -> dict:
    entry = {
        "signature": signature.strip(),
        "url": f"https://github.com/{repo}/releases/download/v{version}/{archive}",
    }
    return {
        "version": version,
        "notes": notes,
        "pub_date": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        # The plugin looks for `<os>-<arch>-<bundle>` first, then `<os>-<arch>`.
        "platforms": {"darwin-aarch64": entry, "darwin-aarch64-app": entry},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("version")
    parser.add_argument("repo")
    parser.add_argument("archive", type=Path)
    parser.add_argument("signature", type=Path)
    parser.add_argument("--notes", type=Path)
    args = parser.parse_args()
    notes = args.notes.read_text() if args.notes else ""
    document = feed(args.version, args.repo, args.archive.name, args.signature.read_text(), notes)
    json.dump(document, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
