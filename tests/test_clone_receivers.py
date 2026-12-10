import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from labstudio.store import Store
from labstudio import clone_paths as paths, clone_receivers as receivers, clone_studio as studio


PROFILE = dict(extruder_clearance_max_radius=72, extruder_clearance_dist_to_rod=36.5,
               extruder_clearance_height_to_lid=141.5, printable_height=256,
               extruder_clearance_height_to_rod=32.5, nozzle_height=4.2)
STYLE = ("Outer wall", .42, .2, 100, 500)


def path(rows):
    return [((4., 8., z), (8., 8., z), volume / paths.AREA, 2000., STYLE) for z, volume in rows]


class MixedReceiverTests(unittest.TestCase):
    def test_independent_roads_replay_with_their_own_height_and_budget(self):
        shapes = [path([(.2, 2.), (.4, 3.)]), path([(.2, 6.)])]
        pieces = [dict(receivers.measured(shape), group=i, offset=(i*20, 0), preferred_tool=i+1)
                  for i, shape in enumerate(shapes)]
        cursor = paths.MixedCursor(shapes, pieces, "balanced")
        resume = paths.Move(0, (100., 160., .4), (101., 160., .4), .1, 500, 700, STYLE, .4, None)
        first = list(cursor.sections({"from":1, "to":2}, 4, 0, resume))
        self.assertEqual([slot for slot, _ in first if slot], [1, 2])
        self.assertIn("G1 X6.00000 Y8.00000 E", first[1][1])
        self.assertIn("G1 X26.00000 Y8.00000 E", first[2][1])
        self.assertEqual([r.index for r in cursor.cursors], [0, 0])
        second = list(cursor.sections({"from":2, "to":1}, 6, 1, resume))
        self.assertEqual([slot for slot, _ in second if slot], [1, 2, 1])
        self.assertAlmostEqual(cursor.deposited, 11)
        self.assertEqual([r.index for r in cursor.cursors], [2, 1])
        self.assertEqual([r.max_z for r in cursor.cursors], [.4, .2])
        self.assertIn("G1 X100.00000 Y160.00000 F9000", second[-1][1])

    def test_direction_matches_start_and_end_and_coalesces_on_one_piece(self):
        pieces = [dict(layerVolumes=[(.2, 5.), (.4, 1.)], preferred_tool=t) for t in [1, 2, 3]]
        forward = {"from":1, "to":2}
        reverse = {"from":2, "to":1}
        ledger = receivers.LayerLedger(pieces, "complementary")
        self.assertEqual(list(ledger.route(forward, 6)), [(0, .2, 3.), (1, .2, 3.)])
        self.assertEqual(list(ledger.route(reverse, 4)), [(1, .2, 2.), (0, .2, 2.)])
        self.assertEqual(list(ledger.route(forward, 5)), [(2, .2, 5.)])
        self.assertEqual(list(ledger.route(forward, 0, 2)), [(1, .4, 1.), (0, .4, .5), (2, .4, .5)])

    def test_planned_shares_and_out_of_space_result(self):
        groups = [(dict(receivers.measured(path([(.2, cap)])), name=name), 1, priority)
                  for cap, name, priority in [(3, "Rook", 1), (5, "Knight", 3)]]
        base = dict(channels=[{"id":2}, {"id":4}], available=10,
                    events=[{"from":2, "to":4, "volume":4.}, {"from":4, "to":2, "volume":6.}])
        with patch.object(studio, "display_analysis", return_value=(base, 195, PROFILE)):
            with self.assertRaisesRegex(ValueError, "missing"):
                studio.mixed_analysis(None, None, groups, "complementary")
            plan = studio.mixed_analysis(None, None, groups, "balanced", preset=True)
        self.assertEqual([p["preferred_tool"] for p in plan["receivers"]], [2, 2])
        for event in plan["events"]:
            for share, expected in zip(event["shares"], [1.5, 2.5], strict=True):
                self.assertAlmostEqual(share, expected)
        self.assertEqual(plan["events"][0]["receiverZRange"], [.2, .2])
        self.assertEqual(plan["full"], 2)
        self.assertEqual(studio.allocation(plan, 2, False), [(4., 0, 0.), (4., 0, 2.)])
        with self.assertRaisesRegex(ValueError, "complete receiver set"):
            studio.allocation(plan, 1, False)
        with patch.object(studio, "display_analysis", return_value=(base, 85, PROFILE)):
            crowded = studio.mixed_analysis(None, None, groups, "balanced", preset=True)
        self.assertFalse(crowded["slots"])
        self.assertEqual(crowded["layoutLimit"], "depth")
        self.assertEqual(studio.comparison_options(crowded), [])

    def test_multiple_rows_use_actual_piece_boxes_with_part_and_head_clearance(self):
        pieces = [dict(bounds=[-10,-5,width-10,depth-5], name=str(i), height=30, layerStep=.2)
                  for i, (width, depth) in enumerate([(60,25), (100,40), (60,20), (70,20)])]
        plan = receivers.layout(pieces, 180, PROFILE)
        boxes = []
        for piece, (dx, dy) in zip(pieces, plan["slots"], strict=True):
            x, y, right, bottom = [v+t for v,t in zip(piece["bounds"], (dx, dy, dx, dy))]
            self.assertTrue(8 <= x < right <= 248 and 8 <= y < bottom <= 100)
            for a,b,c,d in boxes:
                self.assertTrue(right+6 <= a or c+6 <= x or bottom+6 <= b or d+6 <= y)
            boxes.append((x,y,right,bottom))

    def test_saved_or_painted_donor_rejections(self):
        with self.assertRaisesRegex(ValueError, "support-free.*floating"):
            studio.check_receiver_report({1: {"warning_message":"Object has floating regions"}}, "Knight")
        with self.assertRaisesRegex(ValueError, "tool change"):
            studio.check_receiver_report({1: {"filament_change_times":1}}, "Logo")
        for feature, macro, message in [("Support interface", "", "support paths"),
                                        ("Outer wall", ";======== P2S filament_change gcode\n", "one tool")]:
            source = (f"; MACHINE_START_GCODE_END\n{macro}; Z_HEIGHT: 0.2\n; FEATURE: {feature}\n"
                      "G1 X0 Y0 Z0.2 F900\nG1 X1 Y1 E1 F1000\n; MACHINE_END_GCODE_START")
            with self.assertRaisesRegex(ValueError, message):
                paths.receiver_path(source)
        writer = paths.PathWriter()
        writer.travel_ceiling = 256
        with self.assertRaisesRegex(ValueError, "Z limit"):
            writer.travel([], (10,20,254), (40,50,255), True)

    def test_named_library_receivers_and_missing_selections(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / "library.sqlite3")
            imported, repo = "import-" + "a" * 24, "repo-" + "b" * 40
            with store.transaction() as db:
                db.executemany("INSERT INTO design_imports VALUES (?, ?, 20, 4, X'00')", [
                    (imported, "Cord keeper"), (repo, "Ribbed pull")])
            forms = receivers.recipes(store, dict(receiver_set=[{"form": imported}, {"form": repo}]))
            self.assertEqual([doc["name"] for doc, _, _ in forms], ["Cord keeper", "Ribbed pull"])
            with self.assertRaisesRegex(ValueError, "missing from the object library"):
                receivers.recipes(store, dict(receiver_set=[{"form": "import-" + "e"*24}]))
            with self.assertRaisesRegex(ValueError, "saved receiver design is missing"):
                receivers.recipes(store, dict(receiver_set=[{"design_id": 99}]))

    def test_saved_receiver_keeps_its_native_layer_pitch(self):
        from labstudio import object_design
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "test.sqlite")
            doc = object_design.save(store, dict(name="Fine peg", form="cylinder", layer=.12, cuts=[.12,.24], regions=[{}, {}, {}]))
            request = dict(standard_machine="P2S", layer=.28, receiver_set=[
                dict(design_id=doc["id"]), dict(form="cylinder")])
            (saved, _, _), (plain, _, _) = receivers.recipes(store, request)
            self.assertEqual((saved["layer"], saved["cuts"]), (.12, [.12,.24]))
            self.assertEqual(plain["layer"], .28)
            self.assertEqual(saved["standard_machine"], "P2S")

    def test_unprofiled_project_has_a_print_profile_error(self):
        with self.assertRaisesRegex(ValueError, "Choose a Bambu P2S print profile"):
            studio.positioned(studio.packed({"3D/3dmodel.model": b"<model/>"}), False)

    def test_receiver_request_validation(self):
        payload = dict(receiver_set=[dict(form="rook", count=2),dict(form="pawn", count=8)], layer=.16,
                       standard_machine="P2S")
        recipes = receivers.recipes(None, payload)
        self.assertEqual([r[1] for r in recipes], [2,8])
        self.assertEqual([r[0]["layer"] for r in recipes], [.16, .16])
        for invalid in [[dict(form="pawn", count=33)], [], [dict(form="pawn", design_id=1)],
                        [dict(form="pawn", count=17), dict(form="rook", count=16)]]:
            with self.assertRaises(ValueError):
                receivers.recipes(None, dict(receiver_set=invalid))
