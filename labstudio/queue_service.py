"""Queue operations shared by the API, desktop and MCP."""

import json
import logging
import secrets
import time
from contextlib import closing

from .ams_matching import matches
from .print_jobs import ACTIVE, PrintJobs, transition
from .print_transfer import send_file
from .store import Conflict, Missing


def loaded_slots(store, device, status):
    library = {r["id"]: r for r in store.list("filaments")}
    observed = matches(
        device, status, list(library.values()), store.ams_confirmations(device["id"])
    )
    result = {}
    for slot in ["rear"] + (
        ["ams1", "ams2", "ams3", "ams4"]
        if device.get("accessory") == "ams-2-pro"
        else []
    ):
        match = observed.get(slot)
        fid = match["effective_id"] if match else device["loads"].get(slot)
        spool = library.get(fid)
        tray = None
        if slot.startswith("ams"):
            tray = (
                status.get("report", {})
                .get("ams_slots", {})
                .get("0:" + str(int(slot[-1]) - 1))
            )
        result[slot] = {
            "filament_id": fid,
            "name": spool["name"] if spool else None,
            "material": (tray or {}).get("material") or (spool or {}).get("material"),
            "color": (tray or {}).get("color") or (spool or {}).get("color"),
            "evidence": match["state"] if match else "recorded",
        }
    return result


def slot_mapping(channels, selected, loads):
    if not isinstance(selected, dict) or set(selected) != {
        str(c["id"]) for c in channels
    }:
        raise ValueError("Choose a filament source for every plate color.")
    slots = []
    for channel in channels:
        slot = selected[str(channel["id"])]
        if not isinstance(slot, str) or slot not in loads:
            raise ValueError("Choose an available filament source.")
        spool = loads[slot]
        if not spool["material"] or spool["evidence"] in ("unavailable", "empty"):
            raise Conflict("Load filament in the selected source before starting.")
        if (
            channel["material"]
            and channel["material"].casefold() != spool["material"].casefold()
        ):
            raise Conflict(
                "The selected source material differs from the sliced material."
            )
        slots.append(slot)
    if len(set(slots)) < len(slots) or ("rear" in slots and len(slots) > 1):
        raise ValueError("Use separate AMS bays for a multicolor plate.")
    # Slot index in the project is one-based and sliced plates can skip a color.
    mapping = [-1] * max(c["id"] for c in channels)
    for channel, slot in zip(channels, slots):
        if slot != "rear":
            mapping[channel["id"] - 1] = int(slot[-1]) - 1
    return mapping


