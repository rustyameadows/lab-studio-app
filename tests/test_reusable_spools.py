import io
import unittest
from zipfile import ZipFile

from labstudio.marking_mesh import oriented_solid
from labstudio.reusable_spools import (
    PARTS,
    STYLES,
    TURN,
    design,
    half_model,
    kit,
    model_file,
    part_name,
    placed_key,
)


class ReusableSpoolTest(unittest.TestCase):
    def test_bed_orientation_closed_halves_and_distinct_designs(self):
        for style in STYLES:
            with self.subTest(style=style), ZipFile(io.BytesIO(kit(style))) as package:
                for part in PARTS:
                    model = package.read(part_name(style, part))
                    self.assertEqual(model, model_file(style, part))
                    solid = oriented_solid(model, False)
                    self.assertEqual(len(solid.decompose()), 1)
                    self.assertEqual(
                        solid.bounding_box()[:5], (-100, -100, 0, 100, 100)
                    )
                self.assertIn(b"clockwise", package.read("Assembly.txt"))
        self.assertGreater(
            half_model("sweep", "socket").volume(),
            half_model("slim", "socket").volume(),
        )

    def test_bayonet_travel_snap_and_retention(self):
        for style in STYLES:
            with self.subTest(style=style):
                socket = half_model(style, "socket")

                def overlap(angle, gap, socket=socket, style=style):
                    return (socket ^ placed_key(style, angle, gap)).volume()

                for gap in range(15):
                    self.assertLess(overlap(0, gap), 0.0001)
                for angle in range(TURN + 1):
                    clash = socket ^ placed_key(style, angle)
                    # Only the spring lug contacts the cam. The two rigid lugs
                    # pass freely, including as they meet their closing stops.
                    self.assertLess(clash.volume(), 1.1)
                    if clash.volume() > 0.0001:
                        self.assertGreater(clash.bounding_box()[0], 30)
                self.assertGreater(overlap(17, 0), 0.1)
                self.assertLess(overlap(TURN, 0), 0.0001)
                self.assertGreater(overlap(TURN, 3), 10)
                self.assertGreater(overlap(TURN + 8, 0), 10)
                self.assertAlmostEqual(
                    placed_key(style).bounding_box()[5], design(style)["width"]
                )
