import csv
import io
import struct
import tempfile
from math import pi
from pathlib import Path
import unittest
import zipfile
from collections import Counter
from unittest.mock import Mock, patch

from labstudio.store import Conflict, Store
from labstudio.slicer import open_swatch

from labstudio.swatches import export, stand, stl, swatch_stl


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

    def test_batch_maps_files_to_spools(self):
        store = Mock()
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
