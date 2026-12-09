"""Place parametric impressions on the actual printable exterior of a design."""

import math
import re
from collections import defaultdict
from functools import lru_cache

from .marking_mesh import kernel
from .patterns import integer
from .surface_library import number
from .surface_masks import mask_regions

SHAPES = ("star", "dot", "dome", "heart")
MODES = ("raised", "recessed")
MAX_STAMPS = 24
MAX_IMPRESSIONS = 64


def validated(data, filaments):
    if data is None:
        return []
    if not isinstance(data, list) or len(data) > MAX_STAMPS:
        raise ValueError(f"Use up to {MAX_STAMPS} stamps per design.")
    result, ids, total = [], set(), 0
    for row in data:
        if not isinstance(row, dict):
            raise ValueError("Choose a stamp shape and a point on the surface.")
        key, name = row.get("id"), row.get("name")
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) or key in ids:
            raise ValueError("Each stamp needs a unique ID.")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64:
            raise ValueError("Name each stamp using up to 64 characters.")
        shape, mode = row.get("shape"), row.get("mode")
        if shape not in SHAPES or mode not in MODES:
            raise ValueError("Choose a supported stamp shape and mode.")
        anchor, normal = row.get("anchor"), row.get("normal")
        if not all(
            isinstance(v, list) and len(v) == 3 and all(type(a) in (int, float) and -2 <= a <= 2 for a in v)
            for v in (anchor, normal)
        ):
            raise ValueError("Place the stamp on the surface again.")
        if max(abs(anchor[0]), abs(anchor[1])) > 2 or not -0.5 <= anchor[2] <= 2:
            raise ValueError("Choose an anchor within the form.")
        length = math.hypot(*normal)
        if not 0.9 <= length <= 1.1:
            raise ValueError("The stamp needs an outward unit surface normal.")
        color = row.get("filament", 0)
        if type(color) is not int or (color and color not in filaments):
            raise ValueError("Choose an owned stamp filament or inherit its surface color.")
        repeat = integer(row.get("repeat", 1), 1, 24, "Stamp repeat count")
        total += repeat
        if total > MAX_IMPRESSIONS:
            raise ValueError(f"Use up to {MAX_IMPRESSIONS} impressions, including repeats, per design.")
        ids.add(key)
        # Keep full precision for normalized coordinates on a large or scaled form.
        result.append(
            dict(
                id=key,
                name=name.strip(),
                shape=shape,
                mode=mode,
                anchor=list(anchor),
                normal=list(normal) if abs(length - 1) < 1e-12 else [a / length for a in normal],
                size=number(row.get("size"), 0.8, 40, "Stamp size"),
                depth=number(row.get("depth"), 0.1, 8, "Stamp relief or recess depth"),
                rotation=number(row.get("rotation", 0), -180, 180, "Stamp rotation"),
                repeat=repeat,
                filament=color if mode == "raised" else 0,
            )
        )
    return result


