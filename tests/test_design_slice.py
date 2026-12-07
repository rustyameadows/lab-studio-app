import unittest
from io import BytesIO

from labstudio.design_slice import STRIDE, deposition


class DesignSliceTests(unittest.TestCase):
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
; Z_HEIGHT: 0.4
G1 Z.4
M82
G92 E20
G91
G1 Y2 E20.4
G1 X1 E20.1
G92 X0 Y0
; FEATURE: Custom
G1 Y200 E300
"""
        layers, bounds, paths = deposition(BytesIO(gcode), {1, 2})
        self.assertEqual([l["z"] for l in layers], [0.2, 0.4])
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
