"""Physical FDM relief in millimeters. The same height field drives meshes and previews."""

import json
import math
from functools import lru_cache
from xml.etree import ElementTree as ET

from .marking_mesh import kernel, oriented_solid, rectangle
from .markings import Inscription
from .sample_size import fit_parts, size_fields
from .swatch_3mf import indexed_mesh_object, metadata, package_model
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
    if kind == "layered_check":
        return np.zeros_like(u)
    if kind == "weave":
        half = spec.get("band_width", 60) / 200

        def ribbon(t):
            d = abs(t - np.floor(t + 0.5)) / half
            # Flat ribbon crown with a short rounded shoulder at each selvage.
            return np.clip((1 - d) * 6, 0, 1) * (1 - 0.10 * np.minimum(d, 1) ** 2)

        crossing = np.cos(np.pi * u) * np.cos(np.pi * v)
        warp = ribbon(u) * (0.65 + 0.35 * crossing)
        if spec.get("_warp_only"):
            return warp
        return np.maximum(warp, ribbon(v) * (0.65 - 0.35 * crossing))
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


def relief_offset(amount, rim, spec):
    """Recess a color interface into the body so fine surface accents slice reliably."""
    height = spec["height"] * amount
    threshold = spec.get("_boundary")
    if threshold is None:
        return height
    # Cross the outer surface at the chosen contour. Taper to zero along
    # template seams so adjacent faces still weld, including at cube corners.
    return height - 0.8 * (amount - threshold) * rim


def slab(spec, width=SIZE, length=SIZE, base=BASE, foot=0):
    m, np = kernel()
    if spec["kind"] == "smooth":
        return m.Manifold.cube((width, length, base))
    step = min(0.65, spec["pitch"] / 7)
    if spec["kind"] == "weave" or spec.get("_exact"):
        step = min(0.30, spec["pitch"] / 12)
    nx, ny = math.ceil(width / step) + 1, math.ceil(length / step) + 1
    ys = np.linspace(0, length, ny)
    if foot:
        # Keep an exact mesh row along the seating edge.
        ys = np.unique(np.append(ys[abs(ys - foot) > 0.05], foot))
        ny = len(ys)
    x, y = np.meshgrid(np.linspace(0, width, nx), ys)
    border = np.minimum.reduce((x, width - x, y - foot, length - y))
    rim = np.clip(border / 0.85, 0, 1)
    z = base + relief_offset(relief(x, y, spec) * rim, rim, spec)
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
    solid = m.Manifold(m.Mesh64(vertices, faces.astype(np.uint64)))
    if spec["kind"] != "weave" and not spec.get("_exact"):
        solid = solid.simplify(0.012)
    if solid.status() != m.Error.NoError or solid.volume() <= 0:
        raise ValueError("Unable to generate this surface.")
    if foot:
        # Decimation may shift a boundary vertex. Trim to the nominal stand thickness.
        solid -= m.Manifold.cube((width + 2, foot + 1, 2)).translate((-1, -1, base))
    return solid


def sample_solid(shape, spec):
    if shape == "tile":
        width = spec.get("sample_width_mm") or SIZE
        length = spec.get("sample_depth_mm") or SIZE
        return slab(spec, width, length, foot=min(6,length/7), base=max(1.2,spec.get("sample_height_mm") or BASE))
    from .surface_forms import solid_sample

    return solid_sample(shape, spec)


def tile_solid(tile, *, backing=False):
    spec = dict(tile["profile"], height=tile["height"], **size_fields(tile))
    if spec["kind"] == "layered_check":
        from .layered_check import body

        solid = body(tile.get("shape", "tile"), tile)
        # A compact, single-line code fits the 4 mm bed edge of the upright tile.
        mark = Inscription((tile["code"],), 0.43, -8.4, -1.4)
        return solid - inscription_cutter(mark)
    if backing:
        spec.update(kind="smooth", _exact=True)
    shape = tile.get("shape", "tile")
    if shape != "tile":
        solid = sample_solid(shape, spec)
        code = tile["code"]
        mark = Inscription((code[:5], code[5:]), 0.48, -4.56, -3)
        return solid - inscription_cutter(mark)
    solid = sample_solid("tile", spec)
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
    return solid - inscription_cutter(mark).translate((spec.get("sample_width_mm") or SIZE, 0, 0))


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
def preview(kind, height, pitch, angle, seed, band_width=60):
    return stl(
        slab(
            {
                "kind": kind,
                "height": height,
                "pitch": pitch,
                "angle": angle,
                "seed": seed,
                "band_width": band_width,
            },
            foot=6,
        )
    )


