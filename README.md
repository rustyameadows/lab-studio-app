# Lab Studio App

A Linux desktop workspace for a personal creative studio. Catalog the filament you own, save palettes and printing preferences, and generate a library of physical swatches. One Linux host can serve multiple computers.

## Run on Linux

From the checkout, run:

```sh
./lab-studio
```

Python 3.10 or newer runs the host. The desktop window uses system PyGObject, GTK 3 and the WebKit2 4.1 typelib when available. The launcher opens the browser interface if those bindings are unavailable. The host and UI have no Python package or JavaScript build dependencies.

To keep the studio available when the desktop window is closed, start the host in a terminal:

```sh
./lab-studio serve
```

Open [the local studio](http://127.0.0.1:8765), or launch `./lab-studio` in another terminal to attach the desktop window. The host listens on loopback. A Mac on the same network can use an SSH tunnel today. The native Mac client is the next platform milestone. [Mac and MCP setup](docs/connections.md)

## A first session

1. Open **Devices** and register a Bambu Lab printer by nickname, model and location. Device entries are maintained by hand.
2. In **Filament library**, add a spool with its color name and material. Include its location, remaining grams, brand, product URL or code. Attach a label photo or use the camera. The app reads a barcode with the browser’s BarcodeDetector or, when installed on the Linux host, GStreamer’s offline zbar plugin. A matching product code or URL lets you reuse a known spool’s details. New products are entered by hand.
   Switch between **Spools**, **Swatches**, **Colors** and **List**. Drag a lit model or focus it and use the arrow keys to rotate. Home resets its orientation.
3. In **Palettes**, pair two or more spools by color, material or both. Give them roles, relative parts and notes. Each palette stays linked to the spools on your shelf.
4. Use **Print preferences** to keep slicer or support notes for a particular material, printer or the whole studio.
5. In **Swatch bench**, choose an index card or key tag, adjust the raised label or sticker recess, and export a single STL or a ZIP for the whole collection. The ZIP includes a CSV mapping each file to its spool. Preview or download a sample before entering any inventory. Record its print status from the bench after printing.
6. Install the optional MCP bridge to let an agent query the same inventory, palettes, preferences and printers. [Agent connection example](docs/connections.md)

## Filament catalog

In **Filament library**, open the [Filament catalog](http://127.0.0.1:8765/#library/catalog). Each card represents a manufacturer's material line. Pick a mounted spool or refill where offered. Hover to turn the model, drag to inspect it, or open its name to choose a strand diameter and named color. **Shuffle colors** picks new previews from the listed options. Manufacturer hex values and approximate display colors are labeled in the inspector. The offline selection covers documented variants, including older packaging, and does not track retail stock.

Switch to **Specifications** to compare package dimensions. **Use for new filament** copies the selected product, color, diameter and package into an inventory draft. If you mount a refill on another reel, edit its **Physical package** independently.

The [offline manifest](labstudio/spool-catalog.json) covers selected retail reels and refills from eight manufacturers, plus a generic reel and a loose sample coil. Each branded entry links to manufacturer references. Published dimensions and visual estimates are recorded separately. Face patterns and label layouts are modeled from references and can vary by production run. The windings use the selected strand diameter, and the roll shrinks as you record remaining grams on a package of known capacity. Other clients can read the same JSON at `GET /api/v1/filament-catalog`.

## Files and print dimensions

Studio data and label photos live together in `$XDG_DATA_HOME/lab-studio-app/studio.sqlite3`, defaulting to `~/.local/share/lab-studio-app/studio.sqlite3`. To back up, quit the host and copy its data directory. To use a separate database or port, run `./lab-studio serve --database /path/to/test.sqlite3 --port 8766`.

| Export | Dimensions in mm |
| --- | --- |
| Index card | 64 × 36 × 3, including relief |
| Key tag | 56 × 26 × 3, with a 5 × 5 hanging hole |
| Sticker pocket | 24 × 10, recessed 0.6 |
| Six-slot stand | 66 × 43.8 × 13, with 3.8-wide slots |

Import STLs as millimeters and place the flat side on the bed. The first cut passed closed-mesh checks and a Bambu Studio slicing check at 0.2 mm layer height for each style and the stand. Print one sample to check label readability, sticker dimensions and slot clearance on your machine.

## Development

```sh
python3 -m unittest discover -v
```

With `requirements-mcp.txt` installed, the same suite also launches a real stdio MCP client against a temporary host. The browser UI, desktop and agent bridge all read the same versioned loopback API.

[Product brief](docs/product.md) · [Host architecture](docs/architecture.md) · [Linux and Mac roadmap](docs/roadmap.md)
