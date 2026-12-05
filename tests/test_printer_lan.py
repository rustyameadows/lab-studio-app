import json
import shutil
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock

from labstudio.printer_lan import (
    LiveSession,
    credentials,
    merge_report,
    mqtt_client,
    mqtt_library,
)
from labstudio.printer_links import PrinterLinks
from labstudio.store import Conflict, Store


class PrinterStateTest(unittest.TestCase):
    def test_partial_reports_and_control_guards(self):
        session = LiveSession({"controls": True, "serial": "TESTSERIAL"})
        session.client = Mock()
        session.client.publish.return_value.rc = 0
        session.receive(
            {
                "gcode_state": "RUNNING",
                "subtask_name": "Tray",
                "mc_percent": 0,
                "ams": {
                    "ams": [
                        {
                            "id": "0",
                            "tray": [
                                {
                                    "id": "0",
                                    "tray_type": "PLA",
                                    "tray_color": "FFBBCCFF",
                                },
                                {"id": "1"},
                            ],
                        }
                    ]
                },
            }
        )
        session.receive(
            {
                "ams": {
                    "ams": [
                        {"id": "0", "tray": [{"id": "0", "tray_color": "ABABABFF"}]}
                    ]
                }
            }
        )
        status = session.snapshot()
        self.assertEqual(
            status["report"]["ams_slots"],
            {"0:0": {"material": "PLA", "color": "#ABABAB"}, "0:1": None},
        )
        self.assertEqual(status["report"]["progress"], 0)
        pending = session.control("pause", status["token"])
        self.assertEqual(pending["pending"], "pause")
        self.assertIsNone(pending["action"])
        with self.assertRaises(Conflict):
            session.control("pause", status["token"])
        session.receive({"command": "push_status", "gcode_state": "PAUSE"})
        self.assertEqual(session.snapshot()["action"], "resume")
        session.last -= 95
        self.assertEqual(session.snapshot()["connection"], "stale")
        self.assertIsNone(session.snapshot()["token"])
        self.assertEqual(merge_report({}, {"mc_percent": 455})["progress"], None)

    def test_monitor_only_and_new_session_baseline(self):
        session = LiveSession({"controls": False, "serial": "TESTSERIAL"})
        session.client = Mock()
        session.receive(
            {"gcode_state": "RUNNING", "mc_percent": 84, "subtask_name": "Old job"}
        )
        self.assertIsNone(session.snapshot()["action"])
        with self.assertRaises(Conflict):
            session.control("pause", "old")
        session.baseline_needed = True
        session.receive({"nozzle_temper": 25})
        self.assertEqual(session.snapshot()["report"], {"nozzle_c": 25})
        session.client.publish.assert_not_called()

    def test_credentials_and_demo_isolation(self):
        with self.assertRaises(ValueError):
            credentials({"address": "invalid"})
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite3")
            dev = store.save("devices", {"name": "Color", "model": "P2S"})
            manager = PrinterLinks(
                store,
                True,
                factory=Mock(side_effect=AssertionError("Real network in demo")),
            )
            item = dev["id"]
            with self.assertRaises(ValueError):
                manager.pair(item, {})
            status = manager.get(item)
            self.assertEqual(status["connection"], "demo")
            self.assertEqual(
                manager.control(item, {"action": "pause", "token": status["token"]})[
                    "report"
                ]["state"],
                "PAUSE",
            )
            with self.assertRaises(Conflict):
                manager.control(item, {"action": "pause", "token": status["token"]})
            self.assertFalse(manager.folder.exists())


