"""Translate Bambu Studio's deposited object paths into layer-indexed canvas data."""

import json
import math
import shutil
import struct
import sys
from array import array
from collections import defaultdict
from io import BytesIO
from threading import BoundedSemaphore
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from . import orca_slice, purge_studio
from .plate_preview import arc_points
from .print_plate import number, read_plates, slice_project_report

# Slicing is independent of the geometry-preview worker and printer queue.
slice_slot = BoundedSemaphore(1)
STRIDE = 9


def deposition(source, channels, recovery_id=None, *, object_tools=None):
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
    active_object = None
    last_selected = event = None
    # Object deposition before PURGING FINISHED belongs to the slicer's
    # wiping pass only when it emits that closing marker for the tool/layer.
    pending_bead = defaultdict(float)
    for raw in source:
        line = raw.strip()
        if line.startswith(b";"):
            if line.startswith(b"; start printing object, unique label id:"):
                active_object = line.rsplit(b":", 1)[1].strip()
            elif line.startswith(b"; stop printing object, unique label id:"):
                active_object = None
            elif line == b"; PURGING FINISHED" and recovery_id is not None:
                marked = amounts.setdefault("recovery_wipe", defaultdict(float))
                marked[tool] += pending_bead[tool]
                pending_bead.clear()
            elif line in (b"; FLUSH_START", b"; VFLUSH_START"):
                purge_kind = line
                amounts["purge"][tool] += 0
            elif line in (b"; FLUSH_END", b"; VFLUSH_END"):
                purge_kind = None
            elif purge_kind == b"; VFLUSH_START" and line.startswith(b";VG1 "):
                for word in line.partition(b" ")[2].partition(b";")[0].split():
                    if word.startswith(b"E"):
                        length = float(word[1:])
                        amounts["purge"][tool] += length
                        if event is not None:
                            event["flush_mm"] += length
            elif line == b"; WIPE_TOWER_START":
                tower_block = True
            elif line == b"; WIPE_TOWER_END":
                tower_block = False
            elif line.startswith(b"; Z_HEIGHT:"):
                event = None
                pending_bead.clear()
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
                if last_selected != number:
                    event = None
                    pending_bead.clear()
                    if layers and last_selected is not None:
                        event = {"from": last_selected, "to": number, "flush_mm": 0.0}
                        layers[-1].setdefault("changes", []).append(event)
                tool = last_selected = number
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
            if event is not None:
                event["flush_mm"] += feed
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
            if recovery_id is not None and recovery_id == active_object:
                amounts.setdefault("bead", defaultdict(float))[tool] += feed
                pending_bead[tool] += feed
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
            start = len(paths) // STRIDE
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
            auxiliary = recovery_id is not None and recovery_id == active_object
            if auxiliary or any(tag in feature for tag in (b"support", b"brim", b"skirt", b"raft", b"tower")):
                runs = layers[-1].setdefault("unpaintable", [])
                if runs and runs[-1][1] == start:
                    runs[-1][1] = end
                else:
                    runs.append([start, end])
            elif object_tools is not None:
                object_tools.add(tool)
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


def _transform(element):
    values = element.get("transform", "1 0 0 0 1 0 0 0 1 0 0 0").split()
    transform = [float(value) for value in values]
    if len(transform) != 12 or not all(math.isfinite(v) for v in transform):
        raise ValueError("The sliced plate contains an invalid assembly placement.")
    return transform


def _rotate(vector, matrix):
    return [sum(value * matrix[axis * 3 + i] for axis, value in enumerate(vector)) for i in range(3)]


