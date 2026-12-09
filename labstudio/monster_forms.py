"""Small printable character sculpts. Keep feature provenance on the fused surface."""

import itertools
import json
from functools import lru_cache
from math import radians, sin
from pathlib import Path

from .design_assembly import Assembly
from .marking_mesh import kernel

# Half extents, superellipse exponent and taper. Negative taper widens the crown.
BODIES = {
    "dumpling": (14.0, 10.0, 10.0, 0.92, 0.06),
    "bean": (10.2, 9.0, 15.0, 0.93, -0.04),
    "pear": (12.3, 9.8, 13.0, 0.94, 0.25),
    "mallow": (12.2, 9.0, 12.0, 0.64, 0.0),
}
EARS = ("bear", "bunny", "leaf", "horns", "frills")
EXPRESSIONS = ("bright", "wink", "sleepy", "surprised")


def settings(key):
    values = key.split("-") if isinstance(key, str) else []
    if (
        len(values) != 3
        or values[0] not in BODIES
        or values[1] not in EARS
        or values[2] not in EXPRESSIONS
    ):
        raise ValueError("Choose a supported monster body, ears and expression.")
    return values


@lru_cache(maxsize=1)
def unit_ball():
    m, _ = kernel()
    return m.Manifold.sphere(1, 48)


def oval(center, radii, tilt=0):
    return unit_ball().scale(radii).rotate((0, tilt, 0)).translate(center)


def grouped(solids):
    m, _ = kernel()
    return m.Manifold.batch_boolean(solids, m.OpType.Add)


@lru_cache(maxsize=20)
def parts(key):
    body, ears, mood = settings(key)
    m, np = kernel()
    rx, ry, rz, power, taper = BODIES[body]
    center = rz + 1.9
    skin, cream, dark, blush = "#A1CFB4", "#FFF2CF", "#3B2D38", "#F6A9A4"
    features = []

    def add(name, color, mesh):
        features.append((name, color, mesh.as_original()))

    def torso(points):
        shaped = np.sign(points) * np.abs(points) ** power
        shaped[:, :2] *= 1 - taper * shaped[:, 2, None]
        return shaped * [rx, ry, rz] + [0, 0, center]

    # The same implicit surface anchors paintable cheeks, pupils and embroidery.
    def front(x, z):
        h = (z - center) / rz
        span = 1 - taper * h
        remaining = 1 - abs(h) ** (2 / power) - abs(x / (rx * span)) ** (2 / power)
        return -ry * span * max(0.0, remaining) ** (power / 2)

    def face_oval(x, z, width, height, depth, tilt=0):
        # Curve the entire footprint onto the front, including the far edges of
        # wide belly patches. A tangent plane there would leave a floating lip.
        def wrap(points):
            u, v = points[:, 0] * width, points[:, 2] * height
            angle = radians(tilt)
            px = x + u * np.cos(angle) + v * np.sin(angle)
            pz = z - u * np.sin(angle) + v * np.cos(angle)
            h = (pz - center) / rz
            span = 1 - taper * h
            remaining = (
                1 - np.abs(h) ** (2 / power) - np.abs(px / (rx * span)) ** (2 / power)
            )
            py = -ry * span * np.maximum(remaining, 0) ** (power / 2)
            return np.column_stack((px, py + depth * (points[:, 1] + 0.10), pz))

        return unit_ball().warp_batch(wrap)

    def stitched(points, radius):
        # Overlapping round-ended capsules follow the actual surface continuously.
        beads = [
            unit_ball()
            .scale((radius, radius, radius))
            .translate((x, front(x, z) - 0.04, z))
            for x, z in points
        ]
        return grouped(
            [m.Manifold.batch_hull([a, b]) for a, b in itertools.pairwise(beads)]
        )

    add("Body", skin, m.Manifold.sphere(1, 96).warp_batch(torso))
    belly_z = center - rz * 0.49
    add("Belly", cream, face_oval(0, belly_z, rx * 0.43, rz * 0.30, 0.55))
    for side, sign in [("Left", -1), ("Right", 1)]:
        x = sign * rx * 0.46
        foot = oval((x, -1.5, 2.9), (rx * 0.35, ry * 0.57, 3.9), sign * 9)
        add(side + " foot", skin, foot.trim_by_plane((0, 0, 1), 0))
        z = center - rz * 0.06
        add(
            side + " arm",
            skin,
            oval((sign * rx * 0.935, -1, z), (2.6, 3.5, rz * 0.33), sign * 22),
        )
        if ears == "frills":
            pieces = [
                oval(
                    (sign * rx * 0.91, 0.4, center + rz * f),
                    (rx * 0.34, 2.4, 1.6),
                    -sign * a,
                )
                for f, a in ((0.12, -18), (0.36, 10), (0.57, 34))
            ]
            ear = grouped(pieces)
        elif ears == "horns":
            base_z = center + rz * 0.62
            rings = [
                (0.0, 0.0),
                (3.5, 0.0),
                (3.2, 2.5),
                (2.2, 5.3),
                (1.0, 7.5),
                (0.35, 8.5),
                (0.0, 8.6),
            ]
            ear = (
                m.CrossSection([rings])
                .revolve(48)
                .warp_batch(
                    lambda p, sign=sign: (
                        p
                        + np.column_stack(
                            (sign * 0.043 * p[:, 2] ** 2, 0 * p[:, 2], 0 * p[:, 2])
                        )
                    )
                )
            )
            ear = ear.translate((sign * rx * 0.57, 0.8, base_z))
        else:
            width, length, spread = {
                "bear": (3.7, 4.0, 26),
                "bunny": (2.7, 8.8, 12),
                "leaf": (2.5, 7.0, 46),
            }[ears]
            tilt = sign * spread
            ez = center + rz * 0.72 + length * 0.42
            ex = sign * (rx * 0.48 + length * 0.3 * sin(radians(spread)))
            ear = oval((ex, 0.6, ez), (width, 2.8, length), tilt)
            inset = oval(
                (ex + sign * 0.25, -1.47, ez + 0.35),
                (width * 0.58, 1.05, length * 0.66),
                tilt,
            )
            add(side + " inner ear", blush, inset)
        add(side + " ear", skin, ear)
        x, z = sign * rx * 0.355, center + rz * 0.20
        closed = mood == "sleepy" or (mood == "wink" and sign == 1)
        eye_w = rx * 0.137
        if closed:
            arc = [
                (x + eye_w * t, z + 0.80 * (1 - t * t)) for t in (-1, -0.5, 0, 0.5, 1)
            ]
            add(side + " eye", dark, stitched(arc, 0.48))
        else:
            add(side + " eye", dark, face_oval(x, z, eye_w, eye_w * 1.24, 1.03))
            sparkle = oval((x - 0.38, front(x, z) - 0.82, z + 0.64), (0.50, 0.50, 0.55))
            add(side + " glint", "#FFF9EC", sparkle)
        add(
            side + " cheek",
            blush,
            face_oval(
                sign * rx * 0.56, center - rz * 0.035, rx * 0.135, 0.89, 0.63, sign * 9
            ),
        )
    mouth_z = center - rz * 0.018
    if mood == "surprised":
        mouth = face_oval(0, mouth_z, 1.15, 1.55, 0.65)
    else:
        smile = [
            (
                t * 1.83,
                mouth_z - 0.65 * (1 - t * t) + (t * 0.34 if mood == "wink" else 0),
            )
            for t in (-1, -0.66, -0.33, 0, 0.33, 0.66, 1)
        ]
        mouth = stitched(smile, 0.43)
    add("Mouth", dark, mouth)
    return Assembly(features).centered()


