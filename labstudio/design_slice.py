"""Translate Bambu Studio's deposited object paths into layer-indexed canvas data."""

import json
import math
import struct
import sys
from array import array
from collections import defaultdict
from io import BytesIO
from threading import BoundedSemaphore
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from .plate_preview import arc_points
from .print_plate import number, read_plates, slice_project_report
from .print_profiles import bambu_executable

# Slicing is independent of the geometry-preview worker and printer queue.
slice_slot = BoundedSemaphore(1)
STRIDE = 9
MAX_SLICE_BYTES = 64 * 1024**2


def deposition(source, channels):
    """Read modal coordinates even during purge/travel so the next bead starts correctly."""
    x = y = z = extruder = 0.0
    relative = relative_e = False
    tool = next(iter(channels))
    width, height = 0.42, 0.2
    feature = b""
    layers, paths = [], array("f")
    bounds = [math.inf, math.inf, -math.inf, -math.inf]
    # The P1S records flush extrusion in G1 commands. The P2S firmware
    # handles the flush and leaves virtual, relative VG1 moves for the viewer.
    purge_kind = None
    tower_block = False
    amounts = {"purge": defaultdict(float), "tower": defaultdict(float)}
    for raw in source:
        line = raw.strip()
        if line.startswith(b";"):
            if line in (b"; FLUSH_START", b"; VFLUSH_START"):
                purge_kind = line
                amounts["purge"][tool] += 0
            elif line in (b"; FLUSH_END", b"; VFLUSH_END"):
                purge_kind = None
            elif purge_kind == b"; VFLUSH_START" and line.startswith(b";VG1 "):
                for word in line.partition(b" ")[2].partition(b";")[0].split():
                    if word.startswith(b"E"):
                        amounts["purge"][tool] += float(word[1:])
            elif line == b"; WIPE_TOWER_START":
                tower_block = True
            elif line == b"; WIPE_TOWER_END":
                tower_block = False
            elif line.startswith(b"; Z_HEIGHT:"):
                level = float(line.split(b":", 1)[1])
                layers.append({"z": level, "end": len(paths) // STRIDE, "tools": set()})
            elif line.startswith(b"; LINE_WIDTH:"):
                width = float(line.split(b":", 1)[1])
            elif line.startswith(b"; LAYER_HEIGHT:"):
                height = float(line.split(b":", 1)[1])
                if layers and height > 0:
                    # Later feature markers may override the bead height for individual paths.
                    layers[-1].setdefault("height", height)
            elif line.startswith(b"; FEATURE:"):
                feature = line.split(b":", 1)[1].strip().lower()
            continue
        words = line.partition(b";")[0].split()
        if not words:
            continue
        command = words[0]
        if command in (b"G90", b"G91"):
            relative = command == b"G91"
            continue
        if command in (b"M82", b"M83"):
            relative_e = command == b"M83"
            continue
        if command.startswith(b"T") and command[1:].isdigit():
            number = int(command[1:]) + 1
            if number in channels:
                tool = number
            continue
        if command not in (b"G0", b"G1", b"G2", b"G3", b"G92"):
            continue
        v = {
            word[:1]: float(word[1:])
            for word in words[1:]
            if word[:1] in (b"X", b"Y", b"Z", b"E", b"I", b"J")
        }
        if command == b"G92":
            x, y, z, extruder = (
                v.get(k, old)
                for k, old in zip((b"X", b"Y", b"Z", b"E"), (x, y, z, extruder))
            )
            continue
        nx, ny, nz = (
            old + v.get(k, 0.0) if relative else v.get(k, old)
            for k, old in zip((b"X", b"Y", b"Z"), (x, y, z))
        )
        feed = v.get(b"E", 0.0) if relative_e else v.get(b"E", extruder) - extruder
        extruder += feed
        arc = command in (b"G2", b"G3")
        planar = (x, y) != (nx, ny) or arc
        if purge_kind == b"; FLUSH_START":
            amounts["purge"][tool] += feed
        elif (
            not purge_kind
            and tower_block
            and feature in (b"prime tower", b"wipe tower")
            and planar
            and feed > 0
        ):
            amounts["tower"][tool] += feed
        if (
            not purge_kind
            and not tower_block
            and layers
            and feed > 0
            and feature not in (b"", b"custom", b"prime tower", b"wipe tower")
            and planar
        ):
            if arc and b"I" not in v and b"J" not in v:
                raise ValueError(
                    "This slice contains an unsupported arc. Open the project in your slicer."
                )
            points = (
                arc_points(
                    x, y, nx, ny, v.get(b"I", 0.0), v.get(b"J", 0.0), command == b"G2"
                )
                if arc
                else [(nx, ny)]
            )
            px, py, pz = x, y, z
            for i, (qx, qy) in enumerate(points, 1):
                qz = z + (nz - z) * i / len(points)
                paths.extend((px, py, pz, qx, qy, qz, width, height, tool))
                bounds = [
                    min(bounds[0], px, qx),
                    min(bounds[1], py, qy),
                    max(bounds[2], px, qx),
                    max(bounds[3], py, qy),
                ]
                px, py, pz = qx, qy, qz
            end = len(paths) // STRIDE
            if end > 1500000:
                raise ValueError(
                    "This slice is too detailed for the canvas. Open the 3MF in your slicer."
                )
            layers[-1]["end"] = end
            layers[-1]["tools"].add(tool)
        x, y, z = nx, ny, nz
    if not paths:
        raise ValueError("The slicer returned no object extrusion paths.")
    for layer in layers:
        layer["tools"] = sorted(layer["tools"])
    return layers, bounds, paths, amounts


def material_breakdown(lengths, channels, settings, report, has_tower=None):
    """Use native model weights and filament cross sections for marked auxiliary moves."""
    props = {}
    for key in ("filament_density", "filament_diameter"):
        props[key] = {i: number(v) for i, v in enumerate(settings.get(key, []), 1)}
    densities, diameters = props["filament_density"], props["filament_diameter"]
    model = {f["id"]: number(f.get("main_used_g")) for f in report.get("filaments", [])}
    changes = number(report.get("filament_change_times"))
    times = {
        name: seconds
        for name, raw in report.get("feature_type_times", {}).items()
        if (seconds := number(raw)) is not None and seconds > 0
    }
    rows = {}
    if channels.keys() <= model.keys() and all(model[i] is not None for i in channels):
        rows["model"] = {"grams": sum(model[i] for i in channels)}
        if all(densities.get(i) for i in channels):
            rows["model"]["volume"] = sum(
                model[i] * 1000 / densities[i] for i in channels
            )
    for role, usage in lengths.items():
        if not usage or not all(diameters.get(i) for i in usage):
            continue
        volumes = {
            i: max(0, length) * math.pi * (diameters[i] / 2) ** 2
            for i, length in usage.items()
        }
        rows[role] = {"volume": sum(volumes.values())}
        if all(densities.get(i) for i in usage):
            rows[role]["grams"] = sum(
                v * densities[i] / 1000 for i, v in volumes.items()
            )
    if changes == 0 and "purge" not in rows and not times.get("Flush"):
        rows["purge"] = {"grams": 0, "volume": 0}
    if has_tower is False and "tower" not in rows and not times.get("Prime tower"):
        rows["tower"] = {"grams": 0, "volume": 0}
    return {"use": rows, "changes": changes, "feature_seconds": times}


def design_placement(model):
    """The Design export is one assembly. Studio can turn and move it during slicing."""
    items = ET.parse(model).findall("{*}build/{*}item")
    if len(items) != 1:
        raise ValueError("Expected one design assembly on the sliced plate.")
    values = items[0].get("transform", "1 0 0 0 1 0 0 0 1 0 0 0").split()
    placement = [float(value) for value in values]
    if len(placement) != 12 or not all(math.isfinite(v) for v in placement):
        raise ValueError("The sliced plate contains an invalid assembly placement.")
    return placement


def preview_plate(blob, machine, reports=None):
    (plate,) = read_plates(blob, machine)
    channels = {c["id"]: c for c in plate["channels"]}
    with ZipFile(BytesIO(blob)) as archive:
        settings = (
            json.loads(archive.read("Metadata/project_settings.config"))
            if "Metadata/project_settings.config" in archive.namelist()
            else {}
        )
        nozzle = number(plate["nozzle"])
        configured = settings.get("nozzle_diameter")
        if not nozzle and isinstance(configured, list) and len(configured) == 1:
            nozzle = number(configured[0])
        # This is the sliced plate's footprint; a profile may enable a tower
        # without actually printing one on this plate.
        footprint = f"Metadata/plate_{plate['plate']}.json"
        objects = (
            json.loads(archive.read(footprint)).get("bbox_objects")
            if footprint in archive.namelist()
            else None
        )
        has_tower = (
            any(o.get("name") == "wipe_tower" for o in objects)
            if isinstance(objects, list)
            else None
        )
        # Lab's exported part labels retain the user's filament names.
        config = ET.fromstring(archive.read("Metadata/model_settings.config"))
        for part in config.iter("part"):
            meta = {m.get("key"): m.get("value", "") for m in part.findall("metadata")}
            channel = channels.get(int(meta.get("extruder", "0")))
            if channel and " · " in meta.get("name", ""):
                channel["name"] = meta["name"].split(" · ", 1)[1]
        member = archive.getinfo(f"Metadata/plate_{plate['plate']}.gcode")
        if member.file_size > 160 * 1024**2:
            raise ValueError(
                "This plate is too large for the canvas. Open the 3MF in your slicer."
            )
        with archive.open("3D/3dmodel.model") as model:
            placement = design_placement(model)
        with archive.open(member) as source:
            layers, bounds, paths, lengths = deposition(source, channels)
    header = json.dumps(
        {
            "layers": layers,
            "bounds": bounds,
            "placement": placement,
            "channels": list(channels.values()),
            "machine": machine,
            "nozzle_mm": nozzle,
            "seconds": plate["estimate_seconds"],
            "breakdown": material_breakdown(
                lengths,
                channels,
                settings,
                (reports or {}).get(plate["plate"], {}),
                has_tower,
            ),
        },
        allow_nan=False,
    ).encode()
    header += b" " * (-len(header) % 4)
    if 4 + len(header) + len(paths) * paths.itemsize > MAX_SLICE_BYTES:
        raise ValueError("This slice is too large for the canvas. Open the 3MF in your slicer.")
    if sys.byteorder != "little":
        paths.byteswap()
    return b"".join((struct.pack("<I", len(header)), header, paths.tobytes()))


def design_slice(server, data):
    if not bambu_executable():
        raise ValueError(
            "Install Bambu Studio on the Studio host to preview sliced layers."
        )
    machine = data.get("standard_machine")
    if data.get("print_profile_id"):
        profile = next(
            (
                p
                for p in server.store.list("preferences")
                if p["id"] == data["print_profile_id"]
            ),
            {},
        )
        machine = (profile.get("print_profile") or {}).get("machine")
    if machine not in ("P1S", "P2S"):
        raise ValueError("Choose a printer profile to slice this design.")
    if not slice_slot.acquire(blocking=False):
        raise ValueError("Another design is slicing. Try again when it finishes.")
    try:
        project, name = server.build_design(data, preview=False)
        _, sliced, reports = slice_project_report(project, name)
        return preview_plate(sliced, machine, reports)
    finally:
        slice_slot.release()
