"""Closed, registered print volumes for the object design workspace."""

import io
import json
import math
import struct
from functools import lru_cache
from pathlib import Path
from xml.etree import ElementTree as ET

from . import design_assembly, design_starters, reclaim_chess, surface_masks
from .marking_mesh import kernel
from .surface_library import DEFAULT_COLOR_STOPS, applied_profile
from .surface_mesh import relief, relief_offset
from .swatch_3mf import indexed_mesh_object, metadata, package_model

CHESS = ("pawn", "knight", "bishop", "rook", "queen", "king")
BASICS = ("cylinder", "cube", "sphere")
STOCK_GROUPS = {
    "Games / Chess": (*CHESS, "crown-pair"),
    "Games / Crown court": tuple("court-" + row[0] for row in reclaim_chess.COURT),
    "Games / Tabletop": ("poker-chip",),
    "Figurines": ("pocket-monster", "fused-monster"),
    "Vessels": tuple(design_starters.VESSEL_SIDES),
    "Basic forms": BASICS,
}
STOCK_KEYS = tuple(key for keys in STOCK_GROUPS.values() for key in keys)


@lru_cache(maxsize=len(STOCK_KEYS))
def stock_assembly(key):
    if key == "crown-pair":
        return reclaim_chess.crown_pair()
    if key not in STOCK_KEYS:
        return None
    path = Path(__file__).with_name("design_objects") / (key + ".3mf")
    return design_assembly.from_3mf(path.read_bytes()) if path.is_file() else None


def unpack(source, *, parts=False):
    m, np = kernel()
    with np.load(source, allow_pickle=False) as data:
        if "parts" in data:
            assembly = design_assembly.Assembly.unpack(data)
            return assembly if parts else assembly.whole()
        return m.Manifold(m.Mesh(data["points"], data["faces"].astype("uint32")))


@lru_cache(maxsize=len(STOCK_KEYS))
def stock(key):
    m, _ = kernel()
    if key in STOCK_GROUPS["Games / Crown court"]:
        return reclaim_chess.court_piece(key)
    if key == "fused-monster":
        return stock_assembly("pocket-monster").whole()
    assembly = stock_assembly(key)
    if assembly:
        return assembly.whole()
    if key in CHESS:
        return unpack(Path(__file__).with_name("design_objects") / (key + ".npz"))
    if key == "poker-chip":
        return design_starters.poker_chip()
    if key in design_starters.VESSEL_SIDES:
        return design_starters.vessel(key)
    if key == "cylinder":
        return m.Manifold.cylinder(40, 12, circular_segments=96)
    if key == "sphere":
        return m.Manifold.sphere(16, 96).translate((0, 0, 16))
    if key == "cube":
        return m.Manifold.cube((30, 30, 30)).translate((-15, -15, 0))
    raise ValueError("Choose an object from the library.")


def size(model):
    a, b, c, x, y, z = model.bounding_box()
    return [round(max(x - a, y - b), 2), round(z - c, 2)]


def import_object(raw):
    if raw.startswith(b"PK"):
        assembly = design_assembly.from_3mf(raw)
        return size(assembly), assembly.pack(), assembly.metadata() if len(assembly.parts) > 1 else []
    solid = stl_solid(raw)
    dimensions = size(solid)
    assembly = design_assembly.from_stl(solid)
    if assembly:
        assembly.check_interfaces()
        return dimensions, assembly.pack(), assembly.metadata()
    _, np = kernel()
    mesh = solid.to_mesh()
    buf = io.BytesIO()
    np.savez_compressed(buf, points=mesh.vert_properties[:, :3], faces=mesh.tri_verts)
    return dimensions, buf.getvalue(), []


