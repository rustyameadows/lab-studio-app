import math
import unittest
from io import BytesIO

from labstudio.design_slice import STRIDE, deposition, design_placement, material_breakdown


class DesignSliceTests(unittest.TestCase):
    def test_placement_uses_the_sliced_assembly_and_ignores_component_offsets(self):
        model = b"""<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
          <resources><object id="2"><components><component objectid="1"
            transform="1 0 0 0 1 0 0 0 1 -3 0 34.2"/></components></object></resources>
          <build><item objectid="2" transform="0 -1 0 1 0 0 0 0 1 114 136 0"/></build>
        </model>"""
        self.assertEqual(design_placement(BytesIO(model)), [0, -1, 0, 1, 0, 0, 0, 0, 1, 114, 136, 0])
        identity = b'<model><build><item objectid="2"/></build></model>'
        self.assertEqual(design_placement(BytesIO(identity)), [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])

    def test_layers_widths_tools_and_arcs_follow_printed_moves(self):
        gcode = b"""
M83
T1
G1 X100 Y100 Z.2 E2
; CHANGE_LAYER
; Z_HEIGHT: 0.2
; LAYER_HEIGHT: 0.2
; FEATURE: Inner wall
; LINE_WIDTH: 0.48
G1 X102 E.1
G1 X103 E-.2
; FEATURE: Prime tower
G1 X110 Y110 E1
G1 X104 Y100
T0
; FEATURE: Sparse infill
G3 X106 Y100 I1 J0 E.5
; CHANGE_LAYER
; Z_HEIGHT: 0.36
; LAYER_HEIGHT: 0.16
G1 Z.36
M82
G92 E20
G91
G1 Y2 E20.4
G1 X1 E20.1
G92 X0 Y0
; FEATURE: Custom
G1 Y200 E300
"""
        layers, bounds, paths, _ = deposition(BytesIO(gcode), {1, 2})
        self.assertEqual([l["z"] for l in layers], [0.2, 0.36])
        self.assertEqual([l["height"] for l in layers], [0.2, 0.16])
        self.assertEqual([l["tools"] for l in layers], [[1, 2], [1]])
        self.assertGreater(layers[0]["end"], 3)
        self.assertEqual(layers[1]["end"], layers[0]["end"] + 1)
        self.assertEqual(list(paths[:2]), [100, 100])
        self.assertAlmostEqual(paths[6], 0.48)
        self.assertEqual(paths[8], 2)
        self.assertEqual(list(paths[-STRIDE : -STRIDE + 2]), [106, 100])
        self.assertEqual(list(paths[-6:-4]), [106, 102])
        self.assertEqual(bounds[0:3:2], [100, 106])
        self.assertEqual(bounds[3], 102)

    def test_empty_result_reports_an_error(self):
        with self.assertRaisesRegex(ValueError, "no object extrusion"):
            deposition(BytesIO(b"; Z_HEIGHT: 0.2\nG1 X50 Y50\n"), {1})

    def test_virtual_and_modal_flush_are_separate_from_the_tower_and_object(self):
        gcode = b"""; Z_HEIGHT: .2
M83
; FEATURE: Outer wall
G1 X10 E1
; FEATURE: Prime tower
; WIPE_TOWER_START
G1 X12 E2
G1 E-2
G1 E2
T1
; VFLUSH_START
;VG1 E6 F200
; VFLUSH_END
; WIPE_TOWER_END
M82
G92 E30
; FLUSH_START
G1 E39
G1 E38
; FLUSH_END
; FEATURE: Inner wall
G1 X20 E39
"""
        _, _, paths, lengths = deposition(BytesIO(gcode), {1: {}, 2: {}})
        self.assertEqual(len(paths) // STRIDE, 2)
        settings = {"filament_density": [1, 1.2], "filament_diameter": [2, 2]}
        report = {
            "filaments": [{"id": 2, "main_used_g": 4}, {"id": 1, "main_used_g": 3}],
            "filament_change_times": 1,
            "feature_type_times": {"Flush": 23.5},
        }
        breakdown = material_breakdown(lengths, {1: {}, 2: {}}, settings, report)
        self.assertEqual(breakdown["changes"], 1)
        self.assertEqual(breakdown["feature_seconds"], {"Flush": 23.5})
        self.assertEqual(breakdown["use"]["model"]["grams"], 7)
        self.assertAlmostEqual(breakdown["use"]["purge"]["volume"], 14 * math.pi)
        self.assertAlmostEqual(
            breakdown["use"]["purge"]["grams"], 14 * math.pi * 0.0012
        )
        self.assertAlmostEqual(breakdown["use"]["tower"]["volume"], 2 * math.pi)
        no_metrics = material_breakdown(lengths, {1: {}, 2: {}}, {}, {})
        self.assertEqual(no_metrics["use"], {})
        self.assertIsNone(no_metrics["changes"])
