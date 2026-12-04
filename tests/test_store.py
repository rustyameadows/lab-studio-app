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
        self.spool = dict(name="Deep Moss", material="PETG", color="#418443", location="Bin 3", code="123")

    def test_persistence_search_and_two_spools_of_same_product(self):
        a = self.store.save("filaments", self.spool)
        b = self.store.save("filaments", self.spool)
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(len(Store(self.path).list("filaments", "green bin", "petg")), 2)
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
