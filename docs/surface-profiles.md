# Surface profiles

Open **Surface library**. Choose Tile, Cylinder, Cube or Sphere under **Swatch shape**. The choice follows you through the gallery, finish comparison, profile, editor and test plate on this client. You can change it while editing a finish without saving a new revision. In the editor, drag a slider or type a measurement to change the 3D sample. Drag the model to orbit, scroll or pinch to zoom, or select a top or front view. Hover or drag along the section to measure local relief on a face or around the forward half of a curved sample. With the section focused, the arrow keys step by 0.5 mm. Each save that changes the recipe creates a revision. Markings on previously prepared tiles continue to resolve to the original settings and filament.

## Printing a test

- Use **Compare finishes** in the gallery for up to six profiles in one owned filament.
- Open one profile and choose **Compare relief** for three heights in one filament, or **Compare filaments** for the same finish in up to three filaments. Smooth has a single flat reference height.
- The portable 3MF carries separate objects, material colors, plate placements and the recipe snapshots. Choose a printer or a saved print profile to include Bambu Studio settings. Check the plate and confirm the filament mapping in your slicer.
- Tiles measure 42 × 42 mm with a 2.4 mm base. The first 6 mm at the seating edge stays flat. Print with the labeled side down. The back identifies the finish, profile and revision, relief and pitch in millimeters, filament ID and tile code. The code identifies the recipe, so repeat prints can share a code.
- The cylinder has a 20 mm diameter and a 52 mm tall barrel. The 28 mm cube carries relief on the top and four sides. The 32 mm sphere has a flat base that brings its height to 30 mm. These nominal dimensions exclude relief. Solid samples carry the sample code underneath.
- After printing, **Record print** on the prepared sample to attach a note, a favorite or a photo. Preparing a file does not log a physical print.

## Applying a finish to a part

**Apply to STL** adds the revision's relief to a rectangular patch on a closed STL in millimeters, preserving source coordinates. Choose an outer flat face and enter patch dimensions and offsets from its bounding-box center as seen looking at that face. The suggested minimum wall is checked across the whole patch, including interior holes. Width and height are 2–80 mm and input files can be up to 2 MiB. The smooth profile returns the original shape. Curved and oblique face selection are outside this version.

Height is peak relief in millimeters; pitch is repeat spacing in millimeters. Orientation rotates the texture coordinates in degrees. At zero degrees ribs extend along the patch's vertical axis. Stipple uses a repeatable seed. Nozzle and layer settings on the recipe are suggestions. The chosen slicer profile controls the actual print.

## Agent use

Read `find_surface_profiles` and pin the `id` and `revision` with `get_surface_profile`. For a case, `apply_surface_to_face` takes a closed local STL, face, patch size and optional offsets, and writes a new STL. For test tiles, call `prepare_surface_plate` or `prepare_surface_sampler` with owned filament IDs and the optional `shape` (`tile`, `cylinder`, `cube`, or `sphere`). Both return the file and its tile identities. Use `get_surface_samples` to read prepared tiles and print observations, `record_surface_result` to attach an actual outcome, and `get_surface_result_photo` to inspect the print. The isolated tester includes an explicitly labeled example observation.

## Basket Weave

The ground supports two sets of ribbons. Warp runs vertically at zero orientation and weft runs horizontally. Their order reverses at each crossing. Pitch is the distance between adjacent ribbons, width is a percentage of pitch, and relief sets the height of the highest crossing. Around the cylinder the pattern fits whole repeats to close the seam.

In **Edit profile**, choose a ground, warp and weft from the filament library to save your colors with the finish. Unassigned roles show labeled example colors in the editor. **Test plate** shows the actual spools before download and lets you change them for a single print. The 3MF keeps the materials aligned as parts of one object. Assign each project filament to its physical slot in the slicer. Applying the finish to an STL exports the relief in a single material.

For MCP, pass `kind="weave"`, `band_width` (40–92), and `bindings` with owned filament IDs for `ground`, `warp`, and `weft` to `save_surface_profile`. On `prepare_surface_plate`, `filaments` supplies the ground, while `warp_id` and `weft_id` optionally override the saved assignments. An unassigned ribbon uses the ground on MCP exports. Sample history records all three actual filaments.
