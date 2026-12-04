import tempfile
import unittest
from pathlib import Path

from labstudio.store import Conflict, Missing, Store


class StoreTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "db"
        self.store = Store(self.path)
        self.spool = dict(
            name="Deep Moss",
            material="PETG",
            color="#418443",
            location="Bin 3",
            code="123",
        )

    def test_persistence_search_and_two_spools_of_same_product(self):
        a = self.store.save("filaments", self.spool)
        b = self.store.save("filaments", self.spool)
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(
            len(Store(self.path).list("filaments", "green bin", "petg")), 2
        )
        self.assertIsNone(a["grams"])

    def test_stale_client_cannot_overwrite_or_delete(self):
        a = self.store.save("filaments", self.spool)
        b = self.store.save("filaments", dict(a, grams=0), a["id"])
        with self.assertRaises(Conflict):
            self.store.save("filaments", a, a["id"])
        with self.assertRaises(Conflict):
            self.store.remove("filaments", a["id"], a["version"])
        self.store.remove("filaments", b["id"], b["version"])
        with self.assertRaises(Missing):
            self.store.remove("filaments", b["id"], b["version"])

    def test_palette_preserves_order_and_reads_current_spool_details(self):
        a = self.store.save("filaments", self.spool)
        b = self.store.save("filaments", dict(self.spool, name="Linen", material="PLA"))
        body = dict(
            name="Moss & linen",
            focus="Color & material",
            members=[
                dict(spool_id=b["id"], role="accent", parts=1),
                dict(spool_id=a["id"], role="base", parts=3),
            ],
        )
        palette = self.store.save("palettes", body)
        self.store.save("filaments", dict(b, name="Silk linen"), b["id"])
        rows = self.store.list("palettes", "green silk base")
        self.assertEqual(
            [(r["name"], r["parts"]) for r in rows[0]["members"]],
            [("Silk linen", 1), ("Deep Moss", 3)],
        )
        with self.assertRaises(Conflict):
            self.store.remove("filaments", a["id"], a["version"])
        with self.assertRaises(ValueError):
            self.store.save(
                "palettes",
                dict(body, version=1, members=[body["members"][0]] * 2),
                palette["id"],
            )
        self.assertEqual(self.store.list("palettes"), rows)
        self.store.remove("palettes", palette["id"], 1)
        self.store.remove("filaments", a["id"], a["version"])
