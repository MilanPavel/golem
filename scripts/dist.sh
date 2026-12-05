#!/bin/sh
# Build a relocatable tree: dist/golem-<version>-<os>-<arch>/.
# libexec/golem-daemon is a PyInstaller one-folder build. bin/golem is the compiled CLI.
# GOLEM_SIGN_IDENTITY (and GOLEM_SIGN_KEYCHAIN) sign it with a certificate; unset is ad-hoc.
# GOLEM_SIGN_HARDENED=1 adds the hardened runtime and a timestamp, for Developer ID.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$root"

version=$(sh "$root/scripts/version.sh")
os=$(uname -s)
case "$os" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW* | MSYS* | CYGWIN*) os=windows ;;
  *) os=$(printf '%s' "$os" | tr '[:upper:]' '[:lower:]') ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) arch=$(uname -m) ;;
esac

dest="$root/dist/golem-${version}-${os}-${arch}"
build_file="$root/packages/daemon/golem/_build.py"

gen_assets="$root/packages/gateway/src/bun/gen-assets.ts"

cleanup() {
  rm -f "$build_file"
  # Put the committed stub back, so a checkout is never left with the generated module.
  bun "$gen_assets" --stub 2>/dev/null || true
}
trap cleanup EXIT

rm -rf "$dest"
mkdir -p "$dest/bin"

VERSION="$version" BUILD_FILE="$build_file" python3 -c 'import os; from pathlib import Path; Path(os.environ["BUILD_FILE"]).write_text("VERSION = " + repr(os.environ["VERSION"]) + "\n")'

unset VIRTUAL_ENV
# _build.py is in the source tree for this run, so the frozen daemon reports the tag.
if [ -x "$root/.venv/bin/pyinstaller" ]; then
  "$root/.venv/bin/pyinstaller" \
    --noconfirm \
    --distpath "$dest/libexec" \
    --workpath "$root/dist/.pyinstaller" \
    "$root/packages/daemon/golem-daemon.spec"
else
  uv run pyinstaller \
    --noconfirm \
    --distpath "$dest/libexec" \
    --workpath "$root/dist/.pyinstaller" \
    "$root/packages/daemon/golem-daemon.spec"
fi
rm -rf "$root/dist/.pyinstaller"

# The bundled skills sit next to the daemon, where golem/skills/bundled.py looks for them.
cp -R "$root/skills" "$dest/libexec/golem-daemon/skills"

if ! command -v bun >/dev/null 2>&1; then
  printf '%s\n' "bun is required to compile bin/golem" >&2
  exit 1
fi
# A JSON string, so `bun build --define` inlines the git tag into GOLEM_VERSION.
define_value=$(printf '%s' "$version" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')
# Build the web page, then embed its files in bin/golem. The cleanup trap restores the stub.
pnpm --filter @golem/web build
bun "$gen_assets" "$root/packages/web/dist"
bun build "$root/packages/cli/src/main.ts" \
  --compile \
  --outfile "$dest/bin/golem" \
  --define "GOLEM_VERSION=${define_value}"

if [ "$os" = darwin ]; then
  python3 "$root/scripts/sign_dist.py" sign "$dest" >&2
fi

printf '%s\n' "$dest"
