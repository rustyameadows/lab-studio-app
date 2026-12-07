"""One studio timeline for printer jobs and owner-recorded prints."""

import json
import re
import sqlite3
from contextlib import closing
from functools import lru_cache

from .plate_preview import plate_image
from .print_jobs import ACTIVE, PENDING, unpack
from .store import Missing

OPEN = ("queued", *PENDING, *ACTIVE)
DEMO_MODELS = {
    "Swatch stand": "stand",
    "Press-fit foot": "foot",
    "Cable clip": "clip",
    "Color reference tile": "tile",
    "Drawer pull": "pull",
    "Desk tray": "tray",
    "First fit check": "fit",
}


def printer_job(row, printers, demo):
    job = unpack(row)
    device = printers.get(row["device"])
    job["printer_id"] = row["device"]
    job["printer_name"] = (
        device["name"] if device else job.get("printer_name", "Removed printer")
    )
    if job["has_file"]:
        job["preview_url"] = f"/api/v1/print-queue/{job['id']}/preview"
    elif demo and job["name"] in DEMO_MODELS:
        job["preview_url"] = "/demo-print-" + DEMO_MODELS[job["name"]] + ".png"
    return job


def read(service, device_id=None, before=""):
    limit = 40
    cursor = (2**63 - 1, 2**63 - 1)
    if before:
        if not re.fullmatch(r"\d{1,18}\.-?\d{1,18}", before):
            raise ValueError("Invalid print history cursor.")
        cursor = tuple(map(int, before.split(".")))
    links = service.links
    with links.lock:
        printers = {r["id"]: r for r in service.store.list("devices")}
        if device_id is not None and device_id not in printers:
            raise Missing()
        statuses = {}
        for i, d in printers.items():
            if device_id is not None and device_id != i:
                continue
            status = links.get(i, d)
            if links.demo:
                service.seed_demo(d, status)
                service.observe(d, status["report"])
            statuses[i] = status
        with closing(service.store.connect()) as db:
            db.execute("BEGIN")
            args = (device_id,) if device_id else ()
            scope = " AND device=?" if device_id else ""
            open_states = "(" + ",".join("?" for _ in OPEN) + ")"
            rows = db.execute(
                f"SELECT * FROM print_jobs WHERE phase IN {open_states} AND device IS NOT NULL {scope} ORDER BY device,position,id",
                (*OPEN, *args),
            )
            current, waiting = [], []
            for row in rows:
                j = printer_job(row, printers, links.demo)
                if j["phase"] == "queued":
                    waiting.append(j)
                else:
                    service.live_job(j, statuses.get(row["device"], {}))
                    current.append(j)
            # Negative IDs distinguish manually logged prints from monitored jobs
            # even when several records share the same timestamp.
            union = f"""SELECT id AS key,cast(json_extract(body,'$.ended_at') AS INTEGER) AS at
                      FROM print_jobs WHERE phase NOT IN {open_states} {scope}"""
            if not device_id:
                union += (
                    " UNION ALL SELECT -id,unixepoch(printed_on) FROM filament_prints"
                )
            items = list(
                db.execute(
                    f"SELECT key,at FROM ({union}) WHERE (at,key)<(?,?) ORDER BY at DESC,key DESC LIMIT ?",
                    (*OPEN, *args, *cursor, limit + 1),
                )
            )
            keys = [r["key"] for r in items[:limit]]
            placeholders = ",".join("?" for _ in keys) or "NULL"
            history = {
                r["id"]: printer_job(r, printers, links.demo)
                for r in db.execute(
                    f"SELECT * FROM print_jobs WHERE id IN ({placeholders})", keys
                )
            }
            from .demo import SAMPLE_PRINT_MODELS

            for r in db.execute(
                f"""SELECT f.id, f.filament_id, f.name, f.printed_on,
                   f.photo IS NOT NULL AS has_photo,json_extract(r.body,'$.name') AS filament
                   FROM filament_prints f JOIN records r ON r.id=f.filament_id WHERE f.id IN ({placeholders})""",
                [-k for k in keys],
            ):
                model = (
                    SAMPLE_PRINT_MODELS.get((r["filament"], r["name"], r["printed_on"]))
                    if links.demo
                    else None
                )
                history[-r["id"]] = dict(
                    id=-r["id"],
                    phase="completed",
                    source="Manual",
                    name=r["name"],
                    printed_on=r["printed_on"],
                    filament=r["filament"],
                    printer_id=None,
                    printer_name="Printer unrecorded",
                    events=[],
                    preview_url=f"/api/v1/filaments/{r['filament_id']}/prints/{r['id']}/photo"
                    if r["has_photo"]
                    else f"/demo-print-{model}.png"
                    if model
                    else None,
                )
    return dict(
        printers=[
            dict(id=i, name=d["name"], model=d["model"]) for i, d in printers.items()
        ],
        status={
            i: {
                "connection": s["connection"],
                "ready": bool(s.get("start_token")),
                "demo_running": bool(links.demo and s.get("token")),
            }
            for i, s in statuses.items()
        },
        current=current,
        queue=waiting,
        history=[history[k] for k in keys],
        before=f"{items[limit - 1]['at']}.{keys[-1]}" if len(items) > limit else None,
    )


class ArchiveStream:
    """Expose a seekable SQLite BLOB to zipfile without loading a whole print."""

    def __init__(self, blob):
        self.read, self.seek, self.tell = blob.read, blob.seek, blob.tell

    def seekable(self):
        return True


@lru_cache(maxsize=48)
def cached_preview(database, digest, plate, channels):
    with closing(sqlite3.connect(database)) as db:
        saved = db.execute(
            "SELECT rowid FROM print_files WHERE digest=?", (digest,)
        ).fetchone()
        if not saved:
            return None
        with db.blobopen("print_files", "content", saved[0], readonly=True) as blob:
            return plate_image(ArchiveStream(blob), plate, dict(channels))


def preview(store, job):
    with closing(store.connect()) as db:
        row = db.execute(
            "SELECT file,body FROM print_jobs WHERE id=?", (job,)
        ).fetchone()
        if not row or not row["file"]:
            raise Missing()
        body = json.loads(row["body"])
    return cached_preview(
        str(store.path),
        row["file"],
        body["plate"],
        tuple((c["id"], c["color"]) for c in body["channels"]),
    )


def route(handler, path, params):
    if not path:
        printer = params.get("printer", [""])[0]
        if printer and not re.fullmatch(r"[1-9]\d{0,17}", printer):
            raise ValueError("Invalid printer.")
        return handler.reply(
            200,
            read(
                handler.server.printers.queue,
                int(printer) if printer else None,
                params.get("before", [""])[0],
            ),
        )
    if (
        len(path) == 2
        and path[1] == "preview"
        and re.fullmatch(r"[1-9]\d{0,17}", path[0])
    ):
        result = preview(handler.server.store, int(path[0]))
        if result:
            return handler.reply(200, result, "image/png")
        return handler.reply(204)
    raise Missing()
