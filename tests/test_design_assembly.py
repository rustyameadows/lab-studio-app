import base64
import hashlib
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


def cut_plate_file(*, second_instance=False, plug=False):
    """Bambu assembly with a positioned cutter and a printable piece inside the opening."""
    m, _ = kernel()
    blank = m.Manifold.cube((24, 14, 5)).translate((-12, -7, 0))
    cut = m.Manifold.cube((8, 8, 7)).translate((-4, -4, -1))
    bodies = [("Plate", blank), ("Opening", cut)]
    if plug:
        bodies.append(("Insert", m.Manifold.cube((2, 2, 5)).translate((2, -1, 0))))
    raw, _ = geometry.project(
        [(i, 1, mesh) for i, (_, mesh) in enumerate(bodies)],
        {"name": "Offset opening", "part_names": [n for n, _ in bodies], "regions": [{} for _ in bodies]},
        {1: {"name": "Mint", "color": "#79CCAF"}})
    with ZipFile(io.BytesIO(raw)) as archive:
        model = ET.fromstring(archive.read("3D/3dmodel.model"))
        config = ET.fromstring(archive.read("Metadata/model_settings.config"))
    config.findall("object/part")[1].set("subtype", "negative_part")
    model.find("{*}resources/{*}object[@id='3']").set("type", "other")
    components = model.find(".//{*}components")
    components[1].set("transform", "1 0 0 0 1 0 0 0 1 3 0 0")
    if second_instance:
        build = model.find("{*}build")
        ET.SubElement(build, build[0].tag, objectid=build[0].get("objectid"),
                      transform="-1 0 0 0 1 0 0 0 1 165 128 0")
    # Bambu's model loader expects the core elements in the default namespace.
    model.set("xmlns", model.tag.split("}")[0][1:])
    for node in model.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    return package_model(model, config)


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

    def test_import_negative_parts_preserves_holes_later_inserts_and_mirrored_instances(self):
        assembly = design_assembly.from_3mf(cut_plate_file(second_instance=True, plug=True))
        self.assertEqual(len(assembly.parts), 4)
        m, _ = kernel()
        for i, (_, _, solid) in enumerate(assembly.parts):
            if i % 2:
                self.assertAlmostEqual(solid.volume(), 20)
                continue
            self.assertAlmostEqual(solid.volume(), (24 * 14 - 8 * 8) * 5)
            x0, y0, _, x1, y1, _ = solid.bounding_box()
            x = (x0 + x1) / 2 + (3 if i == 0 else -3)
            probe = m.Manifold.cube((6, 6, 4), center=True).translate((x, (y0+y1)/2, 2.5))
            self.assertTrue((solid ^ probe).is_empty(), "the through-hole was filled")

    def test_reimporting_legacy_cutout_creates_a_corrected_reference(self):
        raw = cut_plate_file()
        legacy_key = "import-" + hashlib.sha256(raw).hexdigest()[:24]
        m, _ = kernel()
        blank = m.Manifold.cube((24, 14, 5))
        with self.store.transaction() as db:
            db.execute("INSERT INTO design_imports VALUES(?,?,?,?,?)",
                       (legacy_key, "Old plate", 24, 5, design_assembly.Assembly([("Blank", None, blank)]).pack()))
        data = dict(name="Cut plate", model_base64=base64.b64encode(raw).decode())
        current = object_design.register(self.store, data)["key"]
        self.assertNotEqual(current, legacy_key)
        self.assertEqual(object_design.register(self.store, data)["key"], current)
        self.assertAlmostEqual(object_design.object_model(self.store, current).volume(), 1360)
        self.assertAlmostEqual(object_design.object_model(self.store, legacy_key).volume(), 1680)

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
