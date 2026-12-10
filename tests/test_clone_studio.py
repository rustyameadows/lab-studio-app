import unittest
from unittest.mock import patch

from labstudio import clone_paths as paths
from labstudio.clone_studio import allocation, compare_option, comparison_options, extend_probe, native_front, receiver_layout


class CloneLedgerTests(unittest.TestCase):
    def plan(self, *volumes):
        return dict(capacity=100, available=sum(volumes), slots=[(0, 0), (90, 0)],
                    events=[dict(volume=v) for v in volumes])

    def test_partial_clone_uses_no_fresh_material(self):
        self.assertEqual(allocation(self.plan(40, 20), 1, False), [(40, 0, 0), (20, 0, 0)])

    def test_bounded_comparison_uses_real_capacity_and_distinct_policies(self):
        one, two = dict(count=1, finish=False), dict(count=2, finish=False)
        self.assertEqual(comparison_options(self.plan(0)), [])
        self.assertEqual(comparison_options(self.plan(75)), [one, dict(count=1,finish=True)])
        self.assertEqual(comparison_options(self.plan(100)), [one])
        self.assertEqual(comparison_options(self.plan(150)), [one, two])
        self.assertEqual(comparison_options(self.plan(5000)), [one, two])
        self.assertEqual(comparison_options(dict(self.plan(500),slots=[])), [])

    def test_comparisons_validate_before_cache_and_preserve_existing_verified_export(self):
        job = dict(plan=dict(self.plan(30), seconds=500), display=b"x", donor=b"y", export=("ticket",b"a",1))
        with patch("labstudio.clone_studio.compile_plate", side_effect=ValueError("Unrecognized move")):
            with self.assertRaisesRegex(ValueError,"Unrecognized move"):
                compare_option(job,0)
        self.assertEqual(job["comparisons"],{})
        with patch("labstudio.clone_studio.compile_plate",return_value=(b"z",dict(seconds=512,grams=7,stockGrams=7))) as verify:
            self.assertEqual(compare_option(job,0)["deltaSeconds"],12)
            self.assertEqual(compare_option(job,0)["netGrams"],0)
            self.assertEqual(compare_option(job,0)["changes"],1)
            self.assertEqual(verify.call_count,1)
        self.assertEqual(job["export"],("ticket",b"a",1))
        with self.assertRaises(ValueError):
            compare_option(job,12)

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
        a = "".join(text for _, text in reader.sections(.5 * paths.AREA, resume))
        b = "".join(text for _, text in reader.sections(1.5 * paths.AREA, resume))
        self.assertIn("G1 X7.50000 Y5.00000 E0.25000000", a)
        self.assertIn("G1 X7.50000 Y5.00000 F9000", b)
        self.assertIn("; LAB RECEIVER 2", b)
        self.assertIn("G1 X100.00000 Y160.00000 F9000", b)
        self.assertTrue(b.endswith("G1 F1100.0000\n; LAB CLONE END\n"))
        self.assertEqual(reader.index, len(reader.path))

    def test_all_receivers_finish_a_layer_before_any_receiver_starts_the_next(self):
        style = ("Outer wall", .42, .2, 100, 500)
        path = [((5, 5, z), (15, 5, z), 1, 2400, style) for z in (.2,.4,.6)]
        cursor = paths.Cursor(path, [(0,0),(30,0),(60,0)])
        resume = paths.Move(0,(100,160,2), (100,161,2), .01, 1000, 1100, style, 2, None)
        # First switch crosses a layer and stops halfway down the next line.
        gcode = "".join(text for _, text in cursor.sections(4.5 * paths.AREA, resume))
        slots = [int(line.split()[-1]) for line in gcode.splitlines() if line.startswith("; LAB RECEIVER")]
        self.assertEqual(slots, [1,2,3,1,2,3])
        self.assertEqual(gcode.count(" E0.50000000 F"), 3)
        self.assertEqual(gcode.count(" E1.00000000 F"), 3)
        end = "".join(text for _, text in cursor.sections((4.5 * paths.AREA)-1e-10, resume))
        for x in (10,40,70):
            self.assertIn(f"G1 X{x:.5f} Y5.00000 F9000", end)
        self.assertEqual(cursor.index, len(path))
        self.assertAlmostEqual(cursor.deposited, 9*paths.AREA)

    def test_native_front_accounts_for_arc_extrema_and_travel(self):
        resume = paths.Move(0,(10,100,.2),(20,100,.2),1,1000,1000,(),.2,None)
        self.assertEqual(native_front(["G3 X20 Y100 I5 J0 F9000"],resume), 95)
        self.assertEqual(native_front(["G1 X10 Y75","G1 X10 Y100"],resume), 75)


