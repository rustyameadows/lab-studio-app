import base64
import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import design_assembly, design_geometry as geometry, object_design
from labstudio.design_preview import design_preview
from labstudio.marking_mesh import kernel
from labstudio.store import Store
from labstudio.swatch_3mf import package_model
from labstudio.swatches import binary_stl


class AssemblyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "test.sqlite3")
        self.raw = (Path(geometry.__file__).with_name("design_objects") / "pocket-monster.3mf").read_bytes()

    def test_import_edit_preview_and_export(self):
        obj = object_design.register(self.store, dict(name="Figure", model_base64=base64.b64encode(self.raw).decode()))
        imported = next(o for o in object_design.library(self.store)["objects"] if o["key"] == obj["key"])
        self.assertEqual(imported["parts"], geometry.stock_assembly("pocket-monster").metadata())
        self.assertTrue(imported["portrait"])
        ids = [self.store.save("filaments", dict(name=n, color=c, material="PLA"))["id"]
               for n, c in [("Mint", "#98CB98"), ("Tangerine", "#EF7410")]]
        regions = [dict(filament=ids[0]) for part in imported["parts"]]
        regions[1] = dict(filament=ids[1], surface="5@1")
        recipe = dict(name="Ribbed shirt", form=obj["key"], layout="parts", regions=regions)
        saved = object_design.save(self.store, recipe)
        doc, solid, profiles, patterns, library = object_design.validated(self.store, saved)
        self.assertEqual(doc["part_names"], [p["name"] for p in obj["parts"]])
        parts = geometry.make_parts(solid, doc, profiles, patterns)
        shirt = parts[1][2]
        self.assertGreater(shirt.volume(), solid.parts[1][2].volume() + 1)
        self.assertLess((shirt ^ parts[0][2]).volume(), .001)
        self.assertAlmostEqual(parts[0][2].volume(), solid.parts[0][2].volume(), delta=.02)
        mesh = design_preview(solid, doc, profiles, patterns)
        header = json.loads(mesh[4:4 + struct.unpack_from("<I", mesh)[0]])
        self.assertEqual([g["region"] for g in header["groups"]], list(range(11)))
        blob, _ = geometry.project(parts, doc, library)
        exported = design_assembly.from_3mf(blob)
        self.assertEqual(exported.parts[1][:2], ("Shirt · Tangerine", "#EF7410"))
        self.assertAlmostEqual(shirt.volume(), exported.parts[1][2].volume(), places=3)
        with self.assertRaisesRegex(ValueError, "one assignment per part"):
            object_design.validated(self.store, dict(recipe, regions=[{}]))

    def test_transformed_instances_and_overlaps(self):
        with ZipFile(io.BytesIO(self.raw)) as archive:
            root = ET.fromstring(archive.read("3D/3dmodel.model"))
        build = root.find("{*}build")
        item = build[0]
        item.set("objectid", "6")
        item.set("transform", "1 0 0 0 1 0 0 0 1 8 0 0")
        second = ET.SubElement(build, item.tag, dict(item.attrib))
        second.set("transform", "1 0 0 0 1 0 0 0 1 28 0 0")
        root.set("unit", "centimeter")
        a = design_assembly.from_3mf(package_model(root, None))
        self.assertAlmostEqual(a.parts[1][2].bounding_box()[0] - a.parts[0][2].bounding_box()[0], 200)
        second.set("transform", item.get("transform"))
        with self.assertRaisesRegex(ValueError, "occupy the same space"):
            design_assembly.from_3mf(package_model(root, None))

    def test_stl_shells_and_enclosed_cavity(self):
        m, _ = kernel()
        box = m.Manifold.cube((10, 10, 10))
        separate = box + box.translate((18, 0, 0))
        cavity = box - m.Manifold.cube((5, 5, 5)).translate((2, 2, 2))
        for model, count in [(separate, 2), (cavity, 0), (cavity + box.translate((18, 0, 0)), 2), (box, 0)]:
            mesh = model.to_mesh()
            raw = binary_stl(mesh.vert_properties[mesh.tri_verts].tolist())
            _, packed, parts = geometry.import_object(raw)
            self.assertEqual(len(parts), count)
            self.assertAlmostEqual(geometry.unpack(io.BytesIO(packed)).volume(), model.volume())
