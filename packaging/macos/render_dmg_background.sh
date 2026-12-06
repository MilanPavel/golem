#!/bin/sh
# Render dmg-background.html to dmg-background.tiff (600x400 at 72 dpi and 1200x800 at 144 dpi in one file,
# which is what Finder reads for a Retina window). Needs Google Chrome and network (the font). Commit the TIFF.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
chrome=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/golem-dmgbg.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
for scale in 1 2; do
  "$chrome" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=$scale \
    --window-size=600,400 --virtual-time-budget=8000 --screenshot="$tmp/bg$scale.png" "file://$here/dmg-background.html" >/dev/null 2>&1
done
sips -s dpiWidth 72 -s dpiHeight 72 "$tmp/bg1.png" >/dev/null
sips -s dpiWidth 144 -s dpiHeight 144 "$tmp/bg2.png" >/dev/null
tiffutil -cathidpicheck "$tmp/bg1.png" "$tmp/bg2.png" -out "$here/dmg-background.tiff"
echo "$here/dmg-background.tiff"
