# Lab Studio on macOS

## Build and open

On an Apple Silicon Mac with macOS 15 or later and Swift 6.2 or later, run:

```sh
macOS/build-app.sh --zip
```

The script builds and verifies an ad-hoc signed archive in `macOS/.build/dist`. Unzip it and open Lab Studio. The archive contains the local studio engine and its assets. A local build uses the Command Line Tools or Xcode. See [Lab Studio Mac releases](macos-releases.md) for signed builds and in-app updates.

The connected app opens the same workspace as the Linux installation. The sidebar, terminology, library layouts, artwork, and filament transitions come from that workspace. The **Studio** menu can open the native workspaces. Those use Metal for filament reels, print previews, and the supported printer models.

Use **Studio → Design** to open the object editor. Its floating Mac inspector groups controls into **Model**, **Regions**, and **Finish**. Choose a band or sector directly in **Finish**, then select its filament, surface, or pattern inks. **Repeat Colors** accepts an ordered sequence or a Studio palette for one band or the whole object.

On a current host, the toolbar can toggle **Region Outlines** and change the canvas background and pattern. **Reset View** returns the camera to its starting orientation. These are viewing preferences, and the design itself is saved separately. The 3D canvas uses the Studio host to rebuild geometry as you edit.

## Connect to an existing studio

On Linux, open **Connections → Share Studio**, enable **Allow nearby devices**, and choose **Pair a device**. On the Mac, open **Connections → Nearby Studios** and choose **Pair** beside the Linux studio. Compare the five digits on both screens, then choose **Codes Match** on both computers. Allow Local Network access when macOS prompts. Lab Studio saves the pairing in Keychain and reopens that studio on later launches.

Use **Linux over SSH** for an existing SSH setup. Enter the trusted login, such as `user@linux-host`. The usual SSH port is 22 and the remote Studio port is 8765. **Local Address** connects to a running service or tunnel on the Mac, such as `http://127.0.0.1:18765`.

The connection bar shows which studio is open. When the connection drops, **Retry Connection** keeps that workspace selected. Opening or trying a separate studio keeps the remembered connection available.

The Mac and Linux clients edit one database in the connected workspace. New tools such as Design, Pattern Designer, Spool maker, and Print Queue come from the connected host’s version. **Open in slicer** opens the generated file in a supported slicer installed on the Mac. Profiled files use the presets available to the engine generating them.

A host with the sync API also supports a local replica. If the connection drops, Lab Studio keeps the open workspace in place and offers **Work offline** when a local copy is available. Review pending edits from the native workspaces. The host checks revisions when the Mac reconnects. If two devices edit the same record, the Mac keeps its draft so you can review the conflict. The Mac also checks the studio identity before replaying edits, including when the same address now points somewhere else. Pairing, fresh AMS confirmations, and printer controls use the connected host.

Older Linux installations remain usable over the tunnel while online. Update the Linux host to a version with the sync API to make offline edits and replay available.

The Lab Studio printer icon in the macOS menu bar shows the latest status for each printer, including print progress. Select a printer to open its details, or use the shortcuts for **Filament library** and **Swatch bench**. You can hide the icon in Lab Studio Settings.

## Run or import a local studio

**Open on This Mac…** asks before switching to the separate workspace in Application Support. Choose **Connections…** to return to the remembered Studio. The demo starts with disposable sample records and simulated printer status.

Use **Studio → Back up studio…** to save a consistent copy of a compatible host. **Studio → Import studio backup…** opens a backup as a separate local workspace with a new sync identity. Pair the printers again if that Studio will monitor them. **Open Default Studio on This Mac…** returns to the original local workspace.

## Connect MCP

Run `Lab Studio.app/Contents/Resources/StudioEngine/studio-mcp --port <port>` as a stdio MCP server. Use the port displayed in the studio's connection view. Keep the app or tunnel open while the client uses it. The bundled bridge includes the runtime for printer GLB export.
