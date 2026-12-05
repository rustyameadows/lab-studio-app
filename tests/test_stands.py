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
                for count, stacks in [(1, 1), (8, 3), (48, 4)]:
                    with self.subTest(shape=shape, layout=layout, count=count):
                        spec = {"layout": layout, "count": count, "stacks": stacks}
                        mesh, size, _ = stand_model(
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
        mesh, _, _ = stand_model(data, self.store)
        section = oriented_solid(mesh, False).slice(FLOOR + 1)
        _, _, _, seats = strip(58, 3.8, 8, settings)
        for seat in seats:
            chip = rectangle(-29, -1.5, 29, 1.5).translate((seat.x, seat.y))
            self.assertLess((chip ^ section).area(), 1e-5)

        # Check the whole tilted board and its extraction path against the
        # exported ring and the neighboring boards, including at minimum spacing.
        for n in (2, 7, 24, 48):
            settings = StandSettings.parse(
                {"layout": "radial", "count": n, "clearance_mm": 0.2}
            )
            ring, seats = radial(58, 3, 8.4, settings)
            board = m.Manifold.cube((58, 42, 3)).translate((-29, 0, -1.5))
            travel = m.Manifold.cube((58, 84, 3)).translate((-29, 0, -1.5))

            def insert(part, seat):
                return part.rotate(
                    (90 - math.degrees(seat.lean), 0, seat.angle)
                ).translate((seat.x, seat.y, seat.z))

            swept = insert(travel, seats[0])
            self.assertLess((ring ^ swept).volume(), 1e-5)
            for neighbor in seats[1:]:
                self.assertLess((insert(board, neighbor) ^ swept).volume(), 1e-5)
            # Opening a real exported file must produce the same angled pockets.
            file, _, _ = stand_model(
                {
                    **data,
                    "stand": {"layout": "radial", "count": n, "clearance_mm": 0.2},
                },
                self.store,
            )
            solid = oriented_solid(file, False)
            self.assertLess((solid ^ swept).volume(), 1e-5)
        for count in (1, 10):
            mesh, _, _ = stand_model(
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
        for slots in (7, 24, 48):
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
                    mesh, _, _ = stand_model(data, self.store, True)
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
                    standalone, _, _ = stand_model(data, self.store)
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
        packed, size, _ = stand_model(data, self.store, True)
        self.assertEqual(
            {f[-1] for f in struct.iter_unpack("<12fH", packed[84:])}, {1, 2, 3, 4}
        )
        empty, _, _ = stand_model({**data, "filament_ids": []}, self.store, True)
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
