"""Flush, three-filament checks. The upright sample's Z axis is the print layer axis."""

import math

from .marking_mesh import kernel


def dimensions(shape):
    return {
        "tile": (42, 4, 16),
        "cube": (28, 28, 28),
        "cylinder": (20, 20, 52),
        "sphere": (32, 32, 30),
    }[shape]


def even_count(span, pitch):
    return 2 * max(1, math.floor(span / (2 * pitch) + 0.5))


def body(shape):
    m, _ = kernel()
    w, d, h = dimensions(shape)
    if shape == "sphere":
        return (
            m.Manifold.sphere(16, 120).translate((0, 0, 14)).trim_by_plane((0, 0, 1), 0)
        )
    if shape == "cylinder":
        return m.Manifold.cylinder(h, 10, 10, 120)
    return m.Manifold.cube((w, d, h)).translate((-w / 2, -d / 2, 0))


def column_mask(shape, pitch):
    """Alternate columns. On round forms they meet around a complete circumference."""
    m, _ = kernel()
    w, d, h = dimensions(shape)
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
            n = even_count(w, pitch)
            corners = [(-w, -d), (w, -d), (w, d), (-w, d)]
            rays = []
            for a, b in zip(corners, corners[1:] + corners[:1]):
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


def intervals(height, layer, band_layers, edge_layers):
    """Coalesce adjacent courses that have the same material assignment."""
    runs = []
    count = math.ceil(round(height / layer, 8))
    # Center a partial repeat on small samples when a full repeat cannot fit.
    phase = max(0, band_layers - count // 2)
    if band_layers <= count < 2 * band_layers:
        # Show one entire bordered crossing, with plain rows evenly cropped at either end.
        phase = band_layers - (count - band_layers) // 2
    for course in range(count):
        band, line = divmod(course + phase, band_layers)
        # Plain row: white/orange. Blue row: blue/blue then blue/orange.
        inside = edge_layers <= line < band_layers - edge_layers
        if band % 2 == 0:
            mode = "plain"
        elif (
            inside
            and edge_layers <= course < count - edge_layers
            and (line - edge_layers) % 2 == 0
        ):
            mode = "mixed_orange"
        else:
            mode = "all_blue"
        end = min(height, (course + 1) * layer)
        if runs and runs[-1][2] == mode:
            runs[-1] = (runs[-1][0], end, mode)
        else:
            runs.append((course * layer, end, mode))
    return runs


def material_parts(tile):
    from .surface_mesh import tile_solid

    m, _ = kernel()
    spec = tile["profile"]
    shape = tile.get("shape", "tile")
    w, d, h = dimensions(shape)
    whole = tile_solid(tile)
    # Use the unmarked body for the inner boundary so the mark stays on the exterior.
    inner = body(shape).scale(((w - 2.4) / w, (d - 2.4) / d, 1))
    column_tool = column_mask(shape, spec["pitch"]) - inner
    runs = intervals(h, spec["layer"], spec["band_layers"], spec["edge_layers"])

    def layers(modes):
        blocks = [
            m.Manifold.cube((w + 2, d + 2, hi - lo)).translate(
                (-w / 2 - 1, -d / 2 - 1, lo)
            )
            for lo, hi, mode in runs
            if mode in modes
        ]
        return m.Manifold.batch_boolean(blocks, m.OpType.Add)

    # Split the common envelope so adjacent colors share their interface.
    band, plain = whole.split(layers({"all_blue", "mixed_orange"}))
    orange_plain, ground = plain.split(column_tool)
    orange_mixed, blue = band.split(column_tool ^ layers({"mixed_orange"}))
    orange = orange_plain + orange_mixed
    return [
        ("Ground", tile["filament"], ground),
        ("Column", tile["yarns"]["warp"], orange),
        ("Band", tile["yarns"]["weft"], blue),
    ]
