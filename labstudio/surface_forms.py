"""Shared millimetre coordinates for solid surface samples and their live previews."""

import math
import struct
from functools import lru_cache

from .marking_mesh import kernel
from .sample_size import FORMS, dimension, size_options

SHAPES = ("tile", "cylinder", "cube", "sphere")
STEP = 0.30


def shape_name(value):
    if value not in SHAPES:
        raise ValueError("Choose Tile, Cylinder, Cube or Sphere.")
    return value


@lru_cache(maxsize=12)
def template(
    shape,
    sample_height_mm=None,
    sample_width_mm=None,
    sample_depth_mm=None,
    sample_diameter_mm=None,
):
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

    if shape not in SHAPES[1:]:
        raise ValueError("Choose a solid sample shape.")
    size_options(
        dict(
            sample_width_mm=sample_width_mm,
            sample_depth_mm=sample_depth_mm,
            sample_diameter_mm=sample_diameter_mm,
        ),
        shape,
        0.12,
    )
    h = (
        FORMS[shape][2]
        if sample_height_mm is None
        else max(1.2, dimension(sample_height_mm, 0.05, "Sample height"))
    )

    def steps(span):
        return np.linspace(0, span, min(280, math.ceil(span / STEP)) + 1)

    if shape == "cube":
        w, d = sample_width_mm or 28, sample_depth_mm or 28
        for face, normal in enumerate(
            ((0, -1, 0), (1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1))
        ):
            width, length = (w if face in (0, 2, 4, 5) else d), (d if face >= 4 else h)
            u, v = np.meshgrid(steps(width), steps(length))
            a, b = u - width / 2, v - length / 2
            rim = np.clip(np.minimum.reduce((u, width - u, v, length - v)) / 0.85, 0, 1)
            pos = (
                (a, -d / 2, b),
                (w / 2, a, b),
                (-a, d / 2, b),
                (-w / 2, -a, b),
                (a, b, h / 2),
                (a, -b, -h / 2),
            )[face]
            patch(pos, normal, u, v, rim if face != 5 else 0)
    elif shape in ("cylinder", "sphere"):
        sphere = shape == "sphere"
        radius = (sample_diameter_mm or (32 if sphere else 20)) / 2
        low = math.asin(-14 / 16) if sphere else -h / 2
        high = math.pi / 2 if sphere else h / 2
        polar_radius = 16 * h / 30
        rows = min(
            320,
            math.ceil(
                (high - low) * (max(radius, polar_radius) if sphere else 1) / STEP
            ),
        )
        n = min(600, math.ceil(2 * math.pi * radius / STEP))
        meridian = np.linspace(low, high, rows + 1)
        theta, v = np.meshgrid(
            np.arange(n) * (2 * math.pi / n), meridian[:-1] if sphere else meridian
        )
        cos, sin = np.cos(theta), np.sin(theta)
        rad = radius * np.cos(v) if sphere else radius
        z = (16 * np.sin(v) - 1) * h / 30 if sphere else v
        if sphere:
            nz = np.sin(v) * radius / polar_radius
            norm = np.hypot(np.cos(v), nz)
            normal = (cos * np.cos(v) / norm, sin * np.cos(v) / norm, nz / norm)
        else:
            normal = (cos, sin, 0)
        distance = (v - low) * (radius if sphere else 1)
        rim = (
            np.clip((z + h / 2) / 2.6, 0, 1)
            if sphere
            else np.clip(np.minimum(distance, high - v) / 0.85, 0, 1)
        )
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
            cap_z = h / 2 * (1 if top else -1)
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
    return np.vstack(vertices).astype("<f4"), np.vstack(faces).astype(
        "<u4" if count > 65535 else "<u2"
    )


def template_bytes(shape, *sizes):
    points, indices = template(shape, *sizes)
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
    points, indices = template(
        shape,
        *(
            spec.get(k)
            for k in (
                "sample_height_mm",
                "sample_width_mm",
                "sample_depth_mm",
                "sample_diameter_mm",
            )
        ),
    )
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
