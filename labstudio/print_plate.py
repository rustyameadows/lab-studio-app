"""Read plate identity and slicer estimates from a Bambu-compatible sliced 3MF."""

import io
import json
import math
import re
import zipfile
from xml.etree import ElementTree as ET

MAX_FILE = 96 * 1024 * 1024


def number(value):
    try:
        result = float(value)
        return result if math.isfinite(result) and result >= 0 else None
    except (TypeError, ValueError):
        return None


def read_plates(blob, model):
    if not blob or len(blob) > MAX_FILE:
        raise ValueError("Choose a sliced 3MF up to 96 MiB.")
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            members = archive.infolist()
            if len(members) > 4000 or len({m.filename for m in members}) != len(
                members
            ):
                raise ValueError("Invalid sliced plate archive.")

            def metadata(name):
                if archive.getinfo(name).file_size > 4 * 1024 * 1024:
                    raise ValueError("Plate metadata is too large.")
                return archive.read(name)

            if "Metadata/slice_info.config" not in archive.namelist():
                raise ValueError(
                    "Slice the plate first, then export the sliced plate file (.gcode.3mf)."
                )
            spec = ET.fromstring(metadata("Metadata/slice_info.config"))
            settings = {}
            if "Metadata/project_settings.config" in archive.namelist():
                settings = json.loads(metadata("Metadata/project_settings.config"))
                if not isinstance(settings, dict):
                    raise ValueError("Invalid printer settings.")
            plates = []
            for plate in spec.findall("plate"):
                info = {v.get("key"): v.get("value") for v in plate.findall("metadata")}
                index = info.get("index", "")
                if not re.fullmatch(r"[1-9]\d{0,2}", index):
                    raise ValueError("Invalid plate number.")
                member = f"Metadata/plate_{index}.gcode"
                if member not in archive.namelist():
                    continue
                if not 0 < archive.getinfo(member).file_size <= 1024**3:
                    raise ValueError("Invalid plate toolpath size.")
                with archive.open(member) as src:
                    head = src.read(256 * 1024).decode("utf-8", "replace")
                tag = re.search(r"^;\s*printer_model\s*=\s*([^\r\n]+)", head, re.MULTILINE)
                models = [
                    v
                    for v in (
                        settings.get("printer_model"),
                        tag[1].strip() if tag else None,
                    )
                    if v
                ]
                machine_id = info.get("printer_model_id")
                if machine_id:
                    models.append(
                        {"C12": "Bambu Lab P1S", "N7": "Bambu Lab P2S"}.get(
                            machine_id, machine_id
                        )
                    )
                if (
                    model not in ("P1S", "P2S")
                    or not models
                    or any(v != "Bambu Lab " + model for v in models)
                ):
                    raise ValueError(
                        f"Export a plate sliced specifically for the {model}."
                    )
                if info.get("outside") in ("true", "1"):
                    raise ValueError(
                        "The slicer reports geometry outside the build plate."
                    )
                channels = []
                for fil in plate.findall("filament"):
                    fid = fil.get("id", "")
                    if not re.fullmatch(r"[1-9]\d?", fid) or int(fid) > 64:
                        raise ValueError("Invalid plate filament number.")
                    color = fil.get("color", "")
                    channels.append(
                        dict(
                            id=int(fid),
                            material=(fil.get("type") or "")[:32],
                            color=color[:7]
                            if re.fullmatch(r"#[\da-fA-F]{6}(?:[\da-fA-F]{2})?", color)
                            else None,
                            grams=number(fil.get("used_g")),
                        )
                    )
                if not channels or len({f["id"] for f in channels}) != len(channels):
                    raise ValueError("The sliced plate needs a filament list.")
                names = [
                    o.get("name", "")
                    for o in plate.findall("object")
                    if o.get("skipped") != "true"
                ]
                plates.append(
                    dict(
                        plate=int(index),
                        name=", ".join(dict.fromkeys(filter(None, names)))[:120]
                        or f"Plate {index}",
                        model=model,
                        nozzle=info.get("nozzle_diameters", "")[:24],
                        estimate_seconds=number(info.get("prediction")),
                        channels=sorted(channels, key=lambda f: f["id"]),
                    )
                )
            if (
                not plates
                or len(plates) > 64
                or len({p["plate"] for p in plates}) != len(plates)
            ):
                raise ValueError(
                    "Choose a project containing one or more distinct sliced plates."
                )
            return plates
    except (
        KeyError,
        zipfile.BadZipFile,
        ET.ParseError,
        RuntimeError,
        NotImplementedError,
        UnicodeError,
    ) as exc:
        raise ValueError(
            "Could not read the sliced 3MF. Export a sliced plate from your slicer."
        ) from exc


def prepare_swatch(store, device, data):
    """Slice an owned swatch with the selected printer's native project settings."""
    from .swatches import export

    if (
        type(data.get("house_version")) is not int
        or type(data.get("filament_id")) is not int
    ):
        raise ValueError("Choose a library filament and its current swatch style.")
    options = {
        key: data[key]
        for key in (
            "house_version",
            "filament_id",
            "print_profile_id",
            "print_profile_version",
        )
        if key in data
    }
    if options.get("print_profile_id") is None:
        options["standard_machine"] = device["model"]
    else:
        saved = next(
            (
                p
                for p in store.list("preferences")
                if p["id"] == options["print_profile_id"]
            ),
            {},
        )
        if (saved.get("print_profile") or {}).get("machine") != device["model"]:
            raise ValueError(
                "Choose a printer compatible with the selected print profile."
            )
    project, _, filename = export("swatch", options, store)
    return slice_project(project, filename)


def slice_project(project, filename, *, all_plates=False):
    name, blob, plates = slice_project_report(project, filename, all_plates=all_plates)
    stats = {
        plate_id: {
            f["id"]: number(f.get("main_used_g"))
            for f in plate.get("filaments", [])
            if "id" in f
        }
        for plate_id, plate in plates.items()
    }
    return name, blob, stats


def slice_project_report(project, filename, *, all_plates=False):
    """Keep the CLI report alongside its sliced plate for clients that inspect the slice."""
    import os
    import subprocess
    import tempfile
    from pathlib import Path

    from .print_profiles import bambu_executable

    executable = bambu_executable()
    if not executable:
        raise ValueError("Install Bambu Studio on the host, or import a sliced plate.")
    with tempfile.TemporaryDirectory(prefix="lab-queue-slice-") as temp:
        work = Path(temp)
        source, target = work / "source.3mf", work / "plate.gcode.3mf"
        source.write_bytes(project)
        try:
            result = subprocess.run(
                [
                    executable,
                    "--datadir",
                    str(work / "config"),
                    "--slice",
                    "0" if all_plates else "1",
                    "--export-3mf",
                    str(target),
                    str(source),
                ],
                cwd=work,
                env={**os.environ, "TMPDIR": str(work)},
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=240 if all_plates else 120,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError(
                "Bambu Studio could not finish slicing this project."
            ) from exc
        if result.returncode or not target.exists() or target.stat().st_size > MAX_FILE:
            raise ValueError(
                "Bambu Studio could not prepare this plate. Review the project in the slicer."
            )
        report = work / "result.json"
        plates = json.loads(report.read_text()).get("sliced_plates", []) if report.is_file() else []
        return filename[:-4] + ".gcode.3mf", target.read_bytes(), {
            plate.get("id", index): plate for index, plate in enumerate(plates, 1)
        }