def stl_solid(raw):
    from .custom_swatches import ascii_faces

    m, np = kernel()
    count = int.from_bytes(raw[80:84], "little")
    if len(raw) == 84 + count * 50 and count:
        dtype = np.dtype(
            [("normal", "<f4", 3), ("points", "<f4", (3, 3)), ("attribute", "<u2")]
        )
        triangles = np.frombuffer(raw, dtype=dtype, offset=84)["points"]
    else:
        try:
            triangles = np.asarray(list(ascii_faces(raw)), dtype="float32")
        except (ValueError, UnicodeError):
            raise ValueError("Choose a binary or ASCII STL in millimeters.") from None
    if not 0 < len(triangles) <= 165000 or not np.isfinite(triangles).all():
        raise ValueError("Choose a finite STL with up to 165,000 triangles.")
    points, faces = np.unique(triangles.reshape(-1, 3), axis=0, return_inverse=True)
    faces = faces.reshape(-1, 3).astype("uint32")
    solid = m.Manifold(m.Mesh(points, faces))
    if solid.status() != m.Error.NoError or solid.volume() <= 0:
        raise ValueError("The STL must enclose a solid with outward-facing triangles.")
    box = solid.bounding_box()
    solid = solid.translate((-(box[0] + box[3]) / 2, -(box[1] + box[4]) / 2, -box[2]))
    if min(size(solid)) <= 0:
        raise ValueError("The model has no printable thickness.")
    return solid


def slice_angle(solid, start, span):
    if span >= math.tau - 1e-10:
        return solid
    end = start + span
    piece = solid.trim_by_plane((-math.sin(start), math.cos(start), 0), 0)
    if span < math.pi - 1e-10:
        piece = piece.trim_by_plane((math.sin(end), -math.cos(end), 0), 0)
    return piece


def partition(solid, cuts):
    # Split each interface once. Both volumes receive precisely the same cut.
    for z in cuts:
        solid, lower = solid.split_by_plane((0, 0, 1), z)
        yield lower
    yield solid


