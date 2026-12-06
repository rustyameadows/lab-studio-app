"""Durable per-device queue and observed print runs."""

import hashlib
import json
import time
from contextlib import closing, contextmanager

from .print_plate import read_plates
from .store import Conflict, Missing

ACTIVE = ("printing", "paused", "preparing")
PENDING = ("uploading", "sent")
STATES = {
    "RUNNING": "printing",
    "PAUSE": "paused",
    "PAUSED": "paused",
    "PREPARE": "preparing",
    "SLICING": "preparing",
    "FINISH": "completed",
    "FAILED": "failed",
    "CANCELLED": "canceled",
    "CANCELED": "canceled",
}


def init(db):
    db.execute(
        "CREATE TABLE IF NOT EXISTS print_files (digest TEXT PRIMARY KEY, content BLOB NOT NULL)"
    )
    db.execute("""CREATE TABLE IF NOT EXISTS print_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT,
        device INTEGER REFERENCES records(id) ON DELETE SET NULL, phase TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, body TEXT NOT NULL,
        file TEXT REFERENCES print_files(digest))""")
    db.execute(
        "CREATE INDEX IF NOT EXISTS printer_jobs ON print_jobs(device,phase,position)"
    )
    # The FK clears on removal. Preserve the device label and retire its open jobs.
    db.execute("""CREATE TRIGGER IF NOT EXISTS archive_removed_printer BEFORE DELETE ON records
      WHEN OLD.kind='devices' BEGIN
        UPDATE print_jobs SET body=json_set(body,'$.printer_name',json_extract(OLD.body,'$.name'))
          WHERE device=OLD.id;
        UPDATE print_jobs SET body=json_set(body,'$.ended_at',unixepoch(),'$.partial',json('true'),
          '$.events', json_insert(json_extract(body,'$.events'),'$[#]',json_object('at',unixepoch(),
          'state',CASE WHEN phase='queued' THEN 'canceled' ELSE 'unknown' END))),
          phase=CASE WHEN phase='queued' THEN 'canceled' ELSE 'unknown' END, version=version+1
          WHERE device=OLD.id AND phase IN ('queued','sent','uploading','printing','preparing','paused');
      END""")


def unpack(row):
    return dict(
        json.loads(row["body"]),
        id=row["id"],
        phase=row["phase"],
        version=row["version"],
        has_file=bool(row["file"]),
    )


def transition(db, row, phase, when, **changes):
    data = json.loads(row["body"])
    if row["phase"] != phase:
        data["events"].append({"at": when, "state": phase})
    data.update(changes)
    db.execute(
        "UPDATE print_jobs SET phase=?,body=?,version=version+1 WHERE id=?",
        (phase, json.dumps(data), row["id"]),
    )


