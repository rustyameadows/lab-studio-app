import http.client
import io
import json
import struct
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from xml.etree import ElementTree as ET

from labstudio.ams_matching import matches
from labstudio.demo import seed
from labstudio.palette_print import palette_preview
from labstudio.print_profiles import validate_profile
from labstudio.printer_links import PrinterLinks
from labstudio.server import make_server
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

    def test_palette_export_and_host_slicer_reject_stale_filament_revisions(self):
        palette = self.store.list("palettes")[0]
        library = {f["id"]: f for f in self.store.list("filaments")}
        rows = [library[member["spool_id"]] for member in palette["members"]]
        portable = {"palette_id": palette["id"], "version": palette["version"], "layout": "chip"}
        stale = {**portable, "filament_versions": [row["version"] for row in rows]}
        updated = self.store.save("filaments", {**rows[0], "color": "#EE6633"}, rows[0]["id"])
        current = {**stale, "filament_versions": [updated["version"], *stale["filament_versions"][1:]]}
        self.assertEqual(self.store.list("palettes")[0]["version"], palette["version"])

        with make_server(self.store.path, 0) as server:
            worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            worker.start()

            def post(path, data):
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                try:
                    conn.request("POST", path, json.dumps(data), {"Content-Type": "application/json"})
                    response = conn.getresponse()
                    return response.status, response.read()
                finally:
                    conn.close()

            export_path = "/api/v1/exports/palette"
            try:
                with patch("labstudio.print_profiles.bambu_executable") as executable, patch(
                    "labstudio.slicer.installed_slicer", return_value=("/fixture/bambu-studio", "Bambu Studio")
                ), patch("labstudio.slicer.subprocess.Popen") as launch:
                    conflicts = [post(export_path, stale),
                                 post(export_path, {**stale, "standard_machine": "P2S"}),
                                 post("/api/v1/slicer", {**stale, "kind": "palette", "standard_machine": "P2S"}),
                                 post(export_path, {**current, "filament_versions": current["filament_versions"][::-1]}),
                                 post(export_path, {**current, "filament_versions": current["filament_versions"][:-1]})]
                    for status, body in conflicts:
                        self.assertEqual(status, 409)
                        self.assertEqual(json.loads(body)["error"],
                                         "A palette filament changed. Review the palette before preparing the plate.")
                    executable.assert_not_called()
                    launch.assert_not_called()
                self.assertEqual(post(export_path, {**current, "filament_versions": [True]})[0], 400)
                status, output = post(export_path, current)
                self.assertEqual(status, 200)
                self.assertEqual(post(export_path, portable), (200, output))
                with zipfile.ZipFile(io.BytesIO(output)) as archive:
                    model = ET.fromstring(archive.read("3D/3dmodel.model"))
                self.assertEqual(model.find(".//{*}base").get("displaycolor"), "#EE6633")
            finally:
                server.shutdown()
                worker.join()

    def test_profiled_palette_keeps_geometry_and_materials_in_one_read_snapshot(self):
        first = self.store.save("filaments", {"name": "First", "color": "#123456", "material": "PLA"})
        second = self.store.save("filaments", {"name": "Second", "color": "#ABCDEF", "material": "TPU"})
        palette = self.store.save("palettes", {
            "name": "Physical palette", "focus": "Color",
            "members": [{"spool_id": item["id"], "parts": 1} for item in (first, second)],
        })
        request = {"palette_id": palette["id"], "version": palette["version"], "standard_machine": "P2S",
                   "filament_versions": [first["version"], second["version"]]}
        printer = "Bambu Lab P2S 0.4 nozzle"
        names = {"machine": [printer], "process": ["0.20mm Standard @BBL P2S"],
                 "filament": ["Generic PLA @BBL P2S", "Generic TPU @BBL P2S"]}
        files = {}
        for kind, entries in names.items():
            files[kind] = {}
            for name in entries:
                path = self.store.path.parent / (name + ".json")
                path.write_text(json.dumps({"compatible_printers": [printer]}))
                files[kind][name] = path
        original_list = self.store.list
        edits = []

        def edit_during_read(kind, *args, **kwargs):
            if kind == "filaments" and not edits:
                edits.append(self.store.save("filaments", {**first, "color": "#AABB44", "material": "PETG"}, first["id"]))
            return original_list(kind, *args, **kwargs)

        def stub_slicer(args, **_):
            channels = [json.loads(Path(path).read_text()) for path in args[args.index("--load-filaments") + 1].split(";")]
            self.assertEqual([c["filament_settings_id"][0] for c in channels], names["filament"])
            self.assertEqual([c["filament_colour"][0] for c in channels], [first["color"], second["color"]])
            source = Path(args[-1]).read_bytes()
            with zipfile.ZipFile(io.BytesIO(source)) as archive:
                model = ET.fromstring(archive.read("3D/3dmodel.model"))
            bases = model.findall(".//{*}base")
            self.assertEqual([b.get("name") for b in bases], ["First · PLA", "Second · TPU"])
            self.assertEqual([b.get("displaycolor") for b in bases], [first["color"], second["color"]])
            Path(args[args.index("--export-3mf") + 1]).write_bytes(source)
            return SimpleNamespace(returncode=0)

        with patch.object(self.store, "list", side_effect=edit_during_read), patch(
            "labstudio.print_profiles.bambu_executable", return_value="/fixture/bambu-studio"
        ), patch("labstudio.print_profiles.preset_files", side_effect=files.__getitem__), patch(
            "labstudio.print_profiles.subprocess.run", side_effect=stub_slicer
        ) as slicer:
            output, mime, name = export("palette", request, self.store)
            self.assertTrue(zipfile.is_zipfile(io.BytesIO(output)))
            self.assertEqual(mime, "model/3mf")
            self.assertTrue(name.endswith("-P2S.3mf"))
            self.assertEqual(edits[0]["material"], "PETG")
            with self.assertRaisesRegex(Conflict, "A palette filament changed"):
                export("palette", request, self.store)
            slicer.assert_called_once()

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
