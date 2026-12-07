import argparse
import base64
import hashlib
import hmac
import http.client
import json
import shutil
import ssl
import tempfile
import threading
import unittest
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from labstudio.design_slice import MAX_SLICE_BYTES
from labstudio.phone_gateway import MAX_BODY, PAIR_PREFIX, Gateway, create_identity, listen_address, load_identity
from labstudio.server import MAX_BODY as STUDIO_MAX_BODY
from labstudio.server import make_server


@contextmanager
def running(server):
    worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
    worker.start()
    try:
        yield server
    finally:
        server.shutdown()
        worker.join()


@unittest.skipUnless(shutil.which("openssl"), "OpenSSL is required for private gateway verification")
class PhoneGatewayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.identity = create_identity("127.0.0.1")
        cls.tls = ssl.create_default_context(cadata=cls.identity.certificate)

    def request(self, gateway, method, path, *, data=None, headers=None, authenticated=True):
        connection = http.client.HTTPSConnection("127.0.0.1", gateway.server_port, context=self.tls, timeout=10)
        if not headers:
            headers = {}
        else:
            headers = dict(headers)
        if authenticated:
            headers["Authorization"] = "Bearer " + self.identity.token
        if data is not None:
            data = json.dumps(data).encode()
            headers["Content-Type"] = "application/json"
        try:
            connection.request(method, path, data, headers)
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def test_private_gateway_works_with_disposable_studio_and_preserves_identity(self):
        with tempfile.TemporaryDirectory() as tmp, make_server(
            Path(tmp) / "studio.sqlite3", 0, demo=True
        ) as studio, running(studio), Gateway(
            "127.0.0.1", 0, studio.server_port, self.identity
        ) as gateway, running(gateway):
            encoded = self.identity.pairing_code(gateway.authority).removeprefix(PAIR_PREFIX)
            envelope = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
            connection = http.client.HTTPSConnection("127.0.0.1", gateway.server_port, context=self.tls, timeout=10)
            try:
                connection.connect()
                fingerprint = hashlib.sha256(connection.sock.getpeercert(binary_form=True)).hexdigest()
            finally:
                connection.close()
            self.assertEqual(envelope["origin"], "https://" + gateway.authority)
            self.assertEqual(envelope["fingerprint"], fingerprint)
            self.assertTrue(hmac.compare_digest(envelope["token"], self.identity.token))

            _, _, bytes_ = self.request(gateway, "GET", "/api/v1/health")
            self.assertTrue(json.loads(bytes_)["demo"])
            _, _, bytes_ = self.request(gateway, "GET", "/api/v1/sync/snapshot")
            snapshot = json.loads(bytes_)
            identity = snapshot["studio_id"]
            mutation = {
                "studio_id": identity,
                "operation_id": str(uuid4()),
                "method": "POST",
                "collection": "filaments",
                "body": {"name": "Paired iPhone red", "color": "#c03747", "material": "PLA"},
            }
            status, _, bytes_ = self.request(
                gateway, "POST", "/api/v1/sync/mutations", data=mutation, headers={"X-Lab-Studio-ID": str(uuid4())}
            )
            self.assertEqual(status, 409)
            self.assertEqual(json.loads(bytes_)["code"], "studio_changed")
            status, _, bytes_ = self.request(
                gateway, "POST", "/api/v1/sync/mutations", data=mutation, headers={"X-Lab-Studio-ID": identity}
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(bytes_)["operation_id"], mutation["operation_id"])
            status, _, bytes_ = self.request(gateway, "GET", "/api/v1/filaments?q=Paired%20iPhone")
            self.assertEqual(status, 200)
            self.assertEqual([row["name"] for row in json.loads(bytes_)], ["Paired iPhone red"])
            status, headers, bytes_ = self.request(gateway, "GET", "/api/v1/backup")
            self.assertEqual(status, 200)
            self.assertEqual(headers.get_content_type(), "application/vnd.sqlite3")
            self.assertEqual(headers.get_filename(), "lab-studio-backup.sqlite3")
            self.assertTrue(bytes_.startswith(b"SQLite format 3"))

    def test_printer_status_credential_only_reads_redacted_reports_for_the_verified_studio(self):
        with tempfile.TemporaryDirectory() as tmp, make_server(
            Path(tmp) / "studio.sqlite3", 0, demo=True
        ) as studio, running(studio), Gateway(
            "127.0.0.1", 0, studio.server_port, self.identity
        ) as gateway, running(gateway):
            device = studio.store.save("devices", {"name": "Test printer", "model": "P2S", "accessory": "ams-2-pro"})
            _, _, body = self.request(gateway, "GET", "/api/v1/sync/snapshot")
            studio_id = json.loads(body)["studio_id"]
            route = "/api/v1/sync/printer-status"
            verified = f"{route}?studio_id={studio_id}"
            derived = hmac.new(self.identity.token.encode("ascii"), b"lab-studio/printer-status/v1", hashlib.sha256)

            def read_only(method, path):
                return self.request(gateway, method, path, authenticated=False,
                                    headers={"Authorization": f"Bearer {derived.hexdigest()}"})

            with patch.object(studio.printers, "all") as reports:
                status, _, body = read_only("GET", f"{route}?studio_id={uuid4()}")
                self.assertEqual(status, 409)
                self.assertEqual(json.loads(body)["code"], "studio_changed")
                for path in (route, f"{route}?studio_id=invalid", f"{verified}&studio_id="):
                    self.assertEqual(read_only("GET", path)[0], 400)
                reports.assert_not_called()

            status, _, body = read_only("GET", verified)
            self.assertEqual(status, 200)
            scoped = json.loads(body)
            self.assertEqual(set(scoped), {"studio_id", "demo", "reports"})
            self.assertEqual(scoped["studio_id"], studio_id)
            self.assertIs(scoped["demo"], True)
            report = scoped["reports"][str(device["id"])]
            self.assertEqual(set(report), {"connection", "seen_at", "report"})
            self.assertEqual(report["connection"], "demo")
            self.assertTrue(report["seen_at"])
            self.assertEqual(report["report"], {"state": "RUNNING", "progress": 42})

            for method in ("POST", "PUT", "DELETE"):
                self.assertEqual(read_only(method, verified)[0], 401)
            for method in ("HEAD", "OPTIONS"):
                self.assertEqual(read_only(method, verified)[0], 405)
            for path in ("/api/v1/health", "/api/v1/printer-status", "/api/v1/sync/snapshot", "/" + verified,
                         verified.replace("printer-status", "%70rinter-status")):
                self.assertEqual(read_only("GET", path)[0], 401)
            self.assertEqual(self.request(gateway, "GET", verified, authenticated=False)[0], 401)
            self.assertEqual(self.request(gateway, "GET", verified)[0], 200)
            status, _, body = self.request(gateway, "GET", "/api/v1/printer-status")
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)[str(device["id"])]["token"])

    def test_design_slice_requires_pairing_and_preserves_bounded_binary_responses(self):
        requests = []
        payload = bytes(range(256)) * 512
        route = "/api/v1/design/slice"
        data = {"form": "pawn", "standard_machine": "P1S"}
        studio_id = str(uuid4())

        class SliceHost(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                requests.append((self.path, self.headers.get("Authorization"), self.headers.get("X-Lab-Studio-ID"),
                                 self.headers.get_content_type(), json.loads(body)))
                if self.path.endswith("?timeout"):
                    release.wait(5)
                    return
                if self.path.endswith("?unavailable"):
                    detail = b'{"error":"Install Bambu Studio."}'
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(detail)))
                    self.end_headers()
                    self.wfile.write(detail)
                    return

                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                if not self.path.endswith("?unsized"):
                    size = MAX_SLICE_BYTES + 1 if self.path.endswith("?large") else len(payload)
                    self.send_header("Content-Length", str(size))
                self.end_headers()
                if self.path == route:
                    self.wfile.write(payload)

        release = threading.Event()
        with ThreadingHTTPServer(("127.0.0.1", 0), SliceHost) as upstream, running(upstream), Gateway(
            "127.0.0.1", 0, upstream.server_port, self.identity
        ) as gateway, running(gateway):
            self.assertEqual(self.request(gateway, "POST", route, authenticated=False)[0], 401)
            status_token = gateway.printer_status_authorization.decode("ascii")
            self.assertEqual(self.request(gateway, "POST", route, authenticated=False,
                                          headers={"Authorization": status_token})[0], 401)
            for resource in ("preview", "export", "slice"):
                blocked = self.request(gateway, "POST", "/api/v1/design/" + resource,
                                       headers={"Content-Length": str(STUDIO_MAX_BODY + 1)})
                self.assertEqual(blocked[0], 413)
            self.assertEqual(requests, [])

            status, headers, body = self.request(gateway, "POST", route, data=data,
                                                 headers={"X-Lab-Studio-ID": studio_id})
            self.assertEqual((status, headers.get_content_type(), body), (200, "application/octet-stream", payload))
            self.assertEqual(int(headers["Content-Length"]), len(payload))
            self.assertEqual(requests[0], (route, None, studio_id, "application/json", data))

            status, headers, body = self.request(gateway, "POST", route + "?unavailable", data=data)
            self.assertEqual((status, headers.get_content_type()), (400, "application/json"))
            self.assertEqual(json.loads(body)["error"], "Install Bambu Studio.")
            for mode, message in (("large", "too large"), ("unsized", "invalid sliced preview")):
                status, headers, body = self.request(gateway, "POST", route + "?" + mode, data=data)
                self.assertEqual((status, headers.get_content_type()), (502, "application/json"))
                self.assertIn(message, json.loads(body)["error"])
            try:
                with patch("labstudio.phone_gateway.SLICE_TIMEOUT", 0.25):
                    status, _, body = self.request(gateway, "POST", route + "?timeout", data=data)
                self.assertEqual(status, 504)
                self.assertIn("took too long", json.loads(body)["error"])
            finally:
                release.set()

    def test_rejects_unauthenticated_requests_wrong_origin_and_non_api_routes(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as upstream, Gateway(
            "127.0.0.1", 0, upstream.server_port, self.identity
        ) as gateway, running(gateway):
            route = "/api/v1/health"
            self.assertEqual(self.request(gateway, "GET", route, authenticated=False)[0], 401)
            self.assertEqual(self.request(gateway, "GET", route, authenticated=False, headers={"Authorization": "Bearer wrong"})[0], 401)
            self.assertEqual(self.request(gateway, "GET", route, headers={"Host": "127.0.0.2"})[0], 421)
            self.assertEqual(self.request(gateway, "GET", route, headers={"Origin": "https://example.invalid"})[0], 403)
            self.assertEqual(self.request(gateway, "GET", "/studio.css")[0], 404)
            self.assertEqual(self.request(gateway, "GET", "/api/v1/%2e%2e/studio")[0], 404)
            self.assertEqual(
                self.request(gateway, "GET", "http://127.0.0.1/api/v1/health", headers={"Host": gateway.authority})[0],
                404,
            )
            self.assertEqual(self.request(gateway, "POST", route, headers={"Content-Length": str(MAX_BODY + 1)})[0], 413)
            self.assertEqual(self.request(gateway, "POST", route, headers={"Transfer-Encoding": "chunked"})[0], 400)
            self.assertEqual(self.request(gateway, "PUT", route, headers={"X-Lab-Studio-ID": "malformed"})[0], 400)

    def test_never_forwards_authorization_or_follows_upstream_redirect(self):
        requests = []

        class RedirectHost(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                requests.append((self.path, self.headers.get("Authorization"), self.headers.get("Host")))
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/not-an-api-call")
                self.end_headers()

        with ThreadingHTTPServer(("127.0.0.1", 0), RedirectHost) as upstream, running(upstream), Gateway(
            "127.0.0.1", 0, upstream.server_port, self.identity
        ) as gateway, running(gateway):
            status, headers, _ = self.request(gateway, "GET", "/api/v1/health")
            self.assertEqual(status, 502)
            self.assertIsNone(headers.get("Location"))
            self.assertEqual(requests, [("/api/v1/health", None, f"127.0.0.1:{upstream.server_port}")])

    def test_state_is_private_and_retains_pairing_for_same_address(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "gateway"
            with load_identity("127.0.0.1", state) as first:
                self.assertEqual(state.stat().st_mode & 0o777, 0o700)
                self.assertEqual((state / "pairing.json").stat().st_mode & 0o777, 0o600)
                with self.assertRaisesRegex(ValueError, "already using"):
                    with load_identity("127.0.0.1", state):
                        self.fail("The state directory must not be shared by running gateways.")
            with load_identity("127.0.0.1", state) as again:
                self.assertTrue(hmac.compare_digest(first.token, again.token))
                self.assertEqual(first.certificate, again.certificate)
            with self.assertRaisesRegex(ValueError, "different address"):
                with load_identity("192.168.50.4", state):
                    self.fail("A pairing must belong to its configured address.")
            state.chmod(0o755)
            with self.assertRaisesRegex(ValueError, "owner-only"):
                with load_identity("127.0.0.1", state):
                    self.fail("A shared state directory must fail.")

    def test_listener_only_accepts_loopback_or_selected_private_ipv4(self):
        self.assertEqual(listen_address("127.0.0.1"), "127.0.0.1")
        self.assertEqual(listen_address("192.168.10.2"), "192.168.10.2")
        for value in ("0.0.0.0", "203.0.113.5", "localhost", "::1"):
            with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                listen_address(value)


if __name__ == "__main__":
    unittest.main()