def design_placement(model, recovery_object_id=None, config=None):
    """Map Lab's original model coordinates to plate coordinates, including slicer recentering."""
    root = ET.parse(model).getroot()
    items = [item for item in root.findall("{*}build/{*}item") if item.get("objectid") != recovery_object_id]
    if len(items) != 1:
        raise ValueError("Expected one design assembly on the sliced plate.")
    item = items[0]
    placement = _transform(item)
    if config is None:
        return placement
    object_id = item.get("objectid")
    components = root.findall(f"{{*}}resources/{{*}}object[@id='{object_id}']/{{*}}components/{{*}}component")
    # Bambu centers each mesh on load. For a single-volume design it can move
    # that offset onto the build item. Multipart exports usually keep it on
    # each component instead. A registered component maps either case back to
    # the common source frame used by Lab's exported volumes.
    for component in components:
        part_id = component.get("objectid")
        part = config.find(f"object[@id='{object_id}']/part[@id='{part_id}']")
        if part is None:
            continue
        fields = {m.get("key"): m.get("value") for m in part.findall("metadata")}
        if not all("source_offset_" + axis in fields for axis in "xyz"):
            continue
        offset = [float(fields["source_offset_" + axis]) for axis in "xyz"]
        if not all(math.isfinite(v) for v in offset):
            raise ValueError("The sliced plate contains an invalid source offset.")
        local = _transform(component)
        shift = [a - b for a, b in zip(local[9:], _rotate(offset, local))]
        basis = [value for axis in range(0, 9, 3) for value in _rotate(local[axis:axis + 3], placement)]
        return basis + [a + b for a, b in zip(placement[9:], _rotate(shift, placement))]
    return placement


def preview_plate(blob, machine, reports=None, *, report_only=False):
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
        bead = purge_studio.bead_object(config)
        bead_id = bead.get("id") if bead is not None else None
        label = None
        if bead_id is not None:
            for instance in config.findall("plate/model_instance"):
                ids = {m.get("key"): m.get("value") for m in instance.findall("metadata")}
                if ids.get("object_id") == bead_id and ids.get("identify_id"):
                    label = ids["identify_id"].encode()
        assigned_tools = {}
        for obj in config.findall("object"):
            for part in obj.findall("part"):
                fields = {m.get("key"): m.get("value", "") for m in part.findall("metadata")}
                tool = int(fields.get("extruder", "0"))
                # Lab labels each exported mesh with the name of its assigned filament.
                if " · " in fields.get("name", "") and tool > 0:
                    name = fields["name"].rsplit(" · ", 1)[1]
                    if tool in channels:
                        channels[tool]["name"] = name
                    if obj is not bead:
                        assigned_tools[tool] = name
        report = (reports or {}).get(plate["plate"]) or orca_slice.statistics(archive, plate["plate"]) or {}
        member = archive.getinfo(f"Metadata/plate_{plate['plate']}.gcode")
        if member.file_size > 160 * 1024**2:
            raise ValueError(
                "This plate is too large for the canvas. Open the 3MF in your slicer."
            )
        with archive.open("3D/3dmodel.model") as model:
            placement = design_placement(model, bead_id, config)
        object_tools = set()
        with archive.open(member) as source:
            layers, bounds, paths, lengths = deposition(source, channels, label, object_tools=object_tools)
    meta = {
        "layers": layers,
        "bounds": bounds,
        "placement": placement,
        "purge_matrix": purge_studio.profile(settings),
        "has_bead": bead_id is not None,
        "unprinted_filaments": [name for tool, name in assigned_tools.items()
                                if tool not in object_tools],
        "channels": list(channels.values()),
        "machine": machine,
        "nozzle_mm": nozzle,
        "seconds": plate["estimate_seconds"],
        "slicer_warning": report.get("warning_message") if isinstance(report.get("warning_message"), str) else None,
        "breakdown": material_breakdown(
            lengths,
            channels,
            settings,
            report,
            has_tower,
        ),
    }
    if report_only:
        return {**meta, "layers": [
            {"layer": i, "z": layer["z"], "changes": layer.get("changes", [])}
            for i, layer in enumerate(layers, 1) if layer.get("changes")
        ], "layer_count": len(layers), "height_mm": max((layer["z"] for layer in layers), default=0.)}
    header = json.dumps(meta, allow_nan=False).encode()
    header += b" " * (-len(header) % 4)
    if sys.byteorder != "little":
        paths.byteswap()
    return b"".join((struct.pack("<I", len(header)), header, paths.tobytes()))


def design_slice(server, data, *, report_only=False):
    if not shutil.which("bambu-studio"):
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
        engine = data.get("slice_engine", "bambu")
        if engine not in ("bambu", "orca"):
            raise ValueError("Choose a supported slicing engine.")
        project, name = server.build_design({**data, "slice_engine": "bambu"}, preview=False)
        if engine == "orca":
            return preview_plate(orca_slice.run(project, sliced=True), machine, report_only=report_only)
        _, sliced, reports = slice_project_report(project, name)
        return preview_plate(sliced, machine, reports, report_only=report_only)
    finally:
        slice_slot.release()
