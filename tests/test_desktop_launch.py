import sys
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.request import urlopen

from labstudio import __main__ as launcher
from labstudio.server import make_server


class DesktopLaunchTest(unittest.TestCase):
    def test_running_host_reports_updated_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text('<meta name="studio-build" content="__STUDIO_BUILD__">')
            script = root / "app.js"
            script.write_text("old")
            with patch("labstudio.server.STATIC", root), make_server(root / "studio.db", 0) as host:
                thread = threading.Thread(target=host.serve_forever)
                thread.start()
                url = f"http://127.0.0.1:{host.server_port}"
                def build():
                    with urlopen(url + "/api/v1/ui-build") as response:
                        return json.load(response)["build"]
                try:
                    previous = build()
                    script.write_text("new")
                    current = build()
                    self.assertNotEqual(previous, current)
                    with urlopen(url + "/") as response:
                        self.assertIn(f'content="{current}"', response.read().decode())
                finally:
                    host.shutdown()
                    thread.join()

    def test_desktop_attaches_to_running_studio(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "studio.db"
            with make_server(database, 0) as host:
                thread = threading.Thread(target=host.serve_forever)
                thread.start()
                try:
                    with (
                        patch.object(sys, "argv", ["lab-studio", "desktop", "--port", str(host.server_port)]),
                        patch.object(launcher, "default_database", return_value=database),
                        patch.object(launcher, "desktop", return_value=True) as open_window,
                    ):
                        launcher.main()
                    open_window.assert_called_once_with(f"http://127.0.0.1:{host.server_port}")
                finally:
                    host.shutdown()
                    thread.join()
