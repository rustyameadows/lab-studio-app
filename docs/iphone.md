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

Enter the address printed in the terminal. The launcher uses temporary records and simulated printer reports. Enter the trusted HTTPS origin of an existing studio to work on your own data. Loopback-only installations require a private HTTPS gateway for iPhone access.

## Install with Xcode

Open `iOS/LabStudio.xcodeproj` in Xcode 26 or later and select the **LabStudio** scheme. The target supports iOS 17 and later. Select an iPhone simulator or a connected iPhone. For a connected phone, use your Apple development team for **LabStudio** and **StudioWidgets**, choose compatible bundle identifiers, and run the app. Allow Local Network access if iOS asks when connecting to a demo.

To share fresh widget data, register one App Group with your signing team and use it in both targets. Set `LAB_STUDIO_APP_GROUP_IDENTIFIER` to that identifier and `LAB_STUDIO_APP_GROUP_ENTITLEMENTS` to `StudioAppGroup.entitlements` in both targets. The widget extension is embedded in the app. Open the connected app once so it can publish a dated snapshot for Home Screen and Lock Screen widgets. Shortcuts can open the library, bench, and devices.

The Devices screen can follow an active print in a Live Activity. The app updates it with the printer reports it receives. The activity shows when its last report becomes stale. The iPhone build uses Files and the Share Sheet for exports, and Photos or the camera for filament labels and print photos.

## Local verification

With the demo running on loopback, compile and run the native data layer smoke test on a Mac with the Swift Command Line Tools. It writes to the disposable demo.

```sh
swiftc -swift-version 6 -default-isolation MainActor \
  macOS/Sources/LabStudio/StudioAPI.swift iOS/LabStudio/StudioEndpoint.swift \
  iOS/LabStudio/PhoneStudio.swift tests/native/phone-workspace-smoke.swift \
  -o /tmp/lab-studio-phone-smoke
/tmp/lab-studio-phone-smoke 127.0.0.1:18777
```
