#!/bin/sh
# The Linux desktop app: an AppImage with the golem tree inside, and the same files as a tar.gz. The release and
# the desktop CI job call it (release.yml job app-linux, ci.yml job desktop-linux). Run it on Ubuntu 22.04:
# an AppImage carries what it builds against, so the oldest base runs on the most systems.
#
#   sh scripts/package_app_linux.sh build <golem-tree> [version]      -> prints the AppImage's path
#   sh scripts/package_app_linux.sh tarball <Golem.AppImage> <out.tar.gz>
#   sh scripts/package_app_linux.sh check <Golem.AppImage> [version]  structure of the AppImage
#   sh scripts/package_app_linux.sh boot <Golem.AppImage>             starts it under xvfb for a while
#
# Nothing here needs FUSE: linuxdeploy and the AppImage run with APPIMAGE_EXTRACT_AND_RUN=1, and the files
# are read with --appimage-extract. The tar.gz is the extracted AppDir (run it with ./Golem/AppRun), for
# a computer without FUSE 2.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
desktop="$repo/apps/desktop"

export APPIMAGE_EXTRACT_AND_RUN=1
# linuxdeploy's own strip is too old for the newer ELF sections of Ubuntu 24.04 libraries.
export NO_STRIP=true

# The tree inside an extracted AppDir.
tree_in() {
  find "$1" -type d -name golem -path '*/usr/lib/*' | head -n 1
}

extract() {
  work=$(mktemp -d "${TMPDIR:-/tmp}/golem-appimage.XXXXXX")
  chmod +x "$1"
  (cd "$work" && "$1" --appimage-extract > /dev/null)
  echo "$work/squashfs-root"
}

case "${1:-}" in
  build)
    tree=${2:?usage: package_app_linux.sh build <golem-tree> [version]}
    version=${3:-}
    [ -x "$tree/bin/golem" ] || { echo "$tree is not a golem tree (no bin/golem)" >&2; exit 1; }
    dest="$desktop/src-tauri/golem"
    rm -rf "$dest/bin" "$dest/libexec"
    cp -R "$tree/bin" "$tree/libexec" "$dest/"
    # The tree says it is the app's, as the Mac's is by its path (ADR-066).
    mkdir -p "$dest/libexec"
    printf 'app\n' > "$dest/libexec/install-kind"
    config='{}'
    [ -z "$version" ] || config="{\"version\":\"$version\"}"
    (cd "$desktop" && pnpm tauri build --bundles appimage --config "$config" >&2)
    appimage=$(ls "$desktop"/src-tauri/target/release/bundle/appimage/*.AppImage | head -n 1)
    echo "$appimage"
    ;;

  tarball)
    appimage=${2:?usage: package_app_linux.sh tarball <Golem.AppImage> <out.tar.gz>}
    out=${3:?usage: package_app_linux.sh tarball <Golem.AppImage> <out.tar.gz>}
    root=$(extract "$appimage")
    stage=$(dirname "$root")
    mv "$root" "$stage/Golem"
    rm -f "$out"
    tar -czf "$out" -C "$stage" Golem
    rm -rf "$stage"
    echo "$out"
    ;;

  check)
    appimage=${2:?usage: package_app_linux.sh check <Golem.AppImage> [version]}
    version=${3:-}
    root=$(extract "$appimage")
    tree=$(tree_in "$root")
    [ -n "$tree" ] && [ -x "$tree/bin/golem" ] || { echo "no golem tree in $appimage" >&2; exit 1; }
    echo "tree: ${tree#"$root"/}"
    # The tray loads this library when it starts; an AppImage without it has no tray.
    if ! find "$root" -name 'libayatana-appindicator3.so*' | grep -q .; then
      echo "libayatana-appindicator3 is not inside the AppImage, so the tray would not show" >&2
      exit 1
    fi
    [ "$(cat "$tree/libexec/install-kind")" = app ] || { echo "the tree does not say it is the app's" >&2; exit 1; }
    [ -x "$root/AppRun" ] || { echo "no AppRun" >&2; exit 1; }
    if [ -n "$version" ]; then
      "$tree/bin/golem" --version | grep -qx "golem $version" || { echo "golem --version is not $version" >&2; exit 1; }
    fi
    # The bundled webview library: the app cannot show a window without it.
    find "$root" -name 'libwebkit2gtk-4.1.so*' | grep -q . || { echo "no WebKitGTK inside the AppImage" >&2; exit 1; }
    rm -rf "$(dirname "$root")"
    echo "checked $appimage"
    ;;

  boot)
    appimage=${2:?usage: package_app_linux.sh boot <Golem.AppImage>}
    chmod +x "$appimage"
    scratch=$(mktemp -d "${TMPDIR:-/tmp}/golem-boot.XXXXXX")
    export HOME="$scratch/home" GOLEM_HOME="$scratch/golem"
    mkdir -p "$HOME"
    unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME GOLEM_TREE
    # `--hidden` is the tray-only start: no window and no gateway. A crash in setup (the tray, the copy of the
    # tree) ends the process within seconds.
    log="$scratch/app.log"
    status=0
    timeout 120 xvfb-run -a dbus-run-session -- sh -c '
      "$0" --hidden > "$1" 2>&1 &
      pid=$!
      sleep 20
      if ! kill -0 "$pid" 2>/dev/null; then
        echo "the app ended on its own" >&2
        exit 1
      fi
      kill "$pid"
      sleep 2
      kill -9 "$pid" 2>/dev/null || true
    ' "$appimage" "$log" || status=$?
    if [ "$status" != 0 ]; then
      echo "the app did not stay up (status $status); what it printed:" >&2
      cat "$log" >&2 || true
      exit 1
    fi
    # An AppImage mounts itself somewhere new on every run, so it keeps its own copy of the tree for the
    # service. The tar.gz runs from a folder that stays.
    case "$appimage" in
      *.AppImage)
        copy="$HOME/.local/share/dev.heygolem.desktop/tree"
        [ -x "$copy/bin/golem" ] || { echo "the app made no copy of the golem tree at $copy" >&2; exit 1; }
        echo "the app ran, and kept its tree at $copy"
        ;;
      *) echo "the app ran" ;;
    esac
    rm -rf "$scratch"
    ;;

  *)
    echo "usage: package_app_linux.sh build|tarball|check|boot ..." >&2
    exit 2
    ;;
esac
