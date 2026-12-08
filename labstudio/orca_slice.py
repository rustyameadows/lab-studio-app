"""Optional OrcaSlicer CLI adapter for generated Lab design projects."""
import json
import os
import shutil
import subprocess
import tempfile
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from .print_plate import MAX_FILE
from .purge_studio import SETTINGS


def executable():
    return shutil.which(os.environ.get("LAB_STUDIO_ORCA_SLICER") or "orca-slicer")


def compatible_project(project):
    """Translate two different preset representations in Bambu 2.9 and Orca 2.5."""
    out = BytesIO()
    with ZipFile(BytesIO(project)) as src, ZipFile(out, "w") as dst:
        settings = json.loads(src.read(SETTINGS))
        if settings.get("raft_first_layer_expansion") == "-1":
            if settings.get("raft_layers") not in (None, "0", 0):
                raise ValueError("This raft uses a Bambu-specific expansion. Choose Bambu Studio for this profile.")
            del settings["raft_first_layer_expansion"]
        if settings.get("ensure_vertical_shell_thickness") == "enabled":
            settings["ensure_vertical_shell_thickness"] = "ensure_all"
        for item in src.infolist():
            dst.writestr(item, json.dumps(settings) if item.filename == SETTINGS else src.read(item))
    return out.getvalue()


def run(project, *, sliced):
    binary = executable()
    if not binary:
        raise ValueError("Install OrcaSlicer 2.5.3 or newer on the Studio host.")
    with tempfile.TemporaryDirectory(prefix="lab-orca-design-") as tmp:
        folder = Path(tmp)
        source, target = folder / "design.3mf", folder / "plate.3mf"
        source.write_bytes(compatible_project(project))
        args = [binary, "--datadir", str(folder / "config"), "--allow-newer-file",
                "--outputdir", tmp]
        if sliced:
            args.extend(["--slice", "1", "--export-statistics"])
        try:
            proc = subprocess.run([*args, "--export-3mf", target.name, str(source)],
                                  cwd=tmp, env={**os.environ, "TMPDIR": tmp},
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError("OrcaSlicer could not finish preparing the plate.") from exc
        if proc.returncode or not target.is_file():
            raise ValueError("OrcaSlicer could not prepare this profile. Check the installed CLI version or choose Bambu Studio.")
        if target.stat().st_size > MAX_FILE:
            raise ValueError("The OrcaSlicer plate is too large for the canvas.")
        return target.read_bytes()


def statistics(archive, index):
    member = f"Metadata/plate_{index}.statistics.json"
    if member not in archive.namelist():
        return None
    data = json.loads(archive.read(member))
    if data.get("version") != 1:
        return None
    summary = data["summary"]
    return {
        "filament_change_times": summary["filament_changes"],
        "feature_type_times": {key: f["time"] for key, f in summary["features"].items()},
        "filaments": [
            {"id": f["id"], "main_used_g": f["model"]["weight"] + f["support"]["weight"]}
            for f in summary["filaments"]
        ],
    }
