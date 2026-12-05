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
        # Switchback is 58 mm wide. It can be lifted vertically from any slot,
        # including when the marking adds another 0.6 mm to its thickness.
        for layout, builder in [("radial", radial), ("strip", strip)]:
            s = dict(layout=layout, count=12, spacing_mm=3, clearance_mm=0.8)
            mesh, _, _ = stand_model(
                {
                    "style": self.custom,
                    "stand": s,
                    "fields": ["id"],
                    "mark_relief": "raised",
                },
                self.store,
            )
            section = oriented_solid(mesh, False).slice(FLOOR + 1)
            _, _, _, seats = builder(58, 3 + 0.8, 8, settings)
            chip = rectangle(-29, -1.5, 29, 1.5)
            for seat in seats:
                footprint = chip.rotate(seat.angle).translate((seat.x, seat.y))
                self.assertLess((footprint ^ section).area(), 1e-5)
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

    def test_radial_preview_places_swatches_around_the_entire_ring(self):
        from labstudio.stands import facet_type

        _, np = kernel()
        mesh, _, _ = stand_model(
            {
                "style": "tile",
                "stand": {"layout": "radial", "count": 12},
                "fields": [],
                "filament_ids": [0],
            },
            self.store,
            True,
        )
        faces = np.frombuffer(mesh, dtype=facet_type(), offset=84)
        centers = faces["vertices"][faces["color"] == 2].mean(axis=1)
        for axis in (0, 2):
            self.assertGreater(centers[:, axis].max(), 45)
            self.assertLess(centers[:, axis].min(), -45)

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
