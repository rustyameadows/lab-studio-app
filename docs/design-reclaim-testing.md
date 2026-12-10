# Design, slicing and reclaim checks

Use a disposable Studio database and an installed Bambu Studio CLI with the P2S presets. The browser checks also need Playwright, its Chromium browser, and Node. Run these commands from the repository root. Each native run writes files for inspection and never contacts a printer.

| Change to try | What to verify |
| --- | --- |
| Split and rotate bands, add an alternating pattern, and give raised relief its own color | Compare object extrusion by filament, layer and position. The neighboring band should retain its previous assignment. |
| Paint across a named part boundary, paint a single road, and put a nozzle-sized dot on the top, side or build-plate face | Check that the assigned filament actually extrudes at the expected coordinates and that the preview agrees with the native G-code. |
| Place several stamps, a stamp with a hole, or matching inlays on both faces | Check placement, relief height, the opening, and the first and last colored layers. Invalid placements should explain why they failed. |
| Import a Bambu project with a cutout, a later insert, or a mirrored instance | Compare the original slice to the saved and re-exported design. Probe the opening on every printed layer and confirm that the insert or second instance survives. |
| Edit in the browser, save, slice, change the quantity and download | Check the saved recipe, the invalid quantity state, the material balance, the checksum, and which receivers have extrusion in the downloaded plate. |
| Mix short and tall receivers, independent layer heights, repeated shapes and color preferences | Match emitted receiver moves against the original single-tool slices. Compare the prime tower, display moves, bed clearance, parking and both fresh-filament policies. |
| Try absent color changes, unsupported floating regions, impossible layouts, missing profiles or excessive receiver counts | Verify that the user gets an explanation and cannot download an unverified plate. |

## Repeat the native battery

```sh
python -m tests.native.design_matrix --output /tmp/lab-designs
python -m tests.native.import_roundtrip --output /tmp/lab-imports
python -m tests.native.reclaim_matrix --output /tmp/lab-reclaim
python -m tests.native.reclaim_matrix --generated 20 --seed 91027 --output /tmp/lab-generated
node --test tests/native/reclaim-browser.cjs
```

Set `RECLAIM_UI_EVIDENCE` to a directory to keep the browser's downloaded print plate. The design matrix records its results in `results.json`. The generated reclaim run saves the exact display, receivers and allocation policy in each case's input JSON. Reuse the same seed and count to reproduce a failure. Change the seed for a new sample.

To repeat the canvas interaction and unit checks:

```sh
node --test --test-concurrency=1 tests/browser/design-views.cjs tests/browser/design-swatch-edits.cjs tests/browser/surface-masks.cjs tests/browser/slice-paint.cjs tests/browser/stamp-artwork.cjs tests/browser/slice-insights.cjs tests/browser/clone-receivers.cjs
python -m unittest discover -s tests
```

The missing-filament check identifies colors absent from the entire model toolpath. A particular mark can disappear while the same filament prints elsewhere. Keep spatial checks for fine details even when all colors appear in the slice. Physical adhesion, nozzle clearance on the actual machine and the appearance of blended filament require a print.
