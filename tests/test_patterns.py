import tempfile
import unittest
from pathlib import Path

from labstudio import patterns
from labstudio.pattern_collection import STUDIES, get_study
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

    def test_collection_contains_distinct_printable_native_repeats(self):
        self.assertGreaterEqual(len(STUDIES), 20)
        self.assertEqual(len({s["slug"] for s in STUDIES}), len(STUDIES))
        signatures = set()
        for study in STUDIES:
            with self.subTest(study=study["slug"]):
                self.assertEqual(get_study(study["slug"]), study)
                palette = self.spec["palette"][: len(study["inks"])]
                data = patterns.validate(dict(study, palette=palette))
                indices = {i for row in data["rows"] for i in row}
                self.assertEqual(indices, set(range(len(palette))))
                # A different palette on the same draft is still the same drawing.
                roles = {}
                signature = tuple(
                    tuple(roles.setdefault(i, len(roles)) for i in row)
                    for row in data["rows"]
                )
                self.assertNotIn(signature, signatures)
                signatures.add(signature)
                self.assertEqual(
                    len(plate_materials([patterns.tile_for(self.store, data)])),
                    len(palette),
                )
        self.assertEqual(patterns.list_designs(self.store), [])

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

    def test_custom_samples_preserve_physical_dimensions_and_material_courses(self):
        for shape in patterns.FORMS:
            round_form = shape not in ("cube", "tile")
            axes = (
                dict(sample_diameter_mm=18.75)
                if round_form
                else dict(sample_width_mm=31.4, sample_depth_mm=19.7)
            )
            with self.subTest(shape=shape):
                design = patterns.save(
                    self.store, dict(self.spec, shape=shape, sample_layers=23, **axes)
                )
                tile = patterns.tile_for(
                    self.store, patterns.read(self.store, design["id"])
                )
                parts = patterns.material_parts(tile)
                boxes = [solid.bounding_box() for _, _, solid in parts]
                actual = [
                    max(b[i + 3] for b in boxes) - min(b[i] for b in boxes)
                    for i in range(3)
                ]
                expected = (18.75, 18.75, 4.6) if round_form else (31.4, 19.7, 4.6)
                for value, target in zip(actual, expected):
                    self.assertAlmostEqual(value, target, places=5)
                self.assertEqual(len(parts), 4)
        for invalid in (
            dict(sample_layers=2.5),
            dict(sample_height_mm=3, sample_layers=15),
            dict(sample_diameter_mm=10),
            dict(sample_width_mm=-1),
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                patterns.validate(dict(self.spec, shape="cube", **invalid))
