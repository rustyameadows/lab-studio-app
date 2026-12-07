#!/bin/bash
set -euo pipefail

usage() {
    cat <<'USAGE'
Usage: macOS/prepare-update.sh APP RELEASE_TAG OUTPUT_DIRECTORY (--initial | --previous-appcast FILE)

APP is the Developer ID-signed, notarized and stapled Lab Studio.app.
RELEASE_TAG is the GitHub release tag for the versioned ZIP.
Use --initial for a new feed or supply the current signed appcast for this channel.
OUTPUT_DIRECTORY must not exist.

Set LAB_STUDIO_SPARKLE_TOOLS to the bin directory from the pinned Sparkle release.
Signing uses the Sparkle Keychain key unless LAB_STUDIO_SPARKLE_PRIVATE_KEY_FILE
points to an exported key. Set LAB_STUDIO_SPARKLE_KEY_ACCOUNT to use a named key.
The script prepares the ZIP and appcast locally. It does not upload them.
USAGE
}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

if [[ $# -eq 1 && $1 == --help ]]; then
    usage
    exit 0
fi
if [[ $# -lt 4 || $# -gt 5 ]]; then
    usage >&2
    exit 2
fi

app=$1
tag=$2
output=$3
previous=""
case $4 in
    --initial) [[ $# -eq 4 ]] || fail '--initial takes no value.' ;;
    --previous-appcast)
        [[ $# -eq 5 && -f $5 ]] || fail 'Provide the current signed appcast file.'
        previous=$5
        ;;
    *) usage >&2; exit 2 ;;
esac

[[ $tag =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ && $tag != mac-stable && $tag != mac-beta ]] ||
    fail 'Use a versioned GitHub release tag distinct from the feed tags.'
[[ -d "$app" ]] || fail 'Choose the built Lab Studio.app.'
app=$(cd -- "$app" && pwd -P)
[[ ${app##*/} == 'Lab Studio.app' ]] || fail 'Choose the built Lab Studio.app.'
[[ ! -e "$output" && ! -L "$output" ]] || fail 'Choose a new output directory.'
output_parent=$(dirname -- "$output")
[[ -d "$output_parent" ]] || fail 'Create the parent of the output directory first.'

tools=${LAB_STUDIO_SPARKLE_TOOLS:-}
[[ -n "$tools" && -x "$tools/generate_appcast" && -x "$tools/sign_update" ]] ||
    fail 'Set LAB_STUDIO_SPARKLE_TOOLS to the official Sparkle release bin directory.'
signing_key=(--account "${LAB_STUDIO_SPARKLE_KEY_ACCOUNT:-ed25519}")
if [[ -n ${LAB_STUDIO_SPARKLE_PRIVATE_KEY_FILE:-} ]]; then
    [[ -f "$LAB_STUDIO_SPARKLE_PRIVATE_KEY_FILE" ]] || fail 'The Sparkle signing key file does not exist.'
    signing_key=(--ed-key-file "$LAB_STUDIO_SPARKLE_PRIVATE_KEY_FILE")
fi

plist="$app/Contents/Info.plist"
bundle=$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$plist")
[[ "$bundle" == io.github.rustyameadows.LabStudio ]] || fail 'Unexpected app bundle identifier.'
base=https://github.com/rustyameadows/lab-studio-app/releases/download
feed=$(/usr/bin/plutil -extract SUFeedURL raw -o - "$plist")
case $feed in
    "$base/mac-stable/appcast.xml") channel=stable ;;
    "$base/mac-beta/appcast.xml") channel=beta ;;
    *) fail 'Build the app with the GitHub Releases stable or beta feed.' ;;
esac

build=$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$plist")
key=$(/usr/bin/plutil -extract SUPublicEDKey raw -o - "$plist")
signed_feed=$(/usr/bin/plutil -extract SURequireSignedFeed raw -o - "$plist")
verify_before_extraction=$(/usr/bin/plutil -extract SUVerifyUpdateBeforeExtraction raw -o - "$plist")
[[ $build =~ ^[1-9][0-9]*$ ]] || fail 'Use a positive integer macOS build number.'
[[ $key =~ ^[A-Za-z0-9+/]{43}=$ && $signed_feed == true && $verify_before_extraction == true ]] ||
    fail 'Build the app with a Sparkle public key and signature verification enabled.'

# Check the actual signature and attached Apple ticket before archiving.
developer_id='anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
/usr/bin/codesign --verify --deep --strict -R "=$developer_id" "$app"
signature=$(/usr/bin/codesign -d --verbose=4 "$app" 2>&1)
[[ $signature =~ flags=[^\(]*\([^\)]*runtime ]] || fail 'Enable the hardened runtime when signing the app.'
/usr/bin/xcrun stapler validate -q "$app"

staging=$(/usr/bin/mktemp -d "$output_parent/.lab-studio-update.XXXXXXXX")
trap '/bin/rm -rf -- "$staging"' EXIT
appcast="$staging/appcast.xml"
prior_copy=""
if [[ -n "$previous" ]]; then
    prior_copy="$staging/previous.xml"
    /bin/cp -- "$previous" "$prior_copy"
    "$tools/sign_update" "${signing_key[@]}" --verify "$prior_copy"
    /bin/cp "$prior_copy" "$appcast"
fi

archive="Lab-Studio-macOS-$channel-$build-arm64.zip"
download_prefix="$base/$tag/"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$app" "$staging/$archive"
"$tools/generate_appcast" "${signing_key[@]}" --maximum-versions 0 --maximum-deltas 0 \
    --download-url-prefix "$download_prefix" "$staging"

# Confirm the tool emitted a signed item for the key embedded in the new app
# and kept each old release URL and signature under the same channel.
archive_signature=$(/usr/bin/python3 - "$prior_copy" "$appcast" "$download_prefix$archive" "$staging/$archive" "$base" "$channel" "$build" <<'PY'
import base64
import binascii
from pathlib import Path
import re
import sys
from xml.etree import ElementTree

prior, current, url, archive, base, channel, build = sys.argv[1:]
sparkle = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"
archive_url = re.compile(
    re.escape(base) + r"/([A-Za-z0-9][A-Za-z0-9._-]{0,127})/Lab-Studio-macOS-"
    + re.escape(channel) + r"-([1-9][0-9]*)-arm64\.zip"
)

def signature_is_valid_shape(value):
    try:
        return len(base64.b64decode(value, validate=True)) == 64
    except (binascii.Error, ValueError):
        return False

def releases(path):
    rss = ElementTree.parse(path).getroot()
    history = {}
    for item in rss.findall("./channel/item"):
        version = item.findtext(sparkle + "version", "")
        enclosure = item.find("enclosure")
        if enclosure is None:
            raise ValueError("Each release must contain a downloadable archive.")
        download = enclosure.get("url", "")
        match = archive_url.fullmatch(download)
        if not match or match[1] in ("mac-stable", "mac-beta") or match[2] != version:
            raise ValueError("The appcast contains an archive from a different channel or build.")
        signature = enclosure.get(sparkle + "edSignature", "")
        length = int(enclosure.get("length", "0"))
        if not signature_is_valid_shape(signature) or length <= 0:
            raise ValueError("The appcast contains an unsigned archive. Check that the signing key matches SUPublicEDKey.")
        notes = item.find(sparkle + "releaseNotesLink")
        if notes is not None and (not signature_is_valid_shape(notes.get(sparkle + "edSignature", ""))
                                  or not notes.get(sparkle + "length", "").isdecimal()):
            raise ValueError("External release notes need a Sparkle signature.")
        number = int(version)
        if number in history:
            raise ValueError("Duplicate build number in the appcast.")
        history[number] = (download, length, signature)
    return history

try:
    old = releases(prior) if prior else {}
    new = releases(current)
    number = int(build)
    if old and number <= max(old):
        raise ValueError("The macOS build number must increase.")
    if any(item[0].rsplit("/", 1)[0] == url.rsplit("/", 1)[0] for item in old.values()):
        raise ValueError("Use a new release tag for this build.")
    if set(new) != {*old, number} or any(new[build] != item for build, item in old.items()):
        raise ValueError("The new appcast must retain every previous release in this channel.")
    download, length, signature = new[number]
    if download != url or length != Path(archive).stat().st_size:
        raise ValueError("The new appcast entry does not match the archived build.")
except (ValueError, OSError, ElementTree.ParseError) as error:
    sys.exit(str(error))

print(signature)
PY
)
"$tools/sign_update" "${signing_key[@]}" --verify "$staging/$archive" "$archive_signature"
"$tools/sign_update" "${signing_key[@]}" "$appcast"
"$tools/sign_update" "${signing_key[@]}" --verify "$appcast"

/bin/mkdir -- "$output"
/bin/mv -- "$staging/$archive" "$appcast" "$output/"
printf '%s\n' "$output/$archive" "$output/appcast.xml"
