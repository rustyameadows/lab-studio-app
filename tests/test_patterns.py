import tempfile
import unittest
from pathlib import Path

from labstudio import patterns
from labstudio.store import Conflict, Store
from labstudio.surface_mesh import plate_materials


class PrintPatterns(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "studio.sqlite3")
        palette = [
            self.store.save("filaments", dict(name=name, material="PLA", color=color))[
                "id"
            ]
            for name, color in [
                ("Blue", "#2179a3"),
                ("Orange", "#ffaa22"),
                ("White", "#ffffff"),
                ("Green", "#338822"),
            ]
        ]
        self.spec = dict(
            name="Repeat",
            palette=palette,
            rows=[[0, 1, 2], [3, 1, 0], [0, 2, 1]],
            shape="spindle",
            repeats=3,
            stretch=4,
            layer=0.2,
            phase=1,
        )

    def test_roundtrip_and_conflict(self):
        saved = patterns.save(self.store, self.spec)
        self.assertEqual(saved, patterns.list_designs(self.store)[0])
        edit = patterns.save(self.store, dict(saved, name="New name"), saved["id"])
        self.assertEqual(edit["revision"], 2)
        with self.assertRaises(Conflict):
            patterns.save(self.store, saved, saved["id"])
        self.assertEqual(patterns.read(self.store, saved["id"]), edit)
        for fields in [
            dict(rows=[[20]]),
            dict(rows=[[0, 1], [0]]),
            dict(shape="other"),
            dict(stretch=0),
            dict(palette=[999] * 4),
        ]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                patterns.save(self.store, dict(self.spec, **fields))

    def test_materials_partition_each_form(self):
        for name in patterns.FORMS:
            with self.subTest(form=name):
                tile = patterns.tile_for(self.store, dict(self.spec, shape=name))
                whole = patterns.solid_for(patterns.template(name, 3, 3))
                parts = patterns.material_parts(tile)
                self.assertEqual(len(parts), 4)
                self.assertTrue(
                    all(
                        str(s.status()) == "Error.NoError" and s.volume() > 0
                        for _, _, s in parts
                    )
                )
                self.assertAlmostEqual(
                    sum(s.volume() for _, _, s in parts), whole.volume(), places=5
                )

    def test_clipped_repeat_exports_only_used_materials(self):
        tile = patterns.tile_for(
            self.store,
            dict(
                self.spec,
                shape="tile",
                stretch=8,
                phase=2,
                rows=[[0], [1]] + [[3]] * 12,
            ),
        )
        self.assertEqual(
            [f["id"] for f in plate_materials([tile])], [self.spec["palette"][3]]
        )
        self.assertEqual(len(patterns.material_parts(tile)), 1)
