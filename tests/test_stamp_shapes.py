from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase

from labstudio import object_design
from labstudio.store import Store


class StampShapeLibrary(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = Path(folder.name) / "test.db"
        self.store = Store(self.db)
        self.logo = {
            "name": "Company seal",
            "source": "Équipe logo.svg",
            "contours": [
                [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]],
                [[-.25, -.25], [-.25, .25], [.25, .25], [.25, -.25]],
            ],
        }

    def api(self, method, data=None):
        handler = SimpleNamespace(server=SimpleNamespace(store=self.store),
                                  body=lambda: data, reply=lambda status, result: (status, result))
        return object_design.route(handler, ["stamp-shapes"], method)

    def test_persist_uploaded_svg_and_grid(self):
        self.assertEqual(self.api("GET"), (200, {"items": []}))
        status, logo = self.api("POST", self.logo)
        self.assertEqual(status, 200)
        self.assertEqual(logo, dict(self.logo, id=logo["id"]))
        _, grid = self.api("POST", dict(self.logo, name="Dots", source="grid"))
        self.assertNotEqual(grid["id"], logo["id"])
        self.store = Store(self.db)
        self.assertEqual(self.api("GET"), (200, {"items": [logo, grid]}))

    def test_overlapping_saves_return_one_reusable_stamp(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.map(lambda _: self.api("POST", self.logo), range(2))
        self.assertEqual(first, second)
        self.assertEqual(self.api("GET"), (200, {"items": [first[1]]}))

    def test_invalid_name_source_or_geometry_is_rejected(self):
        for change in [
            {"name": " "}, {"source": "../unsafe.svg"}, {"source": "video.mp4"},
            {"contours": []}, {"contours": [[[0, 0], [1, 1], [0, .5]]]},
            {"contours": [[[0, 0], [.25, 0], [0, .25]]]},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.api("POST", dict(self.logo, **change))
        self.assertEqual(self.api("GET"), (200, {"items": []}))
