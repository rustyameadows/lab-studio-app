#!/bin/bash
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
repo_dir=$(dirname "$script_dir")
cache="$script_dir/.build"
zip=false
if [[ ${1:-} == --zip ]]; then
    zip=true
    shift
fi
if [[ $# -gt 1 ]]; then
    printf 'Usage: %s [--zip] [output-directory]\n' "$0" >&2
    exit 2
fi
destination=${1:-"$cache/dist"}
mkdir -p "$cache" "$destination"
destination=$(cd "$destination" && pwd)

if [[ $(/usr/bin/uname -s) != Darwin || $(/usr/bin/uname -m) != arm64 ]]; then
    printf 'Build Lab Studio on an Apple silicon Mac.\n' >&2
    exit 1
fi

export CLANG_MODULE_CACHE_PATH="$cache/clang-module-cache"
export SWIFTPM_MODULECACHE_OVERRIDE="$cache/swift-module-cache"
swift_build=(/usr/bin/swift build --package-path "$repo_dir" --scratch-path "$cache/swift" \
    --cache-path "$cache/swift-cache" --config-path "$cache/swift-config" \
    --security-path "$cache/swift-security" --disable-sandbox -c release)
"${swift_build[@]}" --product LabStudio
swift_bin=$("${swift_build[@]}" --show-bin-path)

stage=$(/usr/bin/mktemp -d /private/tmp/lab-studio-build.XXXXXXXX)
publication=""
cleanup() {
    /bin/rm -rf -- "$stage"
    if [[ -n "$publication" ]]; then /bin/rm -rf -- "$publication"; fi
}
trap cleanup EXIT
app="$stage/Lab Studio.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
/usr/bin/install -m 755 "$swift_bin/LabStudio" "$app/Contents/MacOS/LabStudio"
/usr/bin/install -m 644 "$script_dir/Info.plist" "$app/Contents/Info.plist"
if source_revision=$(/usr/bin/git -C "$repo_dir" rev-parse --short HEAD 2>/dev/null); then
    /usr/bin/plutil -insert LabStudioSourceRevision -string "$source_revision" "$app/Contents/Info.plist"
fi
/usr/bin/install -m 644 "$script_dir/LabStudio.icns" "$app/Contents/Resources/LabStudio.icns"
for bundle in "$swift_bin/"*.bundle; do
    if [[ -d "$bundle" ]]; then
        /bin/cp -RX "$bundle" "$app/Contents/Resources/"
    fi
done
"$script_dir/build-engine.sh" "$app/Contents/Resources/StudioEngine"

/usr/bin/plutil -lint "$app/Contents/Info.plist"
/usr/bin/xattr -cr "$app"
/usr/bin/codesign --force --deep --sign - "$app"
/usr/bin/codesign --verify --deep --strict "$app"

publication=$(/usr/bin/mktemp -d "$destination/.lab-studio.XXXXXXXX")
if "$zip"; then
    name='Lab Studio-macOS-arm64.zip'
    /usr/bin/ditto -c -k --norsrc --keepParent "$app" "$publication/$name"
else
    name='Lab Studio.app'
    /bin/cp -RX "$app" "$publication/"
fi
target="$destination/$name"
if [[ -e "$target" ]]; then
    /bin/mv -- "$target" "$publication/previous"
fi
if ! /bin/mv -- "$publication/$name" "$target"; then
    if [[ -e "$publication/previous" ]]; then
        /bin/mv -- "$publication/previous" "$target"
    fi
    exit 1
fi
printf '%s\n' "$target"