def radial_parts(solid, start, count):
    """Bisect even fans with shared interfaces. Angles increase counterclockwise."""
    span = math.tau / count
    if count == 1:
        return [solid]
    if count % 2:
        return [slice_angle(solid, start + i * span, span) for i in range(count)]

    def divide(piece, first, length):
        if length == 1:
            return [piece]
        left = length // 2
        angle = start + (first + left) * span
        after, before = piece.split_by_plane((-math.sin(angle), math.cos(angle), 0), 0)
        return divide(before, first, left) + divide(after, first + left, length - left)

    first, last = solid.split_by_plane((-math.sin(start), math.cos(start), 0), 0)
    return divide(first, 0, count // 2) + divide(last, count // 2, count // 2)


def relief_mapping(solid, doc, spec, band, sector):
    """Displace the external sidewall while fixing bed and mating surfaces."""
    _, np = kernel()
    divisions = doc["band_sectors"][band] if "band_sectors" in doc else doc["sectors"]
    cuts = doc["cuts"]
    start = math.radians(doc["rotation"])
    pitch = spec["pitch"]
    points = solid.to_mesh().vert_properties[:, :3]
    reference_radius = float(np.median(np.hypot(points[:, 0], points[:, 1])))
    turns = max(1, round(math.tau * reference_radius / pitch))

    vessel_key = doc["form"] if doc["form"] in design_starters.VESSEL_SIDES else None
    if vessel_key:
        side = design_starters.vessel_side(vessel_key)
        vessel_xy = doc["width"] / (2 * side[:, 0].max())
        vessel_z = doc["height"] / (side[-1, 1] + design_starters.LIP)

    def field(points):
        x, y, z = points.T
        angle = (np.arctan2(y, x) - start) % math.tau
        radius = np.hypot(x, y)
        u = angle / math.tau * turns * pitch
        amount = relief(u, z, spec)
        # Angled or irregular repeats can differ at the wrap. Blend just one
        # pitch at the seam so a cylinder remains continuous there.
        seam = np.clip(u / pitch, 0, 1)
        if spec["angle"] or spec["kind"] in ("weave", "stipple"):
            amount = amount * seam + relief(u + turns * pitch, z, spec) * (1 - seam)
        fade = np.minimum(radius, z)
        if band:
            fade = np.minimum(fade, abs(z - cuts[band - 1]))
        if band < len(cuts):
            fade = np.minimum(fade, abs(z - cuts[band]))
        if divisions > 1:
            arc = (angle - sector * math.tau / divisions) % math.tau
            end = math.tau / divisions
            # Take circular distance to either boundary; includes small negative
            # coordinates produced when a vertex lies directly on a cut plane.
            dist = np.minimum(np.minimum(arc, math.tau - arc), abs(end - arc))
            fade = np.minimum(fade, dist * radius)
        coverage = np.clip(fade / 0.65, 0, 1)
        if vessel_key:
            outside = np.interp(z / vessel_z, side[:, 1], side[:, 0]) * vessel_xy
            radial = design_starters.outline_radius(vessel_key, x, y)
            wall = design_starters.WALL * vessel_xy
            skin = np.clip(2 * (radial - outside) / wall + 1.5, 0, 1)
            coverage = (
                np.minimum(coverage, np.clip((doc["height"] - z) / 0.65, 0, 1)) * skin
            )
        return amount, coverage

    def warp(points):
        pts = points.copy()
        radius = np.hypot(pts[:, 0], pts[:, 1])
        amount, coverage = field(pts)
        if "_boundary" in spec:
            # Steep interior color boundaries give the slicer room for a perimeter.
            inset = np.clip(8 * (amount - spec["_boundary"]), -0.25, 1.2)
            offset = np.maximum(spec["height"] * amount - inset, -0.45 * radius)
        else:
            offset = relief_offset(amount, 1, spec)
        if vessel_key:
            offset = np.maximum(offset, -0.6 * design_starters.WALL * vessel_xy)
        delta = offset * coverage
        pts[:, :2] *= (1 + delta / np.maximum(radius, 1e-6))[:, None]
        return pts

    return warp, field


def wrap_relief(solid, doc, spec, band, sector):
    if not spec or spec["kind"] == "smooth":
        return solid
    warp, _ = relief_mapping(solid, doc, spec, band, sector)
    step = max(0.23, spec["pitch"] / 8, max(doc["height"], doc["width"]) / 190)
    return solid.refine_to_length(step).warp_batch(warp)


def patterned(solid, pattern, layer, rotation):
    """Split wedges where the saved repeat changes filament, on exact layer planes."""
    m, _ = kernel()
    rows, colors = pattern["rows"], pattern["palette"]
    cols, repeats = len(rows[0]), pattern["repeats"]
    span = math.tau / (cols * repeats)
    low, high = solid.bounding_box()[2::3]
    step = layer * pattern["stretch"]
    first = max(0, math.floor((low + 1e-7) / step))
    last = math.ceil((high - 1e-7) / step)
    buckets = {}
    for col in range(cols):
        if cols == 1:
            column = solid
        else:
            wedges = [
                slice_angle(solid, rotation + (col + k * cols) * span, span)
                for k in range(repeats)
            ]
            column = m.Manifold.compose([w for w in wedges if not w.is_empty()])
        if column.is_empty():
            continue

        def color(course, column_index=col):
            return colors[rows[(course + pattern["phase"]) % len(rows)][column_index]]

        changes = [j for j in range(first + 1, last) if color(j) != color(j - 1)]
        # Independent slab intersections avoid repeatedly splitting a shrinking
        # but still fully detailed column for every single print layer.
        for a, b in zip([first, *changes], [*changes, last]):
            part = column
            if a != first:
                part = part.trim_by_plane((0, 0, 1), a * step)
            if b != last:
                part = part.trim_by_plane((0, 0, -1), -b * step)
            if not part.is_empty():
                buckets.setdefault(color(a), []).append(part)
    for key, solids in buckets.items():
        # Adjacent columns can use the same filament. Remove their common walls.
        yield key, m.Manifold.batch_boolean(solids, m.OpType.Add)


def surface_colors(original, finished, doc, region, spec, band, sector):
    bindings = spec.get("bindings", {})
    ground = (
        region.get("surface_settings", {}).get("bindings", {}).get("ground")
        or region["filament"]
    )
    if spec["kind"] == "weave":
        inside, yarns = finished.split(original)
        warp = wrap_relief(original, doc, dict(spec, _warp_only=True), band, sector)
        first, second = yarns.split(warp)
        return [
            (ground, inside),
            (bindings.get("warp") or ground, first),
            (bindings.get("weft") or ground, second),
        ]
    current = ground
    parts = []
    for pct, role in zip(
        spec.get("color_stops", DEFAULT_COLOR_STOPS), ("relief", "crest")
    ):
        next_ink = bindings.get(role) or current
        if current != next_ink:
            boundary = wrap_relief(
                original, doc, dict(spec, _boundary=pct / 100), band, sector
            )
            inside, finished = finished.split(boundary)
            parts.append((current, inside))
            current = next_ink
    return [*parts, (current, finished)]


def region_cells(solid, doc):
    """Clip a solid in design millimeters to the recipe's exact layer and sector planes."""
    start = math.radians(doc["rotation"])
    index = 0
    counts = doc.get("band_sectors", [doc["sectors"]] * (len(doc["cuts"]) + 1))
    for band, (slab, count) in enumerate(zip(partition(solid, doc["cuts"]), counts)):
        for sector, volume in enumerate(radial_parts(slab, start, count)):
            if not volume.is_empty():
                yield index, band, sector, volume
            index += 1


def placed_regions(solid, doc, profiles):
    a, b, c, x, y, z = solid.bounding_box()
    scale = doc["width"] / max(x - a, y - b)
    solid = solid.scale((scale, scale, doc["height"] / (z - c)))
    if doc["form"] in CHESS and doc["waist"] != 100:
        _, np = kernel()

        def shape_waist(points):
            pts = points.copy()
            t = np.clip((pts[:, 2] / doc["height"] - 0.18) / 0.48, 0, 1)
            pts[:, :2] *= (1 + (doc["waist"] / 100 - 1) * np.sin(math.pi * t) ** 2)[
                :, None
            ]
            return pts

        solid = solid.warp_batch(shape_waist)
    for index, band, sector, volume in region_cells(solid, doc):
        region = doc["regions"][index]
        profile = profiles.get(region["surface"])
        if region.get("surface_settings"):
            profile = applied_profile(profile, region["surface_settings"])
        yield index, band, sector, volume, profile


def region_pieces(volume, doc, profile, patterns, index, band, sector, *, finished=None):
    region = doc["regions"][index]
    if finished is None:
        finished = wrap_relief(volume, doc, profile, band, sector)
    if region["pattern"]:
        return patterned(
            finished,
            patterns[region["pattern"]],
            doc["layer"],
            math.radians(doc["rotation"]),
        )
    if region["surface_inks"] and profile:
        return surface_colors(volume, finished, doc, region, profile, band, sector)
    return [(region["filament"], finished)]


def assembly_pieces(assembly, doc, profiles, patterns, *, skip=()):
    """Wrap each part about its own axis, reserving neighboring material at joints."""
    m, _ = kernel()
    from .mask_geometry import apply_masks

    scale = assembly.scale_for(doc)
    bodies = [part.scale(scale) for _, _, part in assembly.parts]
    selections = {i: (start, masks) for i, start, masks in surface_masks.mask_sets(doc)}
    extras = []
    for i, body in enumerate(bodies):
        if i in skip:
            continue
        r = doc["regions"][i]
        profile = profiles.get(r["surface"])
        if r.get("surface_settings"):
            profile = applied_profile(profile, r["surface_settings"])
        x0, y0, _, x1, y1, _ = body.bounding_box()
        x, y = (x0 + x1) / 2, (y0 + y1) / 2
        local = body.translate((-x, -y, 0))
        finished = local
        finish_skin = None
        if profile and profile["kind"] != "smooth":
            expanded = wrap_relief(local, doc, profile, 0, 0).translate((x, y, 0))
            extra = expanded - body
            # Original volumes always keep their seats. Competing raised finishes
            # claim only outside space, in the source's stable part order.
            occupied = [*bodies[:i], *bodies[i + 1:], *extras]
            if occupied:
                extra = m.Manifold.batch_boolean([extra, *occupied], m.OpType.Subtract)
            if not extra.is_empty():
                extras.append(extra)
                finished = local + extra.translate((-x, -y, 0))
                finish_skin = extra
        pieces = [(i, ink, piece.translate((x, y, 0)))
                  for ink, piece in region_pieces(local, doc, profile, patterns, i, 0, 0, finished=finished)
                  if piece.volume() > 1e-7]
        if i in selections:
            first, masks = selections[i]
            pieces = apply_masks(pieces, assembly.parts[i][2], doc, profiles, patterns,
                                 masks=masks, first_region=first, scale=scale,
                                 occupied=[*bodies[:i], *bodies[i + 1:], *extras], extras=extras,
                                 pattern_origin=(x, y), finish_skin=finish_skin,
                                 finish_height=profile["height"] if finish_skin is not None else 0)
        yield from pieces


def _design_parts(solid, doc, profiles, patterns):
    if doc.get("part_names"):
        return list(assembly_pieces(solid, doc, profiles, patterns))
    parts = []
    band_patterns = {i for i, r in enumerate(doc["regions"]) if r["pattern"]} if (
        doc.get("surface_masks") and len(doc["regions"]) > 1) else set()
    for index, band, sector, volume, profile in placed_regions(solid, doc, profiles):
        if index in band_patterns:
            # Compose the painted exterior before cutting potentially hundreds of
            # repeating courses. Masks with their own pattern retain their material.
            parts.append((index, doc["regions"][index]["filament"], volume))
            continue
        for filament, piece in region_pieces(
            volume, doc, profile, patterns, index, band, sector
        ):
            if piece.volume() > 1e-7:
                parts.append((index, filament, piece))
    if doc.get("face_inlays"):
        from .face_inlays import apply_inlays

        parts = apply_inlays(parts, doc)
    if doc.get("surface_masks"):
        from .mask_geometry import apply_masks

        parts = apply_masks(parts, solid, doc, profiles, patterns, band_patterns=band_patterns)
    if band_patterns:
        m, _ = kernel()
        pending = {}
        for index, _, piece in parts:
            if index in band_patterns:
                pending.setdefault(index, []).append(piece)
        colored = []
        for index, ink, piece in parts:
            if index not in band_patterns:
                colored.append((index, ink, piece))
            elif index in pending:
                pieces = pending.pop(index)
                subject = pieces[0] if len(pieces) == 1 else m.Manifold.batch_boolean(pieces, m.OpType.Add)
                pattern = patterns[doc["regions"][index]["pattern"]]
                colored.extend((index, ink, v) for ink, v in
                               patterned(subject, pattern, doc["layer"], math.radians(doc["rotation"]))
                               if v.volume() > 1e-7)
        return colored
    return parts


def make_parts(solid, doc, profiles, patterns, *, piece_owners=None):
    parts = _design_parts(solid, doc, profiles, patterns)
    if doc.get("stamps"):
        from .design_stamps import apply_stamps

        parts = apply_stamps(parts, doc)
    if doc.get("surface_strokes"):
        from .surface_strokes import apply_strokes

        parts = apply_strokes(parts, doc, piece_owners)
    if doc.get("slice_paint"):
        from .design_slice_paint import apply_paint

        parts = apply_paint(parts, doc, piece_owners)
    return parts


def part_label(region, doc):
    if region < 0:
        return {-1: "Front center", -2: "Back center"}[region]
    index = region - len(doc["regions"])
    if index < 0:
        return doc["part_names"][region] if doc.get("part_names") else f"Region {region + 1:02}"
    for owner, _, masks in surface_masks.mask_sets(doc):
        if index < len(masks["regions"]):
            name = masks["regions"][index]["name"]
            return f"{doc['part_names'][owner]} · {name}" if owner is not None else name
        index -= len(masks["regions"])
    stamps = doc.get("stamps", [])
    if index < len(stamps):
        return stamps[index]["name"]
    index -= len(stamps)
    if index < len(doc.get("surface_strokes", [])):
        stroke = doc["surface_strokes"][index]
        name = f"Brush stroke {index+1}"
        return f"{doc['part_names'][stroke['part']]} · {name}" if "part" in stroke else name
    return "Slice paint"


def preview_meshes(parts):
    for region, filament, solid in parts:
        mesh = solid.calculate_normals(0, 40).to_mesh()
        yield mesh.vert_properties[:, :6], [(region, filament, mesh.tri_verts)]


def pack_preview(meshes, height, doc=None, group_owners=None):
    vertices, faces, groups = [], [], []
    nv = ni = 0
    owners = {}
    if doc and doc.get("part_names"):
        owners = {i: i for i in range(len(doc["regions"]))}
        for part, start, masks in surface_masks.mask_sets(doc):
            owners.update(dict.fromkeys(range(start, start + len(masks["regions"])), part))
    strokes = {}
    if doc and doc.get("surface_strokes"):
        from .surface_strokes import first_region
        for i, stroke in enumerate(doc["surface_strokes"], first_region(doc)):
            strokes[i] = stroke["id"]
            if "part" in stroke:
                owners[i] = stroke["part"]
    for points, entries in meshes:
        points = points.astype("<f4", copy=True)
        points[:, 2] -= height / 2
        vertices.append(points.tobytes())
        for region, filament, tris in entries:
            faces.append((tris + nv).astype("<u4").tobytes())
            group = dict(region=region, filament=filament, offset=ni, count=tris.size, role=len(groups))
            if group_owners and len(groups) in group_owners:
                group["part"] = group_owners[len(groups)]
            elif region in owners:
                group["part"] = owners[region]
            if region in strokes:
                group["stroke"] = strokes[region]
            groups.append(group)
            ni += tris.size
        nv += len(points)
    header = json.dumps({"vertices": nv, "groups": groups}).encode()
    header += b" " * (-len(header) % 4)
    return (
        struct.pack("<I", len(header)) + header + b"".join(vertices) + b"".join(faces)
    )


def preview(parts, height, doc=None, piece_owners=None):
    group_owners = {i:piece_owners[p] for i,(_,_,p) in enumerate(parts) if p in piece_owners} if piece_owners else None
    return pack_preview(preview_meshes(parts), height, doc, group_owners)


def project(parts, doc, library):
    model = ET.Element(
        "model",
        {
            "unit": "millimeter",
            "xml:lang": "en-US",
            "xmlns": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02",
        },
    )
    resources = ET.SubElement(model, "resources")
    materials = ET.SubElement(resources, "basematerials", id="1")
    order = list(dict.fromkeys(f for _, f, _ in parts))
    rows = [library[f] for f in order]
    for row in rows:
        ET.SubElement(materials, "base", name=row["name"], displaycolor=row["color"])
    config = ET.Element("config")
    assembly = str(len(parts) + 2)
    settings = ET.SubElement(config, "object", id=assembly)
    metadata(settings, "name", doc["name"])
    metadata(settings, "extruder", 1)
    from .surface_strokes import NOZZLE_MM, first_region

    # Give nozzle-sized painted details a wall that fits their authored width.
    # The standard 0.42 mm outer wall otherwise drops isolated 0.4 mm dabs.
    fine_brush_regions = {index for index, stroke in
                          enumerate(doc.get("surface_strokes", []), first_region(doc))
                          if stroke["width_mm"] == NOZZLE_MM}
    for i, (region, filament, solid) in enumerate(parts, 2):
        name = f"{part_label(region, doc)} · {library[filament]['name']}"
        channel = order.index(filament)
        indexed_mesh_object(resources, i, name, channel, solid.to_mesh())
        part = ET.SubElement(settings, "part", id=str(i), subtype="normal_part")
        metadata(part, "name", name)
        metadata(part, "extruder", channel + 1)
        if region in fine_brush_regions:
            metadata(part, "outer_wall_line_width", str(NOZZLE_MM))
    obj = ET.SubElement(
        resources, "object", id=assembly, type="model", name=doc["name"]
    )
    components = ET.SubElement(obj, "components")
    for i in range(2, len(parts) + 2):
        ET.SubElement(components, "component", objectid=str(i))
    ET.SubElement(
        ET.SubElement(model, "build"),
        "item",
        objectid=assembly,
        transform="1 0 0 0 1 0 0 0 1 128 128 0",
    )
    plate = ET.SubElement(config, "plate")
    metadata(plate, "plater_id", 1)
    inst = ET.SubElement(plate, "model_instance")
    metadata(inst, "object_id", assembly)
    metadata(inst, "instance_id", 0)
    return package_model(model, config), rows