def plate_materials(tiles):
    rows = {}
    for tile in tiles:
        for filament in (tile["filament"], *tile.get("yarns", {}).values(), *tile.get("accents", {}).values()):
            rows[filament["id"]] = filament
    return list(rows.values())


def material_parts(tile):
    if "accents" in tile:
        return relief_parts(tile)
    if tile["profile"]["kind"] == "layered_check":
        from .layered_check import material_parts as check_parts

        return check_parts(tile)
    return weave_parts(tile)


def relief_parts(tile):
    spec = dict(tile["profile"], height=tile["height"], **size_fields(tile), _exact=True)
    shape = tile.get("shape", "tile")
    return partition_relief(
        tile, tile_solid({**tile, "profile": spec}),
        lambda threshold: sample_solid(shape, dict(spec, _boundary=threshold)),
    )


def partition_relief(tile, remainder, boundary):
    """Each cut leaves two bodies with a shared interface and the original exterior."""
    material, label = tile["filament"], "Base"
    raised, crest = tile["accents"]["relief"], tile["accents"]["crest"]
    pieces = []
    from .surface_library import DEFAULT_COLOR_STOPS

    stops = tile["profile"].get("color_stops", DEFAULT_COLOR_STOPS)
    for percent, next_material, next_label in zip(stops, (raised, crest), ("Relief", "Crests")):
        if material["id"] == next_material["id"]:
            continue
        inside, remainder = remainder.split(boundary(percent / 100))
        pieces.append((label, material, inside))
        material, label = next_material, next_label
    pieces.append((label, material, remainder))
    return pieces


def weave_parts(tile):
    spec = dict(tile["profile"], height=tile["height"], **size_fields(tile))
    shape = tile.get("shape", "tile")
    base = sample_solid(shape, dict(spec, kind="smooth", _exact=True))
    warp = sample_solid(shape, dict(spec, _warp_only=True))
    woven = sample_solid(shape, spec)
    return [
        ("Ground", tile["filament"], tile_solid(tile, backing=True)),
        ("Warp", tile["yarns"]["warp"], warp - base),
        ("Weft", tile["yarns"]["weft"], woven - warp),
    ]


def printable_parts(tile):
    colored = any(f["id"] != tile["filament"]["id"] for f in tile.get("yarns", {}).values())
    if colored or tile.get("accents"):
        parts = material_parts(tile)
    else:
        parts = [(tile["profile"]["name"], tile["filament"], tile_solid(tile))]
    return fit_parts(parts, tile)


