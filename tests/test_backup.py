import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from unittest.mock import patch
from urllib.request import urlopen
from uuid import uuid4

from labstudio.backup import BackupError, DatabaseLease, backup_database, restore_database
from labstudio.server import make_server
from labstudio.store import Conflict, KINDS, Store
from labstudio.sync import mutate, studio_info


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.database = self.root / "owner.sqlite3"
        self.archive = self.root / "backup.sqlite3"
        self.restored = self.root / "new-studio.sqlite3"
        self.store = Store(self.database)
        self.photo = bytes.fromhex("ffd8ffd9")
        self.encoded = "data:image/jpeg;base64," + base64.b64encode(self.photo).decode()
        self.spool = self.store.save("filaments", {"name": "Rose", "material": "PLA", "photo": self.encoded})
        self.printed = self.store.log_print(self.spool["id"], {
            "name": "Drawer knob", "printed_on": "2026-12-05", "photo": self.encoded})

    @staticmethod
    def state(path):
        with closing(sqlite3.connect(path)) as db:
            identity, _, cursor = studio_info(db)
            receipts, = db.execute("SELECT COUNT(*) FROM sync_receipts").fetchone()
            return identity, cursor, receipts

    def test_export_reads_committed_wal_and_leaves_credentials_out(self):
        credentials = self.database.with_name(self.database.name + ".printer-links")
        credentials.mkdir()
        (credentials / "1.json").write_text("fixture credential", encoding="utf-8")
        operation = str(uuid4())
        with closing(self.store.connect()) as holder:
            holder.execute("PRAGMA wal_autocheckpoint=0")
            with holder:
                holder.execute("INSERT INTO sync_receipts VALUES (?,?,?)", (operation, "fixture", "{}"))
            self.assertTrue(self.database.with_name(self.database.name + "-wal").stat().st_size)
            with DatabaseLease(self.database):
                self.assertEqual(backup_database(self.database, self.archive), self.archive)
            self.assertEqual(self.state(self.archive), self.state(self.database))
            self.assertEqual(self.state(self.archive)[2], 1)
        self.assertFalse(self.archive.with_name(self.archive.name + ".printer-links").exists())
        self.assertFalse(self.archive.with_name(self.archive.name + "-wal").exists())
        self.assertEqual(self.archive.stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(BackupError, "already exists"):
            backup_database(self.database, self.archive)

    def test_restore_preserves_records_and_media_and_resets_sync_identity(self):
        with closing(self.store.connect()) as db, db:
            db.execute("INSERT INTO sync_receipts VALUES (?,?,?)", (str(uuid4()), "fixture", "{}"))
        backup_database(self.database, self.archive)
        before = self.state(self.archive)
        self.assertGreater(before[1], 0)
        self.assertEqual(before[2], 1)
        self.assertEqual(restore_database(self.archive, self.restored), self.restored)
        identity, cursor, receipts = self.state(self.restored)
        self.assertNotEqual(identity, before[0])
        self.assertEqual((cursor, receipts), (0, 0))
        self.assertEqual(self.state(self.archive), before)
        restored = Store(self.restored)
        self.assertEqual(restored.list("filaments")[0]["name"], "Rose")
        self.assertEqual(restored.photo(self.spool["id"]), self.photo)
        self.assertEqual(restored.print_photo(self.spool["id"], self.printed["id"]), self.photo)
        with self.assertRaises(Conflict):
            mutate(restored, KINDS, {"studio_id": before[0], "operation_id": str(uuid4()),
                                     "method": "POST", "collection": "parts", "body": {"name": "Old queued edit"}})
        restored.save("parts", {"name": "Screw"})
        self.assertEqual(self.state(self.restored)[1], 1)

    def test_replace_requires_permission_and_refuses_running_target(self):
        existing = Store(self.restored)
        existing.save("parts", {"name": "Rollback example"})
        backup_database(self.database, self.archive)
        with self.assertRaisesRegex(BackupError, "explicitly request replacement"):
            restore_database(self.archive, self.restored)
        with DatabaseLease(self.restored):
            with self.assertRaisesRegex(BackupError, "Quit Lab Studio"):
                restore_database(self.archive, self.restored, allow_replace=True)
        self.assertEqual(existing.list("parts")[0]["name"], "Rollback example")
        self.assertEqual(restore_database(self.archive, self.restored, allow_replace=True), self.restored)
        self.assertEqual(Store(self.restored).list("filaments")[0]["name"], "Rose")

    def test_corrupt_or_foreign_backup_cannot_overwrite_target(self):
        invalid = self.root / "foreign.sqlite3"
        with closing(sqlite3.connect(invalid)) as db, db:
            db.execute("CREATE TABLE unrelated(id INTEGER PRIMARY KEY)")
        sample = Store(self.restored)
        item = sample.save("parts", {"name": "Keep me"})
        for source in [invalid, self.root / "corrupt.sqlite3"]:
            with self.subTest(source=source):
                if source != invalid:
                    source.write_bytes(b"Not a database")
                with self.assertRaises(BackupError):
                    restore_database(source, self.restored, allow_replace=True)
                self.assertEqual(sample.list("parts")[0]["id"], item["id"])
        self.assertEqual(list(self.root.glob(".lab-studio-*.sqlite3*")), [])

    def test_active_sqlite_reader_also_blocks_replacement(self):
        existing = Store(self.restored)
        existing.save("parts", {"name": "Current data"})
        backup_database(self.database, self.archive)
        with closing(existing.connect()) as reader:
            reader.execute("BEGIN")
            reader.execute("SELECT * FROM records").fetchall()
            with self.assertRaisesRegex(BackupError, "Close any programs"):
                restore_database(self.archive, self.restored, allow_replace=True)
        self.assertEqual(existing.list("parts")[0]["name"], "Current data")

    def test_rejects_broken_references_and_pairing_credentials(self):
        backup_database(self.database, self.archive)
        credentials = self.restored.with_name(self.restored.name + ".printer-links")
        credentials.mkdir()
        secret = credentials / "1.json"
        secret.write_text("paired", encoding="utf-8")
        with self.assertRaisesRegex(BackupError, "Printer connections exist"):
            restore_database(self.archive, self.restored)
        self.assertEqual(secret.read_text(encoding="utf-8"), "paired")
        secret.unlink()
        with closing(sqlite3.connect(self.archive)) as db, db:
            db.execute("INSERT INTO device_loads VALUES (999, 'rear', 1001)")
        with self.assertRaisesRegex(BackupError, "broken record references"):
            restore_database(self.archive, self.restored)
        self.assertFalse(self.restored.exists())

    def test_rejects_invalid_record_payload_and_wrong_record_relationships(self):
        backup_database(self.database, self.archive)
        existing = Store(self.restored)
        existing.save("parts", {"name": "Keep me"})
        original = self.state(self.restored)
        with closing(sqlite3.connect(self.archive)) as db, db:
            body = db.execute("SELECT body FROM records WHERE id=?", (self.spool["id"],)).fetchone()[0]
            db.execute("UPDATE records SET body='[]' WHERE id=?", (self.spool["id"],))
        with self.assertRaisesRegex(BackupError, "damaged record or setting"):
            restore_database(self.archive, self.restored, allow_replace=True)
        with closing(sqlite3.connect(self.archive)) as db, db:
            db.execute("UPDATE records SET body=? WHERE id=?", (body, self.spool["id"]))
            db.execute("INSERT INTO device_loads VALUES (?, 'rear', ?)", (self.spool["id"], self.spool["id"]))
        with self.assertRaisesRegex(BackupError, "broken record references"):
            restore_database(self.archive, self.restored, allow_replace=True)
        self.assertEqual(self.state(self.restored), original)
        self.assertEqual(existing.list("parts")[0]["name"], "Keep me")

    def test_http_request_holds_restore_lease_after_listener_shuts_down(self):
        backup_database(self.database, self.archive)
        server = make_server(self.restored, 0)
        worker = Thread(target=server.serve_forever)
        worker.start()
        began, release = Event(), Event()
        original = server.store.list

        def pause(*args, **kwargs):
            began.set()
            if not release.wait(5):
                raise TimeoutError("The test did not release the HTTP fixture.")
            return original(*args, **kwargs)

        def request():
            with urlopen(f"http://127.0.0.1:{server.server_port}/api/v1/parts", timeout=6) as response:
                return json.load(response)

        try:
            with patch.object(server.store, "list", side_effect=pause), ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(request)
                try:
                    self.assertTrue(began.wait(2))
                    server.shutdown()
                    server.server_close()
                    with self.assertRaisesRegex(BackupError, "Quit Lab Studio"):
                        restore_database(self.archive, self.restored, allow_replace=True)
                finally:
                    release.set()
                self.assertEqual(pending.result(timeout=2), [])
            self.assertEqual(restore_database(self.archive, self.restored, allow_replace=True), self.restored)
        finally:
            server.shutdown()
            server.server_close()
            worker.join(timeout=2)

    def test_http_export_is_a_standalone_owner_database(self):
        credential = self.database.with_name(self.database.name + ".printer-links")
        credential.mkdir()
        (credential / "fixture.json").write_text("pairing fixture", encoding="utf-8")
        with make_server(self.database, 0) as server:
            worker = Thread(target=server.serve_forever)
            worker.start()
            try:
                with urlopen(f"http://127.0.0.1:{server.server_port}/api/v1/backup", timeout=3) as response:
                    self.assertEqual(response.headers.get_content_type(), "application/vnd.sqlite3")
                    self.assertEqual(response.headers.get_filename(), "lab-studio-backup.sqlite3")
                    self.archive.write_bytes(response.read())
            finally:
                server.shutdown()
                worker.join(timeout=2)
        self.assertEqual(self.state(self.archive), self.state(self.database))
        self.assertNotIn(b"pairing fixture", self.archive.read_bytes())
        restored = restore_database(self.archive, self.restored)
        self.assertEqual(Store(restored).photo(self.spool["id"]), self.photo)


if __name__ == "__main__":
    unittest.main()