@lru_cache(maxsize=20)
def solid(key):
    return parts(key).whole()


@lru_cache(maxsize=1)
def study_markings():
    return json.loads(Path(__file__).with_name("monster-markings.json").read_text())


def editable_features(shape, study=None):
    """Reapply the original editor strokes to the matching registered sculpt."""
    from . import surface_masks

    settings(shape)
    mark = None
    if study:
        mark = study_markings().get(study) if isinstance(study, str) else None
        if not mark or mark["shape"] != shape:
            raise ValueError("Choose a starting point for this shape.")
    model = solid(shape)
    detail = mark["detail"] if mark else 0
    topo = surface_masks.topology(model, detail)
    colors = {name: color for name, color, _ in parts(shape).parts}
    groups = surface_masks.fixture_groups(model, topo, shape)
    _, np = kernel()
    painted = np.zeros(len(topo.faces), dtype=bool)
    if mark:
        if mark["topology"] != topo.digest:
            raise ValueError(
                "The saved marking belongs to a different version of this shape."
            )
        for start, end in mark["ranges"]:
            painted[start : end + 1] = True
    regions = [
        {
            "id": f"reference-{i + 1}",
            "name": name,
            "color": colors[name],
            "ranges": surface_masks.ranges(indices[~painted[indices]]),
        }
        for i, (name, indices) in enumerate(groups)
        if len(indices)
    ]
    if mark:
        regions.append(
            {
                "id": "marking",
                "name": mark["name"],
                "accent": True,
                "color": colors["Left cheek"],
                "ranges": mark["ranges"],
            }
        )
    return {
        "topology": topo.digest,
        "version": 2 if detail else 1,
        "detail": detail,
        "regions": regions,
    }
