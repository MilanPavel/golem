#!/bin/sh
# The Linux desktop app: an AppImage with the golem tree inside, and the same files as a tar.gz. The release and
# the desktop CI job call it (release.yml job app-linux, ci.yml job desktop-linux). Run it on Ubuntu 22.04:
# an AppImage carries what it builds against, so the oldest base runs on the most systems.
#
#   sh scripts/package_app_linux.sh build <golem-tree> [version]      -> prints the AppImage's path
#   sh scripts/package_app_linux.sh tarball <Golem.AppImage> <out.tar.gz>
#   sh scripts/package_app_linux.sh check <Golem.AppImage> [version] [golem-tree]
#                                                                     structure of the AppImage; with the
#                                                                     tree, its files must be the tree's, byte for byte
#   sh scripts/package_app_linux.sh boot <Golem.AppImage>             starts it under xvfb for a while
#
# The tree is not in the AppImage while Tauri builds it. Tauri's linuxdeploy scans every ELF file in the AppDir,
# deploys libraries for it and sets the rpath of each with patchelf; that breaks golem's bun and PyInstaller
# executables (they carry payloads), and on arm64 it makes linuxdeploy fail. So `build` bundles a stand-in tree,
# extracts the AppImage, puts the real tree in (cp -a) and packs it again with a pinned appimagetool and the runtime
# Tauri used. The tree needs only glibc.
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
    # A stand-in: Tauri bundles golem/ as resources, and linuxdeploy must not see the real executables.
    cleanup_dest() { rm -rf "$dest/bin" "$dest/libexec"; }
    trap cleanup_dest EXIT
    cleanup_dest
    mkdir -p "$dest/bin" "$dest/libexec"
    printf '#!/bin/sh\necho "golem stand-in"\n' > "$dest/bin/golem"
    chmod +x "$dest/bin/golem"
    printf 'app\n' > "$dest/libexec/install-kind"
    config='{}'
    [ -z "$version" ] || config="{\"version\":\"$version\"}"
    (cd "$desktop" && pnpm tauri build --bundles appimage --config "$config" >&2)
    appimage=$(ls "$desktop"/src-tauri/target/release/bundle/appimage/*.AppImage | head -n 1)
    cleanup_dest

    # Put the real tree in, byte for byte.
    case "$(uname -m)" in
      x86_64) ARCH=x86_64 ;;
      aarch64 | arm64) ARCH=aarch64 ;;
      *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
    esac
    export ARCH
    chmod +x "$appimage"
    root=$(extract "$appimage")
    stage=$(dirname "$root")
    inside=$(tree_in "$root")
    [ -n "$inside" ] || { echo "no golem folder in the AppImage Tauri built" >&2; exit 1; }
    # appimagetool wants every folder readable by all users (linuxdeploy leaves some at 0700). Before the tree
    # goes in, so its own modes stay as they were.
    chmod -R a+rX "$root"
    rm -rf "$inside/bin" "$inside/libexec"
    cp -a "$tree/bin" "$tree/libexec" "$inside/"
    # The tree says it is the app's, as the Mac's is by its path (ADR-066).
    printf 'app\n' > "$inside/libexec/install-kind"

    # appimagetool, a pinned release with a pinned checksum.
    tools="$stage/tools"
    mkdir -p "$tools"
    case "$ARCH" in
      x86_64) packer_sha=46fdd785094c7f6e545b61afcfb0f3d98d8eab243f644b4b17698c01d06083d1 ;;
      aarch64) packer_sha=04f45ea45b5aa07bb2b071aed9dbf7a5185d3953b11b47358c1311f11ea94a96 ;;
    esac
    packer="$tools/appimagetool"
    curl -fsSL -o "$packer" "https://github.com/AppImage/appimagetool/releases/download/1.9.0/appimagetool-$ARCH.AppImage"
    echo "$packer_sha  $packer" | sha256sum -c - >&2 || { echo "appimagetool does not match its pinned checksum" >&2; exit 1; }
    chmod +x "$packer"
    echo "packing with $packer" >&2
    # The runtime of the AppImage Tauri made: everything before its squashfs.
    "$appimage" --appimage-offset | head -n 1 > "$tools/offset"
    head -c "$(cat "$tools/offset")" "$appimage" > "$tools/runtime"
    "$packer" --no-appstream --runtime-file "$tools/runtime" "$root" "$stage/Golem.AppImage" >&2
    chmod +x "$stage/Golem.AppImage"
    mv "$stage/Golem.AppImage" "$appimage"
    rm -rf "$stage"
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
    appimage=${2:?usage: package_app_linux.sh check <Golem.AppImage> [version] [golem-tree]}
    version=${3:-}
    want=${4:-}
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
    # The tree inside is the build's tree, byte for byte: no file missing, none extra, none changed, same modes.
    # (install-kind is the one file `build` writes.)
    if [ -n "$want" ]; then
      for part in bin libexec; do
        [ -d "$want/$part" ] || { echo "$want has no $part" >&2; exit 1; }
        diff -rq --no-dereference -x install-kind "$want/$part" "$tree/$part" >&2 \
          || { echo "the tree inside the AppImage is not the build's ($part)" >&2; exit 1; }
        (cd "$want/$part" && find . ! -type d ! -name install-kind -printf '%p %m %y\n' | LC_ALL=C sort) > "$root/modes.want"
        (cd "$tree/$part" && find . ! -type d ! -name install-kind -printf '%p %m %y\n' | LC_ALL=C sort) > "$root/modes.have"
        cmp -s "$root/modes.want" "$root/modes.have" || { diff "$root/modes.want" "$root/modes.have" >&2 || true; echo "file modes or types differ in $part" >&2; exit 1; }
      done
      echo "the tree inside is the build's, byte for byte"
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