class CloneLayoutTests(unittest.TestCase):
    profile = dict(extruder_clearance_max_radius="72", extruder_clearance_dist_to_rod="36.5",
                   extruder_clearance_height_to_lid="141.5", printable_height="256",
                   extruder_clearance_height_to_rod="32.5", nozzle_height="4.2")

    def test_tall_equal_height_clones_fill_multiple_rows(self):
        plan = receiver_layout([90,140,121,171],49,195,self.profile,.2)
        self.assertEqual((plan["rows"],plan["columns"]), (3,6))
        self.assertEqual(len(plan["slots"]),18)
        for dx,dy in plan["slots"]:
            self.assertGreaterEqual(90+dx,8)
            self.assertGreaterEqual(140+dy,8)
            self.assertLessEqual(121+dx,248)
            self.assertGreaterEqual(195-(171+dy),80)

    def test_lid_front_lane_and_nozzle_limits_explain_zero_positions(self):
        for h, front, step, text in [(140,195,.2,"vertical"),(45,110,.2,"usable depth"),(45,195,3,"layer step")]:
            layout = receiver_layout([90,140,121,171],h,front,self.profile,step)
            self.assertFalse(layout["slots"])
            self.assertIn(text,layout["layoutReason"])

    def test_oversized_width_cannot_be_fixed_by_moving_the_display_back(self):
        layout = receiver_layout([0,0,245,20],40,195,self.profile,.2)
        self.assertEqual(layout["layoutLimit"], "width")
        self.assertIn("240 mm", layout["layoutReason"])

    def test_native_tall_receiver_lifts_cover_park_without_replacing_end_code(self):
        from labstudio.clone_studio import GCODE, packed, receiver_park

        def footer(lifts):
            a,b,c,d = lifts
            return (f"; MACHINE_END_GCODE_START\nG92 E0\nG90\nG1 Z{a} F900 ; clearance\n"
                    f"G150.3\nG90\nG1 Z{b} F900\nT65535\nG150.1 F8000\nG150.3\n"
                    f"    G1 Z{c} F600\n    G1 Z{d}\n")

        display = footer([3.6,13.2,81.6,79.6]) + "M104 S0 ; display end temperature\n"
        receiver = footer([42.4,52,101,99]) + "M104 S0 ; receiver end temperature\n"
        source = packed({GCODE:receiver.encode()})
        actual = receiver_park(display, source, 42, 256)
        self.assertEqual(actual, footer([42.4,52,101,99]) + "M104 S0 ; display end temperature\n")
        for altered in (display.replace("G90", "G91", 1), display.replace("G150.3", "G28 X", 1)):
            with self.assertRaisesRegex(ValueError, "park sequence"):
                receiver_park(altered, source, 42, 256)
        for top, ceiling in [(43,256), (42,100)]:
            with self.assertRaisesRegex(ValueError, "shutdown lifts"):
                receiver_park(display, source, top, ceiling)

    def test_adaptive_probe_covers_new_lane(self):
        expanded = extend_probe("G29 A1 X50 Y80 I40 J40\nG29 A2 X50 Y80 I40 J40\n", [8,8,100,100])
        self.assertEqual(expanded.count("X8.0000 Y8.0000 I92.0000 J112.0000"), 2)
        with self.assertRaises(ValueError):
            extend_probe("G29", [8,8,100,100])
