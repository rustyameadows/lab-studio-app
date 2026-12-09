import unittest

from labstudio import clone_paths as paths
from labstudio.clone_studio import allocation, extend_probe


class CloneLedgerTests(unittest.TestCase):
    def plan(self, *volumes):
        return dict(capacity=100, available=sum(volumes), slots=[(0, 0), (90, 0)],
                    events=[dict(volume=v) for v in volumes])

    def test_partial_clone_uses_no_fresh_material(self):
        self.assertEqual(allocation(self.plan(40, 20), 1, False), [(40, 0, 0), (20, 0, 0)])

    def test_top_up_is_only_on_last_positive_change(self):
        self.assertEqual(allocation(self.plan(40, 20, 0), 1, True),
                         [(40, 0, 0), (20, 40, 0), (0, 0, 0)])

    def test_fill_two_and_keep_overflow_in_chute(self):
        self.assertEqual(allocation(self.plan(170, 50, 30), 2, True),
                         [(170, 0, 0), (30, 0, 20), (0, 0, 30)])

    def test_reject_zero_transition_and_unplaceable_count(self):
        for plan, count in [(self.plan(0), 1), (self.plan(75), 3)]:
            with self.assertRaises(ValueError):
                allocation(plan, count, True)


class CloneToolpathTests(unittest.TestCase):
    macro = ("M620.10 A0 F300 L30 H0.4\nM620.10 A1 F300 L30 H0.4\n"
             "; VFLUSH_START\n;VG1 E10 F200\n;VG1 E20 F300\nSYNC T6\n; VFLUSH_END\n"
             "M628 S0\n;VM109 S218\n\nM629\n")

    def test_partial_flush_sets_both_native_lengths_and_preview(self):
        macro = paths.remaining_flush(self.macro, 18 * paths.AREA)
        self.assertEqual([float(m[2]) for m in paths.LENGTH.findall(macro)], [18, 18])
        self.assertEqual([float(m[0]) for m in paths.VFEED.findall(macro)], [10, 8])
        self.assertIn("M628 S0", macro)

    def test_full_recovery_preserves_incoming_temperature(self):
        macro = paths.remaining_flush(self.macro, 0)
        self.assertIn("M109 S218", macro)
        self.assertNotIn("M628 S0", macro)

    def test_interrupted_receiver_resumes_mid_line_with_active_style(self):
        style = ("Outer wall", .42, .2, 100, 500)
        reader = paths.Cursor([((5, 5, .2), (15, 5, .2), 1, 2400, style)], [(0,0), (90,0)])
        resume = paths.Move(0,(100,160,2), (100,161,2), .01, 1000, 1100, style, 2, None)
        a = reader.draw(.5 * paths.AREA, resume)
        b = reader.draw(1.5 * paths.AREA, resume)
        self.assertIn("G1 X10.00000 Y5.00000 E0.50000000", a)
        self.assertIn("G1 X10.00000 Y5.00000 F9000", b)
        self.assertIn("; LAB RECEIVER 2", b)
        self.assertIn("G1 X100.00000 Y160.00000 F9000", b)
        self.assertTrue(b.endswith("G1 F1100.0000\n; LAB CLONE END\n"))
        self.assertEqual(reader.slot, 2)

    def test_adaptive_probe_covers_new_lane(self):
        expanded = extend_probe("G29 A1 X50 Y80 I40 J40\nG29 A2 X50 Y80 I40 J40\n", [8,8,100,100])
        self.assertEqual(expanded.count("X8.0000 Y8.0000 I92.0000 J112.0000"), 2)
        with self.assertRaises(ValueError):
            extend_probe("G29", [8,8,100,100])