class TestBroker:
    """Single local TLS/MQTT session, exercising Paho's real serial verification and login."""

    serial = "TESTSERIAL123"
    code = "T3st1234"

    def __init__(self, directory):
        self.cert, self.key = directory / "ca.pem", directory / "key.pem"
        subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=" + self.serial,
                "-addext",
                "subjectAltName=DNS:" + self.serial,
                "-keyout",
                str(self.key),
                "-out",
                str(self.cert),
            ],
            check=True,
            capture_output=True,
        )
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(1)
        self.port = self.listener.getsockname()[1]
        self.published = []
        self.logins = 0
        self.error = None
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def client(self, cfg):
        return mqtt_client({**cfg, "address": "127.0.0.1"}, self.cert, self.port)

    @staticmethod
    def frame(stream):
        kind = stream.read(1)
        if not kind:
            return 0, b""
        length, multiplier = 0, 1
        while True:
            b = stream.read(1)[0]
            length += (b & 127) * multiplier
            if b < 128:
                break
            multiplier *= 128
        return kind[0] >> 4, stream.read(length)

    def report(self, conn, state):
        topic = ("device/" + self.serial + "/report").encode()
        data = (
            struct.pack("!H", len(topic))
            + topic
            + json.dumps({"print": {"gcode_state": state, "mc_percent": 42}}).encode()
        )
        assert len(data) < 128
        conn.sendall(bytes([0x30, len(data)]) + data)

    def run(self):
        try:
            with self.listener:
                raw, _ = self.listener.accept()
            sslctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            sslctx.load_cert_chain(self.cert, self.key)
            with (
                raw,
                sslctx.wrap_socket(raw, server_side=True) as conn,
                conn.makefile("rb") as stream,
            ):
                conn.settimeout(8)
                while True:
                    kind, data = self.frame(stream)
                    if kind == 1:
                        self.logins += 1
                        ok = data.endswith(b"\x00\x04bblp\x00\x08" + self.code.encode())
                        conn.sendall(bytes([32, 2, 0, 0 if ok else 5]))
                        if not ok:
                            return
                    elif kind == 8:
                        conn.sendall(b"\x90\x03" + data[:2] + b"\x00")
                    elif kind == 3:
                        n = struct.unpack("!H", data[:2])[0]
                        packet = json.loads(data[2 + n :])
                        self.published.append(packet)
                        self.report(conn, "PAUSE" if "print" in packet else "RUNNING")
                    elif kind in (0, 14):
                        return
        except ssl.SSLError:
            pass  # Wrong-serial test ends the TLS handshake before MQTT login.
        except (AssertionError, OSError, ValueError, IndexError, struct.error) as exc:
            self.error = exc


class PrinterTransportTest(unittest.TestCase):
    def setUp(self):
        if not shutil.which("openssl"):
            self.skipTest("OpenSSL is required for TLS fixture certificates")
        try:
            mqtt_library()
        except ValueError as error:
            self.skipTest(str(error))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        folder = Path(self.tmp.name)
        self.broker = TestBroker(folder)
        self.store = Store(folder / "studio.db")
        self.item = self.store.save("devices", {"name": "Test", "model": "P2S"})["id"]
        self.manager = PrinterLinks(
            self.store, factory=lambda cfg: LiveSession(cfg, self.broker.client)
        )
        self.addCleanup(self.manager.close)
        self.cfg = {
            "address": "192.168.1.50",
            "serial": self.broker.serial,
            "access_code": self.broker.code,
            "controls": True,
        }

    def test_tls_pair_and_confirmed_pause(self):
        status = self.manager.pair(self.item, self.cfg)
        self.assertEqual(status["report"]["state"], "RUNNING")
        self.assertNotIn(self.broker.code, json.dumps(status))
        self.assertNotIn(self.broker.code, json.dumps(self.store.list("devices")))
        self.assertEqual(self.manager.file(self.item).stat().st_mode & 0o777, 0o600)
        self.assertEqual(
            self.manager.control(
                self.item, {"action": "pause", "token": status["token"]}
            )["pending"],
            "pause",
        )
        until = time.monotonic() + 2
        while (
            time.monotonic() < until
            and self.manager.get(self.item)["action"] != "resume"
        ):
            time.sleep(0.01)
        self.assertEqual(self.manager.get(self.item)["report"]["state"], "PAUSE")
        self.assertEqual(
            [next(iter(p)) for p in self.broker.published], ["pushing", "print"]
        )
        self.manager.forget(self.item)
        self.broker.thread.join(2)
        self.assertIsNone(self.broker.error)
        self.assertEqual(self.manager.get(self.item), {"connection": "unpaired"})

    def test_wrong_serial_never_sends_credentials(self):
        with self.assertRaisesRegex(ValueError, "identity"):
            self.manager.pair(self.item, {**self.cfg, "serial": "DIFFERENT123"})
        self.broker.thread.join(2)
        self.assertEqual(self.broker.logins, 0)
        self.assertFalse(self.manager.file(self.item).exists())

    def test_rejected_login_is_not_saved(self):
        with self.assertRaisesRegex(ValueError, "rejected"):
            self.manager.pair(self.item, {**self.cfg, "access_code": "Wrong123"})
        self.assertFalse(self.manager.file(self.item).exists())
