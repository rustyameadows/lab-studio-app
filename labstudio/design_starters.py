"""Printable tabletop and vessel forms for the Design object library."""

from functools import lru_cache

from .marking_mesh import kernel

# Points are (radius, height) in mm. Three control points describe each
# cubic span after the first point. The vessels are solids with open mouths.
VESSEL_SIDES = {
    "vase": (
        (18, 0),
        ((20, 0.8), (20.5, 4), (22, 7)),
        ((27, 17), (34, 27), (34, 39)),
        ((34, 55), (25, 62), (18, 70)),
        ((14, 75), (12, 80), (12, 85)),
        ((12, 90), (13, 93), (14, 95.4)),
    ),
    "espresso-cup": (
        (18, 0),
        ((19, 0.4), (19, 1.6), (20, 2.6)),
        ((22, 4.6), (24.5, 8), (25.5, 13)),
        ((27.5, 23), (29.2, 40), (30, 53.4)),
    ),
    "pencil-cup": (
        (29, 0),
        ((30, 0.5), (31, 1.8), (31, 3.4)),
        ((31, 11), (33, 77), (33, 91.4)),
    ),
}
WALL = 2.4
FLOOR = 3.2
LIP = 0.6


@lru_cache(maxsize=len(VESSEL_SIDES))
def vessel_side(key):
    _, np = kernel()
    start, *curves = VESSEL_SIDES[key]
    side = [start]
    t = np.linspace(0, 1, 9)[1:, None]
    for ctrl1, ctrl2, end in curves:
        a, b, c, d = np.asarray([side[-1], ctrl1, ctrl2, end])
        side.extend(
            (1 - t) ** 3 * a
            + 3 * (1 - t) ** 2 * t * b
            + 3 * (1 - t) * t**2 * c
            + t**3 * d
        )
    return np.asarray(side)


def outline_radius(key, x, y):
    """Equivalent round-profile radius, also for the rounded-square pencil cup."""
    _, np = kernel()
    if key == "pencil-cup":
        return (x**4 + y**4) ** 0.25
    return np.hypot(x, y)


def vessel(key):
    m, np = kernel()
    side = vessel_side(key)
    r, z = side[-1]
    inner = [(radius - WALL, h) for radius, h in reversed(side) if h > FLOOR]
    inner.append((np.interp(FLOOR, side[:, 1], side[:, 0]) - WALL, FLOOR))
    lip = [(r - LIP, z + LIP), (r - WALL + LIP, z + LIP)]
    profile = [(0, 0), *side, *lip, *inner, (0, FLOOR)]
    solid = m.CrossSection([profile]).revolve(96)
    if key == "pencil-cup":

        def round_square(points):
            x, y = points[:, :2].T
            radius = outline_radius(key, x, y)
            factor = np.divide(
                np.hypot(x, y), radius, out=np.ones_like(radius), where=radius > 0
            )
            points[:, :2] *= factor[:, None]
            return points

        solid = solid.warp_batch(round_square)
    return solid


def poker_chip():
    m, _ = kernel()
    # Revolve a mirrored profile. Both center lands and the two outer rims
    # share their face plane, so either orientation has first-layer contact.
    top = [
        (19.5, 2.8),
        (19.1, 3.2),
        (14.7, 3.2),
        (14.4, 2.8),
        (13.9, 2.8),
        (13.6, 3.2),
        (0, 3.2),
    ]
    bottom = [(r, 3.2 - z) for r, z in reversed(top)]
    blank = m.CrossSection([bottom + top]).revolve(128)
    slot = m.Manifold.cube((3.2, 1.15, 0.8)).translate((15.3, -0.575, 2.8))
    pair = slot + slot.mirror((0, 0, 1)).translate((0, 0, 3.2))
    slots = [
        pair.rotate((0, 0, i * 45 + offset)) for i in range(8) for offset in (-4, 4)
    ]
    return blank - m.Manifold.batch_boolean(slots, m.OpType.Add)
