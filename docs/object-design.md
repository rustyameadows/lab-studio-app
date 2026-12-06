# Object design

Open **Design → Object library** to choose a form. **Games / Chess** contains all six original classic chess pieces. The basic forms are a cylinder, cube and sphere. **Import STL** adds a closed, outward-facing mesh in millimeters, up to 8 MiB. Imports keep their orientation, center their XY bounds on the design axis and rest on the build plate.

Design opens as a full-window canvas. **Inspector** shows or hides the editing controls and the Save and Export actions. On a phone, it opens below the model. The studio link in the upper left returns to the workspace you came from.

Drag the object to orbit, scroll to zoom and choose **Fit view** to reset the camera. Click the model or a numbered chip to select a region. Change width and height independently. On chess pieces, the waist control reshapes the middle of the piece and tapers back to the original foot and crown.

**Height bands** divide the form from bed to top. Drag the small boundary handles alongside the model, use their arrow keys or enter an exact height in the inspector. A dashed contour follows the cut around the visible surface while you drag. The height and filament bands update at each print layer. Release to keep the cut or press Escape to restore it. **Radial sectors** meet on the vertical center axis. Rotate the starting angle to place a seam. Use **Sectors · all bands** for a uniform layout. Choose a **Height band** and change **Sectors in band** to give the base, middle and crown independent subdivisions. The inspector shows the numbered sectors in the current band. Designs support up to 96 regions total.

Choose a filament for a region or use **Repeat colors** to cycle a studio palette or an ordered selection of spools. In **Repeat colors**, put filaments in order, rotate the sequence, and preview the result on the model. Apply it to one band or all bands. Each band starts at step one and keeps cycling if its sector count changes. Assigning a single sector a new filament returns that band to manual coloring. Existing pattern and surface colors are preserved unless you choose to replace them. **Apply this finish to whole band** copies a sector’s surface and print pattern to its neighboring sectors. A surface adds real relief to the region’s sidewall. It tapers at mating faces. **Surface filaments** uses the raised profile’s saved color boundaries or the weave’s yarn assignments. A print pattern can wrap the same relief with its own ink sequence. Layered Check profiles and the Pattern Designer collection are available as print patterns. Each design stores its pattern rows and ink assignments, and references a specific revision of each relief profile.

**Adjust surface** under the surface selector opens controls for the selected band or sector. Spacing and relief are in millimeters. Adjust orientation, assign filaments to the base and raised features, or set the heights at which their colors change. Weave offers ribbon width and warp/weft filaments. Stipple offers a seed. The model and the 3MF use these local settings. **Reset to library settings** restores the pinned revision. **Apply this finish to whole band** copies the adjustments to its other sectors.

**Save design** keeps an editable recipe in this studio. **Export 3MF** writes a single assembly of registered volumes with per-part material assignments. Choosing a P1S or P2S profile also sets the first and subsequent layer heights. Multicolor sectors can require filament changes on every layer. Three horizontal color bands can use just two changes.

The disposable demo includes **Fluted pawn**, **Eighteen-sector rook** and **Herringbone knight** in the object library.

## Agent access

1. Call `get_object_library` to discover a form or read a saved design. Use `import_design_object` for an agent-generated STL.
2. Obtain filament IDs from the studio and a profile or pattern revision from its library.
3. Call `save_object_design` with dimensions in millimeters, ascending cut heights, a uniform sector count or bottom-to-top `band_sectors`, and one assignment per region. Optional `band_repeats` supplies an ordered filament-ID list per band, with an empty list for manual colors. Each region accepts a filament ID, a relief profile reference such as `5@1`, and an optional pattern reference. Set `surface_inks` to use the profile’s filament assignments. Supply `surface_settings` on that region to override `pitch`, `height`, `angle`, kind-specific geometry, `color_stops` or individual `bindings`. A zero binding inherits the preceding color (the region filament for ground). To update an existing design, include its current revision and pattern snapshots.
4. Call `export_object_design` with the design ID and an optional machine to prepare the 3MF.
