#!/bin/bash
set -euo pipefail

if [[ $(/usr/bin/uname -s) != Darwin || $(/usr/bin/uname -m) != arm64 ]]; then
    printf 'Build the bundled Lab Studio engine on an Apple silicon Mac.\n' >&2
    exit 1
fi

script_dir=$(cd "$(dirname "$0")" && pwd)
repo_dir=$(dirname "$script_dir")
destination=${1:?Provide the destination directory for the local engine.}
cache="$script_dir/.build"
python_name='cpython-3.13.18%2B20261124-aarch64-apple-darwin-install_only_stripped.tar.gz'
python_url="https://github.com/astral-sh/python-build-standalone/releases/download/20261124/$python_name"
python_sha='296f0903cccda15a5c9d3d8393cd2204718aeffd9b095a00f812d75c7b1c0967'
python_archive="$cache/python-arm64.tar.gz"
node_release='node-v24.23.0-darwin-arm64'
node_url="https://nodejs.org/dist/v24.23.0/$node_release.tar.xz"
node_sha='4826b81554389e505b393282725544a0dbf3604701d6a1f3701810632200c017'
node_archive="$cache/node-arm64.tar.xz"

mkdir -p "$cache"
checksum_ok() {
    [[ -f "$1" ]] && printf '%s  %s\n' "$2" "$1" | /usr/bin/shasum -a 256 -c >/dev/null
}

download_archive() {
    local archive=$1 url=$2 sha=$3 download
    if checksum_ok "$archive" "$sha"; then return; fi
    download=$(/usr/bin/mktemp "$cache/archive.XXXXXXXX")
    if ! /usr/bin/curl --fail --location --silent --show-error --retry 2 --output "$download" "$url" ||
       ! checksum_ok "$download" "$sha"; then
        /bin/rm -f -- "$download"
        return 1
    fi
    /bin/mv -f -- "$download" "$archive"
}

download_archive "$python_archive" "$python_url" "$python_sha"
download_archive "$node_archive" "$node_url" "$node_sha"

mkdir -p "$destination/labstudio" "$destination/examples/switchback" "$destination/tools"
/usr/bin/tar -xzf "$python_archive" -C "$destination"
/usr/bin/tar -xf "$node_archive" -C "$destination/tools" --strip-components=1 "$node_release/bin/node" "$node_release/LICENSE"
/usr/bin/install -m 755 "$script_dir/studio-engine" "$script_dir/studio-mcp" "$destination"
/usr/bin/install -m 644 "$script_dir/studio_engine.py" "$script_dir/studio_mcp.py" "$destination"
/usr/bin/install -m 644 "$repo_dir"/labstudio/*.py "$destination/labstudio"
/usr/bin/install -m 644 "$repo_dir/labstudio/bambu-printer-ca.pem" "$repo_dir/labstudio/spool-catalog.json" \
    "$repo_dir/labstudio/export_printer.mjs" "$repo_dir/labstudio/stock-object-blobs.json" "$destination/labstudio"
/bin/cp -RX "$repo_dir/labstudio/static" "$destination/labstudio/"
/bin/cp -RX "$repo_dir/labstudio/design_objects" "$destination/labstudio/"
/usr/bin/install -m 644 "$repo_dir/examples/switchback/Switchback.stl" \
    "$repo_dir/examples/switchback/Switchback.swatch.json" "$destination/examples/switchback"

"$destination/python/bin/python3" -I -m pip --disable-pip-version-check --cache-dir "$cache/pip" \
    install --only-binary=:all: --requirement "$repo_dir/requirements-printers.txt" \
    --requirement "$repo_dir/requirements-swatches.txt" --requirement "$repo_dir/requirements-mcp.txt" "numpy==2.5.5"
"$destination/python/bin/python3" -I -B -c 'import manifold3d, mcp, numpy, paho.mqtt.client, sqlite3, ssl'

# Rasterize the authored browser canvases at build time using the bundled Node
# release. The canvas tool and npm stay in the build cache.
canvas_version='0.1.100'
face_tools="$cache/reel-face-tools/$canvas_version"
native_canvas="$face_tools/node_modules/@napi-rs/canvas-darwin-arm64"
if [[ ! -f "$face_tools/node_modules/@napi-rs/canvas/package.json" || ! -f "$native_canvas/skia.darwin-arm64.node" ]]; then
    npm_tools="$cache/npm-tools"
    mkdir -p "$npm_tools" "$face_tools"
    /usr/bin/tar -xf "$node_archive" -C "$npm_tools" --strip-components=1 "$node_release/lib/node_modules/npm"
    "$destination/tools/bin/node" "$npm_tools/lib/node_modules/npm/bin/npm-cli.js" install \
        --prefix "$face_tools" --cache "$cache/npm-cache" --ignore-scripts --no-audit --no-fund \
        --save-exact "@napi-rs/canvas@$canvas_version"
fi
"$destination/tools/bin/node" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
    "$script_dir/build-reel-faces.mjs" "$face_tools" "$destination/reel-faces"
