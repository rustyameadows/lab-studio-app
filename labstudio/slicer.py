"""Open a locally generated swatch in an installed slicer on the studio host."""

import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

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
    if data.get("kind") in ("palette", "stand", "model"):
        mesh, _, filename = export(data["kind"], data, store)
    elif "shapes" in data:
        mesh, _, filename = export("comparison", data, store)
    else:
        mesh, filename = single_swatch(store, data)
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
    try:
        if sys.platform == "darwin" and Path(executable).suffix == ".app":
            subprocess.run(["/usr/bin/open", "-a", executable, str(target)], check=True,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.Popen([executable, str(target)], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except (OSError, subprocess.CalledProcessError) as error:
        raise ValueError(f"Could not open {name}. Download the file and open it in your slicer.") from error
    return {"name": name}


def single_swatch(store, data):
    item = data.get("filament_id")
    house = store.swatch_style()
    if house["version"] != data.get("version"):
        raise ValueError("The swatch style changed. Refresh the bench before opening the slicer.")
    mesh, _, filename = export("swatch", {**house, "filament_id": item,
        **{key: data[key] for key in ("print_profile_id", "print_profile_version") if key in data},
        "mark_face":data.get("mark_face",house["mark_face"]), "mark_relief":data.get("mark_relief",house["mark_relief"]),
        "text_filament": data.get("text_filament", house["text_filament"])}, store)
    return mesh, filename
