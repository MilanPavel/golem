#!/bin/sh
# Notarize a zip (or dmg) with Apple, and wait for the answer.
#   scripts/notarize.sh <file.zip>
# Needs an App Store Connect API key (a Team key, role Developer):
#   APPLE_API_KEY_ID           the key's ID
#   APPLE_API_ISSUER           the issuer ID shown above the keys
#   APPLE_API_KEY_P8_BASE64    the downloaded .p8 file, base64 encoded
# A bare Mach-O tree cannot be stapled. Notarize a zip of it: Gatekeeper then finds the
# ticket online, by the code hash of each file. To make the zip: ditto -c -k --keepParent <tree> <zip>.
set -eu

file=${1:-}
if [ -z "$file" ] || [ ! -f "$file" ]; then
  printf '%s\n' "usage: scripts/notarize.sh <file.zip>" >&2
  exit 2
fi

missing=""
[ -n "${APPLE_API_KEY_ID:-}" ] || missing="$missing APPLE_API_KEY_ID"
[ -n "${APPLE_API_ISSUER:-}" ] || missing="$missing APPLE_API_ISSUER"
[ -n "${APPLE_API_KEY_P8_BASE64:-}" ] || missing="$missing APPLE_API_KEY_P8_BASE64"
if [ -n "$missing" ]; then
  printf '%s\n' "notarization needs these set:$missing (docs/ops/release.md, Developer ID)" >&2
  exit 1
fi

key=$(mktemp "${TMPDIR:-/tmp}/golem-notary.XXXXXX")
log=$(mktemp "${TMPDIR:-/tmp}/golem-notary-log.XXXXXX")
trap 'rm -f "$key" "$log"' EXIT
printf '%s' "$APPLE_API_KEY_P8_BASE64" | base64 --decode > "$key"

# --wait returns when Apple has decided. A rejection exits non-zero, with the id to look up.
if ! xcrun notarytool submit "$file" \
  --key "$key" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" \
  --wait --output-format plist > "$log"; then
  cat "$log" >&2
  id=$(/usr/libexec/PlistBuddy -c 'Print :id' "$log" 2>/dev/null || true)
  if [ -n "$id" ]; then
    xcrun notarytool log "$id" --key "$key" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" >&2 || true
  fi
  exit 1
fi
status=$(/usr/libexec/PlistBuddy -c 'Print :status' "$log")
id=$(/usr/libexec/PlistBuddy -c 'Print :id' "$log")
if [ "$status" != "Accepted" ]; then
  printf '%s\n' "notarization $id: $status" >&2
  xcrun notarytool log "$id" --key "$key" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" >&2 || true
  exit 1
fi
printf '%s\n' "notarized $file: $id, $status"
