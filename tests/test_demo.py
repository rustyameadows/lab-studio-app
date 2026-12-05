import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from labstudio import demo
from labstudio.store import Store, default_database


class DemoTest(unittest.TestCase):
    def test_restart_restores_samples_without_opening_the_personal_database(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {"XDG_DATA_HOME": root}):
            personal = Store(default_database())
            personal.save("devices", {"name": "Personal printer", "model": "A1"})
            seen = []

            def exercise(host):
                store = host.store
                seen.append(store.path)
                self.assertNotEqual(store.path.resolve(), personal.path.resolve())
                self.assertTrue(host.demo)
                self.assertEqual(len(store.list("filaments")), 12)
                self.assertEqual(len(store.list("palettes")), 3)
                self.assertEqual(len(store.list("parts")), 7)
                self.assertEqual(len(store.list("preferences")), 4)
                devices = store.list("devices")
                self.assertEqual(len(devices), 2)
                store.remove("devices", devices[0]["id"], devices[0]["version"])

            with patch("http.server.ThreadingHTTPServer.serve_forever", exercise):
                demo.serve_demo(0)
                demo.serve_demo(0)

            self.assertNotEqual(*seen)
            self.assertFalse(any(path.exists() for path in seen))
            self.assertEqual(personal.list("parts"), [])
            self.assertEqual([r["name"] for r in personal.list("devices")], ["Personal printer"])

    def test_rejects_personal_paths_and_port(self):
        with tempfile.TemporaryDirectory() as root:
            forbidden = Path(root) / "must-not-be-created.sqlite3"
            for args in (["--database", str(forbidden)], ["--port", "8765"]):
                with self.subTest(args=args):
                    result = subprocess.run([sys.executable, "-m", "labstudio", "demo", *args],
                                            capture_output=True, timeout=5)
                    self.assertEqual(result.returncode, 2)
                    self.assertFalse(forbidden.exists())
