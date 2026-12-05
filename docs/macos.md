# Lab Studio on macOS

## Build and open

On an Apple Silicon Mac with macOS 15 or later and Swift 6.2 or later, run:

```sh
macOS/build-app.sh --zip
```

The script builds and verifies an ad-hoc signed archive in `macOS/.build/dist`. Unzip it and open Lab Studio. The archive contains the local studio engine and its assets. A local build uses the Command Line Tools or Xcode.

The connected app opens the same workspace as the Linux installation. The sidebar, terminology, library layouts, artwork, and filament transitions come from that workspace. The **Studio** menu can open the native workspaces. Those use Metal for filament reels, print previews, and the supported printer models.

## Connect to an existing studio

Open **Connect to a Studio…**. Select **SSH** for an app-managed connection. Enter a trusted SSH login, such as `user@linux-host`. The usual SSH port is 22 and the remote studio port is 8765. Lab Studio uses your existing SSH identity and trusted hosts, with file pickers for alternatives. Allow Local Network access when macOS prompts.

Select **Local Address** to use a tunnel already running on the Mac. Enter its local endpoint, such as `http://127.0.0.1:8765`. The existing Linux host and the Mac continue to edit one database. **Open in slicer** opens the generated file in a supported slicer installed on the Mac. Profiled files use the presets available to the engine generating them.

A host with the sync API also supports a local replica. If the connection drops, Lab Studio keeps the open workspace in place and offers **Work offline** when a local copy is available. Review pending edits from the native workspaces. The host checks revisions when the Mac reconnects. If two devices edit the same record, the Mac keeps its draft so you can review the conflict. The Mac also checks the studio identity before replaying edits, including when the same address now points somewhere else. Pairing, fresh AMS confirmations, and printer controls use the connected host.

Older Linux installations remain usable over the tunnel while online. Update the Linux host to a version with the sync API to make offline edits and replay available.

The Lab Studio printer icon in the macOS menu bar shows the latest status for each printer, including print progress. Select a printer to open its details, or use the shortcuts for **Filament library** and **Swatch bench**. You can hide the icon in Lab Studio Settings.

## Run or import a local studio

**Use This Mac** starts a standalone studio in Application Support. The demo starts with disposable sample records and simulated printer status.

Use **Studio → Back up studio…** to save a consistent copy of a compatible host. **Studio → Import studio backup…** opens a backup as a separate local studio with a new sync identity. Pair the printers again if that studio will monitor them. **Open default local studio** returns to the original local workspace.

## Connect MCP

Run `Lab Studio.app/Contents/Resources/StudioEngine/studio-mcp --port <port>` as a stdio MCP server. Use the port displayed in the studio's connection view. Keep the app or tunnel open while the client uses it. The bundled bridge includes the runtime for printer GLB export.
