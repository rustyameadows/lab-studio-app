"""Mac contract smoke test with two pinned clients and an isolated Studio library."""

import base64
import hashlib
import io
import http.client
import json
import os
import socket
import ssl
import tempfile
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from ctypes.util import find_library
from importlib.util import find_spec
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from uuid import uuid4


from labstudio.nearby_gateway import request_limit
from labstudio.server import make_server
from tests.test_print_queue import plate_file


def call(conn, path, method="GET", body=None, headers=None):
    headers = dict(headers or {})
    if isinstance(body, dict):
        headers["Content-Type"] = "application/json"
        body = json.dumps(body)
    try:
        conn.request(method, path, body, headers)
        response = conn.getresponse()
        data = response.read()
        if data and response.getheader("Content-Type") == "application/json":
            data = json.loads(data)
        return response.status, dict(response.getheaders()), data
    finally:
        conn.close()


@unittest.skipUnless(
    find_spec("cryptography") and find_library("qrencode"),
    "Install the Linux sharing dependencies",
)
class NearbyTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.network = {"test": "127.0.0.2"}
        for mock in (
            patch.dict(os.environ, XDG_STATE_HOME=root.name),
            patch("labstudio.sharing.ethernet_lans", return_value=self.network),
            patch(
                "labstudio.sharing.Advertisement", side_effect=OSError("No multicast")
            ),
        ):
            mock.start()
            self.addCleanup(mock.stop)
        self.start_engine()
        self.addCleanup(self.stop_engine)
        with socket.socket() as s:
            s.bind(("127.0.0.2", 0))
            self.port = s.getsockname()[1]
        self.engine.sharing.port = self.port
        self.assertEqual(self.admin("", "PUT", {"enabled": True})[0], 200)

    def start_engine(self):
        self.engine = make_server(self.root / "studio.db", 0)
        self.thread = Thread(
            target=self.engine.serve_forever, kwargs={"poll_interval": 0.05}
        )
        self.thread.start()

    def stop_engine(self):
        self.engine.shutdown()
        self.engine.server_close()
        self.thread.join()

    def admin(self, path="", method="GET", body=None):
        return call(
            http.client.HTTPConnection("127.0.0.1", self.engine.server_port),
            "/api/v1/sharing" + path,
            method,
            body,
        )

    def invite(self):
        status, _, body = self.admin("/invites", "POST", {})
        self.assertEqual(status, 201)
        self.assertTrue(body["qr"].startswith("data:image/svg+xml;base64,"))
        encoded = body["invite"].removeprefix("labstudio://pair#")
        self.assertNotIn("=", encoded)
        return json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))

    def remote(self, pin, *args, **kwargs):
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization

        # The client trusts the out-of-band SPKI. Send no HTTP bytes until it matches.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        conn = http.client.HTTPSConnection(
            self.network["test"], self.port, context=context, timeout=30
        )
        conn.connect()
        try:
            cert = x509.load_der_x509_certificate(
                conn.sock.getpeercert(binary_form=True)
            )
            public = cert.public_key().public_bytes(
                serialization.Encoding.DER,
                serialization.PublicFormat.SubjectPublicKeyInfo,
            )
            if hashlib.sha256(public).hexdigest() != pin:
                raise ssl.SSLError("Different Studio key")
            return call(conn, *args, **kwargs)
        finally:
            conn.close()

    def redeem(self, invite, name):
        return self.remote(
            invite["tls_spki_sha256"],
            "/api/v1/pairing/redeem",
            "POST",
            {"device_name": name, "invite_token": invite["invite_token"]},
        )

    def test_workspace_replay_revoke_and_reconnect(self):
        invite = self.invite()
        pin = invite["tls_spki_sha256"]
        self.assertEqual(invite["origin"], f"https://127.0.0.2:{self.port}")
        with ThreadPoolExecutor(2) as pool:
            claims = list(pool.map(lambda _: self.redeem(invite, "Mac"), range(2)))
        self.assertEqual(sorted(c[0] for c in claims), [201, 401])
        mac = next(c[2] for c in claims if c[0] == 201)
        self.assertEqual(mac["studio_id"], invite["studio_id"])
        phone = self.redeem(self.invite(), "iPhone")[2]
        bearer = {"Authorization": "Bearer " + mac["access_token"]}
        other = {"Authorization": "Bearer " + phone["access_token"]}
        _, headers, _ = self.remote(
            pin, "/api/v1/pairing/session", "POST", headers=bearer
        )
        for flag in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(flag, headers["Set-Cookie"])
        cookie = {"Cookie": headers["Set-Cookie"].split(";")[0]}
        for path in ("/", "/design-pawn.png", "/p1s.glb", "/api/v1/sync/snapshot"):
            self.assertEqual(self.remote(pin, path)[0], 401)
        for path in (
            "/",
            "/app.js",
            "/studio.css",
            "/design-pawn.png",
            "/p1s.glb",
            "/api/v1/design",
        ):
            self.assertEqual(self.remote(pin, path, headers=cookie)[0], 200)
        self.assertEqual(
            self.remote(pin, "/api/v1/sharing/invites", "POST", {}, bearer)[0], 404
        )
        self.assertEqual(
            self.remote(pin, "/", headers={**cookie, "Host": "elsewhere.test"})[0], 403
        )
        create = {"name": "From Mac", "material": "PLA", "color": "#225577"}
        for origin in ({}, {"Origin": "https://elsewhere.test"}):
            self.assertEqual(
                self.remote(
                    pin, "/api/v1/filaments", "POST", create, {**cookie, **origin}
                )[0],
                403,
            )
        valid = {**cookie, "Origin": invite["origin"]}
        mutation = {
            "operation_id": str(uuid4()),
            "studio_id": invite["studio_id"],
            "method": "POST",
            "collection": "filaments",
            "body": create,
        }
        self.assertEqual(
            self.remote(
                pin,
                "/api/v1/sync/mutations",
                "POST",
                {**mutation, "studio_id": str(uuid4())},
                bearer,
            )[2]["code"],
            "studio_changed",
        )
        edit = self.remote(pin, "/api/v1/sync/mutations", "POST", mutation, bearer)[2]
        self.assertEqual(
            self.remote(pin, "/api/v1/sync/mutations", "POST", mutation, bearer)[2],
            edit,
        )
        doc = {
            "name": "Shared cube",
            "form": "cube",
            "sectors": 1,
            "regions": [{"filament": edit["record"]["id"]}],
        }
        self.assertEqual(
            self.remote(pin, "/api/v1/design/documents", "POST", doc, valid)[0], 201
        )
        snapshot = self.remote(pin, "/api/v1/sync/snapshot", headers=other)[2]
        self.assertEqual(
            [r["name"] for r in snapshot["collections"]["filaments"]], ["From Mac"]
        )
        self.assertEqual(
            snapshot["collections"]["design-documents"][0]["name"], "Shared cube"
        )
        for path, route_headers in (("preview", valid), ("export", bearer)):
            status, headers, blob = self.remote(
                pin, "/api/v1/design/" + path, "POST", doc, route_headers
            )
            self.assertEqual(status, 200)
            self.assertTrue(blob)
            if path == "export":
                self.assertTrue(blob.startswith(b"PK"))
                self.assertIn(".3mf", headers["Content-Disposition"])
        device = self.engine.store.save("devices", {"name": "Bench", "model": "P2S"})
        queue = f"/api/v1/devices/{device['id']}/queue"
        large_plate = io.BytesIO(plate_file())
        with zipfile.ZipFile(large_plate, "a") as archive:
            archive.writestr("Metadata/sample.bin", bytes(2 * 1024 * 1024))
        plate = large_plate.getvalue()
        status, _, result = self.remote(
            pin,
            queue,
            "POST",
            plate,
            {**bearer, "Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 201)
        self.assertEqual(request_limit(queue), 96 * 1024 * 1024)
        job = result["jobs"][0]
        self.assertEqual(
            self.remote(pin, f"{queue}/{job}/file", headers=cookie)[2], plate
        )
        self.assertEqual(
            self.admin("/devices/" + mac["device_id"], "DELETE", {})[0], 204
        )
        for h in (bearer, cookie):
            self.assertEqual(
                self.remote(pin, "/", headers=h)[2]["code"], "pairing_revoked"
            )
        self.stop_engine()
        self.network["test"] = "127.0.0.3"
        self.start_engine()
        with self.engine.sharing.lock:
            self.engine.sharing.reconcile()
        with self.assertRaises(ssl.SSLError):
            self.remote("0" * 64, "/", headers=other)
        dns_host = f"{self.engine.sharing.hostname}.:{self.port}"
        status, _, reconnected = self.remote(
            pin, "/api/v1/sync/snapshot", headers={**other, "Host": dns_host}
        )
        self.assertEqual(status, 200)
        self.assertEqual(reconnected["studio_id"], snapshot["studio_id"])
        self.assertEqual(
            reconnected["collections"]["design-documents"],
            snapshot["collections"]["design-documents"],
        )
        self.assertEqual(reconnected["collections"]["devices"][0]["id"], device["id"])

    def test_name_and_redemption_limit(self):
        invite = self.invite()
        context = ssl.create_default_context(
            cafile=str(self.engine.sharing.folder / "host.pem")
        )
        with socket.create_connection((self.network["test"], self.port)) as sock:
            with self.assertRaises(ssl.SSLError):
                context.wrap_socket(sock, server_hostname="different-studio.local")
        expired = {**invite, "invite_token": "expired"}
        for _ in range(15):
            self.assertEqual(self.redeem(expired, "Mac")[0], 401)
        self.assertEqual(self.redeem(invite, "Mac")[0], 429)

    def test_numeric_comparison_needs_both_devices_and_matching_transcript(self):
        import secrets

        sid, pin = self.engine.sharing.studio_id, self.engine.sharing.pin
        name = "Studio Mac"

        def H(label, *parts):
            return hashlib.sha256(
                b"\0".join(
                    x.encode("utf-8") for x in ("LabStudio-Pair-v1", label, *parts)
                )
            ).digest()

        def request(action, **fields):
            status, _, body = self.remote(
                pin, "/api/v1/pairing/compare/" + action, "POST", fields
            )
            return status, body

        def local(action, **fields):
            return self.admin("/comparison", "POST", {"action": action, **fields})

        nonce, verifier = secrets.token_hex(32), secrets.token_hex(32)
        challenge = H("claim", verifier).hex()
        commitment = H("commit", sid, pin, name, nonce, challenge).hex()
        start = {"device_name": name, "studio_id": sid, "commitment": commitment}
        self.assertEqual(request("start", **start)[0], 410)
        initial = local("open")[2]
        self.assertEqual(initial["state"], "waiting")
        code, reply = request("start", **start)
        self.assertEqual(code, 200)
        session = reply["session"]
        self.assertEqual(request("start", **start)[1], reply)
        self.assertEqual(request("start", **{**start, "device_name": "Other"})[0], 409)
        self.assertEqual(local("approve", session=session)[0], 400)
        reveal = {"session": session, "client_nonce": nonce, "challenge": challenge}
        self.assertEqual(
            request("reveal", **{**reveal, "client_nonce": "ff" * 32})[0], 403
        )
        self.assertEqual(request("reveal", **reveal), (200, {"state": "compare"}))
        codebytes = H(
            "compare", sid, pin, session, name, commitment, reply["host_nonce"], nonce
        )
        expected = str(int.from_bytes(codebytes[:8], "big") % 100000).zfill(5)
        self.assertEqual(self.admin("/comparison")[2]["code"], expected)
        self.assertEqual(request("confirm", session=session, verifier=verifier)[0], 202)
        self.assertEqual(self.admin()[2]["devices"], [])
        self.assertEqual(local("approve", session=session)[2]["state"], "approved")
        self.assertEqual(
            request("confirm", session=session, verifier="11" * 32)[0], 403
        )
        self.assertEqual(self.admin()[2]["devices"], [])
        code, grant = request("confirm", session=session, verifier=verifier)
        self.assertEqual(code, 201)
        self.assertEqual(
            request("confirm", session=session, verifier=verifier)[1], grant
        )
        self.assertEqual(
            self.remote(
                pin,
                "/api/v1/sync/snapshot",
                headers={"Authorization": "Bearer " + grant["access_token"]},
            )[2]["studio_id"],
            sid,
        )
        self.assertEqual(
            self.admin()[2]["devices"], [{"id": grant["device_id"], "name": name}]
        )
        self.admin("/devices/" + grant["device_id"], "DELETE", {})
        self.assertEqual(request("confirm", session=session, verifier=verifier)[0], 401)
        again = local("open")[2]["session"]
        self.assertEqual(request("confirm", session=session, verifier=verifier)[0], 410)
        self.assertEqual(local("approve", session=session)[0], 400)
        self.assertEqual(local("cancel", session=again)[2]["state"], "closed")
        self.assertEqual(request("start", **start)[0], 410)
        local("open")
        self.engine.sharing.gateway.comparison.deadline = 0
        self.assertEqual(request("start", **start)[0], 410)

    def test_expiry_off_and_key_replacement(self):
        invite = self.invite()
        with self.engine.sharing.grants.transaction() as db:
            db.execute("UPDATE invites SET expires=0")
        self.assertEqual(self.redeem(invite, "Expired")[0], 401)
        client = self.redeem(self.invite(), "Mac")[2]
        self.admin("", "PUT", {"enabled": False})
        with self.assertRaises(OSError):
            self.remote(invite["tls_spki_sha256"], "/")
        (self.engine.sharing.folder / "host.key").unlink()
        self.admin("", "PUT", {"enabled": True})
        new = self.invite()
        self.assertNotEqual(invite["tls_spki_sha256"], new["tls_spki_sha256"])
        self.assertEqual(
            self.remote(
                new["tls_spki_sha256"],
                "/",
                headers={"Authorization": "Bearer " + client["access_token"]},
            )[0],
            401,
        )
