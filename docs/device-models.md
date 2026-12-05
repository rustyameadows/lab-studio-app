# Printer portraits

The original P1S, P2S and AMS 2 Pro models are standalone GLB files in `labstudio/static`. Import them into Blender or another glTF 2.0 viewer. Rebuild all three from the repository root with `blender -b -P tools/build_device_models.py`. The source uses millimetres, and the exported models use metres, Y up, front toward +Z.

Each printer has a fixed `Printer` mesh and a removable `rear` spool. The feeder has a fixed `AMS 2 Pro` body and separate meshes `ams1` through `ams4`, ordered left to right when viewed from the front. The feeder's origin is its mounting surface. Place it at Y = 0.464 m on a P1S or 0.484 m on a P2S. These are visual models for studio software. Internal mechanisms, screen graphics, carrier shapes and brackets are simplified.

For each slot, hide the whole mesh when empty. When loaded, assign the owned filament's display color to the `Filament` material on that mesh. Assign its flange tone to `Carrier`. The GLBs share materials across bays, so clone a material before changing it in a scene-graph client. Rear and AMS positions can be populated independently.

The devices API returns an `accessory` value (empty string or `ams-2-pro`) and a `loads` object mapping occupied slot names to numeric filament library IDs. An omitted slot in a submitted map is empty. Omit the whole map to preserve assignments. Updates require the current device revision. Changing the feeder to standalone unloads its four bays. Device assignments are manually recorded studio data.

A paired device shows a hardware report above Studio activity. The overview also shows the studio’s manually recorded status and last-used date. Both are optional and can be set in **Edit printer**. The API returns them as `status` and `last_used` (YYYY-MM-DD); an empty string clears either field. Changing filament assignments does not update the date. Model specifications describe the factory configuration.

Choose **Set filaments** to change a rear reel or AMS bay. Save or cancel to return to the overview. **Download model** exports the visible setup, including unsaved color selections. Its GLB contains just the installed hardware and occupied reels, with an independent material for each distinct filament shade.

## Visual references

- [Bambu Lab P1S quick start guide](https://cdn1.bambulab.com/documentation/quick-start-2024-01-17/Quick-Start-P1S_en.pdf)
- [Bambu Lab P2S specifications](https://store.bblcdn.com/s7/default/2d1a01cd2dca425eb071ccc28c26c9fa/spec.pdf) and [launch photographs](https://blog.bambulab.com/the-icon-redefined-meet-the-p2s-a-completely-reengineered-version-of-the-ultra-productive-p1-series/)
- [AMS 2 Pro specifications](https://store.bblcdn.com/s3/default/02bc9c24b207476a9608a314b8039509/AMS_2_Pro-EN.pdf) and [P2S combo assembly drawings](https://csm.bblcdn.com/hub/3ab981808ee14d2b87d87aa6dcede938.pdf)

When a fresh hardware report identifies an AMS bay, the Devices portrait uses its observed color or empty position. Library assignments stay intact. The load editor continues to edit the studio’s recorded choices.
