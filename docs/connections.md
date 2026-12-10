# Connecting a second computer or an agent

## Pair a nearby Mac or iPhone

In the Linux app, open **Host connected → Share Studio**, enable **Allow nearby devices**, and choose **Pair a device**. In a Mac build with number comparison, select the Linux studio in **Nearby Studios**. Check that both screens show the same five digits, then choose **Codes match** on each. The request expires after three minutes. The [Mac implementation contract and verification example](nearby-comparison.md) cover the new flow.

For a client that supports invites, choose **Use QR code or invite link**. Scan on iPhone or paste the invite on Mac. Each invite works once, for ten minutes, including when multicast discovery is unavailable.

The Linux library is authoritative. Paired clients use their own credentials and reconnect using the studio UUID and pinned TLS key. **Paired devices → Revoke** disconnects one client. Turning off sharing stops the LAN listener and Bonjour advertisement. Pairing credentials and the TLS key live under the user's private XDG state directory, separately from the Studio database.

Linux nearby sharing uses TCP **8767** on the selected Wi-Fi or Ethernet interface, with Avahi advertising `_labstudio._tcp.local.`. The invite contains the current IPv4 address so it also works without multicast. Bonjour clients can find a changed address after the host wakes. On Debian/Ubuntu, the optional runtime packages are `iproute2`, `avahi-daemon`, `python3-dbus`, `python3-cryptography`, and `libqrencode4`. The local desktop and MCP continue using loopback.

### Disposable pairing test

Run `python3 tools/pairing-smoke.py` on Linux with the usual geometry dependencies installed. Open the printed loopback address, enable sharing, then pair against **Lab Studio pairing test** on port 18767. It seeds its own library and creates its own identity and credentials. Ctrl+C removes that fixture. The regular tester on port 8766 stays local.

