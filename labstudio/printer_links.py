"""Keep LAN credentials out of studio records, MCP results and demo databases."""

import json
import os
import secrets
import tempfile
import threading
import time
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path

from .queue_service import QueueService
from .printer_lan import LiveSession, credentials
from .store import Conflict, Missing, valid_revision


class PrinterLinks:
    def __init__(self, store, demo=False, factory=LiveSession):
        self.store, self.demo, self.factory = store, demo, factory
        self.folder = Path(str(store.path) + ".printer-links")
        self.lock = threading.RLock()
        self.sessions, self.pairing, self.samples = {}, {}, {}
        self.closed = False
        self.queue = QueueService(store, self)
        if not demo:
            for row in self.store.list("devices"):
                if self.file(row["id"]).is_file():
                    self.get(row["id"], row)

    def device(self, item):
        for row in self.store.list("devices"):
            if row["id"] == item:
                return row
        raise Missing()

    def file(self, item):
        return self.folder / f"{item}.json"

    def sample(self, row):
        item = row["id"]
        if item not in self.samples:
            self.samples[item] = {
                "state": "RUNNING" if row["model"] == "P2S" else "IDLE",
                "token": secrets.token_urlsafe(16),
            }
        sample = self.samples[item]
        if sample.get("tag") and sample["state"] == "RUNNING" and time.monotonic()-sample["since"] >= 14:
            sample.update(state="FINISH",token=secrets.token_urlsafe(16))
        active = sample["state"] in ("RUNNING","PAUSE")
        report = {
            "state": sample["state"],
            "nozzle_c": 216 if active else 24,
            "bed_c": 55 if active else 23,
        }
        if active:
            report.update(
                job="Swatch stand",
                progress=42,
                remaining_minutes=18,
                layer=34,
                total_layers=80,
            )
            if row.get("accessory"):
                report["ams_slots"] = {
                    "0:0": {"material": "PLA", "color": "#ACEAF4"},
                    "0:1": None,
                    "0:2": {"material": "PLA", "color": "#f5cb54"},
                    "0:3": None,
                }
        if row.get("accessory") and "ams_slots" not in report:
            report["ams_slots"] = {"0:0":{"material":"PLA","color":"#ACEAF4"}, "0:1":None,
                "0:2":{"material":"PLA","color":"#f5cb54"}, "0:3":None}
        if sample.get("tag"):
            progress = min(99,int((sample.get("paused_at",time.monotonic())-sample["since"])*100/14))
            report.update(job=sample["tag"],progress=100 if sample["state"]=="FINISH" else progress)
        return {
            "connection": "demo", "dispatch": True,
            "start_token": sample["token"] if not active else None,
            "report": report,
            "seen_at": datetime.now(timezone.utc).isoformat(),
            "controls": active,
            "action": {"RUNNING": "pause", "PAUSE": "resume"}.get(sample["state"]),
            "token": sample["token"] if active else None,
            "pending": None,
            "message": "",
        }

    def simulate_start(self,item,tag):
        self.samples[item] = dict(tag=tag,state="RUNNING",since=time.monotonic(),token=secrets.token_urlsafe(16))

    def get(self, item, row=None):
        with self.lock:
            if self.closed:
                raise Conflict("The studio’s printer monitor is shutting down.")
            row = row or self.device(item)
            if self.demo:
                return self.sample(row)
            if item not in self.sessions:
                try:
                    cfg = credentials(json.loads(self.file(item).read_text()))
                except FileNotFoundError:
                    return {"connection": "unpaired"}
                except (OSError, ValueError, TypeError):
                    return {"connection": "offline", "message": "Saved printer credentials could not be read. Re-pair this printer."}
                session = self.factory(cfg)
                self.queue.attach(item, session)
                self.sessions[item] = session
                try:
                    session.start()
                except RuntimeError:
                    self.sessions.pop(item)
                    session.close()
                    return {"connection": "offline", "message": "The printer monitor could not start. Try again shortly."}
            return self.sessions[item].snapshot()

    def status(self, item, row=None, filaments=None):
        from .ams_matching import matches
        row = row or self.device(item)
        status = self.get(item, row)
        if row.get("accessory") != "ams-2-pro" or status["connection"] not in ("live", "demo"):
            return status
        rows = self.store.list("filaments") if filaments is None else filaments
        return {**status, "device_version": row["version"], "recorded_loads": row["loads"], "ams_matches":
                matches(row, status, rows, self.store.ams_confirmations(item))}

    def all(self):
        rows = self.store.list("filaments")
        return {str(d["id"]): self.status(d["id"], d, rows) for d in self.store.list("devices")}

    def confirm(self, item, data):
        slot = data.get("slot")
        if slot not in ("ams1", "ams2", "ams3", "ams4") or not valid_revision(data.get("version")):
            raise ValueError("Choose an AMS slot and its current printer revision.")
        if "filament_id" not in data:
            raise ValueError("Choose a filament or explicitly clear an empty slot.")
        with self.lock:
            if not self.demo and item not in self.sessions:
                self.get(item)
            session = self.sessions.get(item)
            # Keep live evidence stable through the version-checked database update.
            with session.lock if session else nullcontext():
                observation = self.status(item).get("ams_matches", {}).get(slot)
                if not observation or not observation["observation"] or observation["observation"] != data.get("observation"):
                    raise Conflict("The AMS report changed or went offline. Review its latest contents.")
                spool = data["filament_id"]
                if (observation["state"] == "empty") != (spool is None):
                    raise ValueError("An occupied bay needs a filament. An empty bay can only be cleared.")
                self.store.confirm_ams(item, slot, spool, observation["observation"], data["version"])
                return self.device(item)

    def pair(self, item, data):
        if self.demo:
            raise ValueError("The demo uses simulated printers.")
        cfg = credentials(data)
        candidate = None
        try:
            with self.lock:
                if self.closed:
                    raise Conflict("The studio’s printer monitor is shutting down.")
                self.device(item)
                if item in self.pairing:
                    raise Conflict("Pairing is already in progress for this printer.")
                candidate = self.factory(cfg)
                self.pairing[item] = candidate
                try:
                    candidate.start()
                except RuntimeError as error:
                    raise ValueError("The printer monitor could not start. Try again shortly.") from error
            candidate.first.wait(15)
            with self.lock:
                self.device(item)
                if self.pairing.get(item) is not candidate:
                    raise Conflict("Pairing was cancelled.")
                status = candidate.snapshot()
                if status["connection"] != "live":
                    raise ValueError(
                        status.get("message")
                        or "Timed out waiting for the first printer status report."
                    )
                self.folder.mkdir(mode=0o700, exist_ok=True)
                with tempfile.NamedTemporaryFile(
                    dir=self.folder, mode="w", delete=False
                ) as file:
                    tmp = Path(file.name)
                    try:
                        json.dump(cfg, file)
                        file.flush()
                        os.fsync(file.fileno())
                        os.replace(tmp, self.file(item))
                    finally:
                        tmp.unlink(missing_ok=True)
                old = self.sessions.get(item)
                self.sessions[item] = candidate
                self.queue.attach(item,candidate)
                candidate.on_report(candidate.snapshot().get("report",{}))
                if old:
                    old.close()
                return status
        finally:
            if candidate is not None:
                with self.lock:
                    if self.pairing.get(item) is candidate:
                        self.pairing.pop(item)
                    if self.sessions.get(item) is not candidate:
                        candidate.close()

    def forget(self, item):
        with self.lock:
            if not self.demo:
                self.file(item).unlink(missing_ok=True)
            for mapping in (self.sessions, self.pairing):
                session = mapping.pop(item, None)
                if session:
                    session.close()
            self.samples.pop(item, None)

    def control(self, item, data):
        with self.lock:
            if self.closed:
                raise Conflict("The studio’s printer monitor is shutting down.")
            row = self.device(item)
            action, token = data.get("action"), data.get("token")
            if self.demo:
                status = self.sample(row)
                if not token or token != status["token"] or action != status["action"]:
                    raise Conflict("Read the current simulated printer state.")
                sample = self.samples[item]
                if sample.get("tag"):
                    if action == "pause":
                        sample["paused_at"] = time.monotonic()
                    else:
                        sample["since"] += time.monotonic()-sample.pop("paused_at",time.monotonic())
                self.samples[item] = {**sample,
                    "state": "PAUSE" if action == "pause" else "RUNNING",
                    "token": secrets.token_urlsafe(16),
                }
                status = self.sample(row)
                self.queue.observe(row,status["report"])
                return status
            self.get(item, row)
            if item not in self.sessions:
                raise Conflict("Pair this printer first.")
            return self.sessions[item].control(action, token)

    def close(self):
        with self.lock:
            self.closed = True
            for session in (*self.sessions.values(), *self.pairing.values()):
                session.close()
            self.sessions.clear()
            self.pairing.clear()
            self.samples.clear()
