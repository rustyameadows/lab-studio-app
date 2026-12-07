# One studio, one host

The Linux computer owns a SQLite database. The desktop window, browser and paired Mac client use the same versioned HTTP API. Each computer sees the same shelves and preferences when it connects to that host. If the host sleeps, remote access pauses.

    Linux desktop / browser ──┐
                             ├── local HTTP API ── SQLite on Linux
    Paired native/WebKit ── pinned HTTPS gateway ──┘
    Mac via SSH tunnel ───────────────────────────┘
    Agent ── stdio MCP ── HTTP API

The engine runs on loopback. Nearby sharing adds an opt-in TLS listener on a selected LAN interface. It forwards authenticated requests to that same engine. Native replicas use the snapshot, change feed and idempotent mutation endpoints. Pairing administration is local. Existing SSH tunnels use the loopback engine directly.

## Components

- Python standard-library service for inventory, preferences, printer registration and geometry. SQLite assigns durable IDs and a revision to each record. A stale edit must be reopened before saving.
- An HTML interface has separate views for the filament library, palettes, swatch bench, devices and preferences. Linux can open it in a GTK/WebKit desktop window or a regular browser. Both use the same assets.
- A local MCP adapter uses stdio and the host API. It combines owned filament, recorded slot assignments, scoped preferences and manufacturer settings for print planning. Edits use the same revisions and validation as the desktop. File exports run on the MCP client, and slicer handoff runs on the host.
- A parametric solid generator creates flat-bottom swatches and a slotted stand in millimeters. The UI previews the same geometry that it exports. The host stores a versioned swatch style shared by the bench, library previews, exports and MCP. The bench exports single-material swatches as STL and multipart swatches and comparison plates as 3MF. A second text filament creates closed, aligned body and lettering meshes with independent filament assignments. The same assignments apply to library ZIPs and the installed slicer handoff. Stand previews use the printable meshes and physical slot positions. Slicing and starting a print stay in that application.
- A user data directory holds studio records and label photos outside the checkout. Publishing the source repository publishes only the application.

## Data ownership

A filament record describes one spool, including an approximate display color and an independently editable swatched flag. A palette stores ordered references to spools, with a role and a relative share for each. Renaming a spool updates its display in every palette. A preference is an explicit statement with a category and optional material or printer context. Saving an opinion is a user action. The agent may inspect decisions but cannot silently turn an inference into a saved preference.

## Next architecture decision

After the first physical print, test a Mac browser against this host. Build the Mac shell around that connection, then add authenticated pairing and service discovery. A future offline Mac client would need sync and conflict resolution, which are separate from hosting one shared studio.

The optional printer monitor keeps one authenticated TLS/MQTT session per paired device. Hardware observations live in memory and are exposed separately from the versioned library and device records. Only the host holds LAN credentials. A simulated transport serves the demo.
