# Lab Studio App

A Linux desktop workspace for a personal creative studio. Catalog the filament you own, save palettes and printing preferences, and generate a library of physical swatches. One Linux host can serve multiple computers.

[Surface profiles](docs/surface-profiles.md) let you compare physical finishes on a labeled test plate, apply a saved texture to a flat STL face, and keep photos and notes from actual prints.

**Design** opens an orbitable object canvas. Choose a chess piece, start with a primitive, or import a closed STL. Divide it into height bands and radial sectors, assign library filaments, and wrap individual regions with a saved finish or print pattern. Save the editable recipe or export one assembled 3MF. [Object design](docs/object-design.md)

The Linux [Explore workspace](docs/explore.md) generates editable variations from owned filaments, compares designs side by side and supports painted regions on fused meshes.

## Run on Linux

The [Ubuntu amd64 beta](https://github.com/rustyameadows/lab-studio-app/releases/tag/v0.1.0-beta.4) installs from a .deb and checks for signed Lab Studio updates from its window menu. [Installation, upgrades and release instructions](docs/ubuntu-releases.md).

From the checkout, run:

```sh
./lab-studio
```

Python 3.10 or newer runs the host. The desktop window uses system PyGObject, GTK 3 and the WebKit2 4.1 typelib when available. The launcher opens the browser interface if those bindings are unavailable. The UI runs without a build step. For custom lettering and back or recessed markings, install the mesh engine into the host Python environment with `python3 -m pip install -r requirements-swatches.txt`. For a system Python with externally managed packages, use a virtual environment or install into `.swatch-deps/X.Y` under the checkout using pip’s `--target` option, where X.Y is the host Python version.

Run `python3 tools/install-desktop.py` to add **Lab Studio (Development)** to your Linux application launcher. On Ubuntu, the top-bar printer icon uses `gir1.2-ayatanaappindicator3-0.1` and the AppIndicators GNOME extension. Its menu shows each registered printer’s current status and print progress. Select a printer to open its overview, or jump to **Filament library** or **Swatch bench**. Closing the window keeps the menu available. **Quit Lab Studio** exits the desktop app. A separately running host continues serving the browser and MCP.

To keep the studio available when the desktop window is closed, start the host in a terminal:

```sh
./lab-studio serve
```

Open [the local studio](http://127.0.0.1:8765), or launch `./lab-studio` in another terminal to attach the desktop window. The host listens on loopback. To pair a compatible Mac or iPhone on your LAN, open **Host connected → Share Studio** and choose **Pair a device**. Existing SSH tunnels also work. [Mac and MCP setup](docs/connections.md)

## Try the demo

Run `./lab-studio demo` and open [the tester](http://127.0.0.1:8766/#palettes). Each launch creates a fresh temporary database with twelve catalog filaments, three palettes, seven hardware entries, two printers, four print preferences and four print-history entries. Demo edits last for the running session. Restart the demo to restore the examples.

Open **Poolside** to change the color proportions, or **Bench feet** for a rigid part paired with a flexible grip. In **Swatch bench**, choose **Swatch style**, select raised text and open **Print comparison** to export one plate. The tester serves downloads locally and keeps host slicer launches disabled.

## A first session

1. Open **Devices** and register a Bambu Lab printer by nickname, model and location. Open a printer for last use and factory specifications. **Connect printer** pairs a P1S or P2S for live local telemetry and optional job pause/resume. [LAN pairing](docs/connections.md#connect-a-bambu-printer-on-the-lan) Choose **Set filaments** to assign library filament to the rear reel or the four AMS 2 Pro bays. You can also right-click any filament in the library or choose **Load filament** in its overview. Pick the printer and slot when there are multiple destinations. Each slot shows its current color or **Empty**. The P1S and P2S portraits rotate and show those colors immediately. **Download model** saves the visible setup as a portable GLB. [Device models and API](docs/device-models.md)
2. In **Filament library**, add a spool with its color name and material. Brand, product URL and code help identify it. Open **Inventory details** if you want to record its location or remaining grams. Attach a label photo or use the camera. The app reads a barcode with the browser’s BarcodeDetector or, when installed on the Linux host, GStreamer’s offline zbar plugin. An exact catalog code suggests matching variants. A matching code or URL can also reuse an owned spool’s details. You can enter an unfamiliar label by hand.
   Switch between **Spools**, **Spool shelf**, **Spool color wheel**, **Swatches**, **Colors** and **List**. The wheel arranges filament hues clockwise. Neutrals run from dark to light below the wheel on tall canvases. On wide canvases they stack beside it, filling the left strip first and then the right. Hover or focus a reel to spread its neighbors and see its label. Select a filament to inspect its model, swatch and label photo in a pop-up over the library. Choose **Edit filament** to switch that same pop-up to the editor. Use **Log a print** to save a project name, print date and optional photo of the finished result.
3. In **Palettes**, pair two or more spools by color, material or both. Give them roles, relative parts and notes. Each palette stays linked to the spools on your shelf.
4. Use **Print preferences** to keep slicer or support notes for a particular material, printer or the whole studio.
5. In **Swatch bench**, open **Swatch style** to save a Medallion, Viewfinder, Tile or Capsule for the whole studio. **Import STL** adds your own reusable swatches from one or more files in millimeters. Keep a flat marking face on uploaded shapes. The bench automatically finds room for text, or you can supply a matching `.swatch.json` marking-area file. [Custom file guide](labstudio/static/swatch-guide.html) · [Switchback example](examples/switchback/Switchback.swatch.json) Drag a preview to see the shape and markings in the selected filament color. Turn on **Show stand** to compare the shapes in your configured holder with sample swatches. Under **Lettering**, select any combination of brand, catalog material line, color name and filament ID. Choose **Front** or **Back** and **Raised**, **Recessed** or **Recessed channel**. The front faces up in the slicer and the back faces the build plate. A flush back inlay starts on the first layer and takes the plate texture. **View back** flips the digital preview. For an open engraving, select **Unfilled engraving**. To print two colors on either face, choose a library filament or **Choose in slicer** under **Text filament**. With a Bambu print profile, the 3MF opens as a project with the **Body** assigned to filament 1 and **Raised text**, **Text inlay** or **Channel lettering** assigned to filament 2. **Choose in slicer** gives slot 2 an editable light gray placeholder using the body’s material preset. Click its numbered color chip under **Project Filaments** to recolor the lettering. The inlay fills the 0.6 mm pocket flush with the surface. In Bambu Studio, check their filament assignments under **Objects**, slice the plate, and map the two filaments to the loaded spools when printing. The sticker recess is independent. The printed marking preview shows the exact lines and flags abbreviations when the available face is too small. **Print comparison** arranges your chosen shapes with the same body and text selections on one 3MF plate. Download it or open it in the slicer and select the matching loaded spool. Select a material in **To print** to preview it, download its STL or two-material 3MF, or open it in an installed slicer on the Linux host. After printing, choose **Mark printed**. Below the preview, export the outstanding swatches or the entire library with a CSV index.
6. Connect the MCP bridge to let an agent plan a print with your owned colors, recorded loads and preferences. It can edit studio records, assign a spool, keep print history and prepare swatch files. [Agent connection example](docs/connections.md)

## Prepare a print

- **Parts library** groups owned hardware by type. Add each size as its own entry, with its specification, material, kit, location and quantity. Leave quantity blank for uncounted stock. Search by size (such as `M3x8`), kit or part name. Agents can use `find_parts` to choose from this inventory when planning a build.
- **Filament library → Spool maker** has two original reusable reels. Slim has six straight spokes. Sweep has seven curved spokes. Rotate the model or choose **Exploded** to inspect the Rev 2 lock. Three rigid lugs carry the load and a separate integral catch blocks reverse rotation. Press the grooved pad inward to release. **Download lock test STL** puts two short hubs on one plate for a fit check. Use a matched Rev 2 pair. **Download STLs** includes both print-oriented halves and assembly instructions. With Bambu Studio installed, **Prepare plates** builds a two-plate P1S or P2S project for your chosen filament. You can download it or add both halves to the studio print queue.
- Both designs target a notched refill core around 82 mm inside and 60 mm wide. The 200 mm rims and 66.1 mm (Slim) or 67.5 mm (Sweep) overall widths fall within the AMS 2 Pro’s published spool envelope. Physical refill fit, latch strength and feeder operation need a printed trial. Fit the matching Lab Studio halves together empty before mounting a strapped refill. [Refill dimensions](https://filamentive.com/wp-content/uploads/2025/07/Filamentive-Spool-Dimensions-Sheet-July-2025.pdf) · [AMS 2 Pro specifications](https://store.bblcdn.com/s3/default/02bc9c24b207476a9608a314b8039509/AMS_2_Pro-EN.pdf)
- **Palettes** shows a 3D swatch for each recipe. Open one to rotate it, see which filaments are loaded and compare a joined 2.4 mm chip with separate pieces on one plate. The editor previews changes to colors and proportions as you work. **Download 3MF** exports the selected layout. Material palettes default to separate pieces. Choose an installed P1S or P2S standard process, a saved print profile, or portable geometry for manual slicer setup.
- In **Print preferences → New print profile**, choose a printer model, installed Bambu Studio process, plate, layer height and supports. Existing notes can gain **Add slicer settings**. A saved profile's **Prepare model…** applies those settings to a local STL. The same profiles appear in Palettes and Swatch bench. Profiled projects currently use a 0.4 mm nozzle and compatible generic 1.75 mm filament presets installed on the Linux host.
- In **Print queue**, see active jobs, waiting plates, and print history across every printer. Each plate shows its model preview when available and its assigned printer. Choose a printer to narrow the view, or add a sliced plate directly. **Swatch bench → Queue swatch** slices directly for a P1S or P2S. The isolated tester simulates the full flow. [Printer connection and queue setup](docs/connections.md#queue-plates-and-follow-print-history)
- In **Devices → printer overview → Match AMS slots**, compare the feeder report against owned materials and colors. Confirm a library spool or clear an empty bay's old assignment. A fresh conflicting report removes the recorded spool from agent load recommendations. The rear reel stays manually assigned.

## Filament catalog

In **Filament library**, open the [Filament catalog](http://127.0.0.1:8765/#library/catalog). Search by material line, shade or label code. Filter by maker, filament type, strand diameter or package format. Each card shows the sampled color above the material name and strand diameter. Click anywhere on the card to inspect color and package options, manufacturer links and published print settings. **Shuffle colors** picks fresh previews from the listed choices.

**Use for new filament** opens a draft with the selected identity. The material becomes part of your library when you save it. Remaining grams and shelf location are optional inventory fields. You can edit the physical package independently if you mount a refill on another reel.

The [manufacturer audit](docs/filament-catalog.md) describes the eight makers, the sizes and colors covered, and how to interpret the settings and previews. Drag the model to rotate it. Open **Specifications** to compare published and estimated package measurements. Clients can read the [offline manifest](labstudio/spool-catalog.json) at `GET /api/v1/filament-catalog`.

## Files and print dimensions

Studio data, label photos and photos of finished prints live together in `$XDG_DATA_HOME/lab-studio-app/studio.sqlite3`, defaulting to `~/.local/share/lab-studio-app/studio.sqlite3`. To back up, quit the host and copy its data directory. To use a separate database or port, run `./lab-studio serve --database /path/to/test.sqlite3 --port 8766`.

| Export | Dimensions in mm |
| --- | --- |
| Medallion | Ø 44 × 2.4, or 3 thick with raised text |
| Viewfinder | 48 × 60 × 2.4, or 3 thick with raised text. Opening 40 × 40 |
| Tile | 42 × 42 × 2.4, with 5 mm corner radii |
| Capsule | 62 × 28 × 2.4, with a 5 mm hanging hole |
| Sticker pocket | 24 × 10, recessed 0.6 |
| Swatch stand | Shown live for the selected shape, layout, and capacity |

In **Swatch bench → Stand maker**, choose a capacity of **6, 12, 24 or 48 swatches** for any layout. Strip holds chips upright and folds longer runs into parallel rows to fit a 256 mm plate when possible. Radial uses four progressively larger rings. The smaller rings can seat a rectangular chip on its short edge. Stacked gives you one stack of 6, one of 12, two of 12 or four of 12. Change **Stacks** to divide the same total differently.

**Preview fill** shows the holder empty, half full or full. Each layout keeps a consistent preview scale across its four presets. The dimensions below the preview describe the printable holder in millimeters. Slot spacing sets the gap between upright chips. Fit clearance sets the total extra space around each chip. **Save settings** remembers the design for the studio. **Download STL** and **Open in slicer** use the current design immediately.

Import STLs as millimeters and place the flat side on the bed. All four swatch shapes pass closed-mesh checks and an offline Bambu Studio slice at 0.2 mm layer height. Print one sample to check label readability, sticker dimensions and slot clearance on your machine.

## Development

```sh
python3 -m unittest discover -v
```

With `requirements-mcp.txt` installed, the same suite also launches a real stdio MCP client against a temporary host. The browser UI, desktop and agent bridge all read the same versioned loopback API.

[Product brief](docs/product.md) · [Host architecture](docs/architecture.md) · [Linux and Mac roadmap](docs/roadmap.md)
