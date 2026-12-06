"""Serialize the existing Studio printer scene on hosts that have Node.js."""

import json
import re
import shutil
import subprocess
from pathlib import Path


def printer_filename(name):
    return (re.sub(r"[^a-zA-Z0-9_-]", "-", name) or "printer") + ".glb"


def write_printer_model(target, printer, filaments, profiles, *, status=None):
    bundled_node = Path(__file__).resolve().parents[1] / "tools/bin/node"
    node = shutil.which(str(bundled_node)) or shutil.which("node")
    if node is None:
        raise ValueError("Install Node.js 22.12 or newer to export the printer GLB.")

    loaded = set(printer["loads"].values())
    filaments = [
        {key: row[key] for key in ("id", "profile_id", "color")}
        for row in filaments if row["id"] in loaded
    ]
    profile_ids = {row["profile_id"] for row in filaments}
    data = {
        "printer": {key: printer[key] for key in ("name", "model", "accessory", "loads")},
        "filaments": filaments,
        "profiles": {row["id"]: row for row in profiles if row["id"] in profile_ids},
    }
    if status is not None:
        report = status.get("report", {})
        export_report = {}
        if "first_ams_present" in report:
            export_report["first_ams_present"] = report["first_ams_present"]
        if "ams_slots" in report:
            export_report["ams_slots"] = {
                address: None if tray is None else {"color": tray.get("color")}
                for address, tray in report["ams_slots"].items()
            }
        data["status"] = {
            "connection": status.get("connection"),
            "report": export_report,
            "ams_matches": {
                slot: {"state": match.get("state")}
                for slot, match in status.get("ams_matches", {}).items()
            },
        }
    failure = "Could not export the portrait. Check that Node.js 22.12+ and the studio meshes are installed."
    try:
        result = subprocess.run(
            [node, str(Path(__file__).with_name("export_printer.mjs")), str(target)],
            input=json.dumps(data),
            text=True,
            capture_output=True,
            check=False,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ValueError(failure) from error
    if result.returncode:
        if "no studio portrait" in result.stderr:
            raise ValueError("This printer model has no studio portrait.")
        raise ValueError(failure)
