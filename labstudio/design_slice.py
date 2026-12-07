"""Translate Bambu Studio's deposited object paths into layer-indexed canvas data."""

import json
import math
import shutil
import struct
import sys
from array import array
from io import BytesIO
from threading import BoundedSemaphore
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from .plate_preview import arc_points
from .print_plate import read_plates, slice_project

# Slicing is independent of the geometry-preview worker and printer queue.
slice_slot = BoundedSemaphore(1)
STRIDE = 9


def deposition(source, channels):
    """Read modal coordinates even during purge/travel so the next bead starts correctly."""
    x = y = z = extruder = 0.0
    relative = relative_e = False
    tool = next(iter(channels))
    width, height = 0.42, 0.2
    feature = b""
    layers, paths = [], array("f")
    bounds = [math.inf, math.inf, -math.inf, -math.inf]
    for raw in source:
        line = raw.strip()
        if line.startswith(b";"):
            if line.startswith(b"; Z_HEIGHT:"):
                level = float(line.split(b":", 1)[1])
                layers.append({"z": level, "end": len(paths) // STRIDE, "tools": set()})
            elif line.startswith(b"; LINE_WIDTH:"):
                width = float(line.split(b":", 1)[1])
            elif line.startswith(b"; LAYER_HEIGHT:"):
                height = float(line.split(b":", 1)[1])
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
        if (
            layers
            and feed > 0
            and feature not in (b"", b"custom", b"prime tower", b"wipe tower")
            and ((x, y) != (nx, ny) or arc)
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
    return layers, bounds, paths


def preview_plate(blob, machine):
    (plate,) = read_plates(blob, machine)
    channels = {c["id"]: c for c in plate["channels"]}
    with ZipFile(BytesIO(blob)) as archive:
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
        with archive.open(member) as source:
            layers, bounds, paths = deposition(source, channels)
    header = json.dumps(
        {
            "layers": layers,
            "bounds": bounds,
            "channels": list(channels.values()),
            "machine": machine,
            "seconds": plate["estimate_seconds"],
        },
        allow_nan=False,
    ).encode()
    header += b" " * (-len(header) % 4)
    if sys.byteorder != "little":
        paths.byteswap()
    return b"".join((struct.pack("<I", len(header)), header, paths.tobytes()))


def design_slice(server, data):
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
        project, name = server.build_design(data, preview=False)
        _, sliced, _ = slice_project(project, name)
        return preview_plate(sliced, machine)
    finally:
        slice_slot.release()
