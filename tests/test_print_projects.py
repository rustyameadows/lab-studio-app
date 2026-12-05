import io
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from labstudio.ams_matching import matches
from labstudio.demo import seed
from labstudio.palette_print import palette_preview
from labstudio.print_profiles import validate_profile
from labstudio.printer_links import PrinterLinks
from labstudio.store import Conflict, Store
from labstudio.swatches import export


class PrintProjectsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "demo.db")
        seed(self.store)
        self.links = PrinterLinks(self.store, demo=True)
        self.device = self.store.list("devices")[-1]

    def test_palette_geometry_and_channel_assignment(self):
        palette = self.store.list("palettes")[0]
        for layout in ("chip", "pieces"):
            data = dict(palette_id=palette["id"], version=palette["version"], layout=layout)
            blob, mime, _ = export("palette", data, self.store)
            self.assertEqual(mime, "model/3mf")
            with zipfile.ZipFile(io.BytesIO(blob)) as z:
                model = ET.fromstring(z.read("3D/3dmodel.model"))
                spec = ET.fromstring(z.read("Metadata/model_settings.config"))
            objects = model.findall(".//{*}object[{*}mesh]")
            self.assertEqual([o.get("pindex") for o in objects], ["0", "1", "2"])
            for obj, member in zip(objects, palette["members"]):
                xs = [float(v.get("x")) for v in obj.findall(".//{*}vertex")]
                self.assertAlmostEqual(max(xs)-min(xs), 42 * member["parts"]/8)
            build = model.findall("./{*}build/{*}item")
            self.assertEqual(len(build), 1 if layout == "chip" else 3)
            self.assertEqual([e.attrib["value"] for e in spec.findall(".//part/metadata[@key='extruder']")], ["1","2","3"])
            if layout == "pieces":
                positions = [float(item.get("transform").split()[9]) for item in build]
                self.assertAlmostEqual(positions[1]-positions[0], 42*5/8 + 4)
            with self.assertRaises(Conflict):
                export("palette", {**data, "version":0}, self.store)

    def test_palette_preview_vertices_match_the_exported_plate(self):
        palette = self.store.list("palettes")[0]
        # This recipe also forces the final separate piece onto the next row.
        used = {member["spool_id"] for member in palette["members"]}
        extra = next(f for f in self.store.list("filaments") if f["id"] not in used)
        palette["members"].append({"spool_id": extra["id"]})
        shares = [99, 99, 1, 58]
        for member, parts in zip(palette["members"], shares):
            member["parts"] = parts
        self.store.save("palettes", palette, palette["id"])
        palette = self.store.list("palettes")[0]
        for layout in ("chip", "pieces"):
            preview = palette_preview(dict(parts=shares, layout=layout))
            blob, _, _ = export("palette", dict(palette_id=palette["id"], version=palette["version"], layout=layout), self.store)
            with zipfile.ZipFile(io.BytesIO(blob)) as archive:
                model = ET.fromstring(archive.read("3D/3dmodel.model"))
            objects = model.findall(".//{*}object[{*}mesh]")
            items = model.findall("./{*}build/{*}item")
            offsets = [list(map(float, item.get("transform").split()[9:])) for item in items]
            if layout == "chip":
                offsets *= len(objects)
            origin = [min(offset[k] for offset in offsets) for k in range(3)]
            for i, (obj, offset) in enumerate(zip(objects, offsets)):
                expected = {tuple(round(float(v.get(axis)) + offset[k] - origin[k], 4)
                                  for k, axis in enumerate("xyz")) for v in obj.findall(".//{*}vertex")}
                actual = set()
                for *values, material in struct.iter_unpack("<12fH", preview[84:]):
                    if material != i + 1:
                        continue
                    for k in (3, 6, 9):
                        x, z, neg_y = values[k:k+3]
                        actual.add(tuple(round(v, 4) for v in (x, -neg_y, z)))
                self.assertEqual(actual, expected)

    def test_matching_requires_current_evidence_and_keeps_other_slots(self):
        device = self.device
        slots = self.links.status(device["id"])["ams_matches"]
        base = dict(slot="ams1", version=device["version"], filament_id=device["loads"]["ams1"], observation=slots["ams1"]["observation"])
        with self.assertRaises(Conflict):
            self.links.confirm(device["id"], {**base, "observation":"expired"})
        saved = self.links.confirm(device["id"],base)
        self.assertEqual(saved["loads"], device["loads"])
        self.assertEqual(self.links.status(device["id"])["ams_matches"]["ams1"]["state"], "confirmed")
        with self.assertRaises(Conflict):
            self.links.confirm(device["id"],base)
        self.assertIsNone(slots["ams2"]["effective_id"])
        clear = dict(slot="ams2", observation=slots["ams2"]["observation"], version=saved["version"], filament_id=None)
        saved = self.links.confirm(device["id"],clear)
        self.assertEqual(saved["loads"], {s:i for s,i in device["loads"].items() if s!="ams2"})
        with patch.object(self.links, "get", return_value={"connection":"stale"}):
            with self.assertRaises(Conflict):
                self.links.confirm(device["id"],{**base,"version":saved["version"]})

    def test_similar_pinks_require_a_choice_and_a_changed_tray_invalidates_it(self):
        filament = [{"id":1,"material":"PLA","color":"#FFADCC"},{"id":2,"material":"PLA","color":"#F4BBD2"},
                    {"id":3,"material":"TPU","color":"#FAAECC"}]
        device = dict(accessory="ams-2-pro",loads={"ams1":1})
        status = {"connection":"live", "report":{"ams_slots":{"0:0":{"material":"PLA","color":"#FFADCD"}}}}
        def match(saved):
            return matches(device,status,filament,saved)["ams1"]
        initial = match({})
        self.assertEqual(initial["candidates"],[1,2])
        self.assertIsNone(initial["effective_id"])
        saved = {"ams1":(1,initial["observation"])}
        self.assertEqual(match(saved)["effective_id"],1)
        status["report"]["ams_slots"]["0:0"]["color"]="#000000"
        self.assertIsNone(match(saved)["effective_id"])

    def test_bitmap_only_report_and_detached_ams_do_not_resurrect_recorded_loads(self):
        from labstudio.printer_lan import merge_report
        report = merge_report({}, {"ams":{"ams_exist_bits":"1", "tray_exist_bits":"4"}})
        slots = matches(self.device, {"connection":"live","report":report}, self.store.list("filaments"), {})
        self.assertEqual(slots["ams1"]["state"], "empty")
        self.assertIsNone(slots["ams3"]["effective_id"])
        report = merge_report(report, {"ams":{"ams_exist_bits":"0"}})
        self.assertEqual(report["ams_slots"], {})
        slots = matches(self.device, {"connection":"live","report":report}, [], {})
        self.assertTrue(all(v["state"] == "unavailable" for v in slots.values()))

    def test_profiles_allow_notes_or_structured_settings(self):
        old = self.store.save("preferences",dict(name="Notes",category="Other",notes="Leave the face up."))
        self.assertNotIn("print_profile",old)
        p = self.store.list("preferences")[0]
        self.assertEqual(p["print_profile"]["machine"],"P2S")
        legacy = {k:v for k,v in p.items() if k!="print_profile"}
        self.assertEqual(self.store.save("preferences",legacy,p["id"])["print_profile"],p["print_profile"])
        with self.assertRaises(ValueError):
            validate_profile({**p["print_profile"], "layer_height":3})
