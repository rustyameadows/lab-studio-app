"""Physical FDM relief in millimeters. The same height field drives meshes and previews."""

import json
import math
from functools import lru_cache
from xml.etree import ElementTree as ET

from .marking_mesh import kernel, oriented_solid, rectangle
from .markings import Inscription
from .swatch_3mf import mesh_object, metadata, package_model
from .swatches import glyph_patches

BASE = 2.4
SIZE = 42


@lru_cache(maxsize=4)
def stipple_noise(seed):
    _, np = kernel()
    return np.random.default_rng(seed).random((127, 127, 3))


def relief(x, y, spec):
    _, np = kernel()
    a = math.radians(spec["angle"])
    p = spec["pitch"]
    u = (x * math.cos(a) + y * math.sin(a)) / p
    v = (-x * math.sin(a) + y * math.cos(a)) / p
    kind = spec["kind"]
    if kind == "ribs":
        return (0.5 + 0.5 * np.cos(2 * np.pi * u)) ** 1.4
    if kind == "knurl":
        return 1 - 2 * np.maximum(abs(u - np.round(u)), abs(v - np.round(v)))
    if kind == "bumps":
        u = u + 0.5 * (np.round(v) % 2)
        distance = (u - np.round(u)) ** 2 + (v - np.round(v)) ** 2
        return np.maximum(0, 1 - distance / 0.22) ** 1.6
    # One repeatable, jittered seed per cell. Neighbouring cells contribute across seams.
    # Stable texture origin even when the patch dimensions change.
    noise = stipple_noise(spec["seed"])
    ix, iy = np.floor(u).astype(int), np.floor(v).astype(int)
    result = np.zeros_like(u)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            i, j = ix + dx, iy + dy
            rnd = noise[i % 127, j % 127]
            d = (u - i - 0.15 - 0.7 * rnd[..., 0]) ** 2 + (
                v - j - 0.15 - 0.7 * rnd[..., 1]
            ) ** 2
            result = np.maximum(
                result,
                np.maximum(0, 1 - d / 0.50) ** 1.6 * (0.50 + 0.50 * rnd[..., 2]),
            )
    return result


def slab(spec, width=SIZE, length=SIZE, base=BASE, foot=0):
    m, np = kernel()
    if spec["kind"] == "smooth":
        return m.Manifold.cube((width, length, base))
    step = min(0.65, spec["pitch"] / 7)
    nx, ny = math.ceil(width / step) + 1, math.ceil(length / step) + 1
    ys = np.linspace(0, length, ny)
    if foot:
        # Keep an exact mesh row along the seating edge.
        ys = np.unique(np.append(ys[abs(ys - foot) > 0.05], foot))
        ny = len(ys)
    x, y = np.meshgrid(np.linspace(0, width, nx), ys)
    border = np.minimum.reduce((x, width - x, y - foot, length - y))
    z = base + spec["height"] * relief(x, y, spec) * np.clip(border / 0.85, 0, 1)
    vertices = np.column_stack((x.ravel(), y.ravel(), z.ravel()))
    grid = np.arange(nx * ny).reshape(ny, nx)
    a, b, c, d = (
        grid[:-1, :-1].ravel(),
        grid[:-1, 1:].ravel(),
        grid[1:, 1:].ravel(),
        grid[1:, :-1].ravel(),
    )
    ring = np.concatenate(
        (grid[0, :-1], grid[:-1, -1], grid[-1, :0:-1], grid[:0:-1, 0])
    )
    edge = vertices[ring].copy()
    edge[:, 2] = 0
    low = np.arange(len(ring)) + len(vertices)
    center = len(vertices) + len(edge)
    vertices = np.vstack((vertices, edge, [width / 2, length / 2, 0]))
    r2, l2 = np.roll(ring, -1), np.roll(low, -1)
    faces = np.vstack(
        [
            np.column_stack(t)
            for t in (
                (a, b, c),
                (a, c, d),
                (ring, low, l2),
                (ring, l2, r2),
                (low, np.full(len(low), center), l2),
            )
        ]
    )
    solid = m.Manifold(m.Mesh64(vertices, faces.astype(np.uint64))).simplify(0.012)
    if solid.status() != m.Error.NoError or solid.volume() <= 0:
        raise ValueError("Unable to generate this surface.")
    if foot:
        # Decimation may shift a boundary vertex. Trim to the nominal stand thickness.
        solid -= m.Manifold.cube((width + 2, foot + 1, 2)).translate((-1, -1, base))
    return solid


def tile_solid(tile):
    spec = dict(tile["profile"], height=tile["height"])
    shape = tile.get("shape", "tile")
    if shape != "tile":
        from .surface_forms import solid_sample

        solid = solid_sample(shape, spec)
        code = tile["code"]
        mark = Inscription((code[:5], code[5:]), 0.48, -4.56, -3)
        return solid - inscription_cutter(mark)
    solid = slab(spec, foot=6)
    from .markings import printable

    label = printable(spec["name"])[:13]
    lines = (
        label,
        f"S{spec['id']} R{spec['revision']}",
        f"H{tile['height']:g} P{spec['pitch']:g}",
        f"F-{tile['filament']['id']:04d}",
        tile["code"],
    )
    mark = Inscription(lines, 0.65, 5, 8)
    return solid - inscription_cutter(mark).translate((SIZE, 0, 0))


