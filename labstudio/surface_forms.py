"""Shared millimetre coordinates for solid surface samples and their live previews."""

import math
import struct
from functools import lru_cache

from .marking_mesh import kernel

SHAPES = ("tile", "cylinder", "cube", "sphere")
STEP = 0.30


def shape_name(value):
    if value not in SHAPES:
        raise ValueError("Choose Tile, Cylinder, Cube or Sphere.")
    return value


@lru_cache(maxsize=3)
def template(shape):
    """Position, displacement normal, UV in mm, edge fade, circumference; triangle indices."""
    _, np = kernel()
    vertices, faces = [], []
    count = 0

    def patch(position, normal, u, v, rim, circumference=0, wrap=False):
        nonlocal count
        nr, nc = u.shape
        columns = np.broadcast_arrays(*position, *normal, u, v, rim, circumference)
        vertices.append(np.stack(columns, axis=-1).reshape(-1, 10))
        grid = np.arange(count, count + nr * nc).reshape(nr, nc)
        count += nr * nc
        right = np.roll(grid, -1, axis=1)
        stop = None if wrap else -1
        a, b = grid[:-1, :stop], right[:-1, :stop]
        c, d = right[1:, :stop], grid[1:, :stop]
        faces.extend(
            (
                np.stack((a, b, c), axis=-1).reshape(-1, 3),
                np.stack((a, c, d), axis=-1).reshape(-1, 3),
            )
        )
        return grid

    if shape == "cube":
        side = 28
        steps = np.linspace(0, side, math.ceil(side / STEP) + 1)
        u, v = np.meshgrid(steps, steps)
        a, b = u - side / 2, v - side / 2
        rim = np.clip(np.minimum.reduce((u, side - u, v, side - v)) / 0.85, 0, 1)
        for pos, normal in (
            ((a, -14, b), (0, -1, 0)),
            ((14, a, b), (1, 0, 0)),
            ((-a, 14, b), (0, 1, 0)),
            ((-14, -a, b), (-1, 0, 0)),
            ((a, b, 14), (0, 0, 1)),
            ((a, -b, -14), (0, 0, -1)),
        ):
            patch(pos, normal, u, v, rim if normal[2] != -1 else 0)
    elif shape in ("cylinder", "sphere"):
        sphere = shape == "sphere"
        radius = 16 if sphere else 10
        # The sphere sits on a 15.5 mm flat. The final vertex closes its north pole.
        low = math.asin(-14 / radius) if sphere else -26
        high = math.pi / 2 if sphere else 26
        rows = math.ceil((high - low) * (radius if sphere else 1) / STEP)
        n = math.ceil(2 * math.pi * radius / STEP)
        meridian = np.linspace(low, high, rows + 1)
        theta, v = np.meshgrid(
            np.arange(n) * (2 * math.pi / n), meridian[:-1] if sphere else meridian
        )
        cos, sin = np.cos(theta), np.sin(theta)
        rad = radius * np.cos(v) if sphere else radius
        z = radius * np.sin(v) - 1 if sphere else v
        normal = (
            (cos * np.cos(v), sin * np.cos(v), np.sin(v)) if sphere else (cos, sin, 0)
        )
        distance = (v - low) * (radius if sphere else 1)
        rim = np.clip(
            np.minimum(distance, (high - v) * (radius if sphere else 1)) / 0.85, 0, 1
        )
        if sphere:
            # Ease the relief in above the bed, even at the maximum depth.
            rim = np.clip((z + 15) / 2.6, 0, 1)
        grid = patch(
            (rad * cos, rad * sin, z),
            normal,
            theta * radius,
            distance,
            rim,
            2 * np.pi * radius,
            wrap=True,
        )
        for top, ring in ((False, grid[0]), (True, grid[-1])):
            # Separate cap normals give a crisp rim. Export welds the coincident perimeter.
            if not (top and sphere):
                edge = vertices[0][ring].copy()
                edge[:, 3:6] = (0, 0, 1 if top else -1)
                edge[:, 8] = 0
                vertices.append(edge)
                ring = np.arange(count, count + n)
                count += n
            cap_z = (15 if sphere else 26) * (1 if top else -1)
            vertices.append(
                [[0, 0, cap_z, 0, 0, 1 if top else -1, 0, 0, int(sphere and top), 0]]
            )
            neighbor = np.roll(ring, -1)
            faces.append(
                np.column_stack(
                    (
                        ring if top else neighbor,
                        neighbor if top else ring,
                        np.full(n, count),
                    )
                )
            )
            count += 1
    else:
        raise ValueError("Choose a solid sample shape.")
    if count > 65535:
        raise ValueError("Sample exceeds preview index capacity.")
    return np.vstack(vertices).astype("<f4"), np.vstack(faces).astype("<u2")


def template_bytes(shape):
    points, indices = template(shape)
    return (
        struct.pack("<II", len(points), indices.size)
        + points.tobytes()
        + indices.tobytes()
    )


def displaced_points(shape, points, spec):
    from .surface_mesh import relief, relief_offset

    _, np = kernel()
    xyz = points[:, :3].astype(float)
    if spec["kind"] != "smooth":
        u, v, rim, circumference = points[:, 6:].astype(float).T
        if spec["kind"] == "weave":
            # Fit whole over/under repeats around the equator for a continuous seam.
            wrap = circumference > 0
            a = math.radians(spec["angle"])
            c, s = math.cos(a), math.sin(a)
            period = 2 * spec["pitch"]
            turns = circumference[wrap] / period
            du = np.floor(turns * c + 0.5) / turns - c
            dv = np.floor(-turns * s + 0.5) / turns + s
            arc = u[wrap].copy()
            u[wrap] += arc * (du * c - dv * s)
            v[wrap] += arc * (du * s + dv * c)
            circumference = np.zeros_like(circumference)
        field = relief(u, v, spec)
        # Blend the periodic join over one pitch, including angled and stochastic textures.
        blend = np.clip(1 - (circumference - u) / spec["pitch"], 0, 1)
        join = (circumference > 0) & (blend > 0)
        t = blend[join]
        field[join] += (
            t
            * t
            * (3 - 2 * t)
            * (relief(u[join] - circumference[join], v[join], spec) - field[join])
        )
        if shape == "sphere":
            # Use a tangent plane at each pole so the pattern keeps its physical
            # spacing instead of converging into a needle at the top.
            t = np.clip((abs(points[:, 5]) - 0.55) / 0.30, 0, 1)
            polar = t > 0
            field[polar] += (t[polar] ** 2 * (3 - 2 * t[polar])) * (
                relief(xyz[polar, 0], xyz[polar, 1], spec) - field[polar]
            )
        xyz += points[:, 3:6] * relief_offset(rim * field, rim, spec)[:, None]
    return xyz


def solid_sample(shape, spec):
    m, np = kernel()
    points, indices = template(shape)
    xyz = displaced_points(shape, points, spec)
    # Cube panels and caps retain separate lighting normals in the preview but
    # share indexed edges in the printable solid.
    welded, mapped = np.unique(xyz.round(6), axis=0, return_inverse=True)
    solid = m.Manifold(m.Mesh64(welded, mapped[indices].astype(np.uint64)))
    if spec["kind"] != "weave" and not spec.get("_exact"):
        solid = solid.simplify(0.012)
    elif spec["kind"] == "smooth":
        solid = solid.simplify(0)
    if solid.status() != m.Error.NoError or solid.volume() <= 0:
        raise ValueError("Unable to generate this surface sample.")
    return solid.translate((0, 0, -solid.bounding_box()[2]))
