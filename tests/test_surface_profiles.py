import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from labstudio import surface_library as lib
from labstudio import surface_mesh as geo
from labstudio.demo import seed
from labstudio.marking_mesh import kernel, oriented_solid
from labstudio.store import Conflict, Store


class SurfaceProfiles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(Path(self.tmp.name) / "test.sqlite3")
        seed(self.store)
        self.first, self.second = [r["id"] for r in self.store.list("filaments")[:2]]
        self.data = {
            "id": 5,
            "revision": 1,
            "filaments": [self.first],
            "mode": "relief",
        }

    def test_revisions_and_actual_results(self):
        original = lib.read(self.store, 5)
        tiles = lib.plan(self.store, self.data)
        self.assertEqual([t["height"] for t in tiles], [0.3, 0.6, 0.9])
        self.assertEqual(len({t["code"] for t in tiles}), 3)
        lib.register(self.store, tiles)
        lib.register(self.store, tiles)
        notes = lib.observe(
            self.store, tiles[0]["code"], {"notes": "Printed example", "favorite": True}
        )
        self.assertTrue(notes["favorite"])
        revised = lib.save(self.store, dict(original, height=0.44), 5)
        self.assertEqual(revised["revision"], 2)
        self.assertEqual(lib.save(self.store, revised, 5), revised)
        with self.assertRaises(Conflict):
            lib.save(self.store, dict(original, angle=90), 5)
        self.assertEqual(lib.read(self.store, 5, 1), original)
        prepared = lib.samples(self.store, 5)
        sample = next(t for t in prepared if t["code"] == tiles[0]["code"])
        self.assertEqual(sample["results"][0]["notes"], "Printed example")
        self.assertEqual(sample["profile"], original)
        for h in (0.12, 0.24, 1.2, 1.8):
            revised = lib.save(self.store, dict(revised, height=h), 5)
            compared = lib.plan(
                self.store, dict(self.data, revision=revised["revision"])
            )
            self.assertEqual(len({t["height"] for t in compared}), 3)
            self.assertIn(h, [t["height"] for t in compared])

    def test_tile_engineering(self):
        m, _ = kernel()
        for p in lib.profiles(self.store):
            tile = lib.plan(self.store, dict(self.data, id=p["id"], mode="single"))[0]
            solid = geo.tile_solid(tile)
            self.assertEqual(solid.status(), m.Error.NoError)
            self.assertEqual(len(solid.decompose()), 1)
            self.assertEqual(solid.bounding_box()[:3], (0, 0, 0))
            self.assertEqual(solid.bounding_box()[3:5], (42, 42))
            self.assertAlmostEqual(
                solid.bounding_box()[5], 2.4 + p["height"], delta=0.15
            )
            self.assertLess(
                solid.slice(0.2).area(), 42**2 - 10
            )  # recess opens onto the bed
            self.assertAlmostEqual(solid.slice(0.75).area(), 42**2)
            foot = m.Manifold.cube((42, 5.98, 4)).translate((0, 0, 2.4))
            self.assertAlmostEqual((solid ^ foot).volume(), 0)
        tiles = lib.plan(
            self.store,
            dict(self.data, mode="filaments", filaments=[self.first, self.second]),
        )
        with zipfile.ZipFile(io.BytesIO(geo.plate(tiles))) as archive:
            xml = ET.fromstring(archive.read("3D/3dmodel.model"))
            self.assertEqual(len(xml.findall(".//{*}build/{*}item")), 2)
            self.assertEqual(len(xml.findall(".//{*}basematerials/{*}base")), 2)
            self.assertEqual(
                json.loads(xml.find("{*}metadata[@name='Description']").text), tiles
            )
            conf = ET.fromstring(archive.read("Metadata/model_settings.config"))
            self.assertEqual(
                [
                    n.get("value")
                    for n in conf.findall("object/metadata[@key='extruder']")
                ],
                ["1", "2"],
            )

    def test_face_patch_and_original_model_coordinates(self):
        m, _ = kernel()
        base = m.Manifold.cube((32, 24, 12)).translate((4, -9, 22))
        mesh = geo.stl(base)
        profile = lib.read(self.store, 5)
        for face in geo.AXES:
            out = geo.apply_face(mesh, profile, face, 8, 8, 0, 0)
            solid = oriented_solid(out, False)
            self.assertGreater(solid.volume(), base.volume())
            self.assertEqual(len(solid.decompose()), 1)
            self.assertAlmostEqual((base - solid).volume(), 0, places=3)
        with self.assertRaisesRegex(ValueError, "supported"):
            geo.apply_face(mesh, profile, "top", 32, 24, 4, 0)
        hole = base - m.Manifold.cube((4, 4, 12)).translate((18, 1, 22))
        with self.assertRaisesRegex(ValueError, "supported"):
            geo.apply_face(geo.stl(hole), profile, "top", 18, 18, 0, 0)
