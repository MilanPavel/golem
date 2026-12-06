#!/bin/sh
# Sign Golem.app and put it in a DMG. The release calls both steps (release.yml, job build).
#
#   sh scripts/package_app.sh sign <Golem.app>
#   sh scripts/package_app.sh dmg <Golem.app> <out.dmg>
#
# `sign` signs only the bundle. The golem tree inside, Contents/Resources/golem, is the
# release tree byte for byte, so `just dist` signed it already: libraries first, then bin/golem
# with packaging/macos/golem.entitlements. It is checked, not signed again. The app's own
# executable is a plain Tauri shell that needs no entitlement: its web view is WebKit's,
# in WebKit's own processes.
#
# The identity is GOLEM_SIGN_IDENTITY (default `-`, ad-hoc), narrowed to GOLEM_SIGN_KEYCHAIN.
# With GOLEM_SIGN_HARDENED=1 (a Developer ID release) the app also gets the hardened runtime and
# Apple's timestamp, and `dmg` signs the DMG. Notarizing and stapling the DMG come after, in
# the workflow (scripts/notarize.sh, xcrun stapler), because they need the API key.
set -eu

identity=${GOLEM_SIGN_IDENTITY:--}
hardened=${GOLEM_SIGN_HARDENED:-}
here=$(cd "$(dirname "$0")" && pwd)

# codesign options shared by the app and the DMG.
sign_options() {
  if [ "$hardened" = 1 ]; then
    printf '%s\n' --options runtime --timestamp
  else
    printf '%s\n' --timestamp=none
  fi
}

codesign_once() {
  if [ -n "${GOLEM_SIGN_KEYCHAIN:-}" ]; then
    # shellcheck disable=SC2046
    codesign --force $(sign_options) --sign "$identity" --keychain "$GOLEM_SIGN_KEYCHAIN" "$1"
  else
    # shellcheck disable=SC2046
    codesign --force $(sign_options) --sign "$identity" "$1"
  fi
}

# Apple's timestamp server sometimes does not answer: try again with a growing pause.
codesign_item() {
  pause=1
  for try in 1 2 3 4 5; do
    if err=$(codesign_once "$1" 2>&1); then
      [ -z "$err" ] || printf '%s\n' "$err" >&2
      return 0
    fi
    printf '%s\n' "$err" >&2
    case "$err" in *[Tt]imestamp*) ;; *) return 1 ;; esac
    [ "$try" = 5 ] && return 1
    echo "no timestamp from Apple, trying again in ${pause}s" >&2
    sleep "$pause"
    pause=$((pause * 2))
  done
}

case "${1:-}" in
  sign)
    app=${2:?usage: package_app.sh sign <Golem.app>}
    [ -d "$app/Contents/Resources/golem" ] || { echo "no golem tree in $app" >&2; exit 1; }
    if [ "$hardened" = 1 ] && [ "$identity" = "-" ]; then
      echo "GOLEM_SIGN_HARDENED=1 needs a real GOLEM_SIGN_IDENTITY" >&2
      exit 1
    fi
    # The inner tree first: it must already carry the release signatures.
    python3 "$here/sign_dist.py" check "$app/Contents/Resources/golem"
    # Then the app. No --deep: it would sign the tree again and drop its entitlements.
    codesign_item "$app"
    codesign --verify --deep --strict "$app"
    echo "signed $app"
    ;;
  dmg)
    app=${2:?usage: package_app.sh dmg <Golem.app> <out.dmg>}
    out=${3:?usage: package_app.sh dmg <Golem.app> <out.dmg>}
    stage=$(mktemp -d "${TMPDIR:-/tmp}/golem-dmg.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    # ditto keeps the signature, the symlinks and the clones of the tree.
    ditto "$app" "$stage/Golem.app"
    ln -s /Applications "$stage/Applications"
    rm -f "$out"
    # ULMO (lzma) is the smallest and opens on macOS 10.15 and later; the app needs 13.
    hdiutil create -quiet -volname Golem -srcfolder "$stage" -fs HFS+ -format ULMO "$out"
    if [ "$hardened" = 1 ]; then
      codesign_item "$out"
    fi
    echo "$out"
    ;;
  *)
    echo "usage: package_app.sh sign <Golem.app> | dmg <Golem.app> <out.dmg>" >&2
    exit 2
    ;;
esac
