import base64
import io
import json
import struct
import tempfile
import unittest
import zipfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET

from labstudio.custom_swatches import mesh_faces
from labstudio.store import Store
from labstudio.swatches import export, kit_preview, marking_previews


class MarkedFacesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "studio.db")
        self.row = self.store.save(
            "filaments", {"name": "Blue", "material": "TPU", "brand": "Polymaker"}
        )
        path = (
            Path(__file__).resolve().parents[1] / "examples/switchback/Switchback.stl"
        )
        self.upload = {
            "name": "Switchback",
            "stl_base64": base64.b64encode(path.read_bytes()).decode(),
        }
        self.model = self.store.register_custom_swatch(self.upload)
        self.data = {
            "filament_id": self.row["id"],
            "fields": ["brand", "material", "color", "id"],
            "sticker": False,
        }
        self.sidecar = json.loads(path.with_suffix(".swatch.json").read_text())

    def test_four_placements_for_stock_and_custom_shapes(self):
        for style in [self.model["id"], "tile", "medallion", "capsule", "viewfinder"]:
            for face in ["front", "back"]:
                for relief in ["recessed", "raised"]:
                    data = {
                        **self.data,
                        "style": style,
                        "mark_face": face,
                        "mark_relief": relief,
                    }
                    with self.subTest(style=style, face=face, relief=relief):
                        mesh, mime, _ = export("swatch", data, self.store)
                        self.assertEqual(mime, "model/stl")
                        faces = list(mesh_faces(mesh))
                        edges = Counter(
                            (a, b) for f in faces for a, b in zip(f, f[1:] + f[:1])
                        )
                        self.assertTrue(
                            all(
                                a != b and n == 1 and edges[b, a] == 1
                                for (a, b), n in edges.items()
                            )
                        )
                        levels = {round(z, 3) for f in faces for _, _, z in f}
                        self.assertEqual(
                            levels,
                            {0, 0.6 if face == "back" else 1.8, 2.4}
                            if relief == "recessed"
                            else {0, 0.6 if face == "back" else 2.4, 3},
                        )
                        if face == "back" and relief == "recessed":
                            preview_stl = export(
                                "swatch", data, self.store, preview=True
                            )[0]
                            preview = list(mesh_faces(preview_stl))
                            shades = {
                                t[-1]
                                for t in struct.iter_unpack("<12fH", preview_stl[84:])
                            }
                            self.assertEqual(shades, {1, 2})
                            self.assertTrue(
                                all(
                                    t[-1] == 0
                                    for t in struct.iter_unpack("<12fH", mesh[84:])
                                )
                            )
                            self.assertIn(
                                0.6, {round(p[2], 3) for f in preview for p in f}
                            )
                            self.assertEqual(faces, preview)
        blank = export(
            "swatch", {**self.data, "style": self.model["id"], "fields": []}, self.store
        )[0]
        self.assertEqual(blank, self.store.custom_swatch(self.model["id"])["mesh"])

    def test_channel_is_one_open_pocket_with_supported_letters_on_either_face(self):
        from labstudio.marking_mesh import kernel, oriented_solid, rectangle
        from labstudio.swatch_design import make_design
        from labstudio.swatches import binary_stl

        m, _ = kernel()
        for style in ("tile", "viewfinder", "medallion", "capsule", self.model["id"]):
            custom = (
                self.store.custom_swatch(style) if style == self.model["id"] else None
            )
            for face in ("front", "back"):
                with self.subTest(style=style, face=face):
                    d = make_design(
                        style,
                        custom,
                        self.row,
                        self.data["fields"],
                        True,
                        dict(mark_face=face, mark_relief="channel"),
                    )

                    def solid(part):
                        part_mesh = oriented_solid(binary_stl(d.faces(part)), False)
                        return (
                            part_mesh.rotate((0, 180, 0)).translate(
                                (d.size[0], 0, d.size[2])
                            )
                            if face == "back"
                            else part_mesh
                        )

                    body, letters, whole = [
                        solid(part) for part in ("body", "text", "whole")
                    ]
                    top = whole.bounding_box()[5]
                    self.assertAlmostEqual(top, d.size[2], places=5)
                    self.assertAlmostEqual(
                        letters.bounding_box()[2], top - 0.6, places=5
                    )
                    self.assertAlmostEqual(letters.bounding_box()[5], top, places=5)
                    self.assertAlmostEqual((body ^ letters).volume(), 0, places=5)
                    self.assertAlmostEqual(
                        (body + letters - whole).volume(), 0, places=5
                    )
                    self.assertAlmostEqual(
                        whole.volume(), body.volume() + letters.volume(), places=4
                    )
                    # The blank band around the label is air, including the gaps
                    # between glyphs. Immediately below the letters it is solid.
                    z = top - 0.3
                    ink = letters.slice(z)
                    window = rectangle(*ink.bounds()).offset(
                        0.8, m.JoinType.Round, circular_segments=24
                    )
                    self.assertLess((window ^ body.slice(z)).area(), 1e-4)
                    self.assertLess((window - body.slice(top - 0.61)).area(), 1e-4)
                    self.assertAlmostEqual(
                        (whole.slice(z) ^ window).area(), ink.area(), places=4
                    )
                    preview = d.preview(1, 2, shade_recess=True)
                    tags = {f[-1] for f in struct.iter_unpack("<12fH", preview[84:])}
                    self.assertEqual(tags, {1, 2, 3})

        data = {
            **self.data,
            "style": "tile",
            "mark_relief": "channel",
            "mark_face": "back",
            "text_filament": "slicer",
        }
        blob, mime, _ = export("swatch", data, self.store)
        self.assertEqual(mime, "model/3mf")
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
            parts = config.findall("object/part")
            self.assertEqual(
                [p.find("metadata[@key='extruder']").get("value") for p in parts],
                ["1", "2"],
            )
            self.assertEqual(
                parts[1].find("metadata[@key='name']").get("value"), "Channel lettering"
            )
        blank = dict(data, text_filament="same", fields=[])
        self.assertEqual(
            export("swatch", blank, self.store)[0],
            export("swatch", {**blank, "mark_relief": "raised"}, self.store)[0],
        )

    def test_channel_checks_padding_and_depth_of_custom_marking_area(self):
        from labstudio.marking_mesh import marking_box
        from labstudio.swatches import binary_stl, triangles

        thin = binary_stl(triangles([(0, 0, 24, 16, 1.0)]))
        with self.assertRaisesRegex(ValueError, "1.2 mm"):
            marking_box(thin, "back", "channel", (2, 2, 18, 10))
        mesh = self.store.custom_swatch(self.model["id"])["mesh"]
        with self.assertRaisesRegex(ValueError, "too small for a recessed channel"):
            marking_box(mesh, "front", "channel", (10, 10, 12, 3))

    def test_inlay_occupies_only_the_letter_pockets(self):
        from labstudio.marking_mesh import kernel, oriented_solid

        m, np = kernel()
        for style in [self.model["id"], "tile", "medallion", "capsule", "viewfinder"]:
            blank = export(
                "swatch", {**self.data, "style": style, "fields": []}, self.store
            )[0]
            for face in ("front", "back"):
                with self.subTest(style=style, face=face):
                    data = {
                        **self.data,
                        "style": style,
                        "mark_face": face,
                        "mark_relief": "recessed",
                        "text_filament": "slicer",
                    }
                    blob, mime, _ = export("swatch", data, self.store)
                    self.assertEqual(mime, "model/3mf")
                    with zipfile.ZipFile(io.BytesIO(blob)) as z:
                        model = ET.fromstring(z.read("3D/3dmodel.model"))
                        config = ET.fromstring(z.read("Metadata/model_settings.config"))
                    assignments = [
                        part.find("metadata[@key='extruder']").get("value")
                        for part in config.findall("object/part")
                    ]
                    self.assertEqual(assignments, ["1", "2"])
                    solids = []
                    for mesh in model.findall(".//{*}mesh"):
                        vertices = [
                            [float(v.get(k)) for k in "xyz"]
                            for v in mesh.find("{*}vertices")
                        ]
                        triangles = [
                            [int(t.get(k)) for k in ("v1", "v2", "v3")]
                            for t in mesh.find("{*}triangles")
                        ]
                        solid = m.Manifold(
                            m.Mesh64(
                                np.array(vertices), np.array(triangles, dtype=np.uint64)
                            )
                        )
                        self.assertEqual(solid.status(), m.Error.NoError)
                        self.assertGreater(solid.volume(), 0)
                        solids.append(solid)
                    body, inlay = solids
                    self.assertAlmostEqual(
                        inlay.bounding_box()[2], 0 if face == "back" else 1.8, places=5
                    )
                    self.assertAlmostEqual(
                        inlay.bounding_box()[5],
                        0.6 if face == "back" else 2.4,
                        places=5,
                    )
                    self.assertAlmostEqual((body ^ inlay).volume(), 0, places=5)
                    original = oriented_solid(blank, False)
                    filled = body + inlay
                    self.assertLess(
                        abs((original - filled).volume())
                        + abs((filled - original).volume()),
                        0.001,
                    )
                    preview = export("swatch", data, self.store, preview=True)[0]
                    caps = [
                        f
                        for f in struct.iter_unpack("<12fH", preview[84:])
                        if f[-1] == 2
                    ]
                    self.assertTrue(caps)
                    self.assertEqual(
                        {round(z, 3) for f in caps for z in (f[5], f[8], f[11])},
                        {0 if face == "back" else 2.4},
                    )

    def test_slicer_handoff_and_comparison_keep_back_inlay_on_bed(self):
        from labstudio.comparison import comparison_file, plate_preview
        from labstudio.slicer import single_swatch

        style = self.store.save_swatch_style(
            {
                **self.store.swatch_style(),
                "style": self.model["id"],
                "mark_face": "back",
                "mark_relief": "recessed",
                "text_filament": "slicer",
                "fields": ["id"],
            }
        )
        request = {"version": style["version"], "filament_id": self.row["id"]}
        plate = {**request, "shapes": ["tile", self.model["id"]]}
        handoff, filename = single_swatch(self.store, request)
        self.assertTrue(filename.endswith(".3mf"))
        for blob, expected_parts in (
            (handoff, 1),
            (comparison_file(plate, self.store)[0], 2),
        ):
            with zipfile.ZipFile(io.BytesIO(blob)) as archive:
                model = ET.fromstring(archive.read("3D/3dmodel.model"))
            inlays = [
                obj
                for obj in model.findall(".//{*}object")
                if obj.get("name") == "Text inlay"
            ]
            self.assertEqual(len(inlays), expected_parts)
            for obj in inlays:
                z = {round(float(v.get("z")), 3) for v in obj.findall(".//{*}vertex")}
                self.assertEqual(z, {0, 0.6})
            for item in model.findall(".//{*}build/{*}item"):
                placement = list(map(float, item.get("transform").split()))
                self.assertEqual(placement[:9], [1, 0, 0, 0, 1, 0, 0, 0, 1])
                self.assertEqual(placement[-1], 0)
        marked_caps = [
            f
            for f in struct.iter_unpack("<12fH", plate_preview(plate, self.store)[84:])
            if f[-1] == 2
        ]
        self.assertTrue(marked_caps)
        self.assertEqual(
            {round(z, 3) for f in marked_caps for z in (f[5], f[8], f[11])}, {0}
        )

    def test_front_viewfinder_engraving_clears_the_sticker_pocket(self):
        from labstudio.marking_mesh import oriented_solid, rectangle

        data = {
            **self.data,
            "style": "viewfinder",
            "fields": ["id"],
            "mark_face": "front",
            "mark_relief": "recessed",
            "sticker": True,
        }
        mesh = export("swatch", data, self.store)[0]
        section = oriented_solid(mesh, False).slice(2.1)
        # The band between the engraved line and pocket remains solid.
        self.assertAlmostEqual((rectangle(13, 5.2, 35, 5.5) - section).area(), 0)
        self.assertAlmostEqual((rectangle(13, 5.8, 35, 6.2) ^ section).area(), 0)

    def test_templates_proofs_batches_and_multicolor_parts(self):
        model = self.store.register_custom_swatch(
            {**self.upload, "template": self.sidecar}
        )
        self.assertEqual(self.model["id"], model["id"])
        self.assertEqual(model["mark_areas"], self.sidecar["mark_areas"])
        style = self.store.save_swatch_style(
            {
                **self.store.swatch_style(),
                **self.data,
                "style": model["id"],
                "mark_face": "back",
                "mark_relief": "recessed",
                "text_filament": "slicer",
            }
        )
        proof = marking_previews(
            {**self.data, **style, "shapes": [model["id"]]}, self.store
        )[model["id"]]
        self.assertEqual(proof["lines"], ("POLYMAKER", "TPU", "BLUE", "F-0001"))
        blob, mime, filename = export("swatch", self.data, self.store)
        self.assertEqual(mime, "model/3mf")
        group, _, _ = export("library", {}, self.store)
        with group, zipfile.ZipFile(group) as z:
            self.assertEqual(z.read(filename), blob)
        for relief in ("raised", "recessed"):
            two = {"mark_relief": relief, **self.data}
            for kind in ("swatch", "comparison"):
                data = {
                    **two,
                    "version": style["version"],
                    "shapes": [model["id"], "tile"],
                }
                result, mime, _ = export(kind, data, self.store)
                self.assertEqual(mime, "model/3mf")
                with zipfile.ZipFile(io.BytesIO(result)) as z:
                    config = z.read("Metadata/model_settings.config")
                    self.assertIn(
                        b"Raised text" if relief == "raised" else b"Text inlay", config
                    )
        kit = kit_preview({**style, "filament_ids": [self.row["id"]] * 6}, self.store)
        self.assertEqual(
            {p[-1] for p in struct.iter_unpack("<12fH", kit[84:])}, set(range(1, 9))
        )
        # This rectangle crosses the high slot of the Switchback.
        with self.assertRaisesRegex(ValueError, "flat marking area"):
            self.store.register_custom_swatch(
                {**self.upload, "mark_areas": {"back": [8, 33, 32, 5]}}
            )
        self.assertEqual(
            self.store.custom_swatch(model["id"])["mark_areas"],
            self.sidecar["mark_areas"],
        )
        with self.assertRaises(ValueError):
            self.store.register_custom_swatch(
                {**self.upload, "mark_areas": {"back": [40, 40, 20, 20]}}
            )
