import json
import math
import struct
import tempfile
import unittest
from pathlib import Path

from labstudio.demo import seed
from labstudio.marking_mesh import kernel, oriented_solid, rectangle
from labstudio.stands import FLOOR, StandSettings, stand_model
from labstudio.store import Conflict, Store, SWATCH_STYLES
from labstudio.swatches import export


class StandsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "personal.db")
        seed(self.store)
        self.custom = self.store.custom_swatches()[0]["id"]

    def test_closed_single_part_and_flat_floor_for_all_shapes_and_layouts(self):
        for shape in [*SWATCH_STYLES, self.custom]:
            for layout in ["strip", "radial", "stacked"]:
                for count, stacks in (
                    [(6, 1), (12, 1), (24, 1), (48, 1)]
                    if layout == "radial"
                    else [(1, 1), (8, 3), (48, 4)]
                ):
                    with self.subTest(shape=shape, layout=layout, count=count):
                        spec = {"layout": layout, "count": count, "stacks": stacks}
                        mesh, size, _, _ = stand_model(
                            {"style": shape, "stand": spec}, self.store
                        )
                        model = oriented_solid(mesh, False)
                        self.assertEqual(len(model.decompose()), 1)
                        self.assertAlmostEqual(model.bounding_box()[2], 0)
                        self.assertAlmostEqual(
                            model.bounding_box()[5], size[2], places=4
                        )
                        base = model.slice(FLOOR / 2)
                        walls = model.slice(FLOOR + 0.2)
                        self.assertGreater(base.area(), walls.area())
                        self.assertLess((walls - base.offset(0.005)).area(), 1e-4)

    def test_slots_clear_the_raised_chip_and_coins_leave_through_the_open_top(self):
        from labstudio.stands import radial, strip

        m, _ = kernel()
        settings = StandSettings(count=12, spacing_mm=3, clearance_mm=0.8)
        data = {
            "style": self.custom,
            "stand": {
                "layout": "strip",
                "count": 12,
                "spacing_mm": 3,
                "clearance_mm": 0.8,
            },
            "fields": ["id"],
            "mark_relief": "raised",
        }
        mesh, _, _, _ = stand_model(data, self.store)
        section = oriented_solid(mesh, False).slice(FLOOR + 1)
        _, _, _, seats = strip(58, 3.8, 8, settings)
        for seat in seats:
            chip = rectangle(-29, -1.5, 29, 1.5).translate((seat.x, seat.y))
            self.assertLess((chip ^ section).area(), 1e-5)

        # Check the whole tilted board and its extraction path against the
        # exported ring and the neighboring boards, including at minimum spacing.
        for n in (6, 12, 24, 48):
            settings = StandSettings.parse(
                {"layout": "radial", "count": n, "clearance_mm": 0.2}
            )
            ring, seats, _ = radial(58, 42, 3, settings)
            edge, height = (42, 58) if seats[0].short_edge else (58, 42)
            board = m.Manifold.cube((edge, height, 3)).translate((-edge / 2, 0, -1.5))
            travel = m.Manifold.cube((edge, height * 2, 3)).translate(
                (-edge / 2, 0, -1.5)
            )

            def insert(part, seat):
                return part.rotate(
                    (90 - math.degrees(seat.lean), 0, seat.angle)
                ).translate((seat.x, seat.y, seat.z))

            swept = insert(travel, seats[0])
            self.assertLess((ring ^ swept).volume(), 1e-5)
            for neighbor in seats[1:]:
                self.assertLess((insert(board, neighbor) ^ swept).volume(), 1e-5)
            # Opening a real exported file must produce the same angled pockets.
            file, _, _, _ = stand_model(
                {
                    **data,
                    "stand": {"layout": "radial", "count": n, "clearance_mm": 0.2},
                },
                self.store,
            )
            solid = oriented_solid(file, False)
            self.assertLess((solid ^ swept).volume(), 1e-5)
        for count in (1, 10):
            mesh, _, _, _ = stand_model(
                {
                    "style": "medallion",
                    "stand": {"layout": "stacked", "count": count, "stacks": 2},
                    "fields": [],
                },
                self.store,
            )
            solid = oriented_solid(mesh, False)
            walls = solid.slice(FLOOR + 1)
            coin = m.CrossSection.circle(22, 96)
            centers = [0, 44 + 0.6 + 4.8 + 3]
            for x in centers:
                self.assertLess((coin.translate((x, 0)) ^ walls).area(), 1e-5)
                self.assertLess((rectangle(x - 3, -28, x + 3, 0) ^ walls).area(), 1e-5)
            self.assertGreaterEqual(
                solid.bounding_box()[5] + 1.001, FLOOR + count * 2.4
            )

    def test_radial_fill_occupies_the_requested_slots_even_on_dense_marked_models(self):
        from labstudio.stands import facet_type

        _, np = kernel()
        ids = [r["id"] for r in self.store.list("filaments")[:6]]
        for slots in (6, 12, 24, 48):
            for fill in ("empty", "half", "full"):
                with self.subTest(slots=slots, fill=fill):
                    data = {
                        "style": self.custom,
                        "stand": {"layout": "radial", "count": slots},
                        "mark_face": "back",
                        "mark_relief": "recessed",
                        "text_filament": "slicer",
                        "fields": ["brand", "material", "color", "id"],
                        "filament_ids": ids,
                        "fill": fill,
                    }
                    mesh, _, _, _ = stand_model(data, self.store, True)
                    facets = np.frombuffer(mesh, dtype=facet_type(), offset=84)
                    # Each swatch's broad front face has a unique outward normal.
                    # Its high edge deliberately overhangs the neighboring slot.
                    normals = facets["normal"][facets["color"] > 1]
                    fronts = normals[
                        np.isclose(normals[:, 1], math.sin(math.radians(35)), atol=1e-5)
                    ]
                    angles = np.arctan2(fronts[:, 0], fronts[:, 2])
                    occupied = set(
                        np.rint(angles * slots / (2 * np.pi)).astype(int) % slots
                    )
                    expected = (
                        set()
                        if fill == "empty"
                        else set(range(0, slots, 2 if fill == "half" else 1))
                    )
                    self.assertEqual(occupied, expected)
                    if fill != "empty":
                        self.assertIn(8, facets["color"])  # inlaid lettering
                    standalone, _, _, _ = stand_model(data, self.store)
                    self.assertEqual(
                        len(oriented_solid(standalone, False).decompose()), 1
                    )
                    self.assertTrue(
                        np.all(
                            np.frombuffer(standalone, dtype=facet_type(), offset=84)[
                                "color"
                            ]
                            == 0
                        )
                    )

    def test_radial_presets_cut_distinct_sockets_and_share_one_preview_scale(self):
        m, _ = kernel()
        radii = set()
        diameters = []
        for n in (6, 12, 24, 48):
            data = {"style": self.custom, "stand": {"layout": "radial", "count": n}}
            model = stand_model(data, self.store)
            solid = oriented_solid(model.mesh, False)
            diameter = model.size[0]
            bore = min(
                math.hypot(x, y)
                for poly in solid.slice(1).to_polygons()
                for x, y in poly
            )
            r = (diameter / 2 + bore) / 2
            band = m.CrossSection.circle(r + 0.25, 192) - m.CrossSection.circle(
                r - 0.25, 192
            )
            # Count actual slot voids in the STL even when their outer ends are open.
            self.assertEqual(len((band - solid.slice(FLOOR + 1)).decompose()), n)
            diameters.append(diameter)
            for fill in ("empty", "full"):
                preview = stand_model(
                    {**data, "fill": fill, "filament_ids": [0]}, self.store, True
                )
                radii.add(preview.preview_radius)
                self.assertEqual(preview.size, model.size)
        self.assertEqual(len(radii), 1)
        for smaller, larger in zip(diameters, diameters[1:]):
            self.assertLess(smaller, larger * 0.85)

    def test_standard_capacities_fit_and_fill_the_strip_and_stack(self):
        from unittest.mock import patch
        from labstudio.stands import placed_sample

        for layout in ("strip", "stacked"):
            scales = set()
            for n in (6, 12, 24, 48):
                with self.subTest(layout=layout, capacity=n):
                    data = {
                        "style": self.custom, "stand": {"layout": layout, "capacity": n},
                        "fields": [], "filament_ids": [0],
                    }
                    config = StandSettings.parse(data["stand"])
                    model = stand_model(data, self.store)
                    solid = oriented_solid(model.mesh, False)
                    self.assertEqual(len(solid.decompose()), 1)
                    self.assertLessEqual(max(model.size[:2]), 240)
                    walls = solid.slice(FLOOR + 1)
                    if layout == "strip":
                        holes = (solid.slice(1) - walls).decompose()
                        slots = [p for p in holes if p.area() > 0.001]
                        self.assertEqual(len(slots), n)
                        columns = {round(p.bounds()[0], 2) for p in slots}
                        self.assertEqual(len(columns), 2 if n == 48 else 1)
                    else:
                        self.assertEqual((config.stacks, config.count), (max(1, n // 12), min(12, n)))
                        self.assertEqual(len(walls.decompose()), config.stacks)
                        chip = self.store.custom_swatch(self.custom)
                        self.assertAlmostEqual(model.size[2], FLOOR + config.count * chip["thickness"] - 1)
                    for fill, occupied in [("empty", 0), ("half", n // 2), ("full", n)]:
                        with patch("labstudio.stands.placed_sample", wraps=placed_sample) as place:
                            preview = stand_model({**data, "fill": fill}, self.store, True)
                        positions = [call.args[1] for call in place.call_args_list]
                        self.assertEqual(len(set(positions)), occupied)
                        self.assertEqual(len(positions), occupied)
                        self.assertEqual(preview.size, model.size)
                        scales.add(preview.preview_radius)
                        if layout == "stacked" and positions:
                            for well in {(p.x, p.y) for p in positions}:
                                heights = [p.z for p in positions if (p.x, p.y) == well]
                                self.assertEqual(heights, [FLOOR + i * chip["thickness"] for i in range(len(heights))])
            self.assertEqual(len(scales), 1)

    def test_capacity_is_the_total_across_equal_stacks(self):
        self.assertEqual(StandSettings.parse({"layout": "stacked", "capacity": 24, "stacks": 3}).count, 8)
        for layout in ("strip", "radial", "stacked"):
            with self.assertRaisesRegex(ValueError, "6, 12, 24 or 48"):
                StandSettings.parse({"layout": layout, "capacity": 10})
        for stacks in (0, 4, 6, True):
            with self.assertRaisesRegex(ValueError, "equal stacks"):
                StandSettings.parse({"layout": "stacked", "capacity": 6, "stacks": stacks})

    def test_older_radial_capacities_keep_room_for_their_swatches(self):
        from contextlib import closing

        with closing(self.store.connect()) as db, db:
            db.execute(
                "UPDATE stand_style SET body=?, version=4 WHERE id=1",
                (json.dumps({"layout": "radial", "count": 17, "spacing_mm": 3}),),
            )
        saved = self.store.stand_style()
        self.assertEqual(
            (saved["count"], saved["spacing_mm"], saved["version"]), (24, 3, 4)
        )
        self.assertEqual(stand_model({}, self.store).filename, "radial-24-stand.stl")
        with self.assertRaisesRegex(ValueError, "6, 12, 24 or 48"):
            self.store.save_stand_style({**saved, "count": 17})
        self.assertEqual(StandSettings.parse({"layout": "radial"}).count, 24)

    def test_settings_persistence_preview_and_separate_stl_export(self):
        saved = self.store.save_stand_style(
            {**self.store.stand_style(), "layout": "stacked", "count": 5, "stacks": 3}
        )
        self.assertEqual(saved, Store(self.store.path).stand_style())
        with self.assertRaises(Conflict):
            self.store.save_stand_style({**saved, "version": saved["version"] - 1})
        self.assertEqual(
            Store(self.store.path.with_name("demo.db")).stand_style()["layout"], "strip"
        )
        data = {"style": self.custom, "filament_ids": [0, 0, 0]}
        packed, size, _, _ = stand_model(data, self.store, True)
        self.assertEqual(
            {f[-1] for f in struct.iter_unpack("<12fH", packed[84:])}, {1, 2, 3, 4}
        )
        empty, _, _, _ = stand_model({**data, "filament_ids": []}, self.store, True)
        drawable = {tuple(f[3:12]) for f in struct.iter_unpack("<12fH", empty[84:])}
        mesh, mime, name = export("stand", data, self.store)
        self.assertEqual((mime, name), ("model/stl", "stacked-3x5-stand.stl"))
        upright = {
            (f[3], f[5], -f[4], f[6], f[8], -f[7], f[9], f[11], -f[10])
            for f in struct.iter_unpack("<12fH", mesh[84:])
        }
        self.assertEqual(drawable, upright)
        for bad in [
            {"layout": "circle"},
            {"count": 0},
            {"count": 49},
            {"stacks": True},
            {"clearance_mm": float("nan")},
            {"spacing_mm": 1},
            {"height": 100},
        ]:
            with self.assertRaises(ValueError):
                stand_model({"stand": bad}, self.store)
        with self.assertRaises(Conflict):
            stand_model({"house_version": 0}, self.store)
