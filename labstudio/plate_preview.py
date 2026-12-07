"""Small plate portraits from slicer thumbnails, 3MF solids, or sliced extrusion paths."""

import math
import posixpath
import re
import struct
import zipfile
import zlib
from collections import defaultdict
from xml.etree import ElementTree as ET

IDENTITY = (1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)
PNG = b"\x89PNG\r\n\x1a\n"
DEFAULT_COLOR = "#9fa7ac"


def project(p):
    x, y, z = p
    return (
        0.857 * x - 0.515 * y,
        -0.244 * x - 0.406 * y - 0.881 * z,
        -0.454 * x - 0.755 * y + 0.474 * z,
    )


def rgb(color):
    if not re.fullmatch(r"#[\da-fA-F]{6}", color or ""):
        color = DEFAULT_COLOR
    return tuple(int(color[i : i + 2], 16) for i in (1, 3, 5))


def portrait(faces, paths=()):
    """Orthographic, depth-tested raster with transparent margins."""
    if not faces and not paths:
        return None
    w, h = 300, 224
    points = [project(p) for a, b, c, color in faces for p in (a, b, c)]
    lines = [(project(a), project(b), col) for a, b, col in paths]
    bounds = points + [p for a, b, _ in lines for p in (a, b)]
    xs, ys = [p[0] for p in bounds], [p[1] for p in bounds]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    scale = min((w - 24) / max(0.1, x1 - x0), (h - 24) / max(0.1, y1 - y0))

    def screen(p):
        return (
            w / 2 + (p[0] - (x0 + x1) / 2) * scale,
            h / 2 + (p[1] - (y0 + y1) / 2) * scale,
            p[2],
        )

    pixels = bytearray(w * h * 4)
    depth = [-math.inf] * (w * h)

    def paint(x, y, z, col):
        i = y * w + x
        if z >= depth[i]:
            depth[i] = z
            pixels[4 * i : 4 * i + 4] = col

    budget = 5_000_000
    for i, (a, b, c, color) in enumerate(faces):
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = map(
            screen, points[i * 3 : i * 3 + 3]
        )
        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if abs(area) < 1e-8:
            continue
        u = [b[k] - a[k] for k in range(3)]
        v = [c[k] - a[k] for k in range(3)]
        nx, ny, nz = (
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        )
        length = math.hypot(nx, ny, nz) or 1
        light = 0.68 + 0.30 * (0.28 * nx - 0.47 * ny + 0.83 * nz) / length
        col = bytes([round(min(255, 12 + k * light)) for k in rgb(color)] + [255])
        xmin, xmax = math.floor(min(ax, bx, cx)), math.ceil(max(ax, bx, cx))
        ymin, ymax = math.floor(min(ay, by, cy)), math.ceil(max(ay, by, cy))
        budget -= (xmax - xmin) * (ymax - ymin)
        if budget < 0:
            raise ValueError("Preview raster limit")
        for y in range(ymin, ymax):
            for x in range(xmin, xmax):
                dx, dy = x + 0.5 - ax, y + 0.5 - ay
                s, t = (
                    (dx * (cy - ay) - dy * (cx - ax)) / area,
                    ((bx - ax) * dy - (by - ay) * dx) / area,
                )
                if s >= 0 and t >= 0 and s + t <= 1:
                    paint(x, y, az + s * (bz - az) + t * (cz - az), col)
    for a, b, color in lines:
        ax, ay, az = screen(a)
        bx, by, bz = screen(b)
        steps = max(1, math.ceil(max(abs(bx - ax), abs(by - ay))))
        col = bytes([round(10 + 0.88 * k) for k in rgb(color)] + [255])
        budget -= steps + 1
        if budget < 0:
            raise ValueError("Preview raster limit")
        for j in range(steps + 1):
            s = j / steps
            x, y = round(ax + (bx - ax) * s), round(ay + (by - ay) * s)
            paint(x, y, az + (bz - az) * s, col)

    def chunk(kind, body):
        return (
            struct.pack(">I", len(body))
            + kind
            + body
            + struct.pack(">I", zlib.crc32(kind + body))
        )

    scan = b"".join(b"\0" + pixels[y * w * 4 : (y + 1) * w * 4] for y in range(h))
    return (
        PNG
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(scan))
        + chunk(b"IEND", b"")
    )


def metadata(node):
    return {m.get("key"): m.get("value") for m in node.findall("metadata")}


