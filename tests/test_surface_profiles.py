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

    def test_sized_relief_volumes_share_one_finished_envelope(self):
        for shape, axes in [
            ("tile", dict(sample_width_mm=16.3, sample_depth_mm=12.7)),
            ("cube", dict(sample_width_mm=16.3, sample_depth_mm=12.7)),
            ("cylinder", dict(sample_diameter_mm=18.75)),
            ("sphere", dict(sample_diameter_mm=18.75)),
        ]:
            with self.subTest(shape=shape):
                (tile,) = lib.plan(
                    self.store,
                    dict(
                        self.data,
                        mode="single",
                        shape=shape,
                        sample_layers=23,
                        relief_id=self.second,
                        **axes,
                    ),
                )
                pieces = geo.printable_parts(tile)
                self.assertEqual(len(pieces), 2)
                boxes = [solid.bounding_box() for _, _, solid in pieces]
                expected = [
                    axes.get("sample_width_mm", 18.75),
                    axes.get("sample_depth_mm", 18.75),
                    23 * tile["profile"]["layer"],
                ]
                for axis, value in enumerate(expected):
                    self.assertAlmostEqual(
                        max(b[axis + 3] for b in boxes) - min(b[axis] for b in boxes),
                        value,
                        places=5,
                    )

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

    @unittest.skipUnless(shutil.which("node"), "Node is required for live mesh parity")
    def test_live_solids_match_print_vertices_at_faces_seams_and_poles(self):
        from labstudio.surface_forms import displaced_points, template

        _, np = kernel()
        recipe = dict(kind="stipple", height=1.8, pitch=1.25, angle=47, seed=314)
        noise = geo.stipple_noise(recipe["seed"]).astype("<f4")
        forms = {}
        expected = {}
        for shape in ("cube", "sphere", "cylinder"):
            points, _ = template(shape)
            seam = (points[:, 9] > 0) & (points[:, 9] - points[:, 6] < recipe["pitch"])
            subset = np.vstack((points[::101], points[seam][::5], points[-1:]))
            forms[shape] = subset.ravel().tolist()
            expected[shape] = displaced_points(shape, subset, recipe)
        script = """
            import {readFileSync} from "node:fs";
            globalThis.HTMLElement=class {};
            globalThis.customElements={define(){}};
            const {buildSolid}=await import("./labstudio/static/surface-shapes.js");
            const {recipe,noise,forms}=JSON.parse(readFileSync(0,"utf8"));
            const buffer=Buffer.from(noise,"base64");
            const table=new Float32Array(buffer.buffer,buffer.byteOffset,buffer.length/4);
            const result={};
            for(const [shape,points] of Object.entries(forms)){
              const mesh=buildSolid(recipe,table,{shape,points,indices:[]});
              result[shape]=Array.from(mesh.vertices.filter((v,i)=>i%6<3));
            }
            console.log(JSON.stringify(result));
        """
        payload = dict(
            recipe=recipe, forms=forms, noise=base64.b64encode(noise).decode()
        )
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=Path(__file__).resolve().parents[1],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            check=True,
        )
        for shape, coords in json.loads(result.stdout).items():
            np.testing.assert_allclose(
                np.reshape(coords, (-1, 3)), expected[shape], atol=3e-5
            )

    def test_solid_samples_have_unique_codes_closed_shells_and_flat_labeled_bases(self):
        from labstudio.surface_forms import solid_sample

        m, _ = kernel()
        request = dict(self.data, mode="single")
        tile = lib.plan(self.store, request)[0]
        self.assertEqual(lib.plan(self.store, dict(request, shape="tile"))[0], tile)
        codes = {tile["code"]}
        for shape, expected_height in (("cylinder", 52), ("cube", 28), ("sphere", 30)):
            (sample,) = lib.plan(self.store, dict(request, shape=shape))
            codes.add(sample["code"])
            self.assertEqual(sample["shape"], shape)
            body = solid_sample(shape, sample["profile"])
            solid = geo.tile_solid(sample)
            self.assertEqual(solid.status(), m.Error.NoError)
            self.assertEqual(solid.genus(), 0)
            self.assertEqual(len(solid.decompose()), 1)
            self.assertAlmostEqual(solid.bounding_box()[2], 0)
            self.assertAlmostEqual(solid.bounding_box()[5], expected_height, delta=0.65)
            self.assertGreater(body.slice(0.2).area() - solid.slice(0.2).area(), 3)
            self.assertAlmostEqual(
                body.slice(1).area(), solid.slice(1).area(), places=3
            )
            lib.register(self.store, [sample])
        self.assertEqual(len(codes), 4)
        with self.assertRaises(ValueError):
            lib.plan(self.store, dict(request, shape="torus"))

    def test_color_boundaries_move_material_without_changing_the_sample(self):
        profile = lib.read(self.store, 3)
        for invalid in ([0, 62], [45, 45], [80, 19], [18, 100], [18.5, 62], [18]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                lib.validated(dict(profile, color_stops=invalid))
        base, raised, crest = [f["id"] for f in self.store.list("filaments")[:3]]
        saved = lib.save(self.store, dict(profile, bindings={"relief": raised, "crest": crest}))

        def volumes(recipe):
            tile, = lib.plan(self.store, dict(id=recipe["id"], revision=recipe["revision"],
                                              filaments=[base], sample_width_mm=16, sample_depth_mm=16))
            volumes = [solid.volume() for _, _, solid in geo.material_parts(tile)]
            # Each revision has a different engraved code on its underside.
            exact = geo.tile_solid(dict(tile, profile=dict(recipe, _exact=True)))
            self.assertAlmostEqual(sum(volumes), exact.volume(), places=4)
            return volumes

        before = volumes(saved)
        moved = lib.save(self.store, dict(saved, color_stops=[30, 80]), saved["id"])
        after = volumes(moved)
        self.assertGreater(after[0], before[0])
        self.assertLess(after[2], before[2])
        reverted = lib.save(self.store, dict(moved, color_stops=[18, 62], bindings={}), saved["id"])
        self.assertNotIn("color_stops", reverted)
        self.assertNotIn("bindings", reverted)
        self.assertEqual(reverted["revision"], 3)
        self.assertEqual(lib.read(self.store, moved["id"], 2)["color_stops"], [30, 80])

    def test_relief_colors_follow_the_feature_across_shapes(self):
        base, raised, crest = [f["id"] for f in self.store.list("filaments")[:3]]
        original = lib.read(self.store, 3)
        saved = lib.save(self.store, dict(original, name="Accent bumps",
                                          bindings={"ground": base, "relief": raised}))
        data = dict(id=saved["id"], revision=1, filaments=[base])
        inherited, = lib.plan(self.store, data)
        self.assertEqual(inherited["accents"]["crest"]["id"], raised)
        plain, = lib.plan(self.store, dict(data, relief_id=0))
        self.assertNotIn("accents", plain)
        with self.assertRaises(ValueError):
            lib.plan(self.store, dict(data, crest_id=999999))
        for shape in ("tile", "cube", "sphere", "cylinder"):
            tile, = lib.plan(self.store, dict(data, shape=shape, crest_id=crest))
            parts = geo.material_parts(tile)
            self.assertEqual([f["id"] for _, f, _ in parts], [base, raised, crest])
            for _, _, solid in parts:
                self.assertGreater(solid.volume(), 0)
                self.assertEqual(solid.status(), kernel()[0].Error.NoError)
            full = geo.tile_solid(dict(tile, profile=dict(tile["profile"], _exact=True)))
            self.assertAlmostEqual(sum(s.volume() for _, _, s in parts), full.volume(), places=4)
        repeated, = lib.plan(self.store, dict(data, crest_id=base))
        self.assertEqual([f["id"] for f in geo.plate_materials([repeated])], [base, raised])
        with zipfile.ZipFile(io.BytesIO(geo.plate([repeated]))) as archive:
            cfg = ET.fromstring(archive.read("Metadata/model_settings.config"))
            self.assertEqual([n.get("value") for n in cfg.findall("object/part/metadata[@key='extruder']")],
                             ["1", "2", "1"])
        self.assertEqual(original, lib.read(self.store, 3))

    def test_weave_assignments_printable_volumes_and_history(self):
        m, np = kernel()
        profile = next(p for p in lib.profiles(self.store) if p["kind"] == "weave")
        third = self.store.list("filaments")[2]["id"]
        p = lib.save(
            self.store,
            dict(
                profile,
                band_width=70,
                bindings={"ground": self.first, "warp": self.second, "weft": third},
            ),
            profile["id"],
        )
        x, y = np.array([0.0, p["pitch"]]), np.zeros(2)
        top = geo.relief(x, y, p)
        warp = geo.relief(x, y, dict(p, _warp_only=True))
        np.testing.assert_allclose(top, 1)
        np.testing.assert_allclose(warp, [1, 0.3])
        data = dict(id=p["id"], revision=p["revision"], filaments=[self.first])
        (tile,) = lib.plan(self.store, data)
        self.assertEqual(
            [r["id"] for r in geo.plate_materials([tile])],
            [self.first, self.second, third],
        )
        self.assertNotEqual(
            tile["code"],
            lib.plan(self.store, dict(data, weft_id=self.first))[0]["code"],
        )
        lib.register(self.store, [tile])
        self.assertEqual(lib.samples(self.store, p["id"])[0]["yarns"], tile["yarns"])
        with self.assertRaises(ValueError):
            lib.save(self.store, dict(p, bindings={"warp": 999999}), p["id"])
        with self.assertRaises(ValueError):
            lib.plan(self.store, dict(data, warp_id=999999))
        for shape in ("tile", "cylinder", "cube", "sphere"):
            (sample,) = lib.plan(self.store, dict(data, shape=shape))
            parts = [s for _, _, s in geo.weave_parts(sample)]
            self.assertTrue(
                all(s.status() == m.Error.NoError and s.volume() > 1 for s in parts)
            )
            self.assertAlmostEqual(
                sum(s.volume() for s in parts),
                geo.tile_solid(sample).volume(),
                delta=0.01,
            )
        with zipfile.ZipFile(io.BytesIO(geo.plate([tile]))) as archive:
            cfg = ET.fromstring(archive.read("Metadata/model_settings.config"))
            self.assertEqual(
                [
                    part.find("metadata[@key='extruder']").get("value")
                    for part in cfg.findall("object/part")
                ],
                ["1", "2", "3"],
            )

    def test_flush_checks_keep_their_envelope_and_continuous_edges(self):
        from labstudio import layered_check as checks

        m, _ = kernel()
        p = next(r for r in lib.profiles(self.store) if r["kind"] == "layered_check")
        self.assertEqual((p["height"], p["band_layers"], p["edge_layers"]), (0, 39, 4))
        saved = lib.save(
            self.store, dict(p, band_layers=11, edge_layers=3, layer=0.16), p["id"]
        )
        with self.assertRaises(ValueError):
            lib.save(self.store, dict(saved, edge_layers=5), p["id"])
        self.assertEqual(saved["layer"], 0.16)
        for shape in ("tile", "cylinder", "cube", "sphere"):
            (t,) = lib.plan(
                self.store,
                dict(
                    id=p["id"],
                    revision=1,
                    shape=shape,
                    filaments=[self.first],
                    warp_id=self.second,
                    weft_id=self.store.list("filaments")[2]["id"],
                ),
            )
            parts = checks.material_parts(t)
            solids = [solid for _, _, solid in parts]
            whole = geo.tile_solid(t)
            self.assertTrue(
                all(s.status() == m.Error.NoError and s.volume() > 0 for s in solids)
            )
            self.assertAlmostEqual(
                sum(s.volume() for s in solids), whole.volume(), delta=0.01
            )
            # Both edges occupy the complete section, including the circumference.
            start = 20 if shape == "tile" else 39
            for offset in [*range(4), *range(35, 39)]:
                course = start + offset
                z = (course + 0.5) * 0.20
                self.assertAlmostEqual(
                    solids[2].slice(z).area(), whole.slice(z).area(), delta=0.001
                )
                self.assertAlmostEqual(solids[1].slice(z).area(), 0, delta=0.001)
            if shape == "tile":
                for n in range(80):
                    z = (n + 0.5) * 0.2
                    for column in (0, 1):
                        x = -21 + (column + 0.5) * 42 / 6
                        probe = m.CrossSection.square((0.1, 0.1)).translate((x, -1.9))
                        hits = [
                            role
                            for role, solid in enumerate(solids)
                            if (solid.slice(z) ^ probe).area() > 0.005
                        ]
                        expect = (
                            column
                            if not 20 <= n < 59
                            else int(1 if column and 24 <= n < 55 and n % 2 == 0 else 2)
                        )
                        self.assertEqual(hits, [expect], (n, column))
        # Even the largest band keeps the crossing visible on the short coupon.
        runs = checks.intervals(16, 0.28, 80, 2)
        self.assertEqual(
            {r[2] for r in runs},
            {("ground", "warp"), ("weft", "warp"), ("weft", "weft")},
        )
        with self.assertRaises(ValueError):
            lib.plan(
                self.store,
                dict(id=p["id"], revision=1, mode="relief", filaments=[self.first]),
            )

    def test_all_lines_can_use_one_filament_and_rims_stay_continuous(self):
        from labstudio import layered_check as checks

        starter = next(
            p for p in lib.profiles(self.store) if p["kind"] == "layered_check"
        )
        body = dict(starter, band_layers=6, edge_layers=2)
        for invalid in (
            {"lower:1": ["weft", "ground"]},
            {"bad:1": ["warp", "warp"]},
            {"crossing:0": ["ground", "ground"]},
            {"crossing:1": ["missing", "weft"]},
        ):
            with self.assertRaises(ValueError):
                lib.validated(dict(body, line_paint=invalid))
        paint = {
            f"{zone}:{n}": ["warp", "warp"]
            for zone, count in [
                ("plain", 6),
                ("crossing", 2),
                ("lower", 2),
                ("upper", 2),
            ]
            for n in range(1, count + 1)
        }
        saved = lib.save(self.store, dict(body, line_paint=paint), starter["id"])
        for shape in ("tile", "cube", "cylinder", "sphere"):
            (tile,) = lib.plan(
                self.store,
                dict(
                    id=starter["id"],
                    revision=saved["revision"],
                    shape=shape,
                    filaments=[self.first],
                    warp_id=self.second,
                    weft_id=self.first,
                ),
            )
            parts = checks.material_parts(tile)
            self.assertEqual(
                [not solid.is_empty() for _, _, solid in parts], [False, True, False]
            )
            self.assertAlmostEqual(
                parts[1][2].volume(), geo.tile_solid(tile).volume(), delta=0.01
            )
            with zipfile.ZipFile(io.BytesIO(geo.plate([tile]))) as archive:
                cfg = ET.fromstring(archive.read("Metadata/model_settings.config"))
                self.assertEqual(
                    [
                        part.find("metadata[@key='extruder']").get("value")
                        for part in cfg.findall("object/part")
                    ],
                    ["2"],
                )

    def test_thinner_stock_borders_migrate_once_and_preserve_user_revisions(self):
        starter = next(
            p for p in lib.profiles(self.store) if p["kind"] == "layered_check"
        )
        item = starter["id"]
        copy_id = max(p["id"] for p in lib.profiles(self.store)) + 1
        with self.store.connect() as db:
            db.execute(
                """UPDATE surface_revisions SET body=json_set(body, '$.band_layers', 47,
                          '$.edge_layers', 8) WHERE profile_id=?""",
                (item,),
            )
            # Simulate an existing user variation with the same original dimensions.
            old = json.loads(
                db.execute(
                    "SELECT body FROM surface_revisions WHERE profile_id=?", (item,)
                ).fetchone()[0]
            )
            db.execute(
                "INSERT INTO surface_revisions VALUES (?,1,?)",
                (copy_id, json.dumps(old)),
            )
            changed = dict(
                old, name="Paint study", line_paint={"crossing:3": ["weft", "ground"]}
            )
            changed.pop("starter")
            db.execute(
                "INSERT INTO surface_revisions VALUES (?,2,?)",
                (copy_id, json.dumps(changed)),
            )
            lib.initialize(db)
            lib.initialize(db)
        updated = lib.read(self.store, item)
        self.assertEqual(
            (updated["edge_layers"], updated["band_layers"], updated["revision"]),
            (4, 39, 2),
        )
        self.assertEqual(lib.read(self.store, item, 1)["edge_layers"], 8)
        self.assertEqual(
            lib.read(self.store, copy_id), dict(changed, id=copy_id, revision=2)
        )

    def test_weave_starter_upgrades_an_occupied_library(self):
        p = next(p for p in lib.profiles(self.store) if p["kind"] == "weave")
        with self.store.connect() as db:
            db.execute("DELETE FROM surface_revisions WHERE profile_id=?", (p["id"],))
            db.execute(
                "INSERT INTO surface_revisions VALUES (?,1,?)",
                (
                    p["id"],
                    json.dumps(dict(lib.read(self.store, 1), name="Personal finish")),
                ),
            )
            lib.initialize(db)
            lib.initialize(db)
        self.assertEqual(lib.read(self.store, p["id"])["name"], "Personal finish")
        weaves = [r for r in lib.profiles(self.store) if r["kind"] == "weave"]
        self.assertEqual(len(weaves), 1)
        self.assertGreater(weaves[0]["id"], p["id"])

    def test_tile_engineering(self):
        m, _ = kernel()
        for p in lib.profiles(self.store):
            tile = lib.plan(self.store, dict(self.data, id=p["id"], mode="single"))[0]
            solid = geo.tile_solid(tile)
            self.assertEqual(solid.status(), m.Error.NoError)
            self.assertEqual(len(solid.decompose()), 1)
            if p["kind"] == "layered_check":
                self.assertEqual(tuple(solid.bounding_box()), (-21, -2, 0, 21, 2, 16))
                continue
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
