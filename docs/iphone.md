# Lab Studio for iPhone

The iPhone app uses SwiftUI for the workspace and MetalKit for interactive models. The catalog supplies the same original reel geometry and artwork. The printer views use the P1S, P2S, and AMS models. Swatch, palette, and finish previews render the studio engine’s geometry, and the iPhone Share Sheet handles supported model exports.

Drag a reel to turn it. To record a spool load, touch and hold its Library card and choose **Load filament**. The picker shows each slot’s current assignment before you confirm. In the filament editor, take or choose a label photo to read its barcode and text on the iPhone. Review the attachment and choose which recognized details to use before saving.

Use **Catalog material** to relink a saved spool. Choose whether to apply a verified shade or the package and diameter. An exact product URL also offers saved filament details for reuse. The spool keeps its inventory and print history.

| Workspace | iPhone workflows |
| --- | --- |
| Home | Object Library, Palettes, Swatch Bench, Devices, Connections, and Studio tools |
| Design | Saved designs, object selection, STL import, region and finish editing, and Slice Preview |
| Materials | Filament and Surface libraries, original reel previews and color wheel, catalog lookup, label scans, print history, printer loads, and Spool Maker |
| Patterns | Saved repeat patterns, pattern collection, and layered finishes |

Home opens the Palettes and Swatch Bench workflows, including swatch lettering, stand layouts, STL import, and print exports. **Home → Studio tools** contains the Print Queue, parts inventory, print preferences, sync controls, widget status, and backups.

The host prepares profile-based projects using its Bambu Studio installation. Composed printer GLB exports use Node.js 22.12 or newer on the host. The packaged desktop engine includes Node.js.

Open **Design** to edit an object or a saved recipe with the native Metal viewport. Import STL files from Files. Use **Regions** to split or merge bands, set the cut height, and highlight or isolate a selection. **Finish** includes Layered Check profiles, saved patterns and their editable ink assignments. **Canvas** sets the background and toggles region outlines.

**Slice Preview** sends the current draft and a standard P1S or P2S profile or a saved print profile to the connected Studio. Install Bambu Studio and its printer presets on that Mac or Linux host. The iPhone displays the returned extrusion paths in Metal. Drag to orbit, pinch to zoom, and use **Camera** to snap to a face. Scrub the layer and toolpath, tap the layer number to jump, or play the whole toolpath, current layer, or a layer-by-layer buildup. Switch between **Build up** and **Single layer** while keeping the camera pose. The plate estimate reports time, filament weight, purge and prime-tower usage. Slice Preview leaves the draft and print queue untouched.

Use the iPhone Share Sheet to save or send an export. A connected Studio can also offer **Open in slicer on Studio host**. That action opens the prepared project on the host’s desktop using its installed slicer.

Stand Maker shows the measured size and occupied slots for the current preview before export. In **Surface library**, choose **Compare finishes** to select test plate finishes and choose the P1S or P2S standard process, a saved profile, or a portable 3MF.

An updated Studio adds **Spool maker** in the Library. Inspect both halves of a refill spool in Metal, then share the STL kit or lock test. **Studio → Print Queue** shows current, waiting, and historical jobs with printer filters. Open a job to see its preview and share its archived plate when available. Surface recipes can also edit the supported Basket Weave and Layered Check settings and show their assigned filament colors in the preview.

**Print Comparison** previews the actual lettering for each selected shape, including shortened or missing fields. In the Swatch Bench queue, **Mark as printed** moves to the next waiting spool.

Exports become available when the filament edits they depend on have synced. An updated Studio checks the reviewed filament revisions before preparing a swatch, a batch of swatches, or a palette plate. If another client changes a filament in the meantime, review the refreshed preview or queue before retrying.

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

On an updated Linux Studio, choose **Share Studio → Pair a device**. On the iPhone, open **Nearby**, select the Studio, and make sure the five digits match. Choose **Codes Match** on both devices.

To use a QR code, choose **Use QR code or invite link** on Linux, scan it with Camera, and tap **Connect** in Lab Studio. You can also paste the invite into the **Invite** tab. Lab Studio verifies the host before saving the connection and fetching its library. To switch Studios, use **Connections** in the Home toolbar.

Enter the Studio's address if it already has trusted HTTPS. To connect to an older Studio running on loopback, start the legacy gateway alongside it or beside the Mac's existing SSH tunnel. Choose the port that already serves Studio on that machine, and substitute the private IPv4 address that your iPhone can reach.

```sh
.venv/bin/python -m labstudio.phone_gateway \
  --upstream-port 18765 --listen 192.168.1.20 --state "$HOME/.lab-studio-phone"
```

Port `18765` is the Mac tunnel in this example. Use `8765` when running the gateway directly alongside the Linux Studio on its default port. Omitting `--listen` binds only to loopback. The legacy gateway prints a pairing code. Select **Invite** on the iPhone's connection screen and paste it there privately. To open this screen from an existing workspace, use **Studio → Connections**. The iPhone stores the credential in its device Keychain and pins the gateway's TLS certificate. Use the same private address, port, and state folder on restart to keep the pairing valid. Run the gateway on the private LAN.

The host owns Studio records and each iPhone keeps its own cached copy. On a host with sync support, supported edits made offline replay when the iPhone reconnects. The sync screen shows conflicts and rejected drafts. **Use my edit** applies the fields you changed to the current record and preserves unrelated edits from other clients. Open filament and finish details update when another client records print results. Recently viewed label photos, print histories, and surface samples are available offline, including their downloaded photos. Print and printer actions that need the host show their connection requirement.

