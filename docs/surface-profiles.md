# Surface profiles

Open **Surface library**. Choose Tile, Cylinder, Cube or Sphere under **Swatch shape**. The choice follows you through the gallery, finish comparison, profile, editor and test plate on this client. You can change it while editing a finish without saving a new revision. In the editor, drag a slider or type a measurement to change the 3D sample. Drag the model to orbit, scroll or pinch to zoom, or select a top or front view. Hover or drag along the section to measure local relief on a face or around the forward half of a curved sample. With the section focused, the arrow keys step by 0.5 mm. Each save that changes the recipe creates a revision. Markings on previously prepared tiles continue to resolve to the original settings and filament.

## Printing a test

- Use **Compare finishes** in the gallery for up to six profiles in one owned filament.
- Open one profile and choose **Compare relief** for three heights in one filament, or **Compare filaments** for the same finish in up to three filaments. Smooth has a single flat reference height.
- The portable 3MF carries separate objects, material colors, plate placements and the recipe snapshots. Choose a printer or a saved print profile to include Bambu Studio settings. Check the plate and confirm the filament mapping in your slicer.
- Tiles measure 42 × 42 mm with a 2.4 mm base. The first 6 mm at the seating edge stays flat. Print with the labeled side down. The back identifies the finish, profile and revision, relief and pitch in millimeters, filament ID and tile code. The code identifies the recipe, so repeat prints can share a code.
- The cylinder has a 20 mm diameter and a 52 mm tall barrel. The 28 mm cube carries relief on the top and four sides. The 32 mm sphere has a flat base that brings its height to 30 mm. These nominal dimensions exclude relief. Solid samples carry the sample code underneath.
- After printing, **Record print** on the prepared sample to attach a note, a favorite or a photo. Preparing a file does not log a physical print.

## Multicolor relief

Open a rib, bump, stipple or knurl profile and choose **Edit colors**. Click a region on the 3D model or its named chip, then choose an owned filament. Drag either handle on the color boundary strip to change where the raised feature and its top change material. The readouts show the percentage of peak relief and its height in millimeters. The tops inherit the feature color until you assign a third filament. **Save as copy** keeps the original finish available. **Test plate** can override each assignment for one export. A 3MF keeps the materials aligned in one object.

In the isolated tester, **Porcelain dots** uses white bumps on ice blue. **Signal ribs** uses dark green, ice blue and yellow. To apply your colors to an imported part, open the saved profile and choose **Apply to STL**, then download the textured 3MF.

Agents can save owned filament IDs in `bindings` under `ground`, `relief` and `crest`. Pass `color_stops` as two increasing integer percentages from 1 to 99. Existing recipes use 18 and 62. For a plate, `filaments` sets the base. Omit `relief_id` or `crest_id` to reuse saved assignments, or pass zero to inherit the preceding color. For a textured part, pass the base as `filament_id` to `apply_surface_to_face`.

## Applying a finish to a part

**Apply to STL** adds the revision's relief to a rectangular patch on a closed STL in millimeters, preserving source coordinates. Choose an outer flat face and enter patch dimensions and offsets from its bounding-box center as seen looking at that face. The suggested minimum wall is checked across the whole patch, including interior holes. Width and height are 2–80 mm and input files can be up to 2 MiB. The smooth profile returns the original shape. Curved and oblique face selection are outside this version.

Height is peak relief in millimeters; pitch is repeat spacing in millimeters. Orientation rotates the texture coordinates in degrees. At zero degrees ribs extend along the patch's vertical axis. Stipple uses a repeatable seed. Nozzle and layer settings on the recipe are suggestions. The chosen slicer profile controls the print unless the sample specifies physical layers.

## Agent use

Read `find_surface_profiles` and pin the `id` and `revision` with `get_surface_profile`. For a case, `apply_surface_to_face` takes a closed local STL, face, patch size and optional offsets, and writes a new STL. For test tiles, call `prepare_surface_plate` or `prepare_surface_sampler` with owned filament IDs and the optional `shape` (`tile`, `cylinder`, `cube`, or `sphere`). Both return the file and its tile identities. Use `get_surface_samples` to read prepared tiles and print observations, `record_surface_result` to attach an actual outcome, and `get_surface_result_photo` to inspect the print. The isolated tester includes an explicitly labeled example observation.

## Basket Weave

The ground supports two sets of ribbons. Warp runs vertically at zero orientation and weft runs horizontally. Their order reverses at each crossing. Pitch is the distance between adjacent ribbons, width is a percentage of pitch, and relief sets the height of the highest crossing. Around the cylinder the pattern fits whole repeats to close the seam.

In **Edit profile**, choose a ground, warp and weft from the filament library to save your colors with the finish. Unassigned roles show labeled example colors in the editor. **Test plate** shows the actual spools before download and lets you change them for a single print. The 3MF keeps the materials aligned as parts of one object. Assign each project filament to its physical slot in the slicer. Applying the finish to an STL exports the relief in a single material.

