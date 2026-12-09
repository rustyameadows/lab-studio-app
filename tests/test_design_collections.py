import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO

from labstudio import design_collections as collections
from labstudio import object_design
from labstudio.store import Conflict, Store


class DesignCollectionsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "studio.db"
        self.store = Store(self.path)
        self.ink = self.store.save("filaments", dict(name="Peach", color="#F4B477", material="PLA"))["id"]
        self.members = [object_design.save(self.store, dict(form=form, name=form.title(), height=height,
                        cuts=[8], regions=[{"filament":self.ink}, {"filament":self.ink}]))
                        for form, height in (("rook", 55), ("pawn", 42))]
        ids = [m["id"] for m in self.members]
        self.group = collections.save(self.store, dict(name="Set", members=ids,
            variables=[dict(key="foot", name="Foot", type="length", value=8)],
            bindings=[dict(target="cut", index=0, design_id=i, variable="foot") for i in ids]))

    def change_height(self, value, group=None):
        changed = deepcopy(group or self.group)
        changed["variables"][0]["value"] = value
        return collections.save(self.store, changed, changed["id"])

    def read_design(self, design_id):
        with self.store.transaction() as db:
            return object_design.document(db, design_id)

    def test_shared_height_is_printable_persistent_and_applies_to_stale_export(self):
        current = self.change_height(30)
        self.assertEqual(current["revision"], self.group["revision"] + 1)
        for m in self.members:
            self.assertEqual(self.read_design(m["id"])["cuts"], [30])
        reopened = Store(self.path)
        with reopened.transaction() as db:
            self.assertEqual(collections.read(db, current["id"]), current)
            self.assertEqual(collections.resolved_member(db, self.members[0])["cuts"], [30])
        stale = self.members[0]
        blob, _ = object_design.build_design(self.path, stale, False)
        with ZipFile(BytesIO(blob)) as project:
            self.assertIn("3D/3dmodel.model", project.namelist())
        with self.assertRaises(Conflict):
            self.change_height(14, self.group)

    def test_one_invalid_member_rolls_back_every_change(self):
        with self.assertRaisesRegex(ValueError, "Pawn"):
            self.change_height(44)
        with self.assertRaisesRegex(ValueError, "printable layer"):
            self.change_height(8.13)
        for m in self.members:
            self.assertEqual(self.read_design(m["id"]), m)
        with self.store.transaction() as db:
            self.assertEqual(collections.read(db, self.group["id"]), self.group)

    def test_unlink_preserves_current_value_and_releases_ownership(self):
        member = self.members[0]["id"]
        current = self.read_design(member)
        current["cuts"] = [12]
        with self.assertRaises(Conflict):
            object_design.save(self.store, current, member)
        other = dict(self.group, name="Other set")
        with self.assertRaises(Conflict):
            collections.save(self.store, other)
        kept = collections.save(self.store, dict(self.group, members=self.group["members"][1:],
                                bindings=self.group["bindings"][1:]), self.group["id"])
        self.change_height(14, kept)
        self.assertEqual(self.read_design(member)["cuts"], [8])
        self.assertEqual(object_design.save(self.store, current, member)["cuts"], [12])
