"""A coordinated, compact P2S chess side for the transition-material study."""

import math

from .design_assembly import Assembly
from .marking_mesh import kernel

# Printable envelopes of the receiving pieces, in mm. Tool preferences refer to
# the three native display slots (field, lattice, trim), never physical AMS bays.
COURT = (
    ("pawn", 21.6, 32.0, 8, 1),
    ("rook", 25.8, 36.4, 2, 3),
    ("knight", 25.8, 42.0, 2, 1),
    ("bishop", 25.8, 46.0, 2, 2),
)
COLORS = ("#68724D", "#F4F1E6", "#F6C93C")


def court_receivers():
    return [dict(form="court-" + form, width=width, height=height, count=count,
                 preferred_tool=tool) for form, width, height, count, tool in COURT]


def fluted(solid, width, height, petals):
    from .design_geometry import size

    w, h = size(solid)
    resized = solid.scale((width / w, width / w, height / h))
    _, np = kernel()

    def cut_flutes(points):
        v = points.copy()
        level = np.clip((v[:, 2] / height - .035) / .21, 0, 1)
        angle = np.arctan2(v[:, 1], v[:, 0])
        v[:, :2] *= (1 - .065 * np.sin(math.pi * level) ** 2
                     * (.5 + .5 * np.cos(petals * angle)) ** 2)[:, None]
        return v

    return resized.warp_batch(cut_flutes)


def court_piece(key):
    from .design_geometry import stock

    form, width, height, _, _ = next(row for row in COURT if key == "court-" + row[0])
    piece = fluted(stock(form), width, height, 12)
    if form == "knight":
        # A sculpted rein grows from the chest to the muzzle. Without it the
        # native knight starts the tip of its nose in midair on this scale.
        m, _ = kernel()
        rein = m.Manifold.sphere(1.15, 24)
        piece += m.Manifold.batch_hull([
            rein.translate((-5.1, 0, 14.8)), rein.translate((-7.9, 0, 21.8)),
            rein.translate((-11.6, 0, 27.4)),
        ])
    return piece


def lattice(height, repeats, twist, phase):
    """Crossed helical partitions leave a linked diamond figure on the mantle."""
    m, _ = kernel()
    radius, half = 18, math.radians(5)
    sector = m.CrossSection([[(0, 0), (radius * math.cos(half), -radius * math.sin(half)),
                               (radius * math.cos(half), radius * math.sin(half))]])
    # Joining at the axis would give adjacent vanes a non-manifold edge.
    sector -= m.CrossSection.circle(1.2, 32)
    paths = []
    for direction in (-1, 1):
        vane = sector.extrude(height, 18, twist_degrees=direction * twist)
        paths.extend(vane.rotate((0, 0, i * 360 / repeats + phase))
                     for i in range(repeats))
    return m.Manifold.batch_boolean(paths, m.OpType.Add)


def crown_pair():
    from .design_geometry import stock

    m, _ = kernel()
    parts = []
    # Matching plinths and gilt ring frame each mantle. The king and queen
    # carry opposite pitches and different repeat counts over the same palette.
    for form, width, height, x, repeats, twist in (
        ("king", 28.4, 58.0, -16.5, 6, 75),
        ("queen", 27.6, 51.6, 16.5, 8, -64),
    ):
        body = fluted(stock(form), width, height, 12)
        bottom, top = 7.6, 24.0
        rings = [m.Manifold.cylinder(depth, 16, 16, 48).translate((0, 0, z))
                 for z, depth in ((2.4, .6), (bottom-.8, .8), (top, .8), (height*.78, 1.0))]
        trim, body = body.split(m.Manifold.batch_boolean(rings, m.OpType.Add))
        fret, field = body.split(lattice(top-bottom, repeats, twist, 0 if form == "king" else 11)
                                 .translate((0, 0, bottom)))
        for name, color, solid in zip(("Mantle", "Diamond fret", "Banding"), COLORS, (field, fret, trim)):
            parts.append((form.title()+" · "+name, color, solid.translate((x, 0, 0))))
    return Assembly(parts).centered()


def court_recipe(filaments):
    """Default printable assignments from this studio's own PLA inventory."""
    from .design_geometry import size, stock_assembly

    pair = stock_assembly("crown-pair")
    pool = [f for f in filaments if f["material"] == "PLA"]
    if len(pool) < 3:
        raise ValueError("Choose three PLA filaments for the three-color Crown pair study.")
    def rgb(h):
        return tuple(int(h[i:i+2], 16) for i in (1, 3, 5))
    palette = {}
    for color in COLORS:
        target = rgb(color)
        closest = min(pool, key=lambda f: math.dist(target, rgb(f["color"])))
        palette[color] = closest["id"]
        pool.remove(closest)
    width, height = size(pair)
    return dict(form="crown-pair", name="Crown pair", layout="parts", width=width, height=height,
                layer=.2, cuts=[], sectors=1, part_names=[p[0] for p in pair.parts],
                regions=[dict(filament=palette[p[1]]) for p in pair.parts])
