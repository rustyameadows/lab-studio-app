import csv
import io
import json
import sqlite3
import struct
import tempfile
import unittest
import zipfile
from collections import Counter
from contextlib import nullcontext
from math import pi
from pathlib import Path
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

from labstudio.markings import BOXES, FIELDS, inscription, preview
from labstudio.slicer import open_swatch
from labstudio.store import Conflict, Store
from labstudio.swatches import BASE, binary_stl, export, stand, stl, swatch_faces, swatch_stl


def decode(mesh):
    (count,) = struct.unpack_from("<I", mesh, 80)
    assert len(mesh) == 84 + count * 50
    for i in range(count):
        vals = struct.unpack_from("<12fH", mesh, 84 + i * 50)
        yield (vals[3:6], vals[6:9], vals[9:12])


class GeometryTest(unittest.TestCase):
    def assert_solid(self, mesh):
        edges = Counter()
        volume = 0
        for a, b, c in decode(mesh):
            if a[2] == b[2] == c[2]:
                normal_z = (b[0]-a[0]) * (c[1]-a[1]) - (b[1]-a[1]) * (c[0]-a[0])
                self.assertGreater(normal_z if a[2] > 0 else -normal_z, 0)
            for p, q in ((a, b), (b, c), (c, a)):
                edges[p, q] += 1
            volume += (
                sum(
                    a[i]
                    * (
                        b[(i + 1) % 3] * c[(i + 2) % 3]
                        - b[(i + 2) % 3] * c[(i + 1) % 3]
                    )
                    for i in range(3)
                )
                / 6
            )
        self.assertGreater(volume, 0)
        self.assertTrue(
            all(p != q and n == 1 and edges[q, p] == 1 for (p, q), n in edges.items())
        )

    def test_every_style_is_closed_and_consistently_wound(self):
        for style in ("index", "tag", "medallion", "viewfinder", "tile", "capsule"):
            for label in ("", "F-0123", "WIDE LABEL"):
                for pocket in (True, False):
                    with self.subTest(style=style, label=label, pocket=pocket):
                        self.assert_solid(swatch_stl(style, label, pocket))
        self.assert_solid(stl(stand()))

    def test_lettering_is_closed_and_sits_on_the_body_for_all_four_shapes(self):
        row = {"id": 12, "name": "Sakura Pink", "material": "PLA Matte", "brand": "ELEGOO"}
        for style in ("medallion", "viewfinder", "tile", "capsule"):
            for pocket in (True, False):
                for fields in (["id"], ["brand", "material", "color"]):
                    with self.subTest(style=style, pocket=pocket, fields=fields):
                        mark = inscription(style, row, fields, pocket)
                        body = binary_stl(swatch_faces(style, mark, pocket, "body"))
                        text = list(swatch_faces(style, mark, pocket, "text"))
                        self.assert_solid(body)
                        self.assert_solid(binary_stl(text, transform=lambda x, y, z: (x, y, z-BASE)))
                        self.assertAlmostEqual(max(v[2] for f in decode(body) for v in f), BASE, places=5)
                        self.assertEqual({v[2] for f in text for v in f}, {BASE, 3.0})

    def test_swatch_footprints(self):
        for style, width, height, area in (("viewfinder", 48, 60, 48 * 60 - 40 * 40),
                                           ("medallion", 44, 44, pi * 22 ** 2),
                                           ("tile", 42, 42, 42 ** 2 - (4 - pi) * 5 ** 2),
                                           ("capsule", 62, 28, 34 * 28 + pi * (14 ** 2 - 2.5 ** 2))):
            faces = list(decode(swatch_stl(style, "", False)))
            vertices = [v for face in faces for v in face]
            for axis, dim in enumerate((width, height, 2.4)):
                self.assertAlmostEqual(min(v[axis] for v in vertices), 0)
                self.assertAlmostEqual(max(v[axis] for v in vertices), dim, places=5)
            bed = sum(abs((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]))/2
                      for a,b,c in faces if a[2] == b[2] == c[2] == 0)
            self.assertAlmostEqual(bed, area, delta=0.7)

    def test_house_style_and_print_queue(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "studio.db")
            one = store.save("filaments", {"name": "Blue", "material": "PLA"})
            store.save("filaments", {"name": "White", "material": "PLA", "swatched": True})
            initial = store.swatch_style()
            self.assertEqual(initial["style"], "medallion")
            saved = store.save_swatch_style({**initial, "style": "viewfinder", "sticker": True})
            self.assertEqual(Store(store.path).swatch_style(), saved)
            with self.assertRaises(Conflict):
                store.save_swatch_style(initial)
            with self.assertRaises(Conflict):
                export("swatch", {"house_version": initial["version"]}, store)
            buf, _, _ = export("library", {"pending_only": True}, store)
            label = f"F-{one['id']:04}"
            single, _, _ = export("swatch", {"text": label}, store)
            self.assertEqual(single, swatch_stl("viewfinder", label, True))
            with buf, zipfile.ZipFile(buf) as archive:
                self.assertEqual(archive.namelist(), [f"{label}-viewfinder.stl", "index.csv"])
                self.assertEqual(archive.read(archive.namelist()[0]), single)
            with patch("labstudio.slicer.installed_slicer", return_value=("/test/slicer", "Test")), \
                 patch("labstudio.slicer.subprocess.Popen") as launch, \
                 patch.dict("os.environ", {"XDG_CACHE_HOME": tmp}):
                open_swatch(store, {"filament_id": one["id"], "version": saved["version"]})
                self.assertEqual(Path(launch.call_args.args[0][1]).read_bytes(), single)
                self.assertFalse(store.list("filaments")[0]["swatched"])
                with self.assertRaises(ValueError):
                    open_swatch(store, {"filament_id": one["id"], "version": initial["version"]})
                launch.assert_called_once()

    def test_named_markings_fit_the_original_faces(self):
        row = {"id": 1, "brand": "Polymaker", "material": "TPU", "material_id": "poly-polyflex-tpu95", "name": "Blue"}
        for style in BOXES:
            for pocket in (True, False):
                with self.subTest(style=style, pocket=pocket):
                    mark = inscription(style, row, list(FIELDS), pocket)
                    self.assertGreaterEqual(mark.pixel, .48)
                    self.assertIn("F-0001", " ".join(mark.lines))
                    x0, y0, x1, y1 = BOXES[style][int(pocket)]
                    mesh = swatch_stl(style, mark, pocket)
                    self.assert_solid(mesh)
                    for face in decode(mesh):
                        for x, y, z in face:
                            if z > 2.401:
                                self.assertTrue(x0-.001 <= x <= x1+.001 and y0-.001 <= y <= y1+.001)
        self.assertEqual(inscription("tile", row, ["brand", "material", "color"], False).lines,
                         ("POLYMAKER", "POLYFLEX TPU95", "BLUE"))
        self.assertEqual(inscription("tile", row, ["brand", "color"], False).lines, ("POLYMAKER", "BLUE"))
        self.assertTrue(inscription("viewfinder", row, list(FIELDS), True).shortened)
        self.assertEqual(inscription("tile", row, ["id"], True), "F-0001")
        self.assertEqual(inscription("tile", row, [], True), "")
        self.assertEqual(preview(inscription("tile", {"id": 1, "material": "PLA+"}, ["brand", "material"], False)),
                         {"lines": ("PLA+",), "missing": ("brand",), "shortened": False})

    def test_legacy_marking_migration_and_named_exports(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "old.db"
            db = sqlite3.connect(path)
            with db:
                db.execute("CREATE TABLE swatch_style(id INTEGER PRIMARY KEY, style TEXT, label INTEGER, sticker INTEGER, version INTEGER)")
                db.execute("INSERT INTO swatch_style VALUES(1, 'tile', 0, 1, 7)")
            db.close()
            store = Store(path)
            draft = store.swatch_style()
            self.assertEqual((draft["fields"], draft["sticker"], draft["version"]), ([], True, 7))
            style = store.save_swatch_style({**draft, "fields": ["color", "brand"]})
            self.assertEqual(Store(path).swatch_style()["fields"], ["brand", "color"])
            self.assertTrue(style["label"])
            for name in ("Blue", "Pink"):
                store.save("filaments", {"name": name, "brand": "Polymaker", "material": "TPU"})
            archive, _, _ = export("library", {}, store)
            with archive, zipfile.ZipFile(archive) as z:
                for row in store.list("filaments"):
                    mesh, _, filename = export("swatch", {"filament_id": row["id"]}, store)
                    self.assertEqual(mesh, z.read(filename))
                    self.assertEqual(mesh, swatch_stl("tile", inscription("tile", row, ["brand", "color"], True), True))
            for fields in (["brand", "brand"], ["anything"], "id", [None]):
                with self.assertRaises(ValueError):
                    store.save_swatch_style({**style, "fields": fields})
            with self.assertRaises(Conflict):
                store.save_swatch_style(draft)
            self.assertEqual(store.swatch_style(), style)

    def test_batch_maps_files_to_spools(self):
        store = Mock()
        store.transaction.return_value = nullcontext()
        store.list.return_value = [
            dict(
                id=i,
                name="Olive",
                material="PLA",
                brand="Example",
                color="#83772c",
                location="Shelf",
                swatched=False,
            )
            for i in (1, 2)
        ]
        buf, _, _ = export("library", {"style": "tag"}, store)
        with buf, zipfile.ZipFile(buf) as archive:
            rows = list(csv.DictReader(io.StringIO(archive.read("index.csv").decode())))
            self.assertEqual([row["spool_id"] for row in rows], ["1", "2"])
            for row in rows:
                self.assertGreater(len(list(decode(archive.read(row["file"])))), 0)

    def test_swatch_revisions_guard_download_and_host_open(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "swatches.sqlite3")
            base = store.save("filaments", {"name": "Blue", "color": "#123456", "material": "PLA"})
            accent = store.save("filaments", {"name": "Pink", "color": "#FEDCBA", "material": "TPU"})
            style = store.save_swatch_style({**store.swatch_style(), "style": "tile", "fields": ["id"],
                                            "text_filament": accent["id"]})
            request = {"house_version": style["version"], "filament_id": base["id"],
                       "filament_version": base["version"], "text_filament_version": accent["version"]}
            portable, mime, _ = export("swatch", request, store)
            self.assertEqual(mime, "model/3mf")
            self.assertEqual(self.swatch_colors(portable), [base["color"], accent["color"]])
            legacy = {key: value for key, value in request.items() if key not in ("filament_version", "text_filament_version")}
            self.assertEqual(export("swatch", legacy, store)[0], portable)

            with patch("labstudio.slicer.installed_slicer", return_value=("/test/slicer", "Test")), patch(
                "labstudio.slicer.subprocess.Popen"
            ) as launch, patch("labstudio.print_profiles.bambu_executable") as executable:
                store.save("filaments", {**base, "color": "#AABBCC"}, base["id"])

                def check_stale(message):
                    host = {**request, "version": style["version"]}
                    for profile in ({}, {"standard_machine": "P2S"}):
                        with self.assertRaisesRegex(Conflict, message):
                            export("swatch", {**request, **profile}, store)
                        with self.assertRaisesRegex(Conflict, message):
                            open_swatch(store, {**host, **profile})

                check_stale("The swatch filament changed")
                request["filament_version"] += 1
                store.save("filaments", {**accent, "color": "#334455"}, accent["id"])
                check_stale("The text filament changed")
                executable.assert_not_called()
                launch.assert_not_called()

    def test_ordered_manifest_pins_waiting_swatches_before_building_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "swatches.sqlite3")
            rows = [store.save("filaments", {"name": str(i), "color": "#123456", "material": "PLA"}) for i in range(3)]
            printed, first, second = rows
            store.save("filaments", {**printed, "swatched": True}, printed["id"])
            expected = [{"id": row["id"], "version": row["version"]} for row in (first, second)]
            request = {"style": "tag", "pending_only": True, "expected_filaments": expected}
            buf, _, _ = export("library", request, store)
            with buf, zipfile.ZipFile(buf) as archive:
                index = csv.DictReader(io.StringIO(archive.read("index.csv").decode()))
                self.assertEqual([int(row["spool_id"]) for row in index], [first["id"], second["id"]])
            with self.assertRaisesRegex(Conflict, "The swatch queue changed"):
                export("library", {**request, "expected_filaments": expected[::-1]}, store)
            store.save("filaments", {**second, "swatched": True}, second["id"])
            with patch("labstudio.swatches.tempfile.SpooledTemporaryFile") as artifact:
                with self.assertRaisesRegex(Conflict, "The swatch queue changed"):
                    export("library", request, store)
                artifact.assert_not_called()

    def test_profiled_swatch_uses_the_same_filament_snapshot_for_geometry_and_presets(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "swatches.sqlite3")
            base = store.save("filaments", {"name": "Blue", "color": "#123456", "material": "PLA"})
            accent = store.save("filaments", {"name": "Pink", "color": "#FEDCBA", "material": "TPU"})
            style = store.save_swatch_style({**store.swatch_style(), "style": "tile", "fields": ["id"],
                                            "text_filament": accent["id"]})
            request = {"house_version": style["version"], "filament_id": base["id"], "standard_machine": "P2S",
                       "filament_version": base["version"], "text_filament_version": accent["version"]}
            original_list = store.list
            expected_colors = [base["color"], accent["color"]]
            names = ["Generic PLA @BBL P2S", "Generic TPU @BBL P2S"]
            edited = []

            def change_before_base_read(kind, *args, **kwargs):
                rows = original_list(kind, *args, **kwargs)
                if kind == "filaments" and not edited:
                    edited.append(store.save("filaments", {**base, "color": "#AABBCC", "material": "PETG"}, base["id"]))
                return rows

            def stub_slicer(args, **_):
                channel_files = args[args.index("--load-filaments") + 1].split(";")
                channels = [json.loads(Path(name).read_text()) for name in channel_files]
                self.assertEqual([row["filament_settings_id"][0] for row in channels], names)
                self.assertEqual([row["filament_colour"][0] for row in channels], expected_colors)
                source = Path(args[-1]).read_bytes()
                self.assertEqual(self.swatch_colors(source), expected_colors)
                Path(args[args.index("--export-3mf") + 1]).write_bytes(source)
                return Mock(returncode=0)

            with patch.object(store, "list", side_effect=change_before_base_read), patch(
                "labstudio.print_profiles.bambu_executable", return_value="/test/slicer"
            ), patch("labstudio.print_profiles.preset_files", return_value=dict.fromkeys(names)), patch(
                "labstudio.print_profiles.resolved", side_effect=lambda *_: {"compatible_printers": ["Bambu Lab P2S 0.4 nozzle"]}
            ), patch("labstudio.print_profiles.subprocess.run", side_effect=stub_slicer) as build:
                data, mime, _ = export("swatch", request, store)
                self.assertEqual(mime, "model/3mf")
                self.assertEqual(self.swatch_colors(data), expected_colors)
                self.assertEqual(edited[0]["material"], "PETG")
                with self.assertRaisesRegex(Conflict, "The swatch filament changed"):
                    export("swatch", request, store)
                build.assert_called_once()

    @staticmethod
    def swatch_colors(data):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            model = ET.fromstring(archive.read("3D/3dmodel.model"))
            return [base.get("displaycolor") for base in model.findall(".//{*}base")]
