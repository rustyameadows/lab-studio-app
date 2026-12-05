import tempfile
import unittest
from pathlib import Path

from labstudio.store import Store, Conflict


class DeviceLoadsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "studio.db")
        self.f = self.store.save("filaments", {"name": "Blue", "material": "PLA"})["id"]
        self.data = dict(
            name="Color bench",
            model="P2S",
            accessory="ams-2-pro",
            loads={"ams1": self.f, "rear": self.f},
        )
        self.d = self.store.save("devices", self.data)

    def test_keep_legacy_updates_clear_and_detach(self):
        old_client = dict(name="Renamed", model="P2S", version=1)
        changed = self.store.save("devices", old_client, self.d["id"])
        self.assertEqual(changed["loads"], self.data["loads"])
        self.assertEqual(changed["accessory"], "ams-2-pro")
        solo = self.store.save(
            "devices", dict(old_client, version=2, accessory=""), self.d["id"]
        )
        self.assertEqual(solo["loads"], {"rear": self.f})
        self.store.save("devices", dict(old_client, version=3, loads={}), self.d["id"])
        self.store.remove("filaments", self.f, 1)

    def test_invalid_stale_or_deleted_references(self):
        for loads in ({"ams5": self.f}, {"rear": self.d["id"]}, {"ams2": 8888}, []):
            with self.assertRaises(ValueError):
                self.store.save("devices", dict(self.d, loads=loads), self.d["id"])
        with self.assertRaises(Conflict):
            self.store.save("devices", dict(self.d, version=0), self.d["id"])
        with self.assertRaises(Conflict):
            self.store.remove("filaments", self.f, 1)
        self.assertEqual(self.store.list("devices"), [self.d])
        self.store.remove("devices", self.d["id"], 1)
        self.store.remove("filaments", self.f, 1)
