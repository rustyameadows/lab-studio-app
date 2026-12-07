"""Pair an iPhone with a loopback Studio through a private TLS gateway."""

import argparse
import base64
import fcntl
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import shutil
import ssl
import stat
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address
from pathlib import Path
from urllib.parse import urlsplit

from .design_slice import MAX_SLICE_BYTES
from .phone_demo import listen_address
from .print_profiles import MAX_MODEL
from .server import MAX_BODY as STUDIO_MAX_BODY
from .server import STUDIO_ID

MAX_BODY = 4 * ((MAX_MODEL + 2) // 3) + 4096
PAIR_PREFIX = "labstudio-pair-v1:"
STATE_FILE = "pairing.json"
API_PATH = re.compile(r"/api/v1/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*")
PRINTER_STATUS_PATH = "/api/v1/sync/printer-status"
DESIGN_SLICE_PATH = "/api/v1/design/slice"
DESIGN_TRANSFERS = {DESIGN_SLICE_PATH, "/api/v1/design/preview", "/api/v1/design/export"}
SLICE_TIMEOUT = 240
RESPONSE_HEADERS = ("Content-Type", "Content-Disposition", "Content-Length", "X-Lab-Studio-ID",
                    "X-Stand-Size", "X-Stand-Preview-Radius")


@dataclass(frozen=True, repr=False)
class GatewayIdentity:
    address: str
    certificate: str
    private_key: str
    token: str

    def pairing_code(self, authority):
        der = ssl.PEM_cert_to_DER_cert(self.certificate)
        content = {
            "origin": "https://" + authority,
            "fingerprint": hashlib.sha256(der).hexdigest(),
            "token": self.token,
        }
        encoded = base64.urlsafe_b64encode(json.dumps(content, separators=(",", ":")).encode())
        return PAIR_PREFIX + encoded.rstrip(b"=").decode("ascii")


def create_identity(address):
    address = str(IPv4Address(address))
    openssl = shutil.which("openssl")
    if openssl is None:
        raise ValueError("OpenSSL is needed to create a private Studio certificate.")
    with tempfile.TemporaryDirectory(prefix="lab-studio-cert-") as directory:
        base = Path(directory)
        config = base / "openssl.cnf"
        cert = base / "gateway.pem"
        key = base / "gateway-key.pem"
        config.write_text(
            "[req]\nprompt = no\ndistinguished_name = name\nx509_extensions = server\n"
            "[name]\nCN = Lab Studio iPhone Gateway\n"
            "[server]\nbasicConstraints = critical,CA:FALSE\n"
            "keyUsage = critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage = serverAuth\n"
            f"subjectAltName = IP:{address}\n",
            encoding="ascii",
        )
        try:
            subprocess.run(
                [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256",
                 "-days", "365", "-config", str(config), "-keyout", str(key), "-out", str(cert)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=30,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError("OpenSSL could not create the private Studio certificate.") from error
        return GatewayIdentity(address, cert.read_text(), key.read_text(), secrets.token_urlsafe(32))


def private_handle(path, flags):
    fd = os.open(path, flags | os.O_NOFOLLOW, 0o600)
    attributes = os.fstat(fd)
    if not stat.S_ISREG(attributes.st_mode) or attributes.st_uid != os.getuid() or attributes.st_mode & 0o077:
        os.close(fd)
        raise ValueError("The gateway state files must be owned by you and private.")
    return fd


@contextmanager
def load_identity(address, directory=None):
    if directory is None:
        yield create_identity(address)
        return
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    attributes = directory.lstat()
    if not stat.S_ISDIR(attributes.st_mode) or attributes.st_uid != os.getuid() or attributes.st_mode & 0o077:
        raise ValueError("Use an owner-only directory for gateway state (mode 700).")

    path = directory / STATE_FILE
    with os.fdopen(private_handle(directory / ".lock", os.O_CREAT | os.O_RDWR)) as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("Another gateway is already using this state directory.") from error
        try:
            existing = private_handle(path, os.O_RDONLY)
        except FileNotFoundError:
            identity = create_identity(address)
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as handle:
                    temporary = Path(handle.name)
                    json.dump(asdict(identity), handle)
                temporary.replace(path)
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
        else:
            try:
                with os.fdopen(existing) as handle:
                    identity = GatewayIdentity(**json.loads(handle.read(16_384)))
                if not all(isinstance(value, str) for value in asdict(identity).values()):
                    raise ValueError
                if not re.fullmatch(r"[A-Za-z0-9_-]{43}", identity.token):
                    raise ValueError
                ssl.PEM_cert_to_DER_cert(identity.certificate)
            except (TypeError, ValueError) as error:
                raise ValueError("The saved gateway identity could not be read. Choose a new state directory.") from error
            if identity.address != address:
                raise ValueError("The saved certificate belongs to a different address. Choose a new state directory.")
        yield identity


def ssl_context(identity):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with tempfile.TemporaryDirectory(prefix="lab-studio-tls-") as directory:
        cert = Path(directory) / "gateway.pem"
        key = Path(directory) / "gateway-key.pem"
        cert.write_text(identity.certificate, encoding="ascii")
        with os.fdopen(private_handle(key, os.O_CREAT | os.O_EXCL | os.O_WRONLY), "w") as output:
            output.write(identity.private_key)
        context.load_cert_chain(cert, key)
    return context


class GatewayRequest(BaseHTTPRequestHandler):
    # Every request uses a separate upstream connection.
    protocol_version = "HTTP/1.0"

    def log_message(self, format, *args):
        # Do not log pairing secrets or private Studio queries.
        pass

    def reply_error(self, status, message):
        content = json.dumps({"error": message}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        if status == 401:
            self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def do_GET(self):
        self.forward()

    do_POST = do_GET
    do_PUT = do_GET
    do_DELETE = do_GET

    def do_HEAD(self):
        self.reply_error(405, "Use a Studio API method.")

    do_OPTIONS = do_HEAD

    def authorized(self):
        values = self.headers.get_all("Authorization", [])
        if len(values) != 1:
            return False
        provided = values[0].encode("latin-1")
        if hmac.compare_digest(provided, self.server.authorization):
            return True
        # Check the literal target so alternate spellings cannot acquire this scope.
        target = self.requestline.split(maxsplit=2)[1]
        return (self.command == "GET" and target.partition("?")[0] == PRINTER_STATUS_PATH
                and hmac.compare_digest(provided, self.server.printer_status_authorization))

    def forward(self):
        if self.headers.get_all("Host", []) != [self.server.authority]:
            return self.reply_error(421, "Use the paired Studio gateway address.")
        if not self.authorized():
            return self.reply_error(401, "Pair with this Studio gateway.")
        if self.headers.get_all("Origin", []) not in ([], ["https://" + self.server.authority]):
            return self.reply_error(403, "Cross-origin requests are unavailable.")
        if len(self.path) > 8192 or "#" in self.path or any(not "!" <= char <= "~" for char in self.path):
            return self.reply_error(400, "Use a valid Studio API path.")
        destination = urlsplit(self.path)
        if destination.scheme or destination.netloc or not API_PATH.fullmatch(destination.path):
            return self.reply_error(404, "Only Studio API routes are available.")
        if self.headers.get_all("Transfer-Encoding") or self.headers.get_all("Expect"):
            return self.reply_error(400, "Send requests with a fixed content length.")
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) > 1 or (lengths and not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})", lengths[0])):
            return self.reply_error(400, "Use a valid content length.")
        length = int(lengths[0]) if lengths else 0
        route = destination.path
        design_transfer = self.command == "POST" and route in DESIGN_TRANSFERS
        slicing = design_transfer and route == DESIGN_SLICE_PATH
        if length > (STUDIO_MAX_BODY if design_transfer else MAX_BODY):
            return self.reply_error(413, "This request is too large.")
        if self.command == "GET" and length:
            return self.reply_error(400, "GET requests do not accept a body.")
        content_types = self.headers.get_all("Content-Type", [])
        if len(content_types) > 1 or (length and self.headers.get_content_type() != "application/json"):
            return self.reply_error(400, "Use application/json.")
        identities = self.headers.get_all("X-Lab-Studio-ID", [])
        if len(identities) > 1 or (identities and not STUDIO_ID.fullmatch(identities[0])):
            return self.reply_error(400, "Use a valid Studio identity.")

        upstream = http.client.HTTPConnection(
            "127.0.0.1", self.server.upstream_port, timeout=SLICE_TIMEOUT if slicing else 120
        )
        replied = False
        try:
            resource = route
            if destination.query:
                resource += "?" + destination.query
            upstream.putrequest(self.command, resource, skip_accept_encoding=True)
            upstream.putheader("Connection", "close")
            if lengths:
                upstream.putheader("Content-Length", str(length))
            if content_types:
                upstream.putheader("Content-Type", "application/json")
            if identities:
                upstream.putheader("X-Lab-Studio-ID", identities[0])
            upstream.endheaders()
            while length:
                chunk = self.rfile.read(min(length, 64 * 1024))
                if not chunk:
                    return self.reply_error(400, "The request body ended early.")
                upstream.send(chunk)
                length -= len(chunk)

            response = upstream.getresponse()
            if 300 <= response.status < 400:
                return self.reply_error(502, "The Studio host returned an unexpected redirect.")
            if slicing and response.status == 200:
                sizes = response.headers.get_all("Content-Length", [])
                if (response.chunked or len(sizes) != 1 or not re.fullmatch(r"[1-9][0-9]{0,7}", sizes[0])
                        or response.headers.get_content_type() != "application/octet-stream"):
                    return self.reply_error(502, "The Studio host returned an invalid sliced preview.")
                if int(sizes[0]) > MAX_SLICE_BYTES:
                    return self.reply_error(502, "This slice is too large for the preview. Open the 3MF in your slicer.")
            self.send_response(response.status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for name in RESPONSE_HEADERS:
                if name == "Content-Length" and response.chunked:
                    continue
                values = response.headers.get_all(name, [])
                if len(values) == 1 and "\r" not in values[0] and "\n" not in values[0]:
                    self.send_header(name, values[0])
            self.end_headers()
            replied = True
            shutil.copyfileobj(response, self.wfile, length=64 * 1024)
        except (OSError, http.client.HTTPException) as error:
            if not replied:
                if slicing and isinstance(error, TimeoutError):
                    self.reply_error(504, "The Studio host took too long to slice this design.")
                else:
                    self.reply_error(502, "The local Lab Studio host could not be reached.")
        finally:
            upstream.close()


class Gateway(ThreadingHTTPServer):
    def __init__(self, address, port, upstream_port, identity):
        address = listen_address(address)
        if identity.address != address:
            raise ValueError("The gateway certificate does not match the listener address.")
        if not 1 <= upstream_port <= 65535 or not 0 <= port <= 65535:
            raise ValueError("Use a valid port for the gateway and its local upstream.")
        self.upstream_port = upstream_port
        master = identity.token.encode("ascii")
        self.authorization = b"Bearer " + master
        printer_status_token = hmac.new(master, b"lab-studio/printer-status/v1", hashlib.sha256).hexdigest()
        self.printer_status_authorization = b"Bearer " + printer_status_token.encode("ascii")
        self.tls = ssl_context(identity)
        self.slots = threading.BoundedSemaphore(32)
        super().__init__((address, port), GatewayRequest)
        if address == "127.0.0.1" and self.server_port == upstream_port:
            self.server_close()
            raise ValueError("Choose separate ports for the gateway and its upstream.")
        self.authority = address if self.server_port == 443 else f"{address}:{self.server_port}"

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def finish_request(self, request, client_address):
        request.settimeout(15)
        try:
            with self.tls.wrap_socket(request, server_side=True) as client:
                super().finish_request(client, client_address)
        except OSError:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream-port", required=True, type=int, help="Loopback port of Studio or its existing SSH tunnel.")
    parser.add_argument("--listen", default="127.0.0.1", type=listen_address,
                        help="Loopback or an explicitly selected private IPv4 address on this computer.")
    parser.add_argument("--port", default=18778, type=int, help="HTTPS gateway port (default: 18778).")
    parser.add_argument("--state", type=Path, help="Owner-only directory to retain the certificate and pairing between starts.")
    args = parser.parse_args()
    try:
        with load_identity(args.listen, args.state) as identity, Gateway(
            args.listen, args.port, args.upstream_port, identity
        ) as gateway:
            print(identity.pairing_code(gateway.authority), flush=True)
            gateway.serve_forever()
    except (OSError, ValueError) as error:
        parser.exit(1, f"Could not start the private gateway: {error}\n")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
