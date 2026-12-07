import io
import math
import unittest
from zipfile import ZipFile

from labstudio.marking_mesh import oriented_solid
from labstudio.reusable_spools import (
    PARTS,
    STYLES,
    TEST_HALF,
    TURN,
    design,
    half_model,
    kit,
    latch,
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

    def test_positive_lock_through_insertion_turn_backdrive_and_axial_pull(self):
        for style, (_, _, face, _) in STYLES.items():
            for test in (False, True):
                with self.subTest(style=style, test=test):
                    body = half_model(style, "socket", test)
                    keyed = half_model(style, "keyed", test)
                    width = 2 * (TEST_HALF + face) if test else design(style)["width"]
                    spring = latch(face).mirror((0, 1, 0))
                    stationary = body - spring

                    def mate(angle, gap=0, keyed=keyed, width=width):
                        return keyed.rotate((180, 0, -angle)).translate(
                            (0, 0, width + gap)
                        )

                    for entry in (0, 120, 240):
                        for gap in range(0, math.ceil(width / 2) + 1, 2):
                            self.assertLess((body ^ mate(entry, gap)).volume(), 0.0001)
                        for angle in range(TURN + 1):
                            # Only the release spring can contact the moving half.
                            self.assertLess(
                                (stationary ^ mate(entry + angle)).volume(), 0.0001
                            )
                        seated = entry + TURN
                        self.assertLess((body ^ mate(seated)).volume(), 0.0001)
                        self.assertLess((body ^ mate(seated, 0.2)).volume(), 0.0001)
                        for gap in (0, 0.2):
                            self.assertGreater(
                                (spring ^ mate(seated - 1, gap)).volume(), 0.5
                            )
                        # Pull engages all three rigid lugs; over-turn hits the fixed track ends.
                        pull = body ^ mate(seated, 0.45)
                        self.assertEqual(
                            len([c for c in pull.decompose() if c.volume() > 0.5]), 3
                        )
                        self.assertGreater((stationary ^ mate(seated + 1)).volume(), 1)

    def test_thumb_travel_clears_blade_before_the_overtravel_stop(self):
        for style, (_, _, face, _) in STYLES.items():
            beam = latch(face)
            fixed = half_model(style, "socket") - beam.mirror((0, 1, 0))

            def depressed(tooth_stroke, beam=beam):
                # Geometric travel envelope for a cantilever loaded at the pad.
                # The physical spring force and endurance require a printed pair.
                def flex(vertex):
                    x, y, z = vertex
                    span = 82.55 - 30
                    t = max(0, (math.degrees(math.atan2(y, x)) - 30) / span)
                    length = (106 - 30) / span
                    stroke = tooth_stroke * t**2 * (3 * length - t) / (3 * length - 1)
                    scale = 1 - stroke / math.hypot(x, y)
                    return x * scale, y * scale, z

                return beam.warp(flex).mirror((0, 1, 0))

            pressed = depressed(1.45)
            self.assertLess((fixed ^ pressed).volume(), 0.0001)
            self.assertGreater((fixed ^ depressed(2)).volume(), 1)
            released = fixed + pressed
            for angle in range(TURN, -1, -1):
                self.assertLess((released ^ placed_key(style, angle)).volume(), 0.0001)

    def test_lock_test_download_is_two_closed_bed_facing_parts(self):
        for style in STYLES:
            parts = oriented_solid(model_file(style, "lock-test"), False).decompose()
            self.assertEqual(len(parts), 2)
            self.assertTrue(all(p.bounding_box()[2] == 0 for p in parts))
            self.assertLess(
                sum(p.volume() for p in parts),
                0.45 * sum(half_model(style, p).volume() for p in PARTS),
            )
