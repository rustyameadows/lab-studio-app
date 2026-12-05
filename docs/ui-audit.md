# Studio UI audit

Run the walkthrough in the [demo studio](http://127.0.0.1:8766/#palettes). The demo creates its own database on launch. The checks below use disposable records, including the delete and conflicting-edit cases. Desktop checks used 1280 × 860 and phone checks used 390 × 844.

## What changed

| Before | After | Why |
| --- | --- | --- |
| Printer and preference rows repeated a section icon, edit pencil and introduction. | Each row starts with its name, scope and note. The row opens the editor. | It is easier to distinguish three printers or four preferences at a glance. |
| Each palette card listed roles, proportions, notes, count and an edit icon beneath its color strip. | The strip shows proportions. The overview names the palette and materials or colors. The editor holds the recipe. | Long recipes no longer push neighboring strips out of alignment. |
| An inner scrolling list and two status tabs split the swatch queue. | To print and Printed are sections in the page. Desktop keeps the preview alongside the list. Selecting a row on a phone brings the preview into view. | A printed sample is reachable without guessing which list it is in. |
| A dropdown-shaped marking summary opened checkboxes underneath it. | The four raised-text fields and sticker recess are visible in Swatch style. | Choosing a field takes one action and the preview shows the fitted text. |
| Comparison had two launch buttons and repeated the same marking controls. | One outlined button in Swatch style opens the plate. The plate inherits the draft; Back returns to that draft. | A comparison can use unsaved settings without changing the studio default. |
| Batch downloads sat behind another disclosure. | Available downloads sit beneath the preview. | The single swatch, queue, full library and stand have distinct destinations. |

## Screen and transition checklist

Every row is an interaction path. The shared navigation matrix below covers the links between top-level screens. The library and catalog rows are regression checks against the previously approved design.

### Navigation

| From | Direct sidebar destinations | Other transitions checked |
| --- | --- | --- |
| Filament library | Palettes, Swatch bench, Devices, Print preferences | View picker, Filament catalog, Connections, Add filament, filament detail |
| Filament catalog | Filament library, Palettes, Swatch bench, Devices, Print preferences | Parent link, Connections, material preview, browser history |
| Palettes | Filament library, Swatch bench, Devices, Print preferences | Connections, new palette, saved palette, Add filament with fewer than two spools |
| Swatch bench | Filament library, Palettes, Devices, Print preferences | Connections, Swatch style, Add filament in the empty queue |
| Devices | Filament library, Palettes, Swatch bench, Print preferences | Connections, add printer, edit printer |
| Print preferences | Filament library, Palettes, Swatch bench, Devices | Connections, add preference, edit preference |

- [x] Home goes to the library. Browser Back and Forward restore the appropriate workspace. The legacy catalog address and filament detail address reach their current destinations.
- [x] Connections opens over each of the six destinations. Close returns to the originating screen. The host, tunnel example and MCP port refer to the current studio.
- [x] The interrupted-connection screen offers Reconnect. Restoring the host and retrying loads the requested workspace.

### Library and catalog

- [x] **Spools** — select the view, open a spool, inspect details and return to the grid.
- [x] **Spool shelf** — hover or focus to spread, rotate, open the filament, rotate the model and return to its slot. The animation regression also checks interrupted entry and reversal.
- [x] **Spool color wheel** — check the landscape neutral strip and portrait neutral row, spread a reel, open its sheet, rotate and close.
- [x] **Swatches** — open a swatch into its swatch preview, switch to the spool and return to the library.
- [x] **Colors** — select a flat color, inspect the filament and return.
- [x] **List** — open a row, return, combine search with material and swatch status, reach no matches and clear filters.
- [x] **Empty library** — enter each of the six views, follow its add action, and close the empty editor.
- [x] **Filament detail** — spool, swatch and uploaded label photo; populated and empty print history; edit and save back to the library; jump to the swatch bench with that filament selected.
- [x] **Log a print** — cancel to the detail sheet, then add a name, date and test image and save to history.
- [x] **Print photo** — open a thumbnail and return to the same filament.
- [x] **Remove print** — cancel and confirm. The last removal produces the empty history.
- [x] **Add filament** — check required fields, manual entry, diameter, inventory, visual packaging, catalog code match and reuse of a saved product code.
- [x] **Label intake** — camera unavailable, camera preview, capture, upload, remove and save; reopen the label in the filament sheet.
- [x] **Edit filament** — save an updated name, open its swatch bench, delete a disposable filament, and try deleting a palette member. The linked record stays available with an explanation.
- [x] **Catalog models** — enter from the library, shuffle colors, export the catalog, combine maker, filament type, diameter and package filters, then clear an empty result.
- [x] **Catalog specifications** — switch from models to the table, inspect a row, close it and return to the library.
- [x] **Material preview** — open from a model and from a specification row, change diameter, packaging and color, select a custom color, expand package specifications and a manufacturer color chart.
- [x] **Catalog to owned filament** — use the chosen package for a new filament, inspect the prefilled editor, save and return to the catalog.

### Palettes, devices and preferences

- [x] **Palette overview** — compare color, material and mixed palettes. Open each example and close back to the overview.
- [x] **New palette** — check the required name, add a third spool, reorder members, change relative parts, remove a member and save.
- [x] **Edit and delete palette** — change its type and save, reopen, confirm deletion and return to the list. Add and reorder put keyboard focus on the affected spool.
- [x] **Empty palettes** — the two-filament requirement and intake action are visible. Close intake to return.
- [x] **Device list** — inspect several models and locations; check the empty list and its single add action.
- [x] **Add printer** — check required nickname and model, fill the form and save to the list.
- [x] **Edit printer** — close an unsaved edit, reopen, save a note, then confirm deletion of the disposable printer.
- [x] **Preference list** — inspect studio-wide, printer-specific and material-specific settings, then check the empty list.
- [x] **Add preference** — check required fields, select a category, material and printer, enter the note and save.
- [x] **Edit preference** — discard, reopen, save, and confirm deletion. A concurrent edit prompts a reopen that fetches the latest saved note.

### Swatch bench

- [x] **To print** — select a filament, inspect its shape, download STL and mark printed. The item moves into Printed; the preview advances to the next outstanding item.
- [x] **Printed** — select a printed sample, return it to the queue and mark it again. Both groups share the document scroll.
- [x] **Batch and stand downloads** — download the outstanding ZIP, full library ZIP and stand STL. Empty queues omit unavailable batch actions.
- [x] **Empty bench** — view and export the sample swatch, open and dismiss filament intake, and export a sample comparison.
- [x] **Swatch style** — select Medallion, Viewfinder, Tile and Capsule. Compare individual models and four six-swatch stands; switch back to single models.
- [x] **Raised markings** — exercise all 16 combinations of brand, material, color and ID. Select the sticker recess; inspect fitted text before generating the plate.
- [x] **Style save and dismiss** — close an unsaved draft, reopen the saved style, save another shape and reopen it. A concurrent change can be recovered by closing and reopening.
- [x] **Print comparison** — enter through the footer, change filament, preview all four shapes, export a subset as one 3MF, clear all shapes and check the empty plate. Back restores the draft, stand choice and keyboard focus.
- [x] **Slicer actions** — check the unavailable state and the available-button handoff using a test double. Real STL, ZIP and 3MF files were generated. The tester rejects host slicer launches.

### Isolation and evidence

- [x] Each demo owns a temporary SQLite database and a distinct loopback origin. Restarting restores all examples. A database path and the personal studio's default port are rejected by the demo launcher.
- [x] Browser console errors and viewport overflow were checked during the walkthroughs. Keyboard entry, Escape, reduced motion and focus return were exercised.
- [x] Paired screenshots compare Spools, Shelf, Wheel, Swatches, Colors, List, filament detail, filament edit, catalog models, specifications and material preview with the previous commit. Fixed data, matched viewport and reduced motion make the comparison repeatable.
- [x] The GTK/WebKit desktop smoke run visited devices, preferences, palettes, the bench, style, comparison, library and catalog.

Camera success used a synthetic video feed. The uploaded barcode image exercises the photo path. Printer records are examples. Hardware printing, a physical camera, external vendor pages and real slicer GUI launches are outside the application-view audit.
