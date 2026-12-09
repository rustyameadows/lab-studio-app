"""Pinned HTTPS gateway to one loopback engine. No pairing administration on this origin."""

import http.client
import json
import re
import socket
import ssl
from collections import deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import BoundedSemaphore, Lock
from time import monotonic
from urllib.parse import urlsplit

from .pair_compare import Comparison
from .pairing import SESSION_COOKIE, SESSION_SECONDS


def request_limit(path):
    from .custom_swatches import MAX_FILE as MAX_SWATCH
    from .object_design import MAX_STL
    from .print_plate import MAX_FILE
    from .print_profiles import MAX_MODEL
    from .server import MAX_BODY

    if re.fullmatch(r"/api/v1/devices/[1-9][0-9]{0,17}/queue", path):
        return MAX_FILE
    if path in ("/api/v1/slicer", "/api/v1/exports/model"):
        return 4 * ((MAX_MODEL + 2) // 3) + 4096
    if path == "/api/v1/design/objects":
        return 4 * ((MAX_STL + 2) // 3) + 2048
    if path == "/api/v1/custom-swatches":
        return 4 * ((MAX_SWATCH + 2) // 3) + 2048
    if path == "/api/v1/surfaces/apply":
        return 2_900_000
    if path.startswith("/api/v1/pairing/"):
        return 2048
    return MAX_BODY


class Gateway(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, ctx, hostname, engine_port, studio_id, grants, pin):
        self.context = ctx
        self.engine_port = engine_port
        self.studio_id = studio_id
        self.grants = grants
        self.comparison = Comparison(studio_id, pin, grants)
        self.attempts = deque()
        self.lock = Lock()
        self.capacity = BoundedSemaphore(32)
        self.active = True
        super().__init__(address, GatewayHandler)
        # Bonjour clients can retain the final dot on an absolute DNS name.
        self.hosts = {
            f"{host}:{self.server_port}"
            for host in (hostname, hostname + ".", address[0])
        }

    def admit_claim(self, address):
        now = monotonic()
        with self.lock:
            while self.attempts and self.attempts[0][0] <= now - 60:
                self.attempts.popleft()
            if (
                len(self.attempts) >= 120
                or sum(ip == address for _, ip in self.attempts) >= 15
            ):
                return False
            self.attempts.append((now, address))
            return True

    def stop(self):
        with self.lock:
            self.active = False
        self.shutdown()
        self.server_close()

    def process_request(self, request, client_address):
        if not self.capacity.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(15)
            with self.context.wrap_socket(request, server_side=True) as secured:
                self.finish_request(secured, client_address)
        except (ssl.SSLError, OSError):
            pass
        finally:
            request.close()
            self.capacity.release()


class GatewayHandler(BaseHTTPRequestHandler):
    timeout = 30
    wbufsize = 64 * 1024

    def finish(self):
        try:
            super().finish()
        finally:
            # Deliver an early HTTP rejection even when the client is still sending a body.
            try:
                self.connection.shutdown(socket.SHUT_WR)
            except OSError:
                pass

    def log_message(self, *_args):
        pass

    def result(self, status, data=None, *, cookie=None):
        body = json.dumps(data).encode() if data is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def authentication(self):
        auth = self.headers.get_all("Authorization")
        if auth is not None:
            if len(auth) == 1 and auth[0].startswith("Bearer "):
                return self.server.grants.authenticate(auth[0][7:]), False
            return None, False
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None, True
        token = cookies.get(SESSION_COOKIE)
        return self.server.grants.authenticate(
            token.value if token else None, session=True
        ), True

    def route(self):
        gateway = self.server
        hosts = self.headers.get_all("Host", [])
        if (
            not gateway.active
            or len(hosts) != 1
            or hosts[0].lower() not in gateway.hosts
        ):
            return self.result(403, {"error": "Unknown Studio address."})
        origins = self.headers.get_all("Origin")
        origin = "https://" + hosts[0]
        if origins is not None and origins != [origin]:
            return self.result(403, {"error": "Use this Studio origin."})
        url = urlsplit(self.path)
        path = url.path
        if (
            url.netloc
            or url.scheme
            or url.fragment
            or not re.fullmatch(r"/[A-Za-z0-9_./-]*", path)
            or "//" in path
            or any(p in (".", "..") for p in path.split("/"))
        ):
            return self.result(400, {"error": "Invalid Studio path."})
        lengths = self.headers.get_all("Content-Length", ["0"])
        if (
            self.headers.get("Transfer-Encoding")
            or len(lengths) != 1
            or not re.fullmatch(r"[0-9]{1,10}", lengths[0])
        ):
            return self.result(400, {"error": "Use a single request length."})
        length = int(lengths[0])
        if length > request_limit(path):
            return self.result(413, {"error": "This file is too large."})
        if path.startswith("/api/v1/pairing/compare/") and self.command == "POST":
            action = path.removeprefix("/api/v1/pairing/compare/")
            if action == "start" and not gateway.admit_claim(self.client_address[0]):
                return self.result(
                    429, {"error": "Wait a minute before pairing again."}
                )
            if self.headers.get_content_type() != "application/json":
                return self.result(415, {"error": "Use application/json."})
            try:
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError()
                with gateway.lock:
                    if not gateway.active:
                        return self.result(410, {"error": "Sharing is off."})
                    status, result = gateway.comparison.receive(action, data)
                return self.result(status, result)
            except (ValueError, UnicodeError):
                return self.result(400, {"error": "Invalid pairing message."})
        if path == "/api/v1/pairing/redeem" and self.command == "POST":
            if not gateway.admit_claim(self.client_address[0]):
                return self.result(429, {"error": "Try pairing again in one minute."})
            if self.headers.get_content_type() != "application/json":
                return self.result(415, {"error": "Use application/json."})
            try:
                body = json.loads(self.rfile.read(length))
                with gateway.lock:
                    if not gateway.active:
                        return self.result(403, {"error": "Sharing is off."})
                    grant = gateway.grants.redeem(
                        body.get("invite_token"), body.get("device_name")
                    )
            except (ValueError, AttributeError):
                grant = None
            if grant:
                return self.result(201, {**grant, "studio_id": gateway.studio_id})
            return self.result(401, {"error": "This invite is unavailable."})
        device, cookie = self.authentication()
        if not device:
            return self.result(
                401,
                {
                    "code": "pairing_revoked",
                    "error": "Pair this device with the studio.",
                },
            )
        if cookie and self.command != "GET" and origins != [origin]:
            return self.result(403, {"error": "Use this Studio origin."})
        if self.headers.get_all("X-Lab-Studio-ID", [gateway.studio_id]) != [
            gateway.studio_id
        ]:
            return self.result(
                409,
                {
                    "code": "studio_changed",
                    "error": "Reconnect to the original studio.",
                },
            )
        if path == "/api/v1/pairing/session" and self.command == "POST" and not cookie:
            token = gateway.grants.session(device)
            if not token:
                return self.result(
                    401, {"code": "pairing_revoked", "error": "Pair this device again."}
                )
            return self.result(
                204,
                cookie=f"{SESSION_COOKIE}={token}; Max-Age={SESSION_SECONDS}; "
                "Secure; HttpOnly; SameSite=Strict; Path=/",
            )
        if path.startswith(("/api/v1/sharing", "/api/v1/pairing", "/api/v1/assistance", "/api/v1/explore")):
            return self.result(404, {"error": "Unavailable."})
        self.proxy(length)

    def proxy(self, length):
        gateway = self.server
        conn = http.client.HTTPConnection("127.0.0.1", gateway.engine_port, timeout=600)
        try:
            # Build fresh headers for a fixed origin. Credentials never reach the engine or a redirect.
            headers = {
                "X-Lab-Gateway": "1",
                "X-Lab-Studio-ID": gateway.studio_id,
                "Content-Length": str(length),
            }
            if "Content-Type" in self.headers:
                headers["Content-Type"] = self.headers["Content-Type"]
            conn.putrequest(self.command, self.path)
            for name, value in headers.items():
                conn.putheader(name, value)
            conn.endheaders()
            while length:
                block = self.rfile.read(min(length, 64 * 1024))
                if not block or not gateway.active:
                    return
                conn.send(block)
                length -= len(block)
            response = conn.getresponse()
            if 300 <= response.status < 400:
                return self.result(502, {"error": "Unexpected Studio redirect."})
            self.send_response(response.status)
            for name, value in response.getheaders():
                if name.lower() in {
                    "content-type",
                    "content-length",
                    "content-disposition",
                    "cache-control",
                    "content-security-policy",
                    "referrer-policy",
                } or name.lower().startswith("x-"):
                    self.send_header(name, value)
            self.end_headers()
            while gateway.active:
                block = response.read(64 * 1024)
                if not block:
                    break
                self.wfile.write(block)
        finally:
            conn.close()

    def dispatch(self):
        try:
            self.route()
        except (TimeoutError, BrokenPipeError, ConnectionResetError):
            pass
        except (OSError, http.client.HTTPException):
            self.result(502, {"error": "The Studio host is unavailable."})

    do_GET = do_PUT = do_POST = do_DELETE = dispatch