@lru_cache(maxsize=48)
def template(shape, size):
    """A radial triangle mesh in local XY with a single closed CCW boundary."""
    _, np = kernel()
    if shape == "star":
        angles = np.arange(10) * math.pi / 5 + math.pi / 2
        radii = np.where(np.arange(10) % 2, 0.45, 1.0) * (size / 2)
        tips = np.column_stack((np.cos(angles), np.sin(angles))) * radii[:, None]
        # Straight tips stay sharp. Intermediate samples follow the object's curvature.
        n = max(1, math.ceil(float(np.linalg.norm(tips[1] - tips[0])) / 1.1))
        edge = np.concatenate(
            [np.linspace(a, b, n, endpoint=False) for a, b in zip(tips, np.roll(tips, -1, axis=0))]
        )
    else:
        n = min(120, max(48, 4 * math.ceil(math.pi * size / 4)))
        t = np.arange(n) * (2 * math.pi / n)
        if shape == "heart":
            x = -16 * np.sin(t) ** 3
            y = 13 * np.cos(t) - 5 * np.cos(2 * t) - 2 * np.cos(3 * t) - np.cos(4 * t)
            edge = np.column_stack((x, y - (y.max() + y.min()) / 2)) * (size / np.ptp(x))
        else:
            edge = np.column_stack((np.cos(t), np.sin(t))) * (size / 2)
    rings = max(2, math.ceil((size / 2) / 1.1))
    if shape == "dome":
        rings = max(10, rings)
        # Angular steps keep the hemisphere rounded all the way to its equator.
        a = np.linspace(0, math.pi / 2, rings + 1)
        radii, heights = np.sin(a), np.cos(a)
        heights[-1] = 0.0
    else:
        radii, heights = np.linspace(0, 1, rings + 1), np.ones(rings + 1)
    n = len(edge)
    xy = np.vstack(([[0.0, 0.0]], *(edge * r for r in radii[1:])))
    h = np.r_[heights[0], np.repeat(heights[1:], n)]
    a = np.arange(n) + 1
    b = np.roll(a, -1)
    faces = [np.column_stack((np.zeros(n, dtype=int), a, b))]
    for _ in range(1, rings):
        faces += [np.column_stack((a, a + n, b + n)), np.column_stack((a, b + n, b))]
        a, b = a + n, b + n
    return xy, h, np.vstack(faces), a


def closest_surface(solid, point, outward, length):
    _, np = kernel()
    hits = solid.ray_cast(point + length * outward, point - length * outward)
    entries = [
        (abs(np.dot(np.asarray(h.position) - point, outward)), i, h)
        for i, h in enumerate(hits)
        if np.dot(h.normal, outward) > 0.1
    ]
    if not entries:
        return None
    distance, i, hit = min(entries, key=lambda e: e[0])
    rear = next((h for h in hits[i + 1 :] if np.dot(h.normal, outward) < -0.001), None)
    thickness = ((rear.distance - hit.distance) * length * 2) if rear else 0.0
    return np.asarray(hit.position), np.asarray(hit.normal), thickness, distance


def frame(normal, yaw, rotation):
    _, np = kernel()
    up = np.array([0.0, 0.0, 1.0])
    if abs(normal[2]) > 0.999:
        up = np.array([-math.sin(yaw), math.cos(yaw), 0.0])
    v = up - np.dot(up, normal) * normal
    v /= np.linalg.norm(v)
    u = np.cross(v, normal)
    c, s = math.cos(rotation), math.sin(rotation)
    return c * u + s * v, -s * u + c * v


def material_at(parts, point, normal, length):
    _, np = kernel()
    hits = []
    for index, (_, color, piece) in enumerate(parts):
        if contact := closest_surface(piece, point, normal, length):
            hits.append((contact[3], -np.dot(contact[1], normal), index, color))
    if not hits:
        raise ValueError("Choose a point on the printable surface to inherit its filament.")
    return min(hits)[-1]


def closed_stamp(bottom, top, triangles, edge):
    m, np = kernel()
    n = len(top)
    a, b = edge, np.roll(edge, -1)
    faces = np.vstack(
        (
            triangles + n,
            triangles[:, ::-1],
            np.column_stack((a, b, b + n)),
            np.column_stack((a, b + n, a + n)),
        )
    )
    solid = m.Manifold(m.Mesh64(np.vstack((bottom, top)), faces.astype(np.uint64)))
    if solid.status() != m.Error.NoError or solid.volume() <= 1e-7:
        raise ValueError("This footprint folds on the surface. Reduce the stamp size or move it.")
    return solid


