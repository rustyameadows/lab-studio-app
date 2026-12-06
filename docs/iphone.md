# Lab Studio for iPhone

The iPhone app uses SwiftUI for the workspace and MetalKit for interactive models. The catalog supplies the same original reel geometry and artwork. The printer views use the P1S, P2S, and AMS models. Swatch, palette, and finish previews render the studio engine’s geometry, and the iPhone Share Sheet handles supported model exports.

| Workspace | iPhone workflows |
| --- | --- |
| Library | Reel gallery, shelf, color wheel, inventory search, catalog and package selection, label scans, print history, and printer loads |
| Palettes | Color proportions and filament roles, joined or separate Metal previews, and 3MF plate export |
| Bench | Print queue, editable swatch lettering with exact text preview, custom STL imports, stands, comparison plates, and batch exports |
| Studio | Parts inventory, surface recipes and printed samples, printer monitoring and AMS confirmation, print profiles, and backups |

The host prepares profile-based projects using its Bambu Studio installation. Composed printer GLB exports use Node.js 22.12 or newer on the host. The packaged desktop engine includes Node.js.

## Start an isolated studio for testing

Use Python 3.10 or later. In the repository, install the engine dependencies once and start the demo.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-printers.txt -r requirements-swatches.txt
.venv/bin/python -m labstudio.phone_demo
```

Use `127.0.0.1:18777` in an iPhone simulator on that Mac. To connect from a physical iPhone on the same private Wi-Fi, stop the loopback preview and run it again with your Mac's Wi-Fi IPv4 address.

```sh
.venv/bin/python -m labstudio.phone_demo --listen 192.168.1.20
```

Enter the address printed in the terminal. The launcher uses temporary records and simulated printer reports.

## Pair with an existing Studio

Enter the Studio's address if it already has trusted HTTPS. If Studio runs on loopback, start the gateway alongside it, or beside the Mac's existing SSH tunnel. Choose the port that already serves Studio on that machine, and substitute the private IPv4 address that your iPhone can reach.

```sh
.venv/bin/python -m labstudio.phone_gateway \
  --upstream-port 18765 --listen 192.168.1.20 --state "$HOME/.lab-studio-phone"
```

Port `18765` is the Mac tunnel in this example. Use `8765` when running the gateway directly alongside the Linux Studio on its default port. Omitting `--listen` binds only to loopback. The gateway prints a pairing code. Select **Pairing code** on the iPhone's connection screen and paste it there privately. To open this screen from an existing workspace, use **Studio → Connections**. The iPhone stores the credential in its device Keychain and pins the gateway's TLS certificate. Use the same private address, port, and state folder on restart to keep the pairing valid. Run the gateway on the private LAN.

The host owns Studio records and each iPhone keeps its own cached copy. Supported edits made offline replay when the iPhone reconnects. The sync screen shows edits needing conflict resolution and rejected drafts. Print and printer actions that need the host show their connection requirement.

## Install with Xcode

Open `iOS/LabStudio.xcodeproj` in Xcode 26 or later and select the **LabStudio** scheme. The target supports iOS 17 and later. Select an iPhone simulator or a connected iPhone. For a connected phone, use your Apple development team for **LabStudio** and **StudioWidgets**, choose compatible bundle identifiers, and run the app. Allow Local Network access if iOS asks when connecting to a Studio on your Wi-Fi.

The simulator uses a local App Group for widget data. On a physical iPhone, register one App Group with your signing team and use it in both targets. Set `LAB_STUDIO_APP_GROUP_IDENTIFIER` to that identifier and `LAB_STUDIO_APP_GROUP_ENTITLEMENTS` to `StudioAppGroup.entitlements` in both targets. The widget extension is embedded in the app. Open the connected app once so it can publish a dated snapshot for Home Screen and Lock Screen widgets. Shortcuts can open the library, bench, and devices.

The Devices screen can follow an active print in a Live Activity. Widgets and Live Activities use the printer's report timestamp to show when its status becomes stale. The iPhone build uses Files and the Share Sheet for exports, and Photos or the camera for filament labels and print photos.

## Local verification

With full Xcode and an installed iOS Simulator runtime, run the native UI smoke test from the repository.

```sh
tests/native/run-phone-ui-smoke.sh
```

The runner creates and removes a fresh simulator and starts a disposable demo on an automatically selected loopback port. It checks the connection, seeded library, color wheel, filament editor, and the native app routes used by widget links. It checks that the app wrote the demo library snapshot to the simulator App Group. Set `LAB_STUDIO_PYTHON` if the engine dependencies are outside `.venv`. The runner prints the folder containing its Xcode result bundle and demo log.

### Data layer smoke test

With the demo running on loopback, compile and run the native data layer smoke test on a Mac with the Swift Command Line Tools. It writes to the disposable demo.

```sh
swiftc -swift-version 6 -default-isolation MainActor \
  macOS/Sources/LabStudio/StudioAPI.swift iOS/LabStudio/StudioEndpoint.swift \
  iOS/LabStudio/PhoneStudio.swift tests/native/phone-workspace-smoke.swift \
  -o /tmp/lab-studio-phone-smoke
/tmp/lab-studio-phone-smoke 127.0.0.1:18777
```

To check private HTTPS pairing, offline replay, and conflict recovery against a disposable Studio, use the same engine environment with OpenSSL and Swift 6.2 or later.

```sh
.venv/bin/python tests/native/run-phone-pairing-smoke.py
```

The widget freshness check runs without a simulator.

```sh
swiftc -swift-version 6 -default-isolation MainActor iOS/Shared/StudioWidgetSnapshot.swift \
  tests/native/widget-freshness-smoke.swift -o /tmp/lab-studio-widget-smoke
/tmp/lab-studio-widget-smoke
```
