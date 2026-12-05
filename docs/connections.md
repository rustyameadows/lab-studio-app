# Connecting a second computer or an agent

## Mac on the same network

Start the shared host on Linux and leave it running.

```sh
python3 -m labstudio serve
```

With SSH access to that Linux account, run the following on the Mac. Replace the account and hostname with the Linux login and its LAN hostname or IP.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:8765:127.0.0.1:8765 user@linux-host
```

Keep that terminal open and open [Lab Studio](http://127.0.0.1:8765) on the Mac. Both computers edit the Linux host's database. If port 8765 is busy on the Mac, change only the first port in the forward and use that port in the browser and MCP configuration. Closing the tunnel disconnects the client.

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
2. The response identifies the studio as personal or demo. Each matching owned filament includes a `loaded_on` list. The selected printer’s `slots` show the current filament in each position or `null` when empty. Matches already on the selected printer appear first. Status, last use and loads reflect the owner’s records.
3. The response includes studio-wide and applicable material and printer preferences. Each preference retains its original scope. Material-line settings are keyed by catalog material ID and include their sources. A spool’s `product_settings` adds any published ranges for its exact shade, diameter and packaging. An empty `loaded_on` means that filament has no recorded assignment. An empty preference list means the studio has no matching saved preference.
4. If the owner asks to record a load, call `set_filament_load` with the printer ID and version, the slot (`rear` or `ams1` through `ams4`) and owned filament ID. Pass `null` to unload. Physical loading and starting a print take place at the printer or in its slicer.

### Manage the studio

| Studio task | MCP tools |
| --- | --- |
| Identify a label, material, carrier or color | `scan_filament_label`, `find_catalog_materials`, `find_spool_profiles` |
| Find owned records | `find_filaments`, `find_print_preferences`, `list_printers`, `find_palettes` |
| Add, edit or delete a library filament, printer, preference or palette | `create_studio_record`, `update_studio_record`, `delete_studio_record` |
| Keep a print history and inspect a label or print photo | `list_filament_prints`, `log_filament_print`, `remove_filament_print`, `view_filament_photo` |
| Change the shapes and markings used for swatches | `get_swatch_style`, `preview_swatch_markings`, `set_swatch_style` |
| Prepare a swatch, stand, library batch or comparison plate | `export_swatches`, `get_slicer`, `open_swatch_in_slicer` |
| Save the filament catalog or a printer with its recorded reels | `export_filament_catalog`, `export_printer_model` |

For example, to add a catalog filament, first search for an existing owned spool. For a new one, identify the shade and carrier with `find_catalog_materials`, then call `create_studio_record` with the selected values.

```json
{"record":{"kind":"filaments","name":"Sakura Pink","material_id":"ele-pla-matte","profile_id":"elegoo-card","diameter_mm":1.75}}
```

Catalog-backed creation fills the recorded line’s maker, material, finish and exact shade color. Ambiguous packaging and diameters stay unspecified unless supplied. A custom filament takes a name and material. Set `swatched` on the filament to mark a printed swatch or return it to the queue. Label and print photos accept JPEG data URLs.

Updates accept a record ID, its current version and only the fields to change. A palette’s `members` are ordered spool IDs with optional roles and relative parts. On a concurrent edit the host rejects the stale revision. Read the new values before choosing whether to reapply the edit. The host also protects filaments that are in a palette or assigned to a printer.

Exports return a temporary file path on the machine running the MCP bridge. Copy it to your project to keep it. Configured printer GLB exports use Node.js 22.12 or newer and the same scene and color code as the Devices view. Slicer handoff opens a swatch or comparison plate on the studio host. Demo studios support downloads.

For detailed catalog research, `find_catalog_materials` accepts a maker, material line, shade, product code or diameter and supports pagination. A `family_reference` groups manufacturer chart colors and diameters when exact pairings are unconfirmed.
