import io
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from labstudio.comparison import comparison_file, plate_parts
from labstudio.slicer import open_swatch
from labstudio.store import SWATCH_STYLES, Conflict, Missing, Store
from labstudio.swatches import CONFIGS, kit_preview


class ComparisonTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "studio.db")
        self.row = self.store.save("filaments", {"name": "Mint & sage", "material": "PLA", "color": "#77bb99"})
        self.data = {"version": self.store.swatch_style()["version"], "filament_id": self.row["id"],
                     "shapes": list(SWATCH_STYLES), "label": True, "sticker": True}

    def test_single_material_and_placed_objects(self):
        for chosen in (list(SWATCH_STYLES), ["capsule", "viewfinder"], ["tile"]):
            with self.subTest(shapes=chosen):
                data = {**self.data, "shapes": chosen}
                blob, mime, filename = comparison_file(data, self.store)
                self.assertEqual((mime, filename), ("model/3mf", "F-0001-comparison.3mf"))
                with zipfile.ZipFile(io.BytesIO(blob)) as archive:
                    model = ET.fromstring(archive.read("3D/3dmodel.model"))
                ns = {"": model.tag[1:].split("}")[0]}
                base = model.find("resources/basematerials/base", ns)
                self.assertIn("Mint & sage", base.get("name"))
                self.assertEqual(base.get("displaycolor").lower(), "#77bb99")
                objects = {o.get("id"): o for o in model.findall("resources/object", ns)}
                self.assertEqual({o.get("name").lower() for o in objects.values()}, set(chosen))
                bounds = []
                for item in model.findall("build/item", ns):
                    obj = objects[item.get("objectid")]
                    self.assertEqual((obj.get("pid"), obj.get("pindex")), ("1", "0"))
                    dx, dy, dz = map(float, item.get("transform").split()[-3:])
                    vertices = obj.findall("mesh/vertices/vertex", ns)
                    self.assertEqual(dz + min(float(v.get("z")) for v in vertices), 0)
                    self.assertTrue(obj.findall("mesh/triangles/triangle", ns))
                    w, h = CONFIGS[obj.get("name").lower()]
                    self.assertTrue(all(dx >= x+w0+6 or x >= dx+w+6 or dy >= y+h0+6 or y >= dy+h+6
                                        for x, y, w0, h0 in bounds))
                    bounds.append((dx, dy, w, h))
                self.assertEqual(len(bounds), len(chosen))

    def test_validation_and_slicer_share_the_export(self):
        for invalid in ([], "tile", ["tile", "tile"], ["index"], [None], [["tile"]]):
            with self.assertRaises(ValueError):
                plate_parts({**self.data, "shapes": invalid}, self.store)
        with self.assertRaises(Conflict):
            plate_parts({**self.data, "version": 1000}, self.store)
        with self.assertRaises(Missing):
            plate_parts({**self.data, "filament_id": 200}, self.store)
        style = self.store.swatch_style()
        with patch("labstudio.slicer.installed_slicer", return_value=("/mock/slicer", "Slicer")), \
             patch("labstudio.slicer.subprocess.Popen") as launch, \
             patch.dict("os.environ", {"XDG_CACHE_HOME": str(self.store.path.parent)}):
            open_swatch(self.store, self.data)
            target = Path(launch.call_args.args[0][1])
            self.assertEqual(target.read_bytes(), comparison_file(self.data, self.store)[0])
        self.assertEqual(self.store.swatch_style(), style)
        self.assertFalse(self.store.list("filaments")[0]["swatched"])

    def test_stand_slots_and_colors(self):
        for shape in SWATCH_STYLES:
            model = kit_preview({"style": shape, "texts": ["SAMPLE"] * 6, "sticker": True})
            slots = {}
            for face in struct.iter_unpack("<12fH", model[84:]):
                points = slots.setdefault(face[-1], [])
                points.extend([face[3:6], face[6:9], face[9:12]])
            self.assertEqual(sorted(slots), list(range(1, 8)))
            for index in range(6):
                points = slots[2 + index]
                self.assertAlmostEqual(min(y for _, y, _ in points), 3)
                depths = [-z for _, _, z in points]
                slot_start = 3 + index * 6.8
                self.assertGreater(min(depths), slot_start)
                self.assertLess(max(depths), slot_start + 3.8)
