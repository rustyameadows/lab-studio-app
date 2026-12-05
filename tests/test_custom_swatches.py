import base64
import io
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from labstudio.custom_swatches import mesh_faces
from labstudio.store import Store
from labstudio.swatches import export, kit_preview, stl


def encoded(raw, name="My chip"):
    return {"name": name, "stl_base64": base64.b64encode(raw).decode()}


class CustomSwatchesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "studio.db"
        self.studio = Store(self.path)
        self.mesh = stl([(0, 0, 42, 42, 2.4)])

    def test_imports_persist_and_flow_through_every_export(self):
        studio = self.studio
        first = studio.register_custom_swatch(encoded(self.mesh))
        self.assertEqual(studio.register_custom_swatch(encoded(self.mesh)), first)
        other = studio.register_custom_swatch(encoded(stl([(0, 0, 28, 56, 2)]), "Tag"))
        self.assertEqual(Store(self.path).custom_swatches(), [first, other])
        house = studio.swatch_style()
        self.assertEqual(house["style"], "medallion")
        studio.save("filaments", {"name": "Mint", "material": "PLA"})
        current = studio.save_swatch_style({**house, "style": first["id"], "fields": [], "text_filament": "slicer"})
        args = {"filament_id": 1, "house_version": current["version"]}
        canonical = studio.custom_swatch(first["id"])["mesh"]
        self.assertEqual(list(mesh_faces(canonical)), list(mesh_faces(self.mesh)))
        for preview in (False, True):
            contents, mime, name = export("swatch", args, studio, preview=preview)
            self.assertEqual((contents, mime, name), (canonical, "model/stl", "F-0001-My-chip.stl"))
        archive, _, _ = export("library", args, studio)
        with archive, zipfile.ZipFile(archive) as zipped:
            self.assertEqual(zipped.read(name), canonical)
        comparison = {**args, "shapes": ["tile", other["id"], first["id"]], "version": current["version"]}
        plate, _, _ = export("comparison", comparison, studio)
        with zipfile.ZipFile(io.BytesIO(plate)) as zipped:
            model = ElementTree.fromstring(zipped.read("3D/3dmodel.model"))
            self.assertEqual(len(model.findall(".//{*}build/{*}item")), 3)
            self.assertIn("My chip", [o.get("name") for o in model.findall(".//{*}object")])
        kit = kit_preview({**current, "filament_ids": [1] * 6}, studio)
        self.assertEqual({v[-1] for v in struct.iter_unpack("<12fH", kit[84:])}, set(range(1, 8)))
        self.assertFalse(Store(self.path.with_name("tester.db")).custom_swatches())

    def test_ascii_offset_mesh_and_invalid_files(self):
        lines = ["solid My chip"]
        for face in mesh_faces(self.mesh):
            lines += ["facet normal 0 0 0", "outer loop"]
            lines.extend(f"vertex {x - 11} {y - 22} {z + 4}" for x, y, z in face)
            lines += ["endloop", "endfacet"]
        lines.append("endsolid My chip")
        imported = self.studio.register_custom_swatch(encoded("\n".join(lines).encode()))
        self.assertEqual(list(mesh_faces(self.studio.custom_swatch(imported["id"])["mesh"])), list(mesh_faces(self.mesh)))
        for bad in [b"", b"not an STL", self.mesh[:-1], self.mesh[:84], b"solid\nendsolid",
                    self.mesh[:96] + struct.pack("<f", float("nan")) + self.mesh[100:]]:
            with self.subTest(size=len(bad)), self.assertRaises(ValueError):
                self.studio.register_custom_swatch(encoded(bad))
        with self.assertRaises(ValueError):
            self.studio.save_swatch_style({**self.studio.swatch_style(), "style": "custom-" + "0" * 24})
        self.assertEqual(len(self.studio.custom_swatches()), 1)