class PrintJobs:
    def __init__(self, store):
        self.store = store

    @contextmanager
    def write(self):
        with closing(self.store.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    def add(self, device, filename, blob, stats=None):
        plates = read_plates(blob, device["model"])
        digest = hashlib.sha256(blob).hexdigest()
        now = int(time.time())
        with self.write() as db:
            db.execute("INSERT OR IGNORE INTO print_files VALUES(?,?)", (digest, blob))
            pos = db.execute(
                "SELECT COALESCE(MAX(position),0) FROM print_jobs WHERE device=? AND phase='queued'",
                (device["id"],),
            ).fetchone()[0]
            ids = []
            for i, plate in enumerate(plates, 1):
                for ch in plate["channels"]:
                    estimate = (stats or {}).get(plate["plate"], {}).get(ch["id"])
                    if estimate is not None:
                        ch["model_grams"] = estimate
                data = dict(
                    plate,
                    source="Lab Studio",
                    filename=filename[:180],
                    events=[{"at": now, "state": "queued"}],
                )
                ids.append(
                    db.execute(
                        "INSERT INTO print_jobs(device,phase,position,body,file) VALUES(?,'queued',?,?,?)",
                        (device["id"], pos + i, json.dumps(data), digest),
                    ).lastrowid
                )
        return ids

    def view(self, device, before=None):
        with closing(self.store.connect()) as db:
            db.execute("BEGIN")
            rows = db.execute(
                "SELECT * FROM print_jobs WHERE device=? AND phase IN ('queued','uploading','sent','printing','paused','preparing') ORDER BY position,id",
                (device,),
            )
            active, queue = [], []
            for row in rows:
                (queue if row["phase"] == "queued" else active).append(unpack(row))
            boundary = (2**63 - 1, 2**63 - 1)
            if before:
                last = db.execute(
                    "SELECT json_extract(body,'$.ended_at'),id FROM print_jobs WHERE device=? AND id=?",
                    (device, before),
                ).fetchone()
                if last and last[0] is not None:
                    boundary = tuple(last)
            history = [
                unpack(r)
                for r in db.execute(
                    """SELECT * FROM print_jobs WHERE device=?
                AND phase NOT IN ('queued','uploading','sent','printing','paused','preparing') AND (json_extract(body,'$.ended_at'),id)<(?,?)
                ORDER BY json_extract(body,'$.ended_at') DESC,id DESC LIMIT 51""",
                    (device, *boundary),
                )
            ]
        return dict(
            current=active, queue=queue, history=history[:50], more=len(history) > 50
        )

    @staticmethod
    def row(db, device, job, version):
        r = db.execute(
            "SELECT * FROM print_jobs WHERE device=? AND id=?", (device, job)
        ).fetchone()
        if not r:
            raise Missing()
        if type(version) is not int or r["version"] != version:
            raise Conflict("This job changed. Refresh the queue.")
        return r

    def edit(self, device, job, version, action):
        with self.write() as db:
            row = self.row(db, device, job, version)
            if row["phase"] != "queued":
                raise Conflict("Only a waiting job can be moved or removed.")
            if action == "remove":
                db.execute("DELETE FROM print_jobs WHERE id=?", (job,))
                db.execute(
                    "DELETE FROM print_files WHERE digest=? AND NOT EXISTS(SELECT 1 FROM print_jobs WHERE file=?)",
                    (row["file"], row["file"]),
                )
            elif action == "next":
                pos = db.execute(
                    "SELECT MIN(position) FROM print_jobs WHERE device=? AND phase='queued'",
                    (device,),
                ).fetchone()[0]
                db.execute(
                    "UPDATE print_jobs SET position=?,version=version+1 WHERE id=?",
                    (pos - 1, job),
                )
            else:
                raise ValueError("Choose a queue action.")

    def reserve(self, device, job, version, mapping, snapshot, tag):
        now = int(time.time())
        with self.write() as db:
            row = self.row(db, device, job, version)
            first = db.execute(
                "SELECT id FROM print_jobs WHERE device=? AND phase='queued' ORDER BY position,id LIMIT 1",
                (device,),
            ).fetchone()
            busy = db.execute(
                "SELECT 1 FROM print_jobs WHERE device=? AND phase IN ('uploading','sent','printing','preparing','paused')",
                (device,),
            ).fetchone()
            if busy or not first or first[0] != job:
                raise Conflict("Only the next plate on an idle printer can start.")
            transition(
                db,
                row,
                "uploading",
                now,
                mapping=mapping,
                loads=snapshot,
                dispatch_at=now,
                dispatch_name=tag,
            )
            if row["file"]:
                return db.execute(
                    "SELECT content FROM print_files WHERE digest=?", (row["file"],)
                ).fetchone()[0]

    def dispatch_state(self, device, job, expected, phase, **details):
        with self.write() as db:
            row = db.execute(
                "SELECT * FROM print_jobs WHERE device=? AND id=? AND phase=?",
                (device, job, expected),
            ).fetchone()
            if row:
                transition(db, row, phase, int(time.time()), **details)
            return row is not None

    def observe(self, device, report, snapshot, now=None, joined=False):
        now = int(time.time()) if now is None else now
        raw = report.get("state")
        phase = STATES.get(raw)
        if not phase and raw != "IDLE":
            return
        tray = report.get("active_tray")
        active_slot = (
            "rear"
            if tray == "254"
            else "ams" + str(int(tray) + 1)
            if tray in ("0", "1", "2", "3")
            else None
        )
        if phase not in ACTIVE or active_slot not in snapshot:
            active_slot = None
        title = report.get("job") or ""
        identity = report.get("task_key") or ""
        with self.write() as db:
            rows = list(
                db.execute(
                    "SELECT * FROM print_jobs WHERE device=? AND phase IN ('uploading','sent','printing','paused','preparing') ORDER BY id DESC",
                    (device,),
                )
            )
            row = next((r for r in rows if r["phase"] in ACTIVE), None)
            pending = next((r for r in rows if r["phase"] == "sent"), None)
            # A Lab dispatch carries a job-specific filename/subtask. Never claim
            # an unrelated external print simply because it started at the same time.
            tag = json.loads(pending["body"])["dispatch_name"] if pending else None
            matched = tag and (
                title == tag or report.get("job_file") == tag + ".gcode.3mf"
            )
            previous = json.loads(row["body"]) if row else {}
            if identity and previous.get("task_key"):
                changed = identity != previous["task_key"]
            else:
                changed = (
                    title
                    and previous.get("reported_name")
                    and title != previous["reported_name"]
                )
            # Status deltas can report RUNNING first and identify the file later.
            # Fold that provisional observation into the confirmed Lab dispatch.
            if matched and row and not previous.get("reported_name") and not changed:
                queued = json.loads(pending["body"])
                if previous["started_at"] >= queued["dispatch_at"]:
                    queued.update(
                        {
                            k: previous[k]
                            for k in (
                                "started_at",
                                "last_seen",
                                "partial",
                                "observed_slots",
                                "load_changes",
                            )
                            if k in previous
                        }
                    )
                    queued["events"].extend(previous["events"])
                    db.execute("DELETE FROM print_jobs WHERE id=?", (row["id"],))
                    db.execute(
                        "UPDATE print_jobs SET phase=?,body=? WHERE id=?",
                        (row["phase"], json.dumps(queued), pending["id"]),
                    )
                    pending = db.execute(
                        "SELECT * FROM print_jobs WHERE id=?", (pending["id"],)
                    ).fetchone()
                    row = None
            if row and (raw == "IDLE" or changed or matched):
                transition(
                    db,
                    row,
                    "unknown",
                    now,
                    ended_at=previous.get("last_seen", now),
                    partial=True,
                )
                row = None
            if matched and phase:
                row = pending
                previous = json.loads(row["body"])
            if not row:
                if phase not in ACTIVE:
                    return
                body = dict(
                    name=title or "Printer job",
                    source="External",
                    events=[{"at": now, "state": phase}],
                    reported_name=title,
                    task_key=identity,
                    started_at=now,
                    last_seen=now,
                    partial=bool(joined or report.get("progress") or phase == "paused"),
                    loads=snapshot,
                    progress=report.get("progress"),
                    observed_slots={active_slot: snapshot[active_slot]}
                    if active_slot
                    else {},
                )
                db.execute(
                    "INSERT INTO print_jobs(device,phase,body) VALUES(?,?,?)",
                    (device, phase, json.dumps(body)),
                )
                return
            progress = report.get("progress")
            if (
                phase == row["phase"]
                and previous.get("reported_name") == title
                and previous.get("task_key") == identity
                and now - previous.get("last_seen", 0) < 30
                and previous.get("latest_loads", previous.get("loads")) == snapshot
                and (
                    not active_slot
                    or previous.get("observed_slots", {}).get(active_slot)
                    == snapshot[active_slot]
                )
            ):
                return
            updates = dict(
                last_seen=now, reported_name=title, task_key=identity, progress=progress
            )
            if active_slot:
                updates["observed_slots"] = {
                    **previous.get("observed_slots", {}),
                    active_slot: snapshot[active_slot],
                }
            if phase == "failed" and report.get("error_code"):
                updates["error_code"] = report["error_code"]
            if (
                title
                and previous["source"] == "External"
                and title != previous.get("reported_name")
            ):
                updates["name"] = title
            if previous.get("latest_loads", previous.get("loads")) != snapshot:
                updates["latest_loads"] = snapshot
                changes = previous.get("load_changes", [])
                updates["load_changes"] = (changes + [{"at": now, "loads": snapshot}])[
                    -128:
                ]
            if previous.get("last_seen") and now - previous["last_seen"] > 90:
                updates["partial"] = True
            if row["phase"] == "sent":
                updates.update(
                    started_at=now, partial=bool(progress) or phase not in ACTIVE
                )
            if phase not in ACTIVE:
                updates["ended_at"] = now
            if phase:
                transition(db, row, phase, now, **updates)
