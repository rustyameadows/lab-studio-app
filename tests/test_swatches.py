import csv
import io
import struct
import unittest
import zipfile
from collections import Counter
from unittest.mock import Mock

from labstudio.swatches import card, export, stand, stl


def decode(mesh):
    (count,) = struct.unpack_from("<I", mesh, 80)
    assert len(mesh) == 84 + count * 50
    for i in range(count):
        vals = struct.unpack_from("<12fH", mesh, 84 + i * 50)
        yield (vals[3:6], vals[6:9], vals[9:12])


class GeometryTest(unittest.TestCase):
    def assert_solid(self, patches):
        edges = Counter()
        volume = 0
        for a, b, c in decode(stl(patches)):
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
        for style in ("index", "tag"):
            for label in ("", "F-0123", "WIDE LABEL"):
                for pocket in (True, False):
                    with self.subTest(style=style, label=label, pocket=pocket):
                        self.assert_solid(card(style, label, pocket))
        self.assert_solid(stand())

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
