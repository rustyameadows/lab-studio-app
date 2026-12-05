"""Open a locally generated swatch in an installed slicer on the studio host."""

import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from .store import Missing
from .swatches import export, label_text


def installed_slicer():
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
    if "shapes" in data:
        mesh, _, filename = export("comparison", data, store)
    else:
        mesh, filename = single_swatch(store, data)
    cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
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
        subprocess.Popen([executable, str(target)], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError as error:
        raise ValueError(f"Could not open {name}. Download the file and open it in your slicer.") from error
    return {"name": name}


def single_swatch(store, data):
    item = data.get("filament_id")
    if type(item) is not int or item < 0:
        raise ValueError("Choose a library swatch.")
    if item and not any(r["id"] == item for r in store.list("filaments")):
        raise Missing()
    label = label_text({"id": item}) if item else "SAMPLE"
    house = store.swatch_style()
    if house["version"] != data.get("version"):
        raise ValueError("The swatch style changed. Refresh the bench before opening the slicer.")
    mesh, _, _ = export("swatch", {**house, "text": label}, store)
    return mesh, f"{label}-{house['style']}.stl"
