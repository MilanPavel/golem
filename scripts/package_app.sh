#!/bin/sh
# Sign Golem.app and put it in a DMG. The release calls both steps (release.yml, job build).
#
#   sh scripts/package_app.sh sign <Golem.app>
#   sh scripts/package_app.sh dmg <Golem.app> <out.dmg>
#
# `sign` signs only the bundle. The golem tree inside, Contents/Resources/golem, is the
# release tree byte for byte, so `just dist` signed it already: libraries first, then bin/golem
# with packaging/macos/golem.entitlements. It is checked, not signed again. The app's own
# executable is a Tauri shell whose web view is WebKit's, in WebKit's own processes; its one entitlement,
# packaging/macos/app.entitlements, is the microphone (dictation, with the usage texts in its Info.plist).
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

# codesign_once <path> [entitlements file]
codesign_once() {
  if [ -n "${2:-}" ]; then
    set -- "$1" --entitlements "$2"
  else
    set -- "$1"
  fi
  if [ -n "${GOLEM_SIGN_KEYCHAIN:-}" ]; then
    # shellcheck disable=SC2046
    codesign --force $(sign_options) --sign "$identity" --keychain "$GOLEM_SIGN_KEYCHAIN" "$@"
  else
    # shellcheck disable=SC2046
    codesign --force $(sign_options) --sign "$identity" "$@"
  fi
}

# Apple's timestamp server sometimes does not answer: try again with a growing pause.
codesign_item() {
  pause=1
  for try in 1 2 3 4 5; do
    if err=$(codesign_once "$1" "${2:-}" 2>&1); then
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
    codesign_item "$app" "$here/../packaging/macos/app.entitlements"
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
    rm -f "$out"
    # dmgbuild writes the window layout (.DS_Store) itself, so it needs no Finder and no GUI session, which a CI
    # runner has not. It is not in uv.lock (a build tool, not a dependency): GOLEM_DMGBUILD names a command, else
    # `dmgbuild` on the PATH, else uvx runs a pinned version. Format ULMO (lzma) and HFS+ are in dmg_settings.py.
    if [ -n "${GOLEM_DMGBUILD:-}" ]; then
      dmgbuild_cmd=$GOLEM_DMGBUILD
    elif command -v dmgbuild >/dev/null 2>&1; then
      dmgbuild_cmd=dmgbuild
    else
      dmgbuild_cmd="uvx --from dmgbuild==2.0.0 dmgbuild"
    fi
    # shellcheck disable=SC2086
    $dmgbuild_cmd -s "$here/../packaging/macos/dmg_settings.py" \
      -D app="$stage/Golem.app" -D background="$here/../packaging/macos/dmg-background.tiff" Golem "$out"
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