def inscription_cutter(mark):
    m, _ = kernel()
    strokes = [rectangle(x, y, xx, yy) for x, y, xx, yy, _ in glyph_patches(mark)]
    ink = m.CrossSection.batch_boolean(strokes, m.OpType.Add)
    return ink.extrude(0.50).mirror((1, 0, 0)).translate((0, 0, -0.02))


def faces(solid):
    mesh = solid.to_mesh64()
    points = mesh.vert_properties[:, :3].tolist()
    return ((points[a], points[b], points[c]) for a, b, c in mesh.tri_verts.tolist())


def stl(solid):
    from .swatches import binary_stl

    return binary_stl(faces(solid))


@lru_cache(maxsize=16)
def preview(kind, height, pitch, angle, seed):
    return stl(
        slab(
            {
                "kind": kind,
                "height": height,
                "pitch": pitch,
                "angle": angle,
                "seed": seed,
            },
            foot=6,
        )
    )


def plate(tiles):
    model = ET.Element(
        "model",
        {
            "unit": "millimeter",
            "xml:lang": "en-US",
            "xmlns": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02",
        },
    )
    ET.SubElement(model, "metadata", name="Application").text = "Lab Studio"
    ET.SubElement(model, "metadata", name="Description").text = json.dumps(
        tiles, ensure_ascii=False
    )
    res = ET.SubElement(model, "resources")
    materials = ET.SubElement(res, "basematerials", id="1")
    build = ET.SubElement(model, "build")
    config = ET.Element("config")
    slots = {}
    for i, tile in enumerate(tiles):
        f = tile["filament"]
        if f["id"] not in slots:
            slots[f["id"]] = len(slots)
            ET.SubElement(materials, "base", name=f["name"], displaycolor=f["color"])
        slot = slots[f["id"]]
        oid = i + 2
        name = f"{tile['profile']['name']} · {tile['height']:g} mm · {f['name']} · {tile['code']}"
        if "shape" in tile:
            name = f"{tile['shape'].title()} · {name}"
        mesh_object(res, oid, name, slot, faces(tile_solid(tile)))
        origin = 8 if tile.get("shape", "tile") == "tile" else 26
        ET.SubElement(
            build,
            "item",
            objectid=str(oid),
            transform=f"1 0 0 0 1 0 0 0 1 {origin + (i % 3) * 48} {origin + (i // 3) * 48} 0",
        )
        obj = ET.SubElement(config, "object", id=str(oid))
        metadata(obj, "name", name)
        metadata(obj, "extruder", slot + 1)
        part = ET.SubElement(obj, "part", id=str(oid), subtype="normal_part")
        metadata(part, "name", name)
        metadata(part, "extruder", slot + 1)
    layout = ET.SubElement(config, "plate")
    metadata(layout, "plater_id", 1)
    for obj in build:
        instance = ET.SubElement(layout, "model_instance")
        metadata(instance, "object_id", obj.get("objectid"))
        metadata(instance, "instance_id", 0)
    return package_model(model, config)


# Basis vectors run right and up when looking toward the selected face.
AXES = {
    "top": ((1, 0, 0), (0, 1, 0)),
    "bottom": ((-1, 0, 0), (0, 1, 0)),
    "front": ((1, 0, 0), (0, 0, 1)),
    "back": ((-1, 0, 0), (0, 0, 1)),
    "right": ((0, 1, 0), (0, 0, 1)),
    "left": ((0, -1, 0), (0, 0, 1)),
}


def apply_face(mesh, spec, face, width, height, offset_u, offset_v):
    m, np = kernel()
    if face not in AXES:
        raise ValueError("Choose top, bottom, front, back, left or right.")
    target = oriented_solid(mesh, False)
    u, v = np.array(AXES[face])
    n = np.cross(u, v)
    bounds = np.array(target.bounding_box()).reshape(2, 3)
    centre = bounds.mean(axis=0) + n * np.dot(abs(n), bounds[1] - bounds[0]) / 2
    origin = centre + u * (offset_u - width / 2) + v * (offset_v - height / 2)
    matrix = np.column_stack((u, v, n, origin))

    def placed(s):
        return s.transform(matrix)

    backing = placed(
        m.Manifold.cube((width, height, spec["wall"])).translate((0, 0, -spec["wall"]))
    )
    if (backing - target).volume() > 0.0001:
        raise ValueError(
            "The patch needs a flat, fully supported face with the profile's minimum wall thickness."
        )
    if spec["kind"] == "smooth":
        return mesh
    patch = slab(spec, width, height, base=0.1).translate((0, 0, -0.1))
    return stl(target + placed(patch))