class QueueService:
    def __init__(self, store, links):
        self.store, self.links = store, links
        self.jobs = PrintJobs(store)
        self.seen = {}
        self.seeded = set()

    def seed_demo(self, device, status):
        item = device["id"]
        if item in self.seeded or device["model"] not in ("P1S", "P2S"):
            return
        now = int(time.time())
        loads = loaded_slots(self.store, device, status)
        is_ams = device["accessory"] == "ams-2-pro"
        slot = "ams1" if is_ams else "rear"
        sample = loads[slot]
        channel = dict(
            id=1, material=sample["material"] or "PLA", color=sample["color"], grams=8.4
        )
        with self.jobs.write() as db:
            # This marker is a history entry; removing the demo's waiting plates
            # must not recreate them on the next visit or server restart.
            if not db.execute(
                "SELECT 1 FROM print_jobs WHERE device=?", (item,)
            ).fetchone():
                for pos, name in enumerate(
                    ("Color reference tile", "Drawer pull")
                    if is_ams
                    else ("Press-fit foot", "Cable clip"),
                    1,
                ):
                    spec = dict(
                        name=name,
                        source="Lab Studio",
                        model=device["model"],
                        nozzle="0.4",
                        plate=1,
                        channels=[channel],
                        estimate_seconds=1320 + pos * 120,
                        events=[dict(at=now, state="queued")],
                    )
                    db.execute(
                        "INSERT INTO print_jobs(device,phase,position,body) VALUES(?,'queued',?,?)",
                        (item, pos, json.dumps(spec)),
                    )
                end = now - 3600
                body = dict(
                    name="Desk tray" if is_ams else "First fit check",
                    source="External",
                    started_at=end - 1500,
                    ended_at=end,
                    loads=loads,
                    partial=False,
                    events=[
                        dict(at=end - 1500, state="printing"),
                        dict(at=end, state="completed"),
                    ],
                )
                db.execute(
                    "INSERT INTO print_jobs(device,phase,body) VALUES(?,'completed',?)",
                    (item, json.dumps(body)),
                )
        self.seeded.add(item)

    def observe(self, device, report):
        item = device["id"]
        key = tuple(
            report.get(k)
            for k in (
                "state",
                "job",
                "task_key",
                "job_file",
                "active_tray",
                "error_code",
            )
        )
        now = time.monotonic()
        old = self.seen.get(item)
        if old and old[0] == key:
            if key[0] in ("IDLE", "FINISH", "FAILED"):
                self.seen[item] = (key, now)
                return
            if now - old[1] < 30:
                return
        status = dict(connection="demo" if self.links.demo else "live", report=report)
        self.jobs.observe(
            item,
            report,
            loaded_slots(self.store, device, status),
            joined=(old is None or now - old[1] > 90) and key[0] != "PREPARE",
        )
        self.seen[item] = (key, now)

    def attach(self, item, session):
        def observe(report):
            try:
                with self.links.lock:
                    if self.links.sessions.get(item) is session:
                        self.observe(self.links.device(item), report)
            except Exception:
                logging.exception("Could not record printer activity")

        session.on_report = observe
        session.on_rejection = lambda job: self.jobs.dispatch_state(
            item, job, "sent", "rejected", ended_at=int(time.time())
        )

    @staticmethod
    def live_job(job, status):
        idle = status.get("connection") in ("demo", "live") and status.get(
            "report", {}
        ).get("state") in ("IDLE", "FINISH")
        if status.get("connection") in ("demo", "live") and job["phase"] in ACTIVE:
            report = status.get("report", {})
            job["remaining_minutes"] = report.get("remaining_minutes")
            job["progress"] = report.get("progress", job.get("progress"))
        job["can_resolve"] = bool(
            idle
            and job["phase"] in ("sent", "uploading")
            and time.time() - job["dispatch_at"] >= 120
        )

    def view(self, item, before=None):
        with self.links.lock:
            device = self.links.device(item)
            status = self.links.get(item, device)
            if self.links.demo:
                self.seed_demo(device, status)
                self.observe(device, status["report"])
            view = self.jobs.view(item, before)
            for job in view["current"]:
                self.live_job(job, status)
            return dict(
                view,
                connection=status["connection"],
                printer_state=status.get("report", {}).get("state"),
                start_token=status.get("start_token"),
                dispatch=status.get("dispatch", False),
                loads=loaded_slots(self.store, device, status),
                demo=self.links.demo,
                demo_token=status.get("token") if self.links.demo else None,
            )

    def artifact(self, item, job):
        with closing(self.store.connect()) as db:
            row = db.execute(
                "SELECT content FROM print_jobs JOIN print_files ON file=digest WHERE device=? AND id=?",
                (item, job),
            ).fetchone()
            if not row:
                raise Missing()
            return row[0]

    def start(self, item, job, data):
        if data.get("bed_clear") is not True:
            raise ValueError("Confirm the build plate is clear.")
        token = data.get("token")
        with self.links.lock:
            device = self.links.device(item)
            status = self.links.get(item)
            if not token or token != status.get("start_token"):
                raise Conflict(
                    "Starting requires a fresh idle printer with queue starts enabled."
                )
            queue = self.jobs.view(item)["queue"]
            if not queue or queue[0]["id"] != job:
                raise Conflict("The next plate has changed.")
            plate = queue[0]
            if plate["model"] != device["model"]:
                raise Conflict("The printer model has changed since queuing.")
            loads = loaded_slots(self.store, device, status)
            selected = data.get("mapping")
            mapping = slot_mapping(plate["channels"], selected, loads)
            tag = f"Lab-{job}-{secrets.token_hex(4)}"
            blob = self.jobs.reserve(
                item, job, data.get("version"), selected, loads, tag
            )
            if self.links.demo:
                self.jobs.dispatch_state(item, job, "uploading", "sent")
                self.links.simulate_start(item, tag)
                self.observe(device, self.links.get(item)["report"])
                return
            session = self.links.sessions[item]
        filename = tag + ".gcode.3mf"
        try:
            send_file(session.config, filename, blob)
        except Exception as exc:
            self.jobs.dispatch_state(item, job, "uploading", "queued")
            raise ValueError(
                "Plate upload failed. Check local file access, printer storage and the LAN connection."
            ) from exc
        with self.links.lock:
            current = self.links.device(item)
            latest = self.links.get(item)
            if (
                self.links.sessions.get(item) is not session
                or latest.get("start_token") != token
                or current["model"] != device["model"]
                or loaded_slots(self.store, current, latest) != loads
            ):
                self.jobs.dispatch_state(item, job, "uploading", "queued")
                raise Conflict(
                    "The printer or its loads changed during upload. Review the plate again."
                )
            packet = dict(
                command="project_file",
                param=f"Metadata/plate_{plate['plate']}.gcode",
                subtask_name=tag,
                url=("ftp:///" if device["model"] == "P2S" else "file:///sdcard/")
                + filename,
                project_id="0",
                profile_id="0",
                task_id="0",
                subtask_id="0",
                bed_type="auto",
                use_ams=any(v >= 0 for v in mapping),
                ams_mapping=mapping,
                bed_leveling=True,
                timelapse=False,
            )
            if not self.jobs.dispatch_state(item, job, "uploading", "sent"):
                raise Conflict("This dispatch was resolved during upload.")
            try:
                session.publish_plate(job, packet, token)
            except Conflict:
                self.jobs.dispatch_state(item, job, "sent", "queued")
                raise

    def resolve(self, item, job, version):
        view = self.view(item)
        pending = next(
            (
                j
                for j in view["current"]
                if j["id"] == job and j["phase"] in ("sent", "uploading")
            ),
            None,
        )
        if not pending or not pending["can_resolve"]:
            raise Conflict(
                "Wait for the printer to confirm the start. Check it is idle before resolving."
            )
        with self.jobs.write() as db:
            row = self.jobs.row(db, item, job, version)
            transition(
                db,
                row,
                "unknown",
                int(time.time()),
                ended_at=int(time.time()),
                partial=True,
            )
