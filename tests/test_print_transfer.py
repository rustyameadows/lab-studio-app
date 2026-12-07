"""Exercise implicit TLS on both the printer control and file-transfer sockets."""

import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

from labstudio.print_transfer import PrinterFTP


@unittest.skipUnless(
    shutil.which("openssl"), "needs openssl to generate a test certificate"
)
class TransferTest(unittest.TestCase):
    def test_login_and_upload_over_verified_tls(self):
        with tempfile.TemporaryDirectory() as temp:
            cert, key = Path(temp) / "ca.pem", Path(temp) / "key.pem"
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
                    "/CN=TESTSERIAL",
                    "-addext",
                    "subjectAltName=DNS:TESTSERIAL",
                    "-out",
                    str(cert),
                    "-keyout",
                    str(key),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(cert, key)
            received = []
            errors = []
            with socket.socket() as server:
                server.bind(("127.0.0.1", 0))
                server.listen(1)
                server.settimeout(5)

                def serve():
                    try:
                        conn, _ = server.accept()
                        with (
                            ctx.wrap_socket(conn, server_side=True) as ctl,
                            ctl.makefile("rb") as lines,
                            socket.socket() as data,
                        ):
                            ctl.settimeout(5)
                            data.bind(("127.0.0.1", 0))
                            data.listen(1)
                            data.settimeout(5)
                            port = data.getsockname()[1]
                            ctl.sendall(b"220 ready\r\n")
                            for expected, response in [
                                (b"USER bblp", b"331 password"),
                                (b"PASS Test1234", b"230 ok"),
                                (b"PBSZ 0", b"200 ok"),
                                (b"PROT P", b"200 ok"),
                                (b"TYPE I", b"200 binary"),
                                (
                                    b"PASV",
                                    f"227 passive (127,0,0,1,{port // 256},{port % 256})".encode(),
                                ),
                                (b"STOR Lab-test.gcode.3mf", b"150 opening"),
                            ]:
                                self.assertEqual(lines.readline().strip(), expected)
                                ctl.sendall(response + b"\r\n")
                            raw, _ = data.accept()
                            with ctx.wrap_socket(raw, server_side=True) as channel:
                                received.append(channel.recv(1024))
                                self.assertEqual(channel.recv(1), b"")
                                channel.unwrap().close()
                            ctl.sendall(b"226 stored\r\n")
                    except BaseException as e:
                        errors.append(e)

                thread = threading.Thread(target=serve, daemon=True)
                thread.start()
                cfg = {
                    "address": "127.0.0.1",
                    "serial": "TESTSERIAL",
                    "access_code": "Test1234",
                }
                ftp = PrinterFTP(cfg, cert, server.getsockname()[1])
                try:
                    ftp.upload("Lab-test.gcode.3mf", b"test plate")
                finally:
                    ftp.close()
                thread.join(6)
                self.assertFalse(thread.is_alive())
                self.assertEqual(errors, [])
                self.assertEqual(received, [b"test plate"])
