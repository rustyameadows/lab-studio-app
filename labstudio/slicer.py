"""Open a locally generated swatch in an installed slicer on the studio host."""

import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from .markings import marking_fields
from .print_profiles import MACHINES
from .swatches import export

BAMBU_STUDIO_BUNDLES = ("BambuStudio.app", "Bambu Studio.app")


def mac_application(bundles):
    for root in (Path("/Applications"), Path.home() / "Applications"):
        for bundle in bundles:
            app = root / bundle
            if (app / "Contents" / "Info.plist").is_file():
                return app
    return None


def installed_slicer():
    if sys.platform == "darwin":
        for bundles, name in (
            (BAMBU_STUDIO_BUNDLES, "Bambu Studio"),
            (("OrcaSlicer.app", "Orca Slicer.app"), "OrcaSlicer"),
            (("PrusaSlicer.app", "Prusa Slicer.app"), "PrusaSlicer"),
        ):
            app = mac_application(bundles)
            if app:
                return str(app), name
    if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
        for binary, name in (("bambu-studio", "Bambu Studio"), ("orca-slicer", "OrcaSlicer"),
                             ("prusa-slicer", "PrusaSlicer")):
            executable = shutil.which(binary)
            if executable:
                return executable, name
    return None, None


def open_swatch(store, data):
    executable, name = installed_slicer()
    if not executable:
        raise ValueError("Download the file and open it in your slicer.")
    if (name == "Bambu Studio" and data.get("kind") in (None, "swatch", "comparison") and not data.get("portable")
            and data.get("print_profile_id") is None and data.get("standard_machine") is None):
        house = store.swatch_style()
        fields = marking_fields(data if "shapes" in data and ("fields" in data or "label" in data) else house)
        if fields and data.get("text_filament", house["text_filament"]) != "same":
            devices = [d for d in store.list("devices") if d["model"] in MACHINES]
            preferred = next((d for d in devices if d.get("accessory") == "ams-2-pro"), None)
            machine = preferred["model"] if preferred else (devices[0]["model"] if devices else "P2S")
            data = {**data, "standard_machine": machine}
    if data.get("kind") in ("palette", "stand", "model", "reusable-spool"):
        mesh, _, filename = export(data["kind"], data, store)
    elif "shapes" in data:
        mesh, _, filename = export("comparison", data, store)
    else:
        mesh, filename = single_swatch(store, data)
    return open_generated(mesh, filename)


def open_generated(mesh, filename):
    executable, name = installed_slicer()
    if not executable:
        raise ValueError("Download the file and open it in your slicer.")
    cache_dir = "Library/Caches" if sys.platform == "darwin" else ".cache"
    cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / cache_dir)
    folder = cache / "lab-studio-app" / "swatches" / hashlib.sha256(mesh).hexdigest()[:16]
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = folder / filename
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as temp:
        try:
            temp.write(mesh)
            temp.flush()
            os.replace(temp.name, target)
        finally:
            Path(temp.name).unlink(missing_ok=True)
    command = [executable, str(target)]
    streams = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        if sys.platform == "darwin" and Path(executable).suffix == ".app":
            subprocess.run(["/usr/bin/open", "-a", executable, str(target)], check=True, **streams)
        else:
            cgroup = Path("/proc/self/cgroup")
            manager = shutil.which("systemd-run") if cgroup.is_file() and "/lab-studio-desktop.service" in cgroup.read_text() else None
            if manager:
                # A new process session still belongs to the desktop service's cgroup.
                # Give the slicer its own lifetime, including any unsaved project edits.
                subprocess.run([manager, "--user", "--quiet", "--collect", "--property=Type=exec",
                                "--", *command], check=True, timeout=10, **streams)
            else:
                subprocess.Popen(command, start_new_session=True, **streams)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"Could not open {name}. Download the file and open it in your slicer.") from error
    return {"name": name}


def single_swatch(store, data):
    item = data.get("filament_id")
    house = store.swatch_style()
    if house["version"] != data.get("version"):
        raise ValueError("The swatch style changed. Refresh the bench before opening the slicer.")
    mesh, _, filename = export("swatch", {**house, "filament_id": item,
        **{key: data[key] for key in ("print_profile_id", "print_profile_version", "standard_machine") if key in data},
        "mark_face":data.get("mark_face",house["mark_face"]), "mark_relief":data.get("mark_relief",house["mark_relief"]),
        "text_filament": data.get("text_filament", house["text_filament"])}, store)
    return mesh, filename
