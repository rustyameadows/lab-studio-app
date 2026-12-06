#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

if ! /usr/bin/xcodebuild -version >/dev/null 2>&1; then
    printf '%s\n' 'Select full Xcode 26 or later in Xcode Settings → Locations before running the native UI smoke test.' >&2
    exit 2
fi

if ! simulator_sdk=$(/usr/bin/xcrun --sdk iphonesimulator --show-sdk-path 2>/dev/null) || [[ ! -d "$simulator_sdk" ]]; then
    printf '%s\n' 'The selected Xcode has no iOS Simulator SDK. Install iOS platform support in Xcode before running this test.' >&2
    exit 2
fi

if ! /usr/bin/xcrun --find simctl >/dev/null 2>&1; then
    printf '%s\n' 'The selected Xcode cannot find simctl. Complete its iOS Simulator setup before running this test.' >&2
    exit 2
fi

# Check the language features and the same minimum iOS target used by the app.
compiler_cache=$(mktemp -d "${TMPDIR:-/tmp}/lab-studio-swift-preflight.XXXXXXXX")
trap 'rm -rf "$compiler_cache"' EXIT
if ! /usr/bin/xcrun --sdk iphonesimulator swiftc -sdk "$simulator_sdk" \
    -target "$(uname -m)-apple-ios17.0-simulator" -swift-version 6 -default-isolation MainActor \
    -module-cache-path "$compiler_cache" -typecheck - >/dev/null 2>&1 <<'SWIFT'
import Foundation

nonisolated enum StudioSmokeCompiler {
    @concurrent static func sample() async -> UUID { UUID() }
}
SWIFT
then
    printf '%s\n' 'The selected toolchain cannot typecheck Swift 6.2 code for the iOS 17 simulator. Use Xcode 26 or later with iOS platform support.' >&2
    exit 2
fi
rm -rf "$compiler_cache"
trap - EXIT

python=${LAB_STUDIO_PYTHON:-.venv/bin/python}
if ! "$python" -B -c 'import manifold3d, numpy, paho.mqtt.client' >/dev/null 2>&1; then
    printf '%s\n' 'Install the Python requirements in .venv or set LAB_STUDIO_PYTHON to an environment with the studio dependencies.' >&2
    exit 2
fi

runtime=${LAB_STUDIO_SIM_RUNTIME:-}
if [[ -z "$runtime" ]]; then
    runtime=$(/usr/bin/xcrun simctl list runtimes -j | "$python" -B -c '
import json, sys
entries = json.load(sys.stdin)["runtimes"]
ios = [item for item in entries if item.get("isAvailable") and ".iOS-" in item["identifier"]]
version = lambda item: tuple(int(part) for part in item["version"].split("."))
supported = [item for item in ios if version(item)[0] >= 17]
if supported:
    print(max(supported, key=version)["identifier"])
')
fi
if [[ -z "$runtime" ]]; then
    printf '%s\n' 'Install an iOS Simulator runtime in Xcode or set LAB_STUDIO_SIM_RUNTIME to an installed runtime identifier.' >&2
    exit 2
fi

device_type=${LAB_STUDIO_SIM_DEVICE_TYPE:-com.apple.CoreSimulator.SimDeviceType.iPhone-15}
results=$(mktemp -d "${TMPDIR:-/tmp}/lab-studio-ui-smoke.XXXXXXXX")
backend_tmp="$results/backend-tmp"
backend_log="$results/demo.log"
demo_pid=""
device=""

cleanup() {
    local status=$?
    trap - EXIT
    if [[ -n "$demo_pid" ]]; then
        kill -TERM "$demo_pid" 2>/dev/null || true
        wait "$demo_pid" 2>/dev/null || true
    fi
    if [[ -n "$device" ]]; then
        /usr/bin/xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
        /usr/bin/xcrun simctl delete "$device" >/dev/null 2>&1 || true
    fi
    rm -rf "$backend_tmp"
    printf 'UI smoke results and demo log: %s\n' "$results"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Use a fresh simulator without opening or changing any existing device.
device=$(/usr/bin/xcrun simctl create 'Lab Studio UI Smoke' "$device_type" "$runtime")
/usr/bin/xcrun simctl bootstatus "$device" -b

mkdir -p "$backend_tmp"
TMPDIR="$backend_tmp" "$python" -B -m labstudio.phone_demo --listen 127.0.0.1 --port 0 > "$backend_log" 2>&1 &
demo_pid=$!
ready=0
demo_url=""
for ((attempt = 0; attempt < 120; attempt++)); do
    if ! kill -0 "$demo_pid" 2>/dev/null; then break; fi
    # Use the loopback port printed by this process, never a previously running demo.
    demo_url=$(/usr/bin/sed -nE 's#^Lab Studio iPhone demo at (http://127\.0\.0\.1:[0-9]{1,5})/ \(restart to reset\)$#\1#p' "$backend_log")
    if [[ -n "$demo_url" ]] &&
        /usr/bin/curl -fsS --noproxy '*' --max-time 1 "$demo_url/api/v1/health" 2>/dev/null |
        "$python" -B -c 'import json, sys; health = json.load(sys.stdin); sys.exit(0 if health.get("demo") is True else 1)' 2>/dev/null; then
        ready=1
        break
    fi
    sleep 0.25
done
if [[ "$ready" != 1 ]]; then
    printf '%s\n' 'Could not start the isolated demo on loopback.' >&2
    cat "$backend_log" >&2
    exit 1
fi

printer_route=$(
    /usr/bin/curl -fsS --noproxy '*' --max-time 5 "$demo_url/api/v1/sync/snapshot" |
    "$python" -B -c '
import json, sys, uuid
snapshot = json.load(sys.stdin)
studio = uuid.UUID(snapshot["studio_id"])
printer = next(device for device in snapshot["collections"]["devices"] if device["name"] == "P2S")
record_id = int(printer["id"])
print(f"labstudio://printer/{studio}/{record_id}")
'
)

# Xcode removes the TEST_RUNNER_ prefix when starting the XCTest process.
TEST_RUNNER_LAB_STUDIO_UI_TEST_DEMO_URL="$demo_url" \
TEST_RUNNER_LAB_STUDIO_UI_TEST_PRINTER_URL="$printer_route" /usr/bin/xcodebuild test \
    -project iOS/LabStudio.xcodeproj \
    -scheme LabStudio \
    -destination "platform=iOS Simulator,id=$device" \
    -testLanguage en -testRegion US \
    -parallel-testing-enabled NO \
    -derivedDataPath "$results/DerivedData" \
    -resultBundlePath "$results/LabStudio.xcresult"

group=group.io.github.rustyameadows.LabStudio.iphone.simulator
container=$(/usr/bin/xcrun simctl get_app_container "$device" io.github.rustyameadows.LabStudio.iphone "$group")
"$python" -B -c '
import json
import sys
from pathlib import Path

snapshot = Path(sys.argv[1]) / "studio-widget-snapshot.json"
if not snapshot.is_file():
    sys.exit("Lab Studio did not publish a widget snapshot to its Simulator App Group.")
entry = json.loads(snapshot.read_bytes())
if entry.get("isDemo") is not True or entry.get("filamentCount", 0) < 12:
    sys.exit("The shared widget snapshot did not contain the disposable Studio library.")
if {printer["name"] for printer in entry.get("printers", [])} != {"P1S", "P2S"}:
    sys.exit("The shared widget snapshot did not include both selectable demo printers.")
print("Verified the Studio widget snapshot in the Simulator App Group.")
' "$container"
