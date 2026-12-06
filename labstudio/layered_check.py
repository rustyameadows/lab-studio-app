"""Flush, three-filament checks. The upright sample's Z axis is the print layer axis."""

import math

from .marking_mesh import kernel
from .sample_size import FORMS


def dimensions(shape, size=None):
    size = size or {}
    w, d, h = FORMS[shape]
    diameter = size.get("sample_diameter_mm")
    return (
        diameter or size.get("sample_width_mm", w),
        diameter or size.get("sample_depth_mm", d),
        size.get("sample_height_mm", h),
    )


def even_count(span, pitch):
    return 2 * max(1, math.floor(span / (2 * pitch) + 0.5))


def body(shape, size=None):
    m, _ = kernel()
    w, d, h = dimensions(shape, size)
    if shape == "sphere":
        sphere = (
            m.Manifold.sphere(16, 120).translate((0, 0, 14)).trim_by_plane((0, 0, 1), 0)
        )
        return sphere.scale((w / 32, d / 32, h / 30))
    if shape == "cylinder":
        return m.Manifold.cylinder(h, w / 2, w / 2, 120)
    return m.Manifold.cube((w, d, h)).translate((-w / 2, -d / 2, 0))


def column_mask(shape, pitch, size=None):
    """Alternate columns. On round forms they meet around a complete circumference."""
    m, _ = kernel()
    w, d, h = dimensions(shape, size)
    strips = []
    if shape == "tile":
        n = even_count(w, pitch)
        for i in range(1, n, 2):
            strips.append(
                m.CrossSection.square((w / n, d + 2)).translate(
                    (-w / 2 + i * w / n, -d / 2 - 1)
                )
            )
    else:
        if shape == "cube":
            corners = [(-w, -d), (w, -d), (w, d), (-w, d)]
            rays = []
            for a, b in zip(corners, corners[1:] + corners[:1]):
                n = even_count(math.dist(a, b) / 2, pitch)
                rays.extend(
                    [
                        (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)
                        for i in range(n)
                    ]
                )
        else:
            n = even_count(math.pi * w, pitch)
            rays = [
                (w * math.cos(2 * math.pi * i / n), w * math.sin(2 * math.pi * i / n))
                for i in range(n)
            ]
        for i in range(1, len(rays), 2):
            strips.append(
                m.CrossSection([[(0, 0), rays[i], rays[(i + 1) % len(rays)]]])
            )
    return (
        m.CrossSection.batch_boolean(strips, m.OpType.Add)
        .extrude(h + 2)
        .translate((0, 0, -1))
    )


ROLES = ("ground", "warp", "weft")


def course(zone, line):
    """Left/core and right/column roles, numbered upward within each part of the repeat."""
    if zone == "plain":
        return ("ground", "warp")
    if zone == "crossing" and line % 2:
        return ("weft", "warp")
    return ("weft", "weft")


def intervals(height, layer, band_layers, edge_layers, paint=None, *, center_limit=2):
    runs = []
    count = math.ceil(round(height / layer, 8))
    phase = max(0, band_layers - count // 2)
    if band_layers <= count < center_limit * band_layers:
        phase = band_layers - (count - band_layers) // 2
    paint = paint or {}
    for index in range(count):
        band, line = divmod(index + phase, band_layers)
        if band % 2 == 0:
            zone, local = "plain", line + 1
        elif line < edge_layers:
            zone, local = "lower", line + 1
        elif line >= band_layers - edge_layers:
            zone, local = "upper", line - (band_layers - edge_layers) + 1
        elif index < edge_layers or index >= count - edge_layers:
            # Maintain a continuous edge if the sample clips a band.
            zone = "lower" if index < edge_layers else "upper"
            local = (
                index + 1 if index < edge_layers else index - (count - edge_layers) + 1
            )
        else:
            zone, local = "crossing", line - edge_layers + 1
        pair = tuple(paint.get(f"{zone}:{local}", course(zone, local)))
        end = min(height, (index + 1) * layer)
        if runs and runs[-1][2] == pair:
            runs[-1] = (runs[-1][0], end, pair)
        else:
            runs.append((index * layer, end, pair))
    return runs


def material_parts(tile):
    from .surface_mesh import tile_solid

    m, _ = kernel()
    spec = tile["profile"]
    shape = tile.get("shape", "tile")
    w, d, h = dimensions(shape, tile)
    whole = tile_solid(tile)
    # Use the unmarked body for the inner boundary so the mark stays on the exterior.
    inner = body(shape, tile).scale(((w - 2.4) / w, (d - 2.4) / d, 1))
    column_tool = column_mask(shape, spec["pitch"], tile) - inner
    version = tile.get("generator", 2)
    # Center the crossing on a short coupon with less than three rows. Earlier
    # generators keep their phase when a stored sample is regenerated.
    center_limit = 3 if shape == "tile" and version >= 3 else min(version, 2)
    runs = intervals(
        h,
        spec["layer"],
        spec["band_layers"],
        spec["edge_layers"],
        spec.get("line_paint"),
        center_limit=center_limit,
    )
    slabs = {}
    for lo, hi, pair in runs:
        block = m.Manifold.cube((w + 2, d + 2, hi - lo)).translate(
            (-w / 2 - 1, -d / 2 - 1, lo)
        )
        slabs.setdefault(pair, []).append(block)

    pieces = {role: [] for role in ROLES}
    remaining = whole
    for index, ((left, right), blocks) in enumerate(slabs.items()):
        if index + 1 == len(slabs):
            region = remaining
        else:
            region, remaining = remaining.split(
                m.Manifold.batch_boolean(blocks, m.OpType.Add)
            )
        if left != right:
            column, region = region.split(column_tool)
            pieces[right].append(column)
        pieces[left].append(region)
    materials = (tile["filament"], tile["yarns"]["warp"], tile["yarns"]["weft"])
    return [
        (label, material, m.Manifold.batch_boolean(pieces[role], m.OpType.Add))
        for label, role, material in zip(("Ground", "Column", "Band"), ROLES, materials)
    ]
