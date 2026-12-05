import base64
import io
import json
import struct
import tempfile
import unittest
import zipfile
from collections import Counter
from pathlib import Path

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
                            {0, 1.8, 2.4} if relief == "recessed" else {0, 2.4, 3},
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
                            self.assertEqual(
                                sum(all(p[2] == 0 for p in f) for f in faces),
                                sum(
                                    all(abs(p[2] - 2.4) < 1e-5 for p in f)
                                    for f in preview
                                ),
                            )
        blank = export(
            "swatch", {**self.data, "style": self.model["id"], "fields": []}, self.store
        )[0]
        self.assertEqual(blank, self.store.custom_swatch(self.model["id"])["mesh"])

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
        self.assertEqual(mime, "model/stl")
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
                if mime == "model/3mf":
                    with zipfile.ZipFile(io.BytesIO(result)) as z:
                        self.assertEqual(
                            "Metadata/model_settings.config" in z.namelist(),
                            relief == "raised",
                        )
                        if relief == "raised":
                            self.assertIn(
                                b"Raised text", z.read("Metadata/model_settings.config")
                            )
        kit = kit_preview({**style, "filament_ids": [self.row["id"]] * 6}, self.store)
        self.assertEqual(
            {p[-1] for p in struct.iter_unpack("<12fH", kit[84:])}, set(range(1, 8))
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