def model_faces(archive, plate, channels):
    main = "3D/3dmodel.model"
    docs, faces = {}, []
    remaining = 32 * 1024**2

    def document(path):
        nonlocal remaining
        if path not in docs:
            remaining -= archive.getinfo(path).file_size
            if remaining < 0:
                raise ValueError("Large mesh")
            root = ET.fromstring(archive.read(path))
            for node in root.iter():
                node.tag = node.tag.rsplit("}", 1)[-1]
            docs[path] = (
                root,
                {n.get("id"): n for n in root.findall("resources/object")},
            )
        return docs[path]

    root, _ = document(main)
    selected = None
    colors = {}
    if "Metadata/model_settings.config" in archive.namelist():
        settings, _ = document("Metadata/model_settings.config")
        for obj in settings.findall("object"):
            parent = obj.get("id")
            colors[parent, None] = metadata(obj).get("extruder", "1")
            for part in obj.findall("part"):
                colors[parent, part.get("id")] = metadata(part).get(
                    "extruder", colors[parent, None]
                )
        for p in settings.findall("plate"):
            if metadata(p).get("plater_id") == str(plate):
                selected = {
                    (m.get("object_id"), m.get("instance_id", "0"))
                    for inst in p.findall("model_instance")
                    if (m := metadata(inst))
                }
                break
    if selected is None and (
        plate != 1
        or sum(
            bool(re.fullmatch(r"Metadata/plate_\d+\.gcode", n))
            for n in archive.namelist()
        )
        > 1
    ):
        return []

    def matrix(node):
        t = (
            tuple(map(float, node.get("transform", "").split()))
            if node.get("transform")
            else IDENTITY
        )
        if len(t) != 12 or not all(math.isfinite(v) for v in t):
            raise ValueError("Invalid matrix")
        return t

    instances = 0
    vertex_budget = 180000

    def emit(path, oid, parent, transforms, ancestors):
        nonlocal instances, vertex_budget
        instances += 1
        if instances > 2048:
            raise ValueError("Large assembly")
        key = (path, oid)
        if key in ancestors or len(ancestors) > 12:
            raise ValueError("Invalid assembly")
        _, objects = document(path)
        obj = objects[oid]
        for comp in obj.findall("components/component"):
            rel = next(
                (v for k, v in comp.attrib.items() if k.rsplit("}", 1)[-1] == "path"),
                "",
            )
            target = (
                posixpath.normpath(posixpath.join(posixpath.dirname(path), rel)).lstrip(
                    "/"
                )
                if rel
                else path
            )
            emit(
                target,
                comp.get("objectid"),
                parent,
                [matrix(comp), *transforms],
                ancestors | {key},
            )
        vertices = []
        verts = obj.findall("mesh/vertices/vertex")
        vertex_budget -= len(verts)
        if vertex_budget < 0:
            raise ValueError("Large assembly")
        for vertex in verts:
            p = tuple(float(vertex.attrib[k]) for k in ("x", "y", "z"))
            for t in transforms:
                p = tuple(
                    p[0] * t[i] + p[1] * t[3 + i] + p[2] * t[6 + i] + t[9 + i]
                    for i in range(3)
                )
            if not all(math.isfinite(v) and abs(v) < 1e7 for v in p):
                raise ValueError("Invalid point")
            vertices.append(p)
        color = channels.get(
            int(colors.get((parent, oid), colors.get((parent, None), 1))), DEFAULT_COLOR
        )
        for tri in obj.findall("mesh/triangles/triangle"):
            if len(faces) >= 65000:
                raise ValueError("Large mesh")
            faces.append(
                (*(vertices[int(tri.attrib[k])] for k in ("v1", "v2", "v3")), color)
            )

    counts = defaultdict(int)
    for item in root.findall("build/item"):
        oid = item.get("objectid")
        instance = counts[oid]
        counts[oid] += 1
        if item.get("printable", "1") != "0" and (
            selected is None or (oid, str(instance)) in selected
        ):
            emit(main, oid, oid, [matrix(item)], set())
    return faces