def impression(body, parts, stamp, doc, yaw, length):
    _, np = kernel()
    co, si = math.cos(yaw), math.sin(yaw)
    turn = np.array([[co, -si, 0], [si, co, 0], [0, 0, 1]])
    anchor = turn @ (np.asarray(stamp["anchor"]) * [doc["width"], doc["width"], doc["height"]])
    direction = turn @ np.asarray(stamp["normal"])
    center = closest_surface(body, anchor, direction, length)
    if center is None:
        raise ValueError("A repeat missed the surface. Move the stamp or reduce its repeat count.")
    point, normal = center[:2]
    local_center = closest_surface(body, point, normal, length)
    if local_center is None:
        raise ValueError("Choose a continuous surface for this impression.")
    u, v = frame(normal, yaw, math.radians(stamp["rotation"]))
    xy, heights, triangles, edge = template(stamp["shape"], stamp["size"])
    # Project the full footprint, not just its center, onto the same visible
    # surface. This seats the tips of a star on curved and tapered bodies.
    support, thickness = [point], [local_center[2]]
    for x, y in xy[1:]:
        contact = closest_surface(body, point + u * x + v * y, normal, length)
        if contact is None or contact[3] > max(1.15, stamp["size"] * 0.40):
            raise ValueError("Part of the stamp overhangs an edge. Move it or reduce its size.")
        support.append(contact[0])
        thickness.append(contact[2])
    support = np.array(support)
    depth = stamp["depth"] * heights[:, None]
    seat = min(0.55, max(0.16, doc["layer"]))
    if stamp["mode"] == "recessed":
        if np.any(np.array(thickness) < depth[:, 0] + min(0.4, doc["layer"])):
            raise ValueError("This recess would puncture the wall. Reduce its depth or move it.")
        return closed_stamp(support - depth * normal, support + seat * normal, triangles, edge), None
    color = stamp["filament"] or material_at(parts, point, normal, length)
    foot = np.minimum(seat, np.asarray(thickness) * 0.45)[:, None]
    solid = closed_stamp(support - foot * normal, support + depth * normal, triangles, edge)
    solid = solid.trim_by_plane((0, 0, 1), 0)
    if (solid ^ body).volume() < 1e-7 or (solid - body).volume() < 1e-7:
        raise ValueError("A raised stamp needs supported relief above the bed. Choose a different face.")
    return solid, color


def apply_stamps(parts, doc):
    """Return registered, disjoint material volumes from the same operation for preview and export."""
    m, _ = kernel()
    if not doc.get("stamps"):
        return parts
    body = m.Manifold.batch_boolean([v for _, _, v in parts], m.OpType.Add)
    start = len(doc["regions"]) + len(mask_regions(doc))
    for index, stamp in enumerate(doc["stamps"], start):
        box = body.bounding_box()
        length = math.dist(box[:3], box[3:]) * 2
        sets = defaultdict(list)
        for copy in range(stamp["repeat"]):
            try:
                piece, color = impression(
                    body, parts, stamp, doc, copy * math.tau / stamp["repeat"], length
                )
            except ValueError as exc:
                raise ValueError(f"{stamp['name']} (impression {copy + 1}): {exc}") from exc
            sets[color].append(piece)
        groups = [(color, m.Manifold.batch_boolean(pieces, m.OpType.Add)) for color, pieces in sets.items()]
        cutter = m.Manifold.batch_boolean([p for _, p in groups], m.OpType.Add)
        next_parts = [(region, ink, piece - cutter) for region, ink, piece in parts]
        if stamp["mode"] == "raised":
            # A wrapped stamp can cross another copy or an existing color seam.
            # The first material encountered owns any shared space between repeats.
            claimed = m.Manifold()
            for color, piece in groups:
                next_parts.append((index, color, piece - claimed))
                claimed += piece
            changed = body + cutter
        else:
            changed = body - cutter
            if (body ^ cutter).volume() < 1e-7:
                raise ValueError(f"{stamp['name']} does not intersect the print.")
        if changed.status() != m.Error.NoError or changed.is_empty():
            raise ValueError(f"{stamp['name']} would remove or invalidate the printable object.")
        before = sum(shell.volume() > 1e-6 for shell in body.decompose())
        after = sum(shell.volume() > 1e-6 for shell in changed.decompose())
        if after > before:
            raise ValueError(f"{stamp['name']} would leave a detached piece. Reduce its size or depth.")
        parts = [(i, c, p) for i, c, p in next_parts if p.volume() > 1e-7]
        if any(p.status() != m.Error.NoError for _, _, p in parts):
            raise ValueError(f"{stamp['name']} could not be registered to its material volumes.")
        body = changed
    return parts