def tile_preview(tile):
    if not tile.get("yarns") and not tile.get("accents"):
        return stl(printable_parts(tile)[0][2])
    # The gallery reads the 16-bit facet attribute as a palette index.
    import struct

    _, np = kernel()
    packets = []
    for material, (_, filament, solid) in enumerate(printable_parts(tile), 1):
        if "accents" in tile:
            channels = [tile["filament"]["id"], tile["accents"]["relief"]["id"], tile["accents"]["crest"]["id"]]
            material = channels.index(filament["id"]) + 1
        mesh = solid.to_mesh64()
        triangles = mesh.vert_properties[mesh.tri_verts, :3]
        normals = np.cross(
            triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
        )
        lengths = np.linalg.norm(normals, axis=1)
        valid = lengths > 0
        packet = np.empty(
            int(valid.sum()),
            dtype=[
                ("normal", "<f4", 3),
                ("vertices", "<f4", (3, 3)),
                ("material", "<u2"),
            ],
        )
        packet["vertices"] = triangles[valid]
        packet["normal"] = normals[valid] / lengths[valid, None]
        packet["material"] = material
        packets.append(packet.tobytes())
    data = b"".join(packets)
    return b"Lab Studio".ljust(80, b" ") + struct.pack("<I", len(data) // 50) + data


def plate(tiles, *, applied_parts=None):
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
    rows = plate_materials(tiles)
    slots = {row["id"]: n for n, row in enumerate(rows)}
    for row in rows:
        ET.SubElement(materials, "base", name=row["name"], displaycolor=row["color"])
    next_id = 2
    boxes = []
    for i, tile in enumerate(tiles):
        f = tile["filament"]
        slot = slots[f["id"]]
        name = f"{tile['profile']['name']} · {tile['height']:g} mm · {f['name']} · {tile['code']}"
        if tile["profile"]["kind"] == "layered_check":
            name = f"Layered Check · {tile['profile']['layer']:g} mm layers · {tile['code']}"
        if "shape" in tile:
            name = f"{tile['shape'].title()} · {name}"
        multicolor = any(y["id"] != f["id"] for y in tile.get("yarns", {}).values())
        multicolor = multicolor or bool(tile.get("accents"))
        if applied_parts is not None:
            name = "Textured part · " + tile["profile"]["name"]
            pieces = applied_parts
        elif tile["profile"]["kind"] == "pattern":
            from .patterns import material_parts as pattern_parts
            name = tile["profile"]["name"]
            pieces = pattern_parts(tile)
        else:
            pieces = printable_parts(tile)
        if tile["profile"]["kind"] == "layered_check" and multicolor:
            pieces = [
                part
                for part in pieces
                if not part[2].is_empty()
                or part[2].status() != kernel()[0].Error.NoError
            ]
        oid = next_id + len(pieces) if multicolor else next_id
        obj = ET.SubElement(config, "object", id=str(oid))
        metadata(obj, "name", name)
        metadata(obj, "extruder", slot + 1)
        for pid, (label, material, solid) in enumerate(pieces, next_id):
            if solid.is_empty() or solid.status() != kernel()[0].Error.NoError:
                raise ValueError(f"Unable to generate the {label} volume.")
            channel = slots[material["id"]]
            indexed_mesh_object(res, pid, label, channel, solid.to_mesh64())
            part = ET.SubElement(obj, "part", id=str(pid), subtype="normal_part")
            metadata(part, "name", label)
            metadata(part, "extruder", channel + 1)
        if multicolor:
            assembly = ET.SubElement(
                res, "object", id=str(oid), type="model", name=name
            )
            components = ET.SubElement(assembly, "components")
            for pid in range(next_id, oid):
                ET.SubElement(components, "component", objectid=str(pid))
        next_id = oid + 1
        bounds = [part.bounding_box() for _, _, part in pieces if not part.is_empty()]
        boxes.append((min(b[0] for b in bounds), min(b[1] for b in bounds),
                      max(b[3] for b in bounds), max(b[4] for b in bounds)))
        origin = (
            8
            if tile.get("shape", "tile") == "tile"
            and tile["profile"]["kind"] not in ("layered_check", "pattern")
            else 26
        )
        x, y = (0, 0) if applied_parts is not None else (origin + (i % 3) * 48, origin + (i // 3) * 48)
        ET.SubElement(
            build,
            "item",
            objectid=str(oid),
            transform=f"1 0 0 0 1 0 0 0 1 {x} {y} 0",
        )
    if applied_parts is None and any(size_fields(t) or size_fields(t["profile"]) for t in tiles):
        # Pack actual footprints, including relief, with clearance on a 256 mm bed.
        x = y = 5
        row_depth = 0
        for item, (left, front, right, back) in zip(build, boxes):
            width, depth = right-left, back-front
            if x + width > 251:
                x, y, row_depth = 5, y + row_depth + 5, 0
            if y + depth > 251:
                raise ValueError("These sample dimensions exceed one plate. Reduce the size or sample count.")
            item.set("transform", f"1 0 0 0 1 0 0 0 1 {x-left:g} {y-front:g} 0")
            x += width + 5
            row_depth = max(row_depth, depth)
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


def apply_face(mesh, spec, face, width, height, offset_u, offset_v, *, tile=None):
    m, np = kernel()
    if spec["kind"] == "layered_check":
        raise ValueError(
            "Use a multipart 3MF for Layered Check. STL cannot store its filament assignments."
        )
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

    depth = max(spec["wall"], 0.8) if tile and tile.get("accents") else spec["wall"]
    backing = placed(
        m.Manifold.cube((width, height, depth)).translate((0, 0, -depth))
    )
    if (backing - target).volume() > 0.0001:
        raise ValueError(
            f"The patch needs a flat, fully supported face with a minimum wall thickness of {depth:g} mm."
        )
    if spec["kind"] == "smooth":
        return mesh
    if tile and tile.get("accents"):
        def patch_at(settings):
            return slab(dict(settings, _exact=True), width, height, base=0.8).translate((0, 0, -0.8))
        patch = patch_at(spec)
        local = partition_relief(tile, patch, lambda t: patch_at(dict(spec, _boundary=t)))
        # Replace only the full patch inside the original mesh, keeping the
        # remainder of the imported part in the base filament.
        name, base, ground = local[0]
        pieces = [(name, base, (target - placed(patch)) + placed(ground))]
        pieces.extend((label, fil, placed(solid)) for label, fil, solid in local[1:])
        return plate([tile], applied_parts=pieces)
    patch = slab(spec, width, height, base=0.1).translate((0, 0, -0.1))
    part = target + placed(patch)
    if tile:
        return plate([tile], applied_parts=[("Base", tile["filament"], part)])
    # Collapse zero-area Boolean seams while the shared edges are still indexed.
    return stl(part.simplify())
