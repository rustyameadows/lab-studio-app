"""Fit and emboss or engrave lettering on an STL, measured in the marking face's XY plane."""

import math
import sys
from functools import lru_cache
from pathlib import Path

from .custom_swatches import mesh_faces
from .markings import CHANNEL_MARGIN, channel_text_box


@lru_cache(maxsize=1)
def kernel():
    extra = (
        Path(__file__).resolve().parents[1]
        / ".swatch-deps"
        / f"{sys.version_info.major}.{sys.version_info.minor}"
    )
    if extra.is_dir() and str(extra) not in sys.path:
        sys.path.append(str(extra))
    try:
        import manifold3d as m
        import numpy as np
    except ImportError as exc:
        raise ValueError(
            "Install requirements-swatches.txt on the studio host to generate swatch geometry."
        ) from exc
    return m, np


@lru_cache(maxsize=12)
def oriented_solid(mesh, back):
    m, np = kernel()
    points = np.array(list(mesh_faces(mesh))).reshape(-1, 3)
    verts, indices = np.unique(points, axis=0, return_inverse=True)
    solid = m.Manifold(m.Mesh64(verts, indices.reshape(-1, 3).astype(np.uint64)))
    if solid.status() != m.Error.NoError or solid.volume() <= 0:
        raise ValueError(
            "Markings need a closed, outward-facing STL. Repair the mesh or clear the marking fields."
        )
    if back:
        _, _, _, w, _, h = solid.bounding_box()
        solid = solid.rotate((0, 180, 0)).translate((w, 0, h))
    return solid


def rectangle(x0, y0, x1, y1):
    m, _ = kernel()
    return m.CrossSection.square((x1 - x0, y1 - y0)).translate((x0, y0))


def largest_box(region):
    # A cell's center is tested in a region inset by half its diagonal. Thus
    # every cell of the histogram rectangle fits, including between sample points.
    _, np = kernel()
    x0, y0, x1, y1 = region.bounds()
    step = max(0.5, (x1 - x0) / 90, (y1 - y0) / 90)
    xs = np.arange(x0 + step / 2, x1, step)
    ys = np.arange(y0 + step / 2, y1, step)
    inside = np.zeros((len(ys), len(xs)), dtype=bool)
    for loop in region.offset(-step / math.sqrt(2)).to_polygons():
        for (a, b), (c, d) in zip(loop, np.roll(loop, -1, axis=0)):
            if b == d:
                continue
            rows = (ys > min(b, d)) & (ys <= max(b, d))
            cross = a + (ys[rows] - b) * (c - a) / (d - b)
            inside[rows] ^= xs[None, :] < cross[:, None]
    heights = [0] * len(xs)
    best, best_score = None, 0
    for row, cells in enumerate(inside):
        stack = []
        for col in range(len(xs) + 1):
            height = 0
            if col < len(xs):
                height = heights[col] = heights[col] + 1 if cells[col] else 0
            start = col
            while stack and stack[-1][1] > height:
                left, h = stack.pop()
                width = (col - left) * step
                depth = h * step
                # Reward useful line length over a tall, narrow sliver.
                score = min(width, 70) * min(depth, width * 0.8, 38)
                if width >= 8 and depth >= 3 and score > best_score:
                    best_score = score
                    best = (
                        x0 + left * step,
                        y0 + (row + 1 - h) * step,
                        x0 + col * step,
                        y0 + (row + 1) * step,
                    )
                start = left
            if height and (not stack or stack[-1][1] < height):
                stack.append((start, height))
    return best


@lru_cache(maxsize=32)
def marking_box(mesh, face, relief, specified):
    m, _ = kernel()
    back = face == "back"
    solid = oriented_solid(mesh, back)
    _, _, _, w, d, h = solid.bounding_box()
    # Project every void in the required backing slab, including buried cavities.
    depth = 0.4 if relief == "raised" else 1.2
    if h < depth - 1e-6:
        raise ValueError(
            f"The {face} needs {depth:g} mm of solid material behind the lettering."
        )
    slab = m.Manifold.cube((w, d, depth)).translate((0, 0, h - depth))
    region = (rectangle(0, 0, w, d) - (slab - solid).project()).offset(-0.8)
    if specified:
        x, y, width, height = specified
        left = w - x - width if back else x
        box = (left, y, left + width, y + height)
    else:
        box = None if region.is_empty() else largest_box(region)
    if box is None or (rectangle(*box) - region).area() > 1e-5:
        raise ValueError(
            f"No usable flat marking area on the {face}. Choose another face, specify a clear area, or clear the marking fields."
        )
    return channel_text_box(box) if relief == "channel" else box


def marked_faces(mesh, mark, face, relief, part):
    from .swatches import RELIEF, glyph_patches

    m, _ = kernel()
    solid = oriented_solid(mesh, face == "back")
    h = solid.bounding_box()[5]
    if mark and (part != "body" or relief != "raised"):
        strokes = [rectangle(x, y, xx, yy) for x, y, xx, yy, _ in glyph_patches(mark)]
        ink = m.CrossSection.batch_boolean(strokes, m.OpType.Add)
        if relief == "channel":
            # The entire label sits in one pocket. Its letter tops share the rim
            # plane, so both the rim and letters also touch the bed on a back print.
            floor = h - RELIEF
            window = rectangle(*ink.bounds()).offset(
                CHANNEL_MARGIN, m.JoinType.Round, circular_segments=24
            )
            if part == "text":
                solid = ink.extrude(RELIEF).translate((0, 0, floor))
            else:
                cut = window if part == "body" else window - ink
                # Remove collinear floor triangles before writing STL normals.
                solid = (
                    (solid - cut.extrude(RELIEF + 0.02).translate((0, 0, floor)))
                    .as_original()
                    .simplify(1e-5)
                )
        elif relief == "recessed":
            # Both printable parts use exactly the same pocket boundary.
            cutter = ink.extrude(RELIEF + 0.02).translate((0, 0, h - RELIEF))
            solid = solid ^ cutter if part == "text" else solid - cutter
        elif part == "text":
            solid = ink.extrude(RELIEF).translate((0, 0, h))
        else:
            solid = solid + ink.extrude(RELIEF + 0.02).translate((0, 0, h - 0.02))
    if solid.status() != m.Error.NoError or solid.is_empty():
        raise ValueError("Could not generate a solid marked swatch.")
    result = solid.to_mesh64()
    points = result.vert_properties[:, :3].tolist()
    return (
        (tuple(points[i]), tuple(points[j]), tuple(points[k]))
        for i, j, k in result.tri_verts.tolist()
    )
