import argparse
import http.client
import json
import select
import signal
import subprocess
import sys
import unittest
from urllib.parse import urlsplit

from labstudio.phone_demo import listen_address
from labstudio.server import _bind_server, accepts_host


class PhoneDemoTest(unittest.TestCase):
    def test_lan_binding_requires_private_address_and_disposable_server(self):
        for address in ("0.0.0.0", "8.8.8.8", "::", "localhost", "macbook.local"):
            with self.subTest(address=address), self.assertRaises(argparse.ArgumentTypeError):
                listen_address(address)
        for address in ("127.0.0.1", "10.0.0.5", "172.31.0.5", "192.168.0.5"):
            self.assertEqual(listen_address(address), address)
        with self.assertRaisesRegex(ValueError, "must use the loopback"):
            _bind_server(None, ("192.168.0.5", 0), demo=False)

    def test_lan_authority_matches_the_bound_address_and_port(self):
        self.assertTrue(accepts_host("192.168.0.5:18777", "192.168.0.5", 18777))
        for host in ("192.168.0.5", "192.168.0.5:18778", "192.168.0.6:18777", "localhost:18777"):
            with self.subTest(host=host):
                self.assertFalse(accepts_host(host, "192.168.0.5", 18777))
        self.assertTrue(accepts_host("192.168.0.5", "192.168.0.5", 80))
        self.assertTrue(accepts_host("localhost:18765", "127.0.0.1", 8765))

    def test_launch_serves_real_demo_over_loopback_and_rejects_foreign_origins(self):
        with subprocess.Popen([sys.executable, "-m", "labstudio.phone_demo", "--port", "0"],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
            try:
                self.assertTrue(select.select([process.stdout], [], [], 8)[0], "Phone demo did not start")
                line = process.stdout.readline()
                self.assertTrue(line.startswith("Lab Studio iPhone demo at "), line)
                origin = urlsplit(line.split()[5])
                self.assertEqual(origin.hostname, "127.0.0.1")

                def get(path, headers=None):
                    client = http.client.HTTPConnection(origin.hostname, origin.port, timeout=3)
                    try:
                        client.request("GET", path, headers=headers or {})
                        reply = client.getresponse()
                        return reply.status, reply.read(), reply.getheader("Content-Type")
                    finally:
                        client.close()

                health_status, health, _ = get("/api/v1/health")
                self.assertEqual(health_status, 200)
                self.assertEqual(json.loads(health), {
                    "service": "lab-studio", "api": 1, "demo": True, "retry_safe_observations": True,
                })
                self.assertEqual(len(json.loads(get("/api/v1/filaments")[1])), 12)
                printers = json.loads(get("/api/v1/printer-status")[1])
                self.assertTrue(printers)
                self.assertEqual({printer["connection"] for printer in printers.values()}, {"demo"})
                self.assertEqual(json.loads(get("/api/v1/slicer")[1]), {"name": None})
                status, snapshot, _ = get("/api/v1/sync/snapshot")
                self.assertEqual(status, 200)
                self.assertEqual(len(json.loads(snapshot)["collections"]["filaments"]), 12)
                status, catalog, _ = get("/api/v1/filament-catalog")
                self.assertEqual(status, 200)
                self.assertGreaterEqual(len(json.loads(catalog)["profiles"]), 151)
                for asset in ("p1s.glb", "p2s.glb", "ams-2-pro.glb"):
                    status, model, _ = get("/" + asset)
                    self.assertEqual(status, 200)
                    self.assertTrue(model.startswith(b"glTF"))
                self.assertEqual(get("/api/v1/health", {"Origin": f"http://{origin.netloc}"})[0], 200)
                self.assertEqual(get("/api/v1/health", {"Origin": "http://example.test"})[0], 403)
                self.assertEqual(get("/api/v1/health", {"Host": f"example.test:{origin.port}"})[0], 403)
            finally:
                if process.poll() is None:
                    process.send_signal(signal.SIGINT)
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
            self.assertEqual(process.returncode, 0, process.stderr.read())
