import base64
import io
import json
import re
import shutil
import struct
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import surface_library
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

    def test_reclaim_receiver_retains_meshes_and_uses_one_pla_extruder(self):
        petg = self.store.save("filaments", dict(name="Clear PETG", color="#C8DDDC", material="PETG"))["id"]
        data = self.recipe(2, form="cube")
        data["regions"][1]["filament"] = petg
        saved = design.save(self.store, data)
        core = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
        meshes = []
        for receiver, tools in [(False, ["1", "2"]), (True, ["1", "1"])]:
            blob, _ = design.build_design(self.store.path, saved, False, reclaim_receiver=receiver)
            with ZipFile(io.BytesIO(blob)) as archive:
                config = ET.fromstring(archive.read("Metadata/model_settings.config"))
                self.assertEqual([n.get("value") for n in config.findall(".//part/metadata[@key='extruder']")], tools)
                model = ET.fromstring(archive.read("3D/3dmodel.model"))
                meshes.append([ET.tostring(mesh) for mesh in model.iter(core + "mesh")])
                if receiver:
                    self.assertEqual([base.get("name") for base in model.iter(core + "base")], ["Unassigned PLA"])
        self.assertEqual(meshes[0], meshes[1])
        with self.store.transaction(begin="BEGIN") as db:
            self.assertEqual(design.document(db, saved["id"]), saved)

    def parts(self, data):
        doc, solid, profiles, prints, library = design.validated(self.store, data)
        return doc, solid, geo.make_parts(solid, doc, profiles, prints), library

    def test_stock_pieces_and_touching_sectors(self):
        m, _ = kernel()
        for form in geo.STOCK_KEYS:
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

    def test_chip_and_open_vessels_are_editable_stock_forms(self):
        m, _ = kernel()
        catalog = {o["key"]: o for o in design.library(self.store)["objects"]}
        sizes = {
            "poker-chip": (39, 3.2),
            "vase": (68, 96),
            "espresso-cup": (60, 54),
            "pencil-cup": (66, 92),
        }
        for key, (width, height) in sizes.items():
            with self.subTest(form=key):
                obj = catalog[key]
                self.assertEqual((obj["width"], obj["height"]), (width, height))
                doc, solid, parts, _ = self.parts(self.recipe(4, form=key))
                self.assertEqual(doc["height"], height)
                self.assertEqual(len(solid.decompose()), 1)
                self.assertAlmostEqual(
                    sum(p.volume() for _, _, p in parts), solid.volume(), delta=0.01
                )
                if key == "poker-chip":
                    self.assertEqual(obj["group"], "Games / Tabletop")
                    continue
                self.assertEqual(obj["group"], "Vessels")
                # A vertical probe enters through the mouth and stops at the floor.
                probe = m.Manifold.cylinder(height + 1, 2)
                self.assertAlmostEqual((solid ^ probe).bounding_box()[5], 3.2, places=4)
                self.assertEqual(solid.slice(height / 2).num_contour(), 2)

    def test_chip_sculpt_and_contact_surfaces_match_on_both_faces(self):
        m, _ = kernel()
        solid = geo.stock("poker-chip")
        flipped = solid.mirror((0, 0, 1)).translate((0, 0, 3.2))
        self.assertLess((solid - flipped).volume() + (flipped - solid).volume(), 1e-5)
        first = solid.slice(0.02)
        # A center disk, the scored ring, and sixteen registration pockets.
        self.assertEqual(first.num_contour(), 19)
        for radius, y, bottom in [(2, 0, 0), (14.1, 0, 0.4), (17, 0, 0)]:
            probe = m.Manifold.cylinder(4, 0.025).translate((radius, y, 0))
            _, _, z0, _, _, z1 = (probe ^ solid).bounding_box()
            self.assertAlmostEqual(z0, bottom, places=4)
            self.assertAlmostEqual(z1, 3.2 - bottom, places=4)
        pocket = m.Manifold.cylinder(4, 0.04).translate((17, 0, 0)).rotate((0, 0, 4))
        self.assertAlmostEqual((solid ^ pocket).bounding_box()[2], 0.4, places=4)
        self.assertAlmostEqual((solid ^ pocket).bounding_box()[5], 2.8, places=4)

    def test_chip_faces_override_sectors_at_physical_layer_depth(self):
        m, _ = kernel()
        blue, white, gold = self.colors
        data = self.recipe(12, form="poker-chip")
        for i, region in enumerate(data["regions"]):
            region["filament"] = [blue, white][i % 2]
        data["face_inlays"] = {
            "front": dict(filament=gold, layers=3),
            "back": dict(filament=white, layers=2, diameter_ratio=0.82),
        }
        saved = design.save(self.store, data)
        doc, solid, parts, library = self.parts(saved)
        self.assertAlmostEqual(doc["face_inlays"]["front"]["diameter_ratio"] * 39, 27.2)
        self.assertAlmostEqual(
            sum(p.volume() for _, _, p in parts), solid.volume(), places=4
        )
        self.assertEqual([i for i, _, _ in parts if i < 0], [-1, -2])
        by_face = {i: p for i, _, p in parts if i < 0}
        for region, z0, z1 in [(-1, 2.6, 3.2), (-2, 0, 0.4)]:
            center = by_face[region] ^ m.Manifold.cylinder(4, 3)
            self.assertAlmostEqual(center.bounding_box()[2], z0, places=4)
            self.assertAlmostEqual(center.bounding_box()[5], z1, places=4)
        groove = m.Manifold.cylinder(4, 0.025).translate((14.1, 0, 0))
        self.assertAlmostEqual((by_face[-2] ^ groove).bounding_box()[2], 0.4, places=4)
        self.assertAlmostEqual((by_face[-2] ^ groove).bounding_box()[5], 0.8, places=4)
        self.assertGreater(by_face[-1].slice(2.9).area(), 578)
        self.assertTrue(all(not p.slice(2.9).is_empty() for i, _, p in parts if i >= 0))
        blob, rows = geo.project(parts, doc, library)
        with ZipFile(io.BytesIO(blob)) as archive:
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
        assignments = {
            p.find("metadata[@key='name']").get("value"): int(
                p.find("metadata[@key='extruder']").get("value")
            )
            for p in config.findall("object/part")
        }
        for side, filament in [("Front", gold), ("Back", white)]:
            channel = assignments[side + " center · " + library[filament]["name"]]
            self.assertEqual(rows[channel - 1]["id"], filament)
        with self.assertRaisesRegex(ValueError, "thickness"):
            self.parts(
                dict(data, face_inlays={"front": dict(filament=gold, layers=18)})
            )
        with self.assertRaisesRegex(ValueError, "poker chip"):
            self.parts(dict(data, form="pawn"))

    def test_inlay_depth_uses_the_thickness_shared_by_both_disks(self):
        data = self.recipe(1, form="poker-chip")
        wide = dict(filament=0, layers=8, diameter_ratio=0.9)
        narrow = dict(filament=self.colors[1], layers=7, diameter_ratio=0.6)
        data["face_inlays"] = {"front": wide, "back": narrow}
        doc, solid, parts, _ = self.parts(data)
        self.assertAlmostEqual(
            sum(p.volume() for _, _, p in parts), solid.volume(), places=4
        )
        self.assertEqual(doc["face_inlays"]["front"]["filament"], 0)
        data["face_inlays"]["back"] = dict(narrow, diameter_ratio=0.9)
        with self.assertRaisesRegex(ValueError, "thickness"):
            self.parts(data)

    def test_finish_only_displaces_vessel_exterior(self):
        data = self.recipe(form="pencil-cup", cuts=[12, 16])
        data.update(height=28, width=20)
        data["regions"][1]["surface"] = "5@1"
        _, source, parts, _ = self.parts(data)
        scaled = source.scale((20 / 66, 20 / 66, 28 / 92))
        finished = parts[1][2]
        _, plain_band, _ = geo.partition(scaled, data["cuts"])
        self.assertGreater(finished.volume(), plain_band.volume())

        def inner_area(solid):
            _, np = kernel()
            rings = solid.slice(14).to_polygons()
            self.assertEqual(len(rings), 2)
            return min(
                abs(
                    np.sum(
                        r[:, 0] * np.roll(r[:, 1], -1) - r[:, 1] * np.roll(r[:, 0], -1)
                    )
                )
                / 2
                for r in rings
            )

        self.assertAlmostEqual(inner_area(finished), inner_area(scaled), places=3)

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

    def test_region_surface_edits_use_pinned_profile_and_match_print_channels(self):
        profile = surface_library.read(self.store, 3)
        data = self.recipe(form="cylinder", cuts=[8])
        data.update(width=14, height=16)
        base, bump, peak = self.colors
        for r in data["regions"]:
            r.update(surface="3@1", filament=base)
        _, _, plain, _ = self.parts(data)
        delta = dict(
            height=1.1,
            pitch=5,
            angle=30,
            color_stops=[24, 76],
            bindings=dict(ground=bump, relief=peak, crest=base),
        )
        data["regions"][0].update(surface_settings=delta, surface_inks=True)
        saved = design.save(self.store, data)
        self.assertEqual(saved["regions"][0]["surface_settings"], delta)
        self.assertNotIn("surface_settings", saved["regions"][1])
        doc, _, colored, library = self.parts(saved)
        self.assertEqual([f for _, f, part in colored], [bump, peak, base, base])
        self.assertGreater(
            abs(
                sum(v.volume() for i, _, v in colored if i == 0) - plain[0][2].volume()
            ),
            0.5,
        )
        self.assertAlmostEqual(colored[-1][2].volume(), plain[-1][2].volume(), places=6)
        preview = geo.preview(colored, doc["height"])
        header = json.loads(preview[4 : 4 + struct.unpack_from("<I", preview)[0]])
        blob, rows = geo.project(colored, doc, library)
        with ZipFile(io.BytesIO(blob)) as archive:
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
        channels = config.findall(".//part/metadata[@key='extruder']")
        self.assertEqual(
            [g["filament"] for g in header["groups"]],
            [rows[int(c.get("value")) - 1]["id"] for c in channels],
        )
        self.assertEqual(surface_library.read(self.store, 3), profile)
        for changes in [
            dict(angle=181),
            dict(pitch=0),
            dict(seed=12),
            dict(_boundary=0.5),
            dict(color_stops=[75, 20]),
            dict(bindings=dict(warp=base)),
            dict(bindings=dict(relief=998)),
            dict(bindings=dict(crest=False)),
        ]:
            data["regions"][0]["surface_settings"] = changes
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                design.validated(self.store, data)

    @unittest.skipUnless(
        shutil.which("bambu-studio"), "requires the Bambu Studio slicer"
    )
    def test_three_sidewall_colors_produce_three_printed_toolpaths(self):
        from labstudio.print_plate import slice_project
        from labstudio.print_profiles import project_file

        ground, relief, crest = self.colors
        data = dict(self.recipe(form="rook", cuts=[6, 23]), width=22, height=30)
        for region in data["regions"]:
            region["filament"] = ground
        data["regions"][1].update(
            surface="3@1",
            surface_inks=True,
            surface_settings=dict(
                height=0.95,
                pitch=4,
                angle=15,
                color_stops=[28, 66],
                bindings=dict(relief=relief, crest=crest),
            ),
        )
        doc, _, parts, library = self.parts(data)
        model, rows = geo.project(parts, doc, library)
        project, _, filename = project_file(
            "design",
            {"standard_machine": "P2S"},
            self.store,
            design_project=(model, "rook.3mf", rows, 0.2),
        )
        _, sliced, usage = slice_project(project, filename)
        with ZipFile(io.BytesIO(sliced)) as archive:
            gcode = archive.read("Metadata/plate_1.gcode").decode()
        self.assertEqual(
            set(re.findall(r"^T(\d+)\s*$", gcode, re.M)) & {"0", "1", "2"},
            {"0", "1", "2"},
        )
        self.assertEqual(set(usage[1]), {1, 2, 3})
        self.assertGreater(min(usage[1].values()), 0)

    def test_local_weave_width_and_clearing_saved_accent(self):
        base, a, b = self.colors
        ref = surface_library.save(
            self.store,
            {
                **surface_library.read(self.store, 7),
                "name": "Custom weave",
                "bindings": {"warp": a, "weft": b},
            },
        )
        data = self.recipe(form="cylinder")
        data.update(width=12, height=8)
        data["regions"][0].update(
            surface=f"{ref['id']}@1",
            filament=base,
            surface_inks=True,
            surface_settings=dict(band_width=75, bindings=dict(warp=0)),
        )
        _, _, parts, _ = self.parts(data)
        self.assertEqual({f for _, f, _ in parts}, {base, b})
        self.assertEqual(
            surface_library.read(self.store, ref["id"])["bindings"]["warp"], a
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
