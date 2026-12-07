import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from labstudio.plate_preview import PNG, model_faces, plate_image, portrait
from labstudio.printer_links import PrinterLinks
from labstudio.store import Store
from labstudio.studio_queue import preview, read
from tests.test_print_queue import plate_file


class StudioQueueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "studio.db")
        self.links = PrinterLinks(self.store)
        self.addCleanup(self.links.close)
        self.a = self.store.save("devices", {"name": "Workshop", "model": "P1S"})
        self.b = self.store.save("devices", {"name": "Color bench", "model": "P2S"})
        self.f = self.store.save("filaments", {"name": "Black", "material": "PLA"})
        self.service = self.links.queue
        self.jobs = self.service.jobs

    def test_one_feed_per_printer_order_and_combined_history(self):
        first, second = self.jobs.add(self.a, "Fit.3mf", plate_file("P1S", 2))
        (other,) = self.jobs.add(self.b, "Mount.3mf", plate_file("P2S"))
        self.jobs.edit(self.a["id"], second, 1, "next")
        for d in (self.a, self.b):
            self.jobs.observe(
                d["id"],
                {"state": "RUNNING", "job": d["name"] + " test"},
                {},
                now=1700000000,
            )
            self.jobs.observe(d["id"], {"state": "FINISH"}, {}, now=1700000020)
        self.store.log_print(
            self.f["id"], {"name": "Manual clip", "printed_on": "2025-01-05"}
        )
        studio = read(self.service)
        self.assertEqual([j["id"] for j in studio["queue"]], [second, first, other])
        self.assertEqual(
            [(j["printer_name"], j["source"]) for j in studio["history"]],
            [
                ("Printer unrecorded", "Manual"),
                ("Color bench", "External"),
                ("Workshop", "External"),
            ],
        )
        self.assertNotIn("preview_url", studio["history"][1])
        scoped = read(self.service, self.b["id"])
        self.assertEqual([j["id"] for j in scoped["queue"]], [other])
        self.assertEqual(len(scoped["history"]), 1)
        self.store.remove("devices", self.b["id"], self.b["version"])
        history = read(self.service)["history"]
        self.assertEqual(
            {j["phase"] for j in history if j["printer_name"] == "Color bench"},
            {"completed", "canceled"},
        )
        self.assertFalse(any(j["id"] == other for j in read(self.service)["queue"]))

    def test_history_cursor_preserves_more_than_one_page_including_date_ties(self):
        for i in range(45):
            self.store.log_print(
                self.f["id"], {"name": f"Fit {i}", "printed_on": "2025-03-12"}
            )
        first = read(self.service)
        self.store.log_print(
            self.f["id"], {"name": "New print", "printed_on": "2025-04-21"}
        )
        second = read(self.service, before=first["before"])
        self.assertEqual(
            len({j["id"] for j in first["history"] + second["history"]}), 45
        )
        self.assertIsNone(second["before"])

    def test_archived_plates_choose_their_own_image_and_bound_model_fallbacks(self):
        colors = {1: "#0033aa"}
        stand = portrait([((0, 0, 0), (12, 0, 0), (10, 7, 3), colors[1])])
        blob = io.BytesIO(plate_file("P2S", 2))
        with zipfile.ZipFile(blob, "a") as archive:
            archive.writestr("Metadata/plate_2.png", stand)
        jobs = self.jobs.add(self.b, "original.3mf", blob.getvalue())
        self.assertIsNone(preview(self.store, jobs[0]))
        self.assertEqual(preview(self.store, jobs[1]), stand)

        onlypaths = io.BytesIO()
        with zipfile.ZipFile(onlypaths, "w") as z:
            z.writestr(
                "Metadata/plate_1.gcode",
                "M83\nG90\nG0 X0 Y0 Z.2\n; FEATURE: Outer wall\nG1 X6 E1\nG3 X6 Y6 I0 J3 E1",
            )
        self.assertTrue(plate_image(onlypaths, 1, colors).startswith(PNG))

    def test_multiplate_assembly_uses_the_assigned_instance_and_part_color(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as z:
            z.writestr(
                "3D/3dmodel.model",
                '<model><resources><object id="3"><components><component path="Objects/part.model" objectid="1"/></components></object></resources>'
                '<build><item objectid="3"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 60 0 0"/></build></model>',
            )
            z.writestr(
                "3D/Objects/part.model",
                '<model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/>'
                '<vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>',
            )
            z.writestr(
                "Metadata/model_settings.config",
                '<config><object id="3"><part id="1"><metadata key="extruder" value="2"/></part></object>'
                '<plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="1"/></model_instance></plate></config>',
            )
        with zipfile.ZipFile(stream) as z:
            (triangle,) = model_faces(z, 2, {1: "#333333", 2: "#abc123"})
        self.assertEqual((triangle[0], triangle[-1]), ((60.0, 0.0, 0.0), "#abc123"))
