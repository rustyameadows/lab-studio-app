import io
import json
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import orca_slice, purge_studio as purge
from labstudio.design_slice import deposition, design_placement


class PurgeStudioTest(unittest.TestCase):
    def project(self):
        out = io.BytesIO()
        with ZipFile(out, "w") as archive:
            archive.writestr(purge.SETTINGS, json.dumps({
                "filament_type": ["PLA", "PLA"], "enable_prime_tower": "1",
                "flush_volumes_matrix": ["0", "600", "200", "0"], "flush_multiplier": ["0.85"],
                "raft_layers": "0", "raft_first_layer_expansion": "-1",
                "ensure_vertical_shell_thickness": "enabled", "change_filament_gcode": "original",
            }))
            archive.writestr(purge.CONFIG, """<config><object id="2"><part>
                <metadata key="source_file" value="Lab recovery bead.stl"/></part></object>
                <object id="4"><part/></object><plate><model_instance/><model_instance/></plate></config>""")
        return out.getvalue()

    def test_only_bead_and_directional_matrix_change(self):
        for diameter in (None, 18):
            plan = purge.plan({"percent": 50, "pairs": {"1>2": 10}, "bead_height": 3.2, "bead_diameter": diameter}, 2, 3.2)
            with ZipFile(io.BytesIO(purge.configure(self.project(), plan, 2))) as archive:
                settings = json.loads(archive.read(purge.SETTINGS))
                self.assertEqual(settings["flush_volumes_matrix"], ["0", "60", "100", "0"])
                self.assertEqual(settings["flush_multiplier"], ["0.85"])
                self.assertEqual(settings["enable_prime_tower"], "1")
                self.assertEqual(settings["change_filament_gcode"], "original")
                config = ET.fromstring(archive.read(purge.CONFIG))
                self.assertIsNotNone(config.find("object[@id='2']/metadata[@key='flush_into_objects'][@value='1']"))
                self.assertIsNone(config.find("object[@id='4']/metadata[@key='flush_into_objects']"))

    def test_out_of_range_or_incompatible_plans(self):
        for value in [{"percent": True}, {"percent": -1}, {"pairs": {"2>2": 10}},
                      {"pairs": {"3>1": 50}}, {"bead_height": float("nan")},
                      {"bead_height": 21}, {"bead_height": 3, "bead_diameter": 2}]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                purge.plan(value, 2, 20)
        self.assertIsNone(purge.profile({"filament_type": ["PLA", "PETG"],
            "enable_prime_tower": "1", "flush_volumes_matrix": [0, 80, 80, 0]}))

    def test_trace_requires_wipe_marker_and_object_scope(self):
        gcode = b"""M83
T0
; Z_HEIGHT: 0.2
T1
; VFLUSH_START
;VG1 E4 F100
; VFLUSH_END
; start printing object, unique label id: 73
; FEATURE: Outer wall
G1 X5 E1
; PURGING FINISHED
G1 X6 E2
; stop printing object, unique label id: 73
G1 X7 E10
; Z_HEIGHT: 0.4
T0
; start printing object, unique label id: 73
G1 X8 E3
; stop printing object, unique label id: 73
"""
        layers, _, _, amounts = deposition(io.BytesIO(gcode), {1, 2}, b"73")
        self.assertEqual(layers[0]["changes"], [{"from": 1, "to": 2, "flush_mm": 4}])
        self.assertEqual(sum(amounts["purge"].values()), 4)
        self.assertEqual(sum(amounts["bead"].values()), 6)
        self.assertEqual(sum(amounts["recovery_wipe"].values()), 1)
        self.assertEqual(layers[1]["changes"][0]["from"], 2)

    def test_primary_placement_with_reordered_bead(self):
        xml = b'<model><build><item objectid="2"/><item objectid="4" transform="1 0 0 0 1 0 0 0 1 11 22 0"/></build></model>'
        self.assertEqual(design_placement(io.BytesIO(xml), "2")[9:], [11, 22, 0])
        with self.assertRaises(ValueError):
            design_placement(io.BytesIO(xml))

    def test_orca_translation_preserves_machine_commands(self):
        with ZipFile(io.BytesIO(orca_slice.compatible_project(self.project()))) as archive:
            settings = json.loads(archive.read(purge.SETTINGS))
        self.assertNotIn("raft_first_layer_expansion", settings)
        self.assertEqual(settings["ensure_vertical_shell_thickness"], "ensure_all")
        self.assertEqual(settings["change_filament_gcode"], "original")