For MCP, pass `kind="weave"`, `band_width` (40–92), and `bindings` with owned filament IDs for `ground`, `warp`, and `weft` to `save_surface_profile`. On `prepare_surface_plate`, `filaments` supplies the ground, while `warp_id` and `weft_id` optionally override the saved assignments. An unassigned ribbon uses the ground on MCP exports. Sample history records all three actual filaments.

## Layered Check

This finish divides a smooth upright wall between three filaments. In a plain row the columns alternate between ground and column colors. A band row uses the band color across both of its edges and in every other square. Inside each remaining square the column and band filaments alternate on successive Z layers. The editor shows a magnified repeat beside the layer readout.

**Column width** sets the target width in millimeters. Columns fit in pairs around the sample. **Crossing lines** sets the number of courses inside a band. **Layers per edge** independently sets the thickness of each continuous border. The starter uses 39 layers per row, with four solid layers above and below the 31 alternating interior layers (16 column, 15 band). At 0.20 mm this gives a 7.8 mm row and 0.8 mm edges.

The tile prints upright as a 42 × 4 × 16 mm coupon. The cylinder, cube and sphere keep their usual envelopes. A Bambu project sets both the first and subsequent layer heights from the recipe. For portable 3MF, set the same fixed layer height in your slicer. Choose the three physical filaments when mapping project colors to the printer.

In **Edit profile → Paint lines**, select a filament brush and paint either half of the plain row or crossing. Each stroke repeats across the sample. Painting a lower or upper edge assigns that course around the full perimeter. Line 1 is the bottom of the selected section. The arrow keys select a line and side, and Space applies the brush. Undo reverses a stroke. **Save as copy** keeps a variation beside its source profile. Reassigning a filament recolors every course painted with its role.

In MCP, optional `line_paint` maps a section and line number to the left and right filament roles. For example, `{"crossing:3":["weft","ground"],"upper:1":["warp","warp"]}` paints the right side of crossing line 3 with the ground filament and both sides of the first upper edge line with the column filament. For a shorter section, lines beyond its current length remain available when it is expanded again.

In MCP, save a surface profile with `kind="layered_check"`, `height=0`, `pitch`, `layer`, `band_layers`, and `edge_layers`. The existing binding keys `ground`, `warp`, and `weft` correspond to ground, column, and band. Use `prepare_surface_plate` to export it.

## Pattern designer

Open **Surface library → Pattern designer**. Start with Solid, Stepped twill or a copy of Layered Check. Opening a saved Layered Check from its profile carries its painted courses and filament bindings into the designer.

Browse **Pattern collection** to open a built-in repeat as an editable draft. Each card shows the repeat laid flat and wrapped on its sample form. The designer matches colors to distinct owned filaments from one material family. When a color has no match, its original ink stays visible until you assign a filament. Saving creates a personal copy. Agents can browse the same drafts with `get_pattern_collection`.

Each column is one division across the repeat. Each course is one row read upwards from the build plate. Add library filaments, select a brush color and drag in the draft. Paint individual cells, full rows, columns, connected regions or alternating courses. **Magnify courses** lets you paint twelve rows at a time. Arrow keys move the draft cursor, Space paints, and Undo reverses a stroke. Changing a brush filament recolors every cell assigned to that palette position.

Choose a form and adjust the wrap count, layers per course, starting course and physical layer height. Flat forms repeat across each face. Round forms close a whole number of repeats at the seam. The waisted drum narrows the same pattern through its middle. Drag the form to orbit or scroll to zoom.

Enter sample dimensions beneath the Pattern designer preview, or open **Sample dimensions** beside the shape in the Surface library and editor. Rectangular forms accept independent width, depth and height. Round forms accept diameter and height. Enter decimal millimeters or change the height unit to **layers** to use the recipe’s layer height. Changing the height stops or extends the pattern at its authored layer spacing. Pattern dimensions are saved with the design. Surface dimensions follow the selected shape on this computer and are recorded with each prepared sample.

The MCP surface and pattern tools accept `sample_width_mm` and `sample_depth_mm` for rectangular forms or `sample_diameter_mm` for round ones. Supply one of `sample_height_mm` and `sample_layers`. A machine project sets its first and subsequent layer heights for a layer-count sample. With portable geometry, use the same layer height in your slicer.

Save the design to reopen it from **Saved patterns**. **Export 3MF** prepares the current design with separate material volumes. P1S and P2S project exports set both the initial and subsequent print layer heights to the authored value. For portable geometry, set that layer height in your slicer. The palette supports up to eight filaments. Choose a filament setup your printer can feed.

Agents can use `list_pattern_designs`, `save_pattern_design` and `prepare_pattern_sample`. Repeat rows are bottom-up arrays of zero-based indices into an ordered list of library filament IDs.
