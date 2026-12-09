"""Printable filament assignments picked from deposited slice paths in design coordinates."""

from itertools import groupby, pairwise
from math import atan2, cos, pi, sin

from .marking_mesh import kernel
from .surface_library import number
from .surface_masks import mask_regions

MAX_GROUPS = 512
MAX_SEGMENTS = 8192


def validated(groups, filaments):
    if not isinstance(groups, list) or len(groups) > MAX_GROUPS:
        raise ValueError(f"Use up to {MAX_GROUPS} slice paint strokes per design.")
    result = []
    total = 0
    for group in groups:
        if not isinstance(group, dict):
            raise ValueError("Invalid slice paint stroke.")
        ink = group.get("filament")
        if type(ink) is not int or not ink or ink not in filaments:
            raise ValueError("Choose an owned filament for slice painting.")
        z = number(group.get("z"), 0.001, 300, "Paint layer top")
        height = number(group.get("height"), 0.02, 2, "Paint layer thickness")
        width = number(group.get("width"), 0.05, 5, "Painted line width")
        segments = group.get("lines")
        if not isinstance(segments, list) or not segments:
            raise ValueError("Pick at least one extrusion to paint.")
        total += len(segments)
        if total > MAX_SEGMENTS:
            raise ValueError(
                f"Use up to {MAX_SEGMENTS:,} painted line segments per design."
            )
        lines = []
        for line in segments:
            if not isinstance(line, list) or len(line) != 4:
                raise ValueError("Each painted line needs two XY endpoints.")
            lines.append([number(v, -300, 300, "Paint coordinate") for v in line])
        result.append(dict(filament=ink, z=z, height=height, width=width, lines=lines))
    return result


def road_outline(line, width):
    """Counterclockwise capsule. Coincident endpoints produce a circular dab."""
    x, y, u, v = line
    direction = atan2(v - y, u - x)
    radius = width / 2
    cap_steps = 10
    outline = []
    for cx, cy, angle in ((u, v, direction - pi / 2), (x, y, direction + pi / 2)):
        for i in range(cap_steps + 1):
            a = angle + pi * i / cap_steps
            outline.append((cx + radius * cos(a), cy + radius * sin(a)))
    return outline


def material_volumes(strokes):
    """Resolve overlapping strokes in 2D before intersecting expensive design solids."""
    m, _ = kernel()
    spans = []
    for stroke in strokes:
        section = m.CrossSection(
            [road_outline(line, stroke["width"]) for line in stroke["lines"]]
        )
        lower = max(0, round(stroke["z"] - stroke["height"], 3))
        spans.append((lower, stroke["z"], stroke["filament"], section))
    planes = sorted({z for lo, hi, _, _ in spans for z in (lo, hi)})
    by_filament = {}
    for lo, hi in pairwise(planes):
        occupied = m.CrossSection()
        active = (
            (ink, section)
            for bottom, top, ink, section in reversed(spans)
            if bottom <= lo and top >= hi
        )
        for ink, batch in groupby(active, key=lambda entry: entry[0]):
            section = m.CrossSection.batch_boolean([s for _, s in batch], m.OpType.Add)
            visible = section - occupied
            if not visible.is_empty():
                volume = visible.extrude(hi - lo).translate((0, 0, lo))
                by_filament.setdefault(ink, []).append(volume)
                occupied = occupied + visible
    return {
        ink: m.Manifold.batch_boolean(volumes, m.OpType.Add)
        for ink, volumes in by_filament.items()
    }


def apply_paint(parts, doc, piece_owners=None):
    """Color already-solid material without altering the exterior or filling cavities."""
    m, _ = kernel()
    cutters = material_volumes(doc["slice_paint"])
    base = []
    paint = {}
    for region, filament, solid in parts:
        remaining = solid
        for ink, cutter in cutters.items():
            if ink == filament:
                continue
            inside, remaining = remaining.split(cutter)
            if inside.volume() > 1e-9:
                paint.setdefault(ink, []).append(inside)
        if remaining.volume() > 1e-9:
            base.append((region, filament, remaining))
            if piece_owners and solid in piece_owners:
                piece_owners[remaining] = piece_owners[solid]
    paint_region = (
        len(doc["regions"])
        + len(mask_regions(doc))
        + len(doc.get("stamps", []))
        + len(doc.get("surface_strokes", []))
    )
    for ink, volumes in paint.items():
        base.append(
            (paint_region, ink, m.Manifold.batch_boolean(volumes, m.OpType.Add))
        )
    return base
