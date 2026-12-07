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

if [[ $(/usr/bin/uname -s) != Darwin || $(/usr/bin/uname -m) != arm64 ]]; then
    printf 'Build Lab Studio on an Apple silicon Mac.\n' >&2
    exit 1
fi

update_channel=${LAB_STUDIO_UPDATE_CHANNEL:-}
sparkle_key=${LAB_STUDIO_SPARKLE_PUBLIC_KEY:-}
release_version=${LAB_STUDIO_RELEASE_VERSION:-}
build_number=${LAB_STUDIO_BUILD_NUMBER:-}
sign_identity=${LAB_STUDIO_SIGN_IDENTITY:-}
source_revision=$(/usr/bin/git -C "$repo_dir" rev-parse HEAD 2>/dev/null || true)
release=false
signing=(--force --sign - --timestamp=none)
if [[ -n "$update_channel$sparkle_key$release_version$build_number$sign_identity" ]]; then
    release=true
    if [[ -z "$update_channel" || -z "$sparkle_key" || -z "$release_version" || -z "$build_number" || -z "$sign_identity" ]]; then
        printf '%s\n' 'Release builds require LAB_STUDIO_UPDATE_CHANNEL, LAB_STUDIO_SPARKLE_PUBLIC_KEY, LAB_STUDIO_RELEASE_VERSION, LAB_STUDIO_BUILD_NUMBER, and LAB_STUDIO_SIGN_IDENTITY.' >&2
        exit 2
    fi
    if [[ "$update_channel" != stable && "$update_channel" != beta ]]; then
        printf '%s\n' 'LAB_STUDIO_UPDATE_CHANNEL must be stable or beta.' >&2
        exit 2
    fi
    if [[ ! "$sparkle_key" =~ ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$ ]]; then
        printf '%s\n' 'LAB_STUDIO_SPARKLE_PUBLIC_KEY must be a base64-encoded 32-byte EdDSA public key.' >&2
        exit 2
    fi
    if [[ ! "$release_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! "$build_number" =~ ^[1-9][0-9]*$ ]]; then
        printf '%s\n' 'Use a numeric major.minor.patch release version and a positive integer build number.' >&2
        exit 2
    fi
    if [[ "$sign_identity" != 'Developer ID Application: '* || -z "$source_revision" ]]; then
        printf '%s\n' 'Build a release from Git with a Developer ID Application signing identity.' >&2
        exit 2
    fi
    signing=(--force --sign "$sign_identity" --options runtime --timestamp)
fi

destination=${1:-"$cache/dist"}
mkdir -p "$cache" "$destination"
destination=$(cd "$destination" && pwd)
export CLANG_MODULE_CACHE_PATH="$cache/clang-module-cache"
export SWIFTPM_MODULECACHE_OVERRIDE="$cache/swift-module-cache"
swift_build=(/usr/bin/swift build --package-path "$repo_dir" --scratch-path "$cache/swift" \
    --cache-path "$cache/swift-cache" --config-path "$cache/swift-config" \
    --security-path "$cache/swift-security" --disable-sandbox --disable-keychain --disable-netrc \
    --disable-local-rpath -Xlinker -rpath -Xlinker '@executable_path/../Frameworks' -c release)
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
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Frameworks"
/usr/bin/install -m 755 "$swift_bin/LabStudio" "$app/Contents/MacOS/LabStudio"
plist="$app/Contents/Info.plist"
/usr/bin/install -m 644 "$script_dir/Info.plist" "$plist"
if [[ -n "$source_revision" ]]; then
    /usr/bin/plutil -insert LabStudioSourceRevision -string "${source_revision:0:7}" "$plist"
    /usr/bin/plutil -insert LabStudioEngineRevision -string "$source_revision" "$plist"
fi
if "$release"; then
    /usr/bin/plutil -replace CFBundleShortVersionString -string "$release_version" "$plist"
    /usr/bin/plutil -replace CFBundleVersion -string "$build_number" "$plist"
    /usr/bin/plutil -replace LabStudioSourceRevision -string "$source_revision" "$plist"
    /usr/bin/plutil -insert LabStudioUpdateChannel -string "$update_channel" "$plist"
    /usr/bin/plutil -insert SUFeedURL -string \
        "https://github.com/rustyameadows/lab-studio-app/releases/download/mac-$update_channel/appcast.xml" "$plist"
    /usr/bin/plutil -insert SUPublicEDKey -string "$sparkle_key" "$plist"
    /usr/bin/plutil -insert SUVerifyUpdateBeforeExtraction -bool YES "$plist"
    /usr/bin/plutil -insert SURequireSignedFeed -bool YES "$plist"
fi
/usr/bin/install -m 644 "$script_dir/LabStudio.icns" "$app/Contents/Resources/LabStudio.icns"
sparkle_framework="$app/Contents/Frameworks/Sparkle.framework"
/usr/bin/ditto --norsrc "$swift_bin/Sparkle.framework" "$sparkle_framework"
for bundle in "$swift_bin/"*.bundle; do
    if [[ -d "$bundle" ]]; then
        /bin/cp -RX "$bundle" "$app/Contents/Resources/"
    fi
done
engine="$app/Contents/Resources/StudioEngine"
"$script_dir/build-engine.sh" "$engine"

/usr/bin/plutil -lint "$plist"
/usr/bin/xattr -cr "$app"

sign() { /usr/bin/codesign "${signing[@]}" "$@"; }

# The engine lives in Resources, so sign its native binaries explicitly.
if "$release"; then
    while IFS= read -r -d '' engine_file; do
        if [[ "$engine_file" == "$engine/tools/bin/node" ]]; then
            sign --entitlements "$script_dir/NodeRelease.entitlements" "$engine_file"
        elif [[ $(/usr/bin/file -b "$engine_file") == *Mach-O* ]]; then
            sign "$engine_file"
        fi
    done < <(/usr/bin/find "$engine" -type f \( -perm -100 -o -name '*.so' -o -name '*.dylib' -o -name '*.node' \) -print0)
fi

# Sparkle's framework seal includes its separately signed helpers.
sparkle_version="$sparkle_framework/Versions/B"
for service in "$sparkle_version/"XPCServices/*.xpc; do
    if [[ -d "$service" ]]; then sign --preserve-metadata=entitlements "$service"; fi
done
sign "$sparkle_version/Autoupdate"
sign "$sparkle_version/Updater.app"
sign "$sparkle_version"
sign "$app"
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
