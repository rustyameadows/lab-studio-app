import base64
import io
import json
import shutil
import struct
import subprocess
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

from labstudio import surface_library as lib
from labstudio import surface_mesh as geo
from labstudio.demo import seed
from labstudio.marking_mesh import kernel, oriented_solid
from labstudio.server import make_server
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

    @unittest.skipUnless(
        shutil.which("node"), "Node is required for editor field parity"
    )
    def test_live_editor_samples_printable_relief(self):
        _, np = kernel()
        points = [
            (0, 8),
            (4, 5.9),
            (0.35, 8),
            (6.7, 6.5),
            (41.8, 20.2),
            (11.1, 13.9),
            (28.6, 31.02),
            (21, 21),
            (32, 41.6),
        ]
        recipes = [
            dict(kind=k, pitch=2.65, angle=a, seed=893)
            for k in lib.TYPES
            for a in (-112, 0, 45)
        ]
        table = geo.stipple_noise(893).astype("<f4").tobytes()
        payload = {
            "points": points,
            "recipes": recipes,
            "noise": base64.b64encode(table).decode(),
        }
        script = """
            import {readFileSync} from 'node:fs';
            import {surfaceField} from './labstudio/static/surface-field.js';
            const {points,recipes,noise}=JSON.parse(readFileSync(0,'utf8'));
            const b=Buffer.from(noise,'base64');
            const table=new Float32Array(b.buffer,b.byteOffset,b.length/4);
            console.log(JSON.stringify(recipes.map(p=>{
              const field=surfaceField(p,table);
              return points.map(([x,y])=>field(x,y));
            })));
        """
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=Path(__file__).resolve().parents[1],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            check=True,
        )
        x, y = np.array(points).T.reshape(2, 1, -1)
        rim = np.clip(np.minimum.reduce((x, 42 - x, y - 6, 42 - y)) / 0.85, 0, 1)
        for recipe, values in zip(recipes, json.loads(result.stdout), strict=True):
            expected = (
                np.zeros_like(x)
                if recipe["kind"] == "smooth"
                else geo.relief(x, y, recipe) * rim
            )
            np.testing.assert_allclose(
                values, expected.ravel(), atol=2e-6, err_msg=str(recipe)
            )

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

    def test_apply_surface_exports_a_solid_after_degenerate_boolean_faces(self):
        m, _ = kernel()
        base = m.Manifold.cube((42, 42, 5))
        profile = lib.read(self.store, 2)
        payload = {
            "id": profile["id"],
            "revision": profile["revision"],
            "face": "top",
            "width": 18,
            "height": 18,
            "offset_u": 0,
            "offset_v": 0,
            "stl_base64": base64.b64encode(geo.stl(base)).decode("ascii"),
        }
        with make_server(self.store.path, 0, demo=True) as server:
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            try:
                request = Request(
                    f"http://127.0.0.1:{server.server_port}/api/v1/surfaces/apply",
                    data=json.dumps(payload).encode(),
                    headers={"Content-Type": "application/json"},
                )
                with urlopen(request, timeout=10) as response:
                    self.assertEqual(response.headers["Content-Type"], "model/stl")
                    exported = response.read()
            finally:
                server.shutdown()
                worker.join()

        count = struct.unpack_from("<I", exported, 80)[0]
        self.assertEqual(len(exported), 84 + count * 50)
        solid = oriented_solid(exported, False)
        self.assertEqual(len(solid.decompose()), 1)
        self.assertGreater(solid.volume(), base.volume())