def arc_points(x, y, nx, ny, offset_x, offset_y, clockwise):
    cx, cy = x + offset_x, y + offset_y
    radius = math.hypot(offset_x, offset_y)
    if not radius:
        return [(nx, ny)]
    start = math.atan2(y - cy, x - cx)
    end = math.atan2(ny - cy, nx - cx)
    sweep = ((start - end if clockwise else end - start) % math.tau) or math.tau
    steps = max(2, math.ceil(sweep / (math.pi / 36)))
    direction = -1 if clockwise else 1
    return [
        (
            cx + radius * math.cos(start + direction * sweep * i / steps),
            cy + radius * math.sin(start + direction * sweep * i / steps),
        )
        for i in range(1, steps)
    ] + [(nx, ny)]


def toolpaths(archive, plate, channels):
    entry = archive.getinfo(f"Metadata/plate_{plate}.gcode")
    if entry.file_size > 18 * 1024**2:
        return []
    x = y = 0.0
    z = None
    last_e = 0.0
    relative_e = False
    relative_xy = False
    tool = next(iter(channels), 1)
    feature = ""
    paths = []
    with archive.open(entry) as source:
        for raw in source:
            line = raw.strip()
            if line.startswith((b"; FEATURE:", b";TYPE:")):
                feature = line.split(b":", 1)[1].strip().lower()
                continue
            parts = line.split(b";", 1)[0].split()
            if not parts:
                continue
            cmd = parts[0]
            if cmd in (b"M82", b"M83"):
                relative_e = cmd == b"M83"
                continue
            if cmd in (b"G90", b"G91"):
                relative_xy = cmd == b"G91"
                continue
            if cmd.startswith(b"T") and cmd[1:].isdigit():
                idx = int(cmd[1:]) + 1
                if idx in channels:
                    tool = idx
                continue
            if cmd not in (b"G0", b"G1", b"G2", b"G3", b"G92"):
                continue
            vals = {
                p[:1]: float(p[1:])
                for p in parts[1:]
                if p[:1] in (b"X", b"Y", b"Z", b"E", b"I", b"J")
            }
            if not all(math.isfinite(v) and abs(v) < 1e8 for v in vals.values()):
                return []
            if cmd == b"G92":
                x = vals.get(b"X", x)
                y = vals.get(b"Y", y)
                z = vals.get(b"Z", z)
                last_e = vals.get(b"E", last_e)
                continue

            def coord(key, old):
                return (
                    vals[key] + ((old or 0) if relative_xy else 0)
                    if key in vals
                    else old
                )

            nx, ny, nz = coord(b"X", x), coord(b"Y", y), coord(b"Z", z)
            e = vals.get(b"E")
            if (
                e is not None
                and nz is not None
                and (e if relative_e else e - last_e) > 0
                and ((nx, ny) != (x, y) or cmd in (b"G2", b"G3"))
                and feature
                in (
                    b"outer wall",
                    b"external perimeter",
                    b"top surface",
                    b"top solid infill",
                    b"bottom surface",
                )
            ):
                points = [(nx, ny)]
                if cmd in (b"G2", b"G3"):
                    if b"I" not in vals and b"J" not in vals:
                        return []
                    points = arc_points(
                        x, y, nx, ny, vals.get(b"I", 0), vals.get(b"J", 0), cmd == b"G2"
                    )
                prev = (x, y, nz)
                for px, py in points:
                    paths.append(
                        (prev, (px, py, nz), channels.get(tool, DEFAULT_COLOR))
                    )
                    prev = (px, py, nz)
                if len(paths) > 110000:
                    return []
            if e is not None:
                last_e = e + last_e if relative_e else e
            x, y, z = nx, ny, nz
    return paths


def plate_image(stream, plate, channels):
    errors = (
        ValueError,
        TypeError,
        OverflowError,
        KeyError,
        IndexError,
        ET.ParseError,
        zipfile.BadZipFile,
        RuntimeError,
        OSError,
    )
    with zipfile.ZipFile(stream) as archive:
        for suffix in ("", "_small"):
            name = f"Metadata/plate_{plate}{suffix}.png"
            if (
                name in archive.namelist()
                and 24 <= archive.getinfo(name).file_size <= 2 * 1024**2
            ):
                blob = archive.read(name)
                if blob.startswith(PNG) and all(
                    0 < n <= 4096 for n in struct.unpack(">II", blob[16:24])
                ):
                    return blob
        try:
            faces = model_faces(archive, plate, channels)
            if faces:
                return portrait(faces)
        except errors:
            pass
        try:
            return portrait([], toolpaths(archive, plate, channels))
        except errors:
            return None