Recently viewed swatches, palettes, stands, and surface previews can reopen in 3D offline when they match the saved Studio revision and preview settings. These display a **Saved preview** label.

If you move the same Studio to a new gateway address, pair it again with a code for that address. The iPhone recognizes the verified Studio ID and keeps the existing offline copy and queued edits.

If the same address starts serving a replacement Studio while edits are waiting, the iPhone asks which Studio to open. Pair the original Studio again to recover its pending edits, even if it has a new address.

On an upgraded host, retrying an unconfirmed print or surface sample from the same form can recover the original saved record. On older hosts, check the history before starting another record if the app reports an unconfirmed save.

### Upgrade an older Studio host

An older host with a working `/api/v1/health` can still use the gateway. If its `/api/v1/sync/changes` returns HTTP 404, the iPhone keeps a readable offline copy of its library and of print histories opened while connected. Pull to refresh an open filament detail to fetch its current history. Saving edits requires a connection until the host is upgraded.

Use the updated source to rehearse the upgrade on a copy before restarting the live host. Run these from the updated checkout with the engine dependencies installed. Substitute the live database path and a new location in a private directory.

```sh
.venv/bin/python -m labstudio.backup export /path/to/studio.sqlite3 /path/to/rehearsal.sqlite3
.venv/bin/python -m labstudio serve --database /path/to/rehearsal.sqlite3 --port 18779
```

In another terminal, check that `http://127.0.0.1:18779/api/v1/sync/changes` responds and inspect the library in the rehearsal Studio. To upgrade the live host, keep a fresh backup, quit the existing Studio, and start the updated Studio with the original database path. Keeping that path retains its adjacent printer pairing files. The first start initializes sync tables alongside the existing records, and the iPhone can keep using the same gateway address.

## Install with Xcode

Open `iOS/LabStudio.xcodeproj` in Xcode 26 or later and select the **LabStudio** scheme. The target supports iOS 17 and later. Select an iPhone simulator or a connected iPhone. For a connected phone, use your Apple development team for **LabStudio** and **StudioWidgets**, choose compatible bundle identifiers, and run the app. Allow Local Network access if iOS asks when connecting to a Studio on your Wi-Fi.

For a connected iPhone, pair it in Xcode and trust the Mac when the phone asks. In **Settings → Privacy & Security → Developer Mode**, enable Developer Mode, let the phone restart, and confirm after unlocking. [Apple’s device setup instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device/)

The simulator uses a local App Group for widget data. For Home Screen and Lock Screen widget data on a physical iPhone, register one App Group with your signing team and use it in both targets. Set `LAB_STUDIO_APP_GROUP_IDENTIFIER` to that identifier and `LAB_STUDIO_APP_GROUP_ENTITLEMENTS` to `StudioAppGroup.entitlements` in both targets. Open the connected app once to publish a snapshot. **Home → Studio tools → Widgets** shows whether the app can reach the shared container and when it saved the current Studio's widget data. Shortcuts and long-press actions on the Home Screen icon open Materials, Swatch Bench, and Devices.

Add the **Lab Studio** overview or **Printer Status** to the Home Screen. Printer Status also has rectangular, circular, and inline Lock Screen layouts. In the widget settings, choose a specific printer or leave the selection empty to follow the active print. Tap a configured widget to open that printer. On iOS 18 or later, add the Filament Library, Swatch Bench, or Devices control to Control Center, the Lock Screen, or a supported Action button.

The Devices screen can follow an active print in a Live Activity. Opening Lab Studio refreshes printer reports. With the updated Studio and pairing gateway, a Printer Status widget or tracked print can also refresh on Wi-Fi when iOS grants background runtime. The phone uses a status-only credential for that refresh. Widgets and Live Activities mark old reports as stale between updates. The iPhone build uses Files and the Share Sheet for exports, and Photos or the camera for filament labels and print photos. [Apple’s background scheduling documentation](https://developer.apple.com/documentation/backgroundtasks/bgtaskrequest/earliestbegindate)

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
  iOS/LabStudio/StudioNearbyPairing.swift \
  iOS/LabStudio/PhonePhotoCache.swift iOS/LabStudio/PhonePreviewCache.swift iOS/LabStudio/PhoneStudio.swift \
  tests/native/phone-workspace-smoke.swift \
  -o /tmp/lab-studio-phone-smoke
/tmp/lab-studio-phone-smoke 127.0.0.1:18777
```

To check private HTTPS pairing, offline replay and photos, two-client print history, conflict recovery, reviewed swatch exports, and older-host compatibility against a disposable Studio, use the same engine environment with OpenSSL and Swift 6.2 or later.

```sh
.venv/bin/python tests/native/run-phone-pairing-smoke.py
```

The widget freshness check runs without a simulator.

```sh
swiftc -swift-version 6 -default-isolation MainActor iOS/Shared/StudioWidgetSnapshot.swift \
  tests/native/widget-freshness-smoke.swift -o /tmp/lab-studio-widget-smoke
/tmp/lab-studio-widget-smoke
```

Check the slice decoder, layer ranges and playback distances with the Swift Command Line Tools.

```sh
swiftc -swift-version 6 -default-isolation MainActor iOS/LabStudio/StudioDesignToolpath.swift \
  tests/native/design-toolpath-smoke.swift -o /tmp/lab-studio-toolpath-smoke
/tmp/lab-studio-toolpath-smoke
```

The label scan check runs Vision against a generated test label on the Mac.

```sh
swiftc -swift-version 6 -default-isolation MainActor iOS/LabStudio/StudioLabelScan.swift \
  tests/native/label-scan-smoke.swift -o /tmp/lab-studio-label-smoke
/tmp/lab-studio-label-smoke
```