Run `python3 -m unittest tests.test_nearby tests.test_sync` for the two-client protocol smoke, including replay, revocation and reconnection. The [pairing contract](https://github.com/rustyameadows/lab-studio-app/issues/1) specifies the invite fields, TLS pin, session cookie and native endpoints.

## Advanced SSH connection

With SSH access to that Linux account, run the following on the Mac. Replace the account and hostname with the Linux login and its LAN hostname or IP.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:8765:127.0.0.1:8765 user@linux-host
```

Keep that terminal open and open [Lab Studio](http://127.0.0.1:8765) on the Mac. Both computers edit the Linux host's database. If port 8765 is busy on the Mac, change only the first port in the forward and use that port in the browser and MCP configuration. Closing the tunnel disconnects the client.

## Connect a Bambu printer on the LAN

On the Linux host, install the optional MQTT dependency once from the checkout. A private pure-Python target works with the system GTK interpreter and the desktop/server launcher.

```sh
.venv/bin/python -m pip install --target .printer-deps -r requirements-printers.txt
```

Any Python environment with pip can run this install. Alternatively install the requirements directly in the interpreter running the host. Monitoring uses a direct TLS connection to the printer on TCP port 8883. The Linux host and printer need a network path to each other.

1. On the P1S, look in the printer’s WLAN/network settings for its IP and LAN access code. On the P2S, open the Network or LAN Only screen. Read the printer serial from Device info or its product label. Firmware can change the menu wording.
2. In **Devices**, open that printer and choose **Connect printer**. Enter the private IPv4 address, serial and eight-character access code. Leave **Allow pause and resume** unchecked for monitoring. The app verifies the printer’s certificate against its serial number, signs in and waits for its first report before saving the link. Enter the code in this local form.
3. Start with the current printer network mode if it supplies an access code and reports. Bambu distinguishes status reporting from authorization-controlled operations. If firmware blocks third-party control, the P2S manual documents **LAN Only → Developer Mode**. LAN Only disconnects Bambu cloud features, including Bambu Handy remote access. Use those settings only if that tradeoff suits your setup. [Bambu authorization guidance](https://blog.bambulab.com/firmware-update-introducing-new-authorization-control-system-2/) · [P2S manual, Network settings](https://csm.bblcdn.com/hub/9425242c00344b0e801b6179f9a243aa.pdf#page=70)
4. A linked printer shows live job state in the Devices list. Open it for job name, progress, time remaining, temperatures and reported AMS tray colors/materials when available. Each library spool assignment remains an owner-maintained record. An AMS report may identify a material and color without identifying its exact library entry.
5. With controls enabled, a running job offers **Pause print** and a paused job offers **Resume print**. The monitor waits for a state change from the printer. On rejection or timeout it reports that outcome. A disconnected or stale printer has no available control. To replace a code or change permissions, use **Connection settings** and pair again. **Disconnect** forgets the saved link.

Credentials are stored on the Linux host in owner-only files (0600) under a private directory next to that studio’s SQLite database. The printer list, MCP tools and exports do not return the code. The demo uses an in-memory simulator and never opens a printer connection. It supports practising pause/resume on the demo P2S.

The trusted CA bundle is the [public certificate bundle from Bambu Studio](https://github.com/bambulab/BambuStudio/blob/2273faba1db5df289d62bb06884547c632bb9768/resources/cert/printer.cer). If identity verification fails, recheck the IP, serial and host clock before retrying. For an unreachable printer, check its network mode and whether guest Wi-Fi or VLAN isolation separates it from the host. A rejected login usually means the access code needs to be checked at the printer.

## Queue plates and follow print history

Open **Print queue** in the sidebar to see the entire studio. Filter by printer, or open the queue from a printer overview to select it directly. History brings monitored jobs and manually logged filament prints together by date. Manual entries show their photo when available and carry no printer assignment. For sliced plates Lab uses the slicer thumbnail or renders the archived plate geometry or extrusion paths. Jobs without visual data show “Preview unavailable.” Import a sliced project using **Queue sliced plate**, or select an owned filament in **Swatch bench → Queue swatch** and let the host run Bambu Studio. An imported file can contain multiple plates. Each appears as an individual job for its sliced printer model. Expand a waiting job to move it to the front, download its sliced file, or remove it.

To dispatch directly, enable **Allow starting queued plates** in that printer’s connection settings. The Linux host uses implicit FTPS on port 990 plus the printer’s passive data port for the file and MQTT for the start request. Review the material sources, clear the bed, then choose **Bed is clear · Start print**. A single-color plate can use the rear reel or an AMS bay. Multicolor plates need distinct compatible AMS bays. If your network mode allows monitoring only, download the plate and send it through Bambu Studio.

While the host and printer are connected, Lab records jobs started from other apps or the printer itself. History records observed transitions, elapsed time, reported active slots when available, and the loads known to Lab. Late joins and gaps are marked as partial. Prints completed entirely while disconnected may be absent. Sliced plates retain the slicer’s estimated grams per filament, plus separate model-only estimates when the host slicer provides them. External jobs without a matched file display unknown consumption. Inventory quantities stay under user control.

## MCP for agents

On the computer running the MCP client, clone this repo, then install the optional bridge in its own environment. Use Python 3.10 or newer with pip and venv available.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-mcp.txt
```

Start the studio host or connect the tunnel first. For a client using the common JSON configuration, substitute absolute paths to your checkout in both places.

```json
{
  "mcpServers": {
    "lab-studio": {
      "command": "/absolute/path/to/lab-studio-app/.venv/bin/python",
      "args": ["-m", "labstudio.agent"],
      "env": {"PYTHONPATH": "/absolute/path/to/lab-studio-app", "LAB_STUDIO_PORT": "8765"}
    }
  }
}
```

For Codex, run this once from the checkout after creating the environment. New sessions can then discover the tools from any working directory.

```sh
codex mcp add lab-studio --env "PYTHONPATH=$PWD" --env LAB_STUDIO_PORT=8765 -- "$PWD/.venv/bin/python" -m labstudio.agent
codex mcp get lab-studio
```

For a disposable studio, start `./lab-studio demo` and set `LAB_STUDIO_PORT=8766` in the configuration of the client you use for testing. Each bridge connects only to its configured port. The bridge uses the [official Python MCP SDK](https://github.com/modelcontextprotocol/python-sdk) over stdio.

### Plan a print

Try **“I want to make a pink desk tray on my P2S. What do I own, which slot is it in, and how do I like to print it?”**

1. Use `list_printers` to identify a printer by nickname or model. Call `get_print_context` with `query="pink"` and its numeric `printer_id`. Omit the printer to compare across the studio.
2. The response identifies the studio as personal or demo. Each matching owned filament includes a `loaded_on` list. The selected printer’s `slots` show the current filament in each position or `null` when empty. Matches already on the selected printer appear first. The separate `live_status` object identifies a current, stale, offline, unpaired or simulated hardware connection. Last use and library slot assignments reflect the owner’s records.
3. The response includes studio-wide and applicable material and printer preferences. Each preference retains its original scope. Material-line settings are keyed by catalog material ID and include their sources. A spool’s `product_settings` adds any published ranges for its exact shade, diameter and packaging. An empty `loaded_on` means that filament has no recorded assignment. An empty preference list means the studio has no matching saved preference.
4. If the owner asks to record a load, call `set_filament_load` with the printer ID and version, the slot (`rear` or `ams1` through `ams4`) and owned filament ID. Pass `null` to unload. Load the filament physically. To start a staged plate from Lab, use the printer queue.

### Manage the studio

| Studio task | MCP tools |
| --- | --- |
| Identify a label, material, carrier or color | `scan_filament_label`, `find_catalog_materials`, `find_spool_profiles` |
| See current printer telemetry or request a pause/resume on an opted-in printer | `get_printer_status`, `control_printer_job` |
| Inspect the studio queue or get dispatch details for one printer | `get_studio_print_queue`, `get_print_queue` |
| Stage a sliced file or slice and queue a library swatch | `queue_sliced_plate`, `queue_filament_swatch` |
| Reorder or remove a waiting plate, or request a confirmed start | `edit_waiting_plate`, `start_queued_plate` |
| Find owned records | `find_parts`, `find_filaments`, `find_print_preferences`, `list_printers`, `find_palettes` |
| Add, edit or delete a library filament, printer, preference, palette or hardware part | `create_studio_record`, `update_studio_record`, `delete_studio_record` |
| Keep a print history and inspect a label or print photo | `list_filament_prints`, `log_filament_print`, `remove_filament_print`, `view_filament_photo` |
| Register or find custom swatch STL files | `register_custom_swatch`, `list_custom_swatches` |
| Change the shapes and markings used for swatches | `get_swatch_style`, `preview_swatch_markings`, `set_swatch_style` |
| Configure a strip, radial or stacked stand with a total `capacity` of 6, 12, 24 or 48 (optional `stacks` splits a stacked holder evenly) | `get_stand_style`, `set_stand_style`, `open_stand_in_slicer` |
| Prepare a swatch, stand, library batch or comparison plate | `export_swatches`, `get_slicer`, `open_swatch_in_slicer` |
| Save the filament catalog or a printer with its recorded reels | `export_filament_catalog`, `export_printer_model` |

For a design that uses hardware, call `find_parts(query="M3 screw", min_quantity=4)` to find a variant with four known pieces on hand. The result includes its specification, kit and location. Omit the minimum to see uncounted stock and empty compartments. When the owner shares a kit photo, record each distinct size under the same kit name using the visible label or supplied details. A box total belongs to the assortment as a whole. Leave per-size counts or dimensions unknown where the photo gives no evidence.

```json
{"record":{"kind":"parts","name":"Socket head cap screw","category":"Screws & bolts","specification":"M3 × 8 mm","material":"Stainless steel","kit":"Metric fastener kit","location":"Drawer A · A1","quantity":24}}
```

For example, to add a catalog filament, first search for an existing owned spool. For a new one, identify the shade and carrier with `find_catalog_materials`, then call `create_studio_record` with the selected values.

```json
{"record":{"kind":"filaments","name":"Sakura Pink","material_id":"ele-pla-matte","profile_id":"elegoo-card","diameter_mm":1.75}}
```

Catalog-backed creation fills the recorded line’s maker, material, finish and exact shade color. Ambiguous packaging and diameters stay unspecified unless supplied. A custom filament takes a name and material. Set `swatched` on the filament to mark a printed swatch or return it to the queue. Label and print photos accept JPEG data URLs.

Updates accept a record ID, its current version and only the fields to change. A palette’s `members` are ordered spool IDs with optional roles and relative parts. On a concurrent edit the host rejects the stale revision. Read the new values before choosing whether to reapply the edit. The host also protects filaments that are in a palette or assigned to a printer.

Upload one or more STL files under **Swatch bench → Swatch style → Import STL**. An agent can call `register_custom_swatch(stl_path, name)` with a file on the MCP machine. Binary and ASCII STL files use millimeters and may be up to 2 MiB each. The returned style ID works in `set_swatch_style` and comparison plates. For per-filament lettering, leave a flat front (+Z) or back face with 0.8 mm of clearance around the marking area. The agent reads a neighboring `Name.swatch.json` or accepts explicit `mark_areas={"back":[6,10,34,20]}`. Dimensions are [x, y, width, height] in millimeters in front-view coordinates for both faces. Omitted faces use automatic fitting. The [Switchback template](../examples/switchback/Switchback.swatch.json) is a complete example. Call `preview_swatch_markings` with the returned shape ID in `shapes`, the target filament ID, fields, `mark_face="back"`, and `mark_relief="recessed"`. Pass those placement choices to `set_swatch_style` or directly to `export_swatches` for a one-off print. For a 0.6 mm flush inlay, pass an owned filament ID or "slicer" as `text_filament`. The front faces up in every export. Back inlays start on the build plate and extend 0.6 mm into the swatch. The 3MF assigns Body and Text inlay to separate filaments. Use "same" for a single-material open engraving. An empty field list exports the original geometry. Registering the same name and geometry again returns the existing shape.

Exports return a temporary file path on the machine running the MCP bridge. Copy it to your project to keep it. Configured printer GLB exports use Node.js 22.12 or newer and the same scene and color code as the Devices view. Slicer handoff opens a swatch or comparison plate on the studio host. Demo studios support downloads.

For detailed catalog research, `find_catalog_materials` accepts a maker, material line, shade, product code or diameter and supports pagination. A `family_reference` groups manufacturer chart colors and diameters when exact pairings are unconfirmed.

For swatches, `mark_relief="channel"` cuts a 0.6 mm pocket around the lettering. The letter tops stay level with the selected face. Choose `mark_face="back"` for bed-facing type and set `text_filament` to an owned filament ID for a separately assigned lettering part.

### Preparing a print

Use `list_process_presets` for installed P1S and P2S process names. A preference can carry a `print_profile` with `machine`, `preset`, `plate`, optional `layer_height` in millimeters, and `supports` set to `preset`, `off`, `normal` or `tree`. Use its preference ID as `print_profile_id` in `prepare_model_project` (a local STL up to 16 MiB), `prepare_palette_swatch`, or a single swatch download or slicer open. Bambu Studio on the host builds the unsliced project using the installed machine, process and generic material presets. Preparing a project never starts a printer job.

`prepare_palette_swatch` takes a saved palette ID, its revision and either `chip` or `pieces`. Choose a saved profile or `standard_machine` for a Bambu project with configured filament channels. Omitting both exports portable geometry with per-part material assignments.

`get_printer_status` includes `ams_matches` for bays reported by a live or simulated AMS 2 Pro. Each entry lists its recorded library ID, effective ID, candidates and observation token. An empty or unresolved bay has no effective ID. To confirm a spool, call `match_ams_slot` with the printer ID, device revision, slot, observation and chosen filament ID. Send null to clear an observed empty bay. Matching writes a studio record. Missing reports and rear reels retain their manually recorded source in print planning.
