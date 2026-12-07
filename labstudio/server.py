"""Loopback-only HTTP surface for both desktop clients and the agent adapter."""

import json
import logging
import multiprocessing
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from threading import Lock
import mimetypes
import re
import shutil
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from .backup import BackupError, DatabaseLease, backup_database
from .catalog import CATALOG
from .printer_links import PrinterLinks
from .print_profiles import MAX_MODEL, bambu_executable
from .store import KINDS, Conflict, Missing, Store, StudioChanged
from .sync import changes, mutate, snapshot, studio_identity

STATIC = Path(__file__).with_name("static")
def ui_build():
    import hashlib
    digest = hashlib.sha256()
    for path in sorted(STATIC.iterdir()):
        if path.suffix in {".html", ".js", ".css"}:
            digest.update(path.name.encode() + b"\0" + path.read_bytes())
    return digest.hexdigest()[:16]


MAX_BODY = 1_300_000


class Handler(BaseHTTPRequestHandler):
    timeout = 30

    def reply(self, status, body=b"", content_type="application/json", filename=None, headers=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        stream = hasattr(body, "seek")
        if stream:
            size = body.seek(0, 2)
            body.seek(0)
        else:
            size = len(body)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; "
            "media-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
            "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        )
        if filename:
            self.send_header(
                "Content-Disposition", f'attachment; filename="{filename}"'
            )
        for key, value in headers:
            self.send_header(key, value)
        self.end_headers()
        if stream:
            with body:
                shutil.copyfileobj(body, self.wfile)
        else:
            self.wfile.write(body)

    def body(self, limit=MAX_BODY):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Use application/json.")
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length <= limit:
            raise ValueError("Request is empty or too large.")
        data = json.loads(self.rfile.read(length))
        if not isinstance(data, dict):
            raise ValueError("Expected an object.")
        return data

    def route(self):
        host = self.headers.get("Host", "")
        if not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?", host):
            return self.reply(403, {"error": "Use the studio's loopback address."})
        if self.headers.get("Origin") not in (None, "http://" + host):
            return self.reply(403, {"error": "Cross-origin requests are unavailable."})
        url = urlsplit(self.path)
        path, params, method = url.path, parse_qs(url.query), self.command
        store = self.server.store
        if self.headers.get("X-Lab-Studio-ID") is not None:
            expected = self.headers.get_all("X-Lab-Studio-ID")
            with store.transaction() as db:
                current = studio_identity(db)
            if expected != [current]:
                return self.reply(409, {
                    "error": "This address now opens a different studio. Reconnect before sending edits.",
                    "code": "studio_changed",
                })
        if method == "GET":
            if path in ("/api/v1/spool-catalog", "/api/v1/filament-catalog"):
                return self.reply(200, CATALOG)
            if path == "/api/v1/ui-build":
                return self.reply(200, {"build": ui_build()})
            if path == "/api/v1/health":
                return self.reply(200, {"service": "lab-studio", "api": 1, "demo": self.server.demo})
            if path == "/" or re.fullmatch(
                r"/[a-z][a-z0-9-]*\.(html|css|js|png|jpg|ico|glb)", path
            ):
                asset = STATIC / ("index.html" if path == "/" else path[1:])
                if asset.is_file():
                    content = asset.read_bytes()
                    if asset.name == "index.html":
                        content = content.replace(b"__STUDIO_BUILD__", ui_build().encode())
                    if self.server.demo and asset.name == "index.html":
                        content = content.replace(b"<!--studio-mode-->", b" Demo")
                    return self.reply(200, content, mimetypes.guess_type(asset.name)[0])
        if path == "/api/v1/scan-label" and method == "POST":
            from .barcodes import scan_label

            return self.reply(200, {"value": scan_label(self.body().get("photo"))})
        prefix = "/api/v1/"
        parts = path[len(prefix) :].split("/") if path.startswith(prefix) else []
        if parts == ["backup"] and method == "GET":
            with TemporaryDirectory(prefix="lab-studio-backup-") as folder:
                filename = "lab-studio-backup.sqlite3"
                backup = backup_database(store.path, Path(folder) / filename)
                return self.reply(200, backup.open("rb"), "application/vnd.sqlite3", filename)
        if parts == ["sync", "snapshot"] and method == "GET":
            return self.reply(200, snapshot(store, KINDS))
        if parts == ["sync", "changes"] and method == "GET":
            after = params.get("after", ["0"])[0]
            if not re.fullmatch(r"[0-9]{1,19}", after) or int(after) >= 2**63:
                raise ValueError("Use a valid sync cursor.")
            return self.reply(200, changes(store, params.get("studio_id", [None])[0], int(after)))
        if parts == ["sync", "mutations"] and method == "POST":
            data = self.body()
            result = mutate(store, KINDS, data)
            if data.get("collection") == "devices" and data.get("method") == "DELETE":
                self.server.printers.forget(data["record_id"])
            return self.reply(200, result)
        if parts[:1] == ["sharing"]:
            if self.server.demo or self.headers.get("X-Lab-Gateway") or not self.server.sharing:
                raise Missing()
            return self.server.sharing.admin(self, parts[1:])
        if parts[:1] == ["spool-designs"] and method == "GET":
            from . import reusable_spools as spools
            if len(parts) == 1:
                return self.reply(200, {"designs": [spools.design(k) for k in spools.STYLES],
                                        "can_prepare": bool(bambu_executable())})
            if len(parts) == 3 and parts[1] in spools.STYLES:
                style, view = parts[1:]
                if view == "kit":
                    return self.reply(200, spools.kit(style), "application/zip", f"Lab-{style}-R2-spool.zip")
                if view == "lock-test":
                    return self.reply(200, spools.model_file(style, view), "model/stl", f"Lab-{style}-R2-lock-test.stl")
                if view in ("assembled", "exploded"):
                    return self.reply(200, spools.model_file(style, view), "model/stl")
            raise Missing()
        if parts[:1] == ["print-queue"] and method == "GET":
            from .studio_queue import route
            return route(self, parts[1:], params)
        if parts[:1] == ["design"]:
            from .object_design import route
            return route(self, parts[1:], method)
        if parts[:1] == ["surfaces"]:
            from .surface_api import route
            return route(self, parts[1:], method, params)
        if len(parts)>=3 and parts[0]=="devices" and parts[2]=="queue" and re.fullmatch(r"[1-9][0-9]{0,17}",parts[1]):
            from .queue_api import route
            return route(self,int(parts[1]),parts[3:],method,params)
        if parts == ["printer-status"] and method == "GET":
            return self.reply(200, self.server.printers.all())
        if (len(parts) == 3 and parts[0] == "devices" and re.fullmatch(r"[1-9][0-9]{0,17}", parts[1])):
            item = int(parts[1])
            links = self.server.printers
            if parts[2] == "ams-match" and method == "POST":
                return self.reply(200, links.confirm(item, self.body()))
            if parts[2] == "connection":
                if method == "GET":
                    return self.reply(200, links.status(item))
                if method == "POST":
                    return self.reply(200, links.pair(item, self.body()))
                if method == "DELETE":
                    # Require a same-origin JSON request for this credential-changing operation.
                    self.body()
                    links.device(item)
                    links.forget(item)
                    return self.reply(204)
            if parts[2] == "job-control" and method == "POST":
                return self.reply(200, links.control(item, self.body()))
        if parts == ["process-presets"] and method == "GET":
            from .print_profiles import preset_choices
            return self.reply(200, preset_choices())
        if parts == ["slicer"]:
            from .slicer import installed_slicer, open_swatch

            if self.server.demo:
                if method == "GET":
                    return self.reply(200, {"name": None})
                return self.reply(403, {"error": "Download the demo file to open it in a slicer."})
            if method == "GET":
                return self.reply(200, {"name": installed_slicer()[1]})
            if method == "POST":
                return self.reply(200, open_swatch(store, self.body(4*((MAX_MODEL+2)//3)+4096)))
        if parts == ["custom-swatches"]:
            if method == "GET":
                return self.reply(200, store.custom_swatches())
            if method == "POST":
                from .custom_swatches import MAX_FILE
                return self.reply(201, store.register_custom_swatch(self.body(4 * ((MAX_FILE + 2) // 3) + 2048)))
        if parts == ["swatch-style"]:
            if method == "GET":
                return self.reply(200, store.swatch_style())
            if method == "PUT":
                return self.reply(200, store.save_swatch_style(self.body()))
        if parts == ["stand-style"]:
            if method == "GET":
                return self.reply(200, store.stand_style())
            if method == "PUT":
                return self.reply(200, store.save_stand_style(self.body()))
        if parts == ["previews", "stand"] and method == "POST":
            from .stands import stand_model
            model = stand_model(self.body(), store, preview=True)
            headers = [("X-Stand-Size", ",".join(f"{v:.2f}" for v in model.size))]
            if model.preview_radius:
                headers.append(("X-Stand-Preview-Radius", str(model.preview_radius)))
            return self.reply(200, model.mesh, "model/stl", headers=headers)
        if parts == ["previews", "swatch"] and method == "POST":
            from .swatches import export
            payload, mime, _ = export("swatch", self.body(), store, preview=True)
            return self.reply(200, payload, mime)
        if parts == ["previews", "markings"] and method == "POST":
            from .swatches import marking_previews
            return self.reply(200, marking_previews(self.body(), store))
        if parts == ["previews", "kit"] and method == "POST":
            from .swatches import kit_preview
            return self.reply(200, kit_preview(self.body(), store), "application/octet-stream")
        if parts == ["previews", "palette"] and method == "POST":
            from .palette_print import palette_preview
            return self.reply(200, palette_preview(self.body()), "model/stl")
        if parts == ["previews", "comparison"] and method == "POST":
            from .comparison import plate_preview
            return self.reply(200, plate_preview(self.body(), store), "model/stl")
        if parts and parts[0] == "exports" and method == "POST" and len(parts) == 2:
            from .swatches import export

            limit = 4*((MAX_MODEL+2)//3)+4096 if parts[1] == "model" else MAX_BODY
            payload, mime, name = export(parts[1], self.body(limit), store)
            return self.reply(200, payload, mime, name)
        if not parts or parts[0] not in KINDS:
            raise Missing()
        kind = parts[0]
        if len(parts) == 1:
            if method == "GET":
                rows = store.list(kind, params.get("q", [""])[0], params.get("material", [""])[0])
                if kind == "parts" and "min_quantity" in params:
                    try:
                        minimum = int(params["min_quantity"][0])
                        if minimum < 0:
                            raise ValueError()
                    except ValueError:
                        raise ValueError("Minimum quantity must be a nonnegative whole number.") from None
                    rows = [r for r in rows if r["quantity"] is not None and r["quantity"] >= minimum]
                return self.reply(200, rows)
            if method == "POST":
                return self.reply(201, store.save(kind, self.body()))
        if len(parts) >= 2 and re.fullmatch(r"[1-9][0-9]{0,17}", parts[1]):
            item = int(parts[1])
            if parts[2:] == ["photo"] and kind == "filaments" and method == "GET":
                return self.reply(200, store.photo(item), "image/jpeg")
            if kind == "filaments" and parts[2:3] == ["prints"]:
                if len(parts) == 3:
                    if method == "GET":
                        return self.reply(200, store.list_prints(item))
                    if method == "POST":
                        return self.reply(201, store.log_print(item, self.body()))
                elif re.fullmatch(r"[1-9][0-9]{0,17}", parts[3]):
                    print_id = int(parts[3])
                    if len(parts) == 4 and method == "DELETE":
                        store.remove_print(item, print_id)
                        return self.reply(204)
                    if parts[4:] == ["photo"] and method == "GET":
                        return self.reply(
                            200, store.print_photo(item, print_id), "image/jpeg"
                        )
            if len(parts) == 2 and method == "PUT":
                return self.reply(200, store.save(kind, self.body(), item))
            if len(parts) == 2 and method == "DELETE":
                store.remove(kind, item, int(params.get("version", ["0"])[0]))
                if kind == "devices":
                    self.server.printers.forget(item)
                return self.reply(204)
        raise Missing()

    def dispatch(self):
        try:
            # A daemon worker can outlive the listening socket during shutdown.
            # Retain a shared lease until its last database or pairing operation.
            try:
                lease = DatabaseLease(self.server.store.path)
            except BackupError as error:
                return self.reply(503, {"error": str(error)})
            with lease:
                if self.server.closing:
                    return self.reply(503, {"error": "Lab Studio is shutting down."})
                self.route()
        except (ValueError, UnicodeError) as exc:
            self.reply(400, {"error": str(exc)})
        except Missing:
            self.reply(404, {"error": "Studio item not found."})
        except StudioChanged as exc:
            self.reply(409, {"code": "studio_changed", "error": str(exc)})
        except Conflict as exc:
            self.reply(409, {"error": str(exc)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except Exception:
            logging.exception("Studio request failed")
            self.reply(500, {"error": "The studio could not complete this request."})

    do_GET = do_POST = do_PUT = do_DELETE = dispatch

    def log_message(self, fmt, *args):
        pass


class StudioServer(ThreadingHTTPServer):
    def __init__(self, server_address, RequestHandlerClass, bind_and_activate=True):
        # TCPServer calls server_close() even when binding the socket fails.
        self.closing = False
        self.design_lock = Lock()
        self.design_pools = {}
        super().__init__(server_address, RequestHandlerClass, bind_and_activate)

    def build_design(self, data, *, preview):
        from .object_design import build_design

        pool = None
        try:
            # An export may take minutes. Reserve an independent lane for editing.
            with self.design_lock:
                if self.closing:
                    raise ValueError("Lab Studio is shutting down.")
                pool = self.design_pools.get(preview)
                if pool is None:
                    pool = ProcessPoolExecutor(
                        max_workers=1, mp_context=multiprocessing.get_context("spawn")
                    )
                    self.design_pools[preview] = pool
                pending = pool.submit(build_design, self.store.path, data, preview)
            return pending.result()
        except BrokenProcessPool as exc:
            with self.design_lock:
                if pool is not None and self.design_pools.get(preview) is pool:
                    self.design_pools.pop(preview)
                    pool.shutdown(wait=False, cancel_futures=True)
            raise ValueError(
                "The geometry worker stopped. Try the design again."
            ) from exc

    def server_close(self):
        with self.design_lock:
            self.closing = True
            pools = tuple(self.design_pools.values())
            self.design_pools.clear()
        try:
            try:
                if getattr(self, "sharing", None):
                    self.sharing.close()
            finally:
                for pool in pools:
                    pool.shutdown(wait=False, cancel_futures=True)
                if hasattr(self, "printers"):
                    self.printers.close()
        finally:
            try:
                super().server_close()
            finally:
                if hasattr(self, "database_lease"):
                    self.database_lease.close()


def make_server(database, port, *, demo=False):
    server = StudioServer(("127.0.0.1", port), Handler)
    try:
        server.demo = demo
        server.database_lease = DatabaseLease(database)
        server.store = Store(database)
        server.printers = PrinterLinks(server.store, demo)
        server.sharing = None
        if not demo:
            from .sharing import Sharing
            server.sharing = Sharing(server)
    except Exception:
        server.server_close()
        raise
    return server
