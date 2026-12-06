import base64
import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import design_geometry as geo
from labstudio import object_design as design
from labstudio.marking_mesh import kernel
from labstudio.store import Conflict, Store
from labstudio.swatches import binary_stl


class ObjectDesignTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(Path(folder.name) / "demo.db")
        self.colors = [
            self.store.save("filaments", {"name": n, "material": "PLA", "color": c})[
                "id"
            ]
            for n, c in [("Blue", "#224499"), ("White", "#EEEEEE"), ("Gold", "#EEAA33")]
        ]

    def recipe(self, n=1, cuts=(), form="pawn"):
        return {
            "name": "Test study",
            "form": form,
            "cuts": list(cuts),
            "sectors": n,
            "regions": [
                {"filament": self.colors[i % 3]} for i in range(n * (len(cuts) + 1))
            ],
        }

    def parts(self, data):
        doc, solid, profiles, prints, library = design.validated(self.store, data)
        return doc, solid, geo.make_parts(solid, doc, profiles, prints), library

    def test_stock_pieces_and_touching_sectors(self):
        m, _ = kernel()
        for form in (*geo.CHESS, *geo.BASICS):
            self.assertEqual(geo.stock(form).status(), m.Error.NoError)
        for sectors, cuts in [(2, []), (4, []), (18, []), (6, [11.2, 29])]:
            _doc, solid, parts, _ = self.parts(
                dict(self.recipe(sectors, cuts), rotation=19)
            )
            self.assertEqual(len(parts), sectors * (len(cuts) + 1))
            united = m.Manifold.batch_boolean([p for _, _, p in parts], m.OpType.Add)
            self.assertAlmostEqual(
                sum(p.volume() for _, _, p in parts), united.volume(), places=3
            )
            self.assertAlmostEqual(united.volume(), solid.volume(), delta=0.002)
            self.assertEqual(
                sum(piece.volume() > 1e-6 for piece in united.decompose()), 1
            )
            self.assertAlmostEqual(united.bounding_box()[2], 0, places=5)

    def test_texture_only_on_middle_band_and_machine_assignments(self):
        data = self.recipe(cuts=[11.2, 29])
        _, _, smooth, _ = self.parts(data)
        data["regions"][1]["surface"] = "5@1"
        doc, _, parts, library = self.parts(data)
        for i in [0, 2]:
            self.assertAlmostEqual(
                smooth[i][2].volume(), parts[i][2].volume(), delta=0.001
            )
        self.assertGreater(parts[1][2].volume(), smooth[1][2].volume() + 5)
        blob, _rows = geo.project(parts, doc, library)
        with ZipFile(io.BytesIO(blob)) as archive:
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
            self.assertEqual(
                [
                    n.get("value")
                    for n in config.findall(".//part/metadata[@key='extruder']")
                ],
                ["1", "2", "3"],
            )
            model = ET.fromstring(archive.read("3D/3dmodel.model"))
            self.assertEqual(len(model.findall(".//{*}build/{*}item")), 1)
        preview = geo.preview(parts, doc["height"])
        (n,) = struct.unpack_from("<I", preview)
        meta = json.loads(preview[4 : n + 4])
        self.assertEqual([g["region"] for g in meta["groups"]], [0, 1, 2])

    def test_repeat_materials_follow_actual_layers_and_azimuth(self):
        data = self.recipe(form="cube")
        p = {
            "name": "Check",
            "shape": "cube",
            "rows": [[0, 1], [1, 0]],
            "palette": self.colors[:2],
            "phase": 0,
            "stretch": 2,
            "repeats": 1,
        }
        data.update(width=10, height=5, pattern_specs={"study-check": p})
        data["regions"][0]["pattern"] = "study-check"
        _, _, parts, _ = self.parts(data)
        m, _ = kernel()
        for z, i in [(0.2, 0), (0.6, 1), (1, 0)]:
            for y, ink in [(2, i), (-2, 1 - i)]:
                probe = m.Manifold.cube((0.04, 0.04, 0.04)).translate((0, y, z))
                part = next(p for _, f, p in parts if f == self.colors[ink])
                self.assertAlmostEqual(
                    (part ^ probe).volume(), probe.volume(), places=7
                )
        self.assertAlmostEqual(sum(p.volume() for _, _, p in parts), 500, places=3)
        saved = design.save(self.store, data)
        self.assertEqual(saved["pattern_specs"]["study-check"]["rows"], p["rows"])

    def test_saved_surface_inks_fill_the_same_relief(self):
        from labstudio import surface_library

        profile = surface_library.save(
            self.store,
            dict(
                surface_library.read(self.store, 5),
                name="My ribs",
                bindings=dict(
                    ground=self.colors[0], relief=self.colors[1], crest=self.colors[2]
                ),
            ),
        )
        data = self.recipe(cuts=[11.2, 29])
        region = data["regions"][1]
        region.update(
            filament=self.colors[0], surface=f"{profile['id']}@{profile['revision']}"
        )
        _, _, base, _ = self.parts(data)
        region["surface_inks"] = True
        _, _, colored, _ = self.parts(data)
        middle = [(f, p) for i, f, p in colored if i == 1]
        self.assertEqual({f for f, p in middle}, set(self.colors))
        self.assertAlmostEqual(
            sum(p.volume() for _, p in middle), base[1][2].volume(), delta=0.002
        )

    def test_mixed_bands_repeat_from_their_own_start_in_preview_and_print(self):
        counts = [4, 8, 18, 8, 6]
        data = dict(
            self.recipe(form="rook"),
            height=50,
            cuts=[10, 20, 30, 40],
            band_sectors=counts,
            band_repeats=[self.colors, [], self.colors, [], self.colors[::-1]],
            rotation=19,
            regions=[{"filament": self.colors[1]} for _ in range(sum(counts))],
        )
        saved = design.save(self.store, data)
        doc, _, parts, library = self.parts(saved)
        expected = [
            sequence[i % len(sequence)] if sequence else self.colors[1]
            for count, sequence in zip(counts, data["band_repeats"])
            for i in range(count)
        ]
        self.assertEqual([p[1] for p in parts], expected)
        self.assertEqual([p[0] for p in parts], list(range(sum(counts))))
        for band, count in enumerate(counts):
            for _, _, piece in parts[sum(counts[:band]) : sum(counts[: band + 1])]:
                low, high = piece.bounding_box()[2::3]
                self.assertAlmostEqual(low, band * 10, places=4)
                self.assertAlmostEqual(high, (band + 1) * 10, places=4)
        uncut = self.parts(dict(self.recipe(form="rook"), height=50))[2][0][2]
        self.assertAlmostEqual(
            sum(s.volume() for _, _, s in parts), uncut.volume(), delta=0.01
        )
        meta = geo.preview(parts, 50)
        (size,) = struct.unpack_from("<I", meta)
        self.assertEqual(
            [g["filament"] for g in json.loads(meta[4 : 4 + size])["groups"]], expected
        )
        blob, rows = geo.project(parts, doc, library)
        with ZipFile(io.BytesIO(blob)) as archive:
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
            channels = config.findall(".//part/metadata[@key='extruder']")
            self.assertEqual(
                [rows[int(ch.get("value")) - 1]["id"] for ch in channels], expected
            )
        for invalid in (
            dict(band_sectors=[18]),
            dict(band_sectors=[48] * 5),
            dict(band_repeats=[[999]] * 5),
            dict(band_repeats=[]),
        ):
            with self.assertRaises(ValueError):
                design.validated(self.store, dict(data, **invalid))

    def test_import_and_save_conflict(self):
        mesh = geo.stock("cube").to_mesh()
        triangles = mesh.vert_properties[mesh.tri_verts].tolist()
        raw = base64.b64encode(binary_stl(triangles)).decode()
        upload = {"name": "Agent form", "stl_base64": raw}
        obj = design.register(self.store, upload)
        self.assertEqual(design.register(self.store, upload), obj)
        doc = design.save(self.store, self.recipe(4, form=obj["key"]))
        self.assertEqual(doc["width"], 30)
        next_doc = design.save(self.store, dict(doc, name="Updated"), doc["id"])
        self.assertEqual(next_doc["revision"], 2)
        with self.assertRaises(Conflict):
            design.save(self.store, doc, doc["id"])
        with self.assertRaises(ValueError):
            design.validated(self.store, dict(doc, cuts=[3, 2], regions=[{}] * 12))
