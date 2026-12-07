"""Opt-in nearby sharing, controlled only through the loopback Studio interface."""

import hashlib
import json
import logging
import os
import socket
import sqlite3
import subprocess
from pathlib import Path
from threading import Event, RLock, Thread

from .nearby_gateway import Gateway
from .nearby_network import Advertisement, atomic_write, ethernet_lans, tls_identity
from .pairing import Grants, qr_image
from .store import Missing
from .sync import studio_identity

LOG = logging.getLogger(__name__)


class Sharing:
    def __init__(self, server):
        self.engine = server
        with server.store.transaction() as db:
            self.studio_id = studio_identity(db)
        state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state")
        database_key = hashlib.sha256(
            str(Path(server.store.path).resolve()).encode()
        ).hexdigest()[:16]
        self.folder = state / "lab-studio" / "sharing" / database_key / self.studio_id
        self.config = self.folder / "network.json"
        self.grants = Grants(self.folder)
        self.lock = RLock()
        self.done = Event()
        self.worker = self.gateway = self.ad = None
        self.address = self.pin = self.error = None
        self.interface = None
        self.port = 8767
        self.name = socket.gethostname().split(".")[0][:46] + " Studio"
        if self.config.exists():
            try:
                saved = json.loads(self.config.read_text())
                self.interface, self.port = saved["interface"], saved["port"]
                self.start_worker()
            except (OSError, ValueError, KeyError):
                self.error = "Choose the sharing network again."

    def start_worker(self):
        if self.worker is None:
            self.worker = Thread(target=self.monitor, name="studio-lan", daemon=True)
            self.worker.start()

    def monitor(self):
        while not self.done.is_set():
            with self.lock:
                if self.interface and not self.done.is_set():
                    self.reconcile()
            if self.done.wait(3):
                return

    def stop_gateway(self):
        if self.gateway:
            self.gateway.stop()
            self.gateway = None
        if self.ad:
            self.ad.close()
            self.ad = None
        self.address = self.pin = None

    def reconcile(self):
        try:
            address = ethernet_lans().get(self.interface)
            if address != self.address:
                self.stop_gateway()
            if not address:
                self.error = "Waiting for the selected network."
                return
            if self.ad and not self.ad.alive():
                self.ad.close()
                self.ad = None
            hostname = socket.gethostname().split(".")[0].lower() + ".local"
            if not self.ad:
                try:
                    self.ad = Advertisement(
                        self.interface, self.name, self.port, self.studio_id
                    )
                except (OSError, ImportError):
                    # The IP invite remains usable when Bonjour is unavailable.
                    self.ad = None
            if self.ad:
                hostname = self.ad.hostname
            if not self.gateway or hostname != self.hostname:
                if self.gateway:
                    self.gateway.stop()
                    self.gateway = None
                ctx, pin = tls_identity(self.folder, hostname, address)
                self.grants.bind_key(pin)
                gateway = Gateway(
                    (address, self.port),
                    ctx,
                    hostname,
                    self.engine.server_port,
                    self.studio_id,
                    self.grants,
                    pin,
                )
                self.gateway, self.hostname, self.address, self.pin = (
                    gateway,
                    hostname,
                    address,
                    pin,
                )
                Thread(
                    target=gateway.serve_forever,
                    kwargs={"poll_interval": 0.1},
                    daemon=True,
                ).start()
            self.error = (
                None if self.ad else "Bonjour is unavailable. Pair using Copy invite."
            )
        except (
            OSError,
            ValueError,
            ImportError,
            sqlite3.Error,
            subprocess.SubprocessError,
        ) as exc:
            self.stop_gateway()
            self.error = "Sharing could not start on this network. Check the network and sharing dependencies."
            LOG.warning("Nearby Studio listener unavailable (%s)", type(exc).__name__)

    def configure(self, enable, interface):
        if type(enable) is not bool:
            raise ValueError("Choose whether to allow nearby devices.")
        with self.lock:
            if enable:
                networks = ethernet_lans()
                if interface is None and len(networks) == 1:
                    interface = next(iter(networks))
                if interface not in networks:
                    raise ValueError("Choose a connected Wi-Fi or Ethernet network.")
                self.grants.prepare()
                if interface != self.interface:
                    self.stop_gateway()
                self.interface = interface
                atomic_write(
                    self.config,
                    json.dumps({"interface": interface, "port": self.port}).encode(),
                )
                self.reconcile()
                self.start_worker()
            else:
                self.config.unlink(missing_ok=True)
                self.interface = None
                self.stop_gateway()
                self.grants.clear_temporary()
                self.error = None

    def status(self):
        with self.lock:
            try:
                networks = ethernet_lans()
            except (OSError, ValueError, subprocess.SubprocessError):
                networks = {}
            return {
                "enabled": bool(self.interface),
                "listening": bool(self.gateway),
                "interface": self.interface,
                "networks": networks,
                "origin": self.origin,
                "name": self.name,
                "devices": self.grants.devices(),
                "discovery": bool(self.ad),
                "message": self.error,
            }

    @property
    def origin(self):
        return f"https://{self.address}:{self.port}" if self.gateway else None

    def admin(self, handler, parts):
        if not parts and handler.command == "GET":
            return handler.reply(200, self.status())
        if not parts and handler.command == "PUT":
            data = handler.body()
            self.configure(data.get("enabled"), data.get("interface"))
            return handler.reply(200, self.status())
        if parts == ["comparison"] and handler.command in ("GET", "POST"):
            data = handler.body() if handler.command == "POST" else None
            with self.lock:
                if not self.gateway:
                    if data is None:
                        return handler.reply(200, {"state": "closed"})
                    raise ValueError("Enable nearby sharing first.")
                with self.gateway.lock:
                    flow = self.gateway.comparison
                    if data is None:
                        result = flow.status()
                    elif data.get("action") == "open":
                        result = flow.open()
                    elif data.get("action") in ("approve", "cancel"):
                        result = flow.decide(
                            data.get("session"), data["action"] == "approve"
                        )
                    else:
                        raise ValueError("Choose a pairing action.")
            return handler.reply(200, result)
        if len(parts) == 2 and parts[0] == "invites" and handler.command == "GET":
            return handler.reply(200, {"pending": self.grants.pending(parts[1])})
        if parts == ["invites"] and handler.command == "POST":
            handler.body()
            with self.lock:
                if not self.gateway:
                    raise ValueError(
                        "Enable nearby sharing on a connected network first."
                    )
                uri, expires, reference = self.grants.invite(
                    self.studio_id, self.name, self.origin, self.pin
                )
                try:
                    qr = qr_image(uri)
                except ValueError:
                    qr = None
                return handler.reply(
                    201,
                    {
                        "invite": uri,
                        "expires_at": expires,
                        "qr": qr,
                        "reference": reference,
                    },
                )
        if len(parts) == 2 and parts[0] == "devices" and handler.command == "DELETE":
            handler.body()
            with self.lock:
                self.grants.revoke(parts[1])
            return handler.reply(204)
        raise Missing()

    def close(self):
        self.done.set()
        with self.lock:
            self.stop_gateway()
        if self.worker:
            self.worker.join()
