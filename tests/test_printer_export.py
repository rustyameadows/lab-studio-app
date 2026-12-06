import json
import shutil
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.request import urlopen

from labstudio.demo import seed
from labstudio.server import make_server


@unittest.skipUnless(shutil.which("node"), "Node.js is needed for a composed printer GLB")
class PrinterExportTest(unittest.TestCase):
    def test_model_download_uses_observed_ams_and_recorded_rear_load(self):
        with tempfile.TemporaryDirectory() as folder, make_server(
            Path(folder) / "studio.db", 0, demo=True
        ) as host:
            seed(host.store)
            printer = next(row for row in host.store.list("devices") if row["model"] == "P2S")
            rear = next(row for row in host.store.list("filaments") if row["id"] == printer["loads"]["rear"])
            worker = threading.Thread(target=host.serve_forever)
            worker.start()
            try:
                url = f"http://127.0.0.1:{host.server_port}/api/v1/devices/{printer['id']}/model"
                with urlopen(url, timeout=15) as response:
                    self.assertEqual(response.headers["Content-Type"], "model/gltf-binary")
                    self.assertEqual(response.headers.get_filename(), "P2S.glb")
                    model = response.read()
            finally:
                host.shutdown()
                worker.join()

        self.assertEqual(model[:4], b"glTF")
        self.assertEqual(struct.unpack_from("<II", model, 4), (2, len(model)))
        json_size = struct.unpack_from("<I", model, 12)[0]
        scene = json.loads(model[20 : 20 + json_size])
        self.assertEqual({node["name"] for node in scene["nodes"]}, {"Printer", "rear", "AMS 2 Pro", "ams1", "ams3"})
        self.assertIn("Filament " + rear["color"].upper(), [material["name"] for material in scene["materials"]])
