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

Reload the client. Ask “Which green PETG spools do I own, where are they, and what support preferences have I recorded?” The inventory tools are `find_filaments`, `list_printers`, `find_print_preferences` and `find_palettes`. They read the current host. Unrecorded preferences produce an empty result.

Ask “Which Polymaker packages in the catalog come in 2.85 mm?” The `find_spool_profiles` tool reads the reference catalog and returns profile IDs, manufacturer links, available diameters, published measurements and modeling estimates. A filament record's `profile_id` identifies its current physical package.

The bridge uses the [official Python MCP SDK](https://github.com/modelcontextprotocol/python-sdk) over stdio. A distributable plugin and automatic discovery are on the roadmap.

Use `find_catalog_materials` for questions such as “Which Panchroma Matte PLA colors are listed as refills?” The results include the named options for each package and diameter, display hex values, and manufacturer references.
