"""Original two-piece refill reels. Dimensions in mm, both print faces on Z=0."""

import io
import math
from functools import lru_cache
from itertools import pairwise
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from .marking_mesh import kernel
from .swatches import binary_stl

STYLES = {
    "slim": ("Slim", "Six straight spokes and a low-profile rim.", 2.8, 6),
    "sweep": ("Sweep", "Seven swept spokes that widen toward the rim.", 3.5, 7),
}
RIM = 100.0
HUB = 40.6
GAP = 60.5
HALF = GAP / 2
SLEEVE = 35.67
SOCKET = 36.0
LUG = 38.05
LUG_HALF_ANGLE = 7
TEST_HALF = 21.5
TURN = 30
SEGMENTS = 240
PARTS = ("socket", "keyed")


ASSEMBLY = (
    "Try the lock empty first. Keep the refill strapped and seat its notch over the locating block. "
    "Align the three lugs, press the halves together and turn the keyed half clockwise 30° "
    "when viewed from its outside face. The tooth in the opposite flange must spring back behind a rib. "
    "Gently twist back and pull the flanges apart to check they hold before removing the straps. "
    "To release, press the grooved pad beside the socket bore toward the center and hold it while untwisting."
)


def design(style):
    if not isinstance(style, str) or style not in STYLES:
        raise ValueError("Choose Slim or Sweep.")
    name, description, face, _ = STYLES[style]
    return {
        "id": style,
        "name": name,
        "description": description,
        "diameter": 2 * RIM,
        "width": round(GAP + 2 * face, 2),
        "hub": 2 * HUB,
        "gap": GAP,
        "bore": 55,
        "turn": TURN,
        "revision": 2,
        "assembly": ASSEMBLY,
    }


def polar(radius, degrees):
    angle = math.radians(degrees)
    return radius * math.cos(angle), radius * math.sin(angle)


def section(points):
    m, _ = kernel()
    return m.CrossSection([points])


def sector(points, start=0, arc=360):
    # Keep the partial arc faceting at least as fine as the full mating rings.
    count = max(5, math.ceil(SEGMENTS * arc / 360))
    return section(points).revolve(count, arc).rotate((0, 0, start))


def annulus(inside, outside):
    m, _ = kernel()
    return m.CrossSection.circle(outside, SEGMENTS) - m.CrossSection.circle(
        inside, SEGMENTS
    )


def flange(style, thickness, spokes):
    m, _ = kernel()
    rim_inner = 95.2 if style == "slim" else 94.0
    walls = [annulus(rim_inner, RIM), annulus(27.5, 46)]
    for k in range(spokes):
        spoke = []
        for i in range(31):
            t = i / 30
            radius = 41 + 57 * t
            bend = 0 if style == "slim" else -10 + 33 * t**1.7
            width = (
                6.0 - 1.5 * math.sin(math.pi * t)
                if style == "slim"
                else 5 + 3.2 * t + 2.0 * math.cos(2 * math.pi * t)
            )
            az = k * 360 / spokes + bend
            half_angle = math.degrees(width / radius)
            spoke.append(
                (polar(radius, az - half_angle), polar(radius, az + half_angle))
            )
        walls.append(section([a for a, _ in spoke] + [b for _, b in reversed(spoke)]))
    face = m.CrossSection.batch_boolean(walls, m.OpType.Add)
    for k in (0, spokes // 2):
        for radius in (90, 95):
            t = (radius - 41) / 57
            az = k * 360 / spokes + (0 if style == "slim" else -10 + 33 * t**1.7)
            face -= m.CrossSection.circle(1.5, 24).translate(polar(radius, az))
    return face.extrude(thickness)


def socket(half):
    # Socket cuts are laid out in closing-angle coordinates, then mirrored
    # together with the latch to match the flipped mating half.
    m, _ = kernel()
    body = sector(
        [
            (SOCKET, 0),
            (HUB, 0),
            (HUB, half - 0.6),
            (HUB - 0.6, half),
            (SOCKET + 0.45, half),
            (SOCKET, half - 0.45),
        ]
    )
    track = []
    for az in (0, 120, 240):
        start = az - LUG_HALF_ANGLE - 0.45
        width = 2 * LUG_HALF_ANGLE + 0.9
        entry = sector(
            [(34, half - 15.1), (38.4, half - 15.1), (38.4, half + 1), (34, half + 1)],
            start,
            width,
        )
        # The two 45-degree lug faces have 0.25 mm axial clearance on the
        # retaining side and 0.35 mm on the other. The groove is blind.
        path = sector(
            [
                (34, half - 15),
                (35, half - 14.75),
                (38.4, half - 11.35),
                (38.4, half - 9.53),
                (35, half - 6.13),
                (34, half - 6.13),
            ],
            start,
            TURN + width,
        )
        track.extend((entry, path))
    return body - m.Manifold.batch_boolean(track, m.OpType.Add)


def arc_strip(stations):
    """Annular strip with a different inner and outer radius at each angle."""
    points = [stations[0]]
    for start, end in pairwise(stations):
        steps = max(1, math.ceil((end[0] - start[0]) / 1.5))
        for step in range(1, steps + 1):
            fraction = step / steps
            points.append(tuple(a + (b - a) * fraction for a, b in zip(start, end)))
    outer_edge = [polar(outer, angle) for angle, _, outer in points]
    inner_edge = [polar(inner, angle) for angle, inner, _ in reversed(points)]
    return section(outer_edge + inner_edge)


def latch(face):
    # A beam lying flat on the print bed bends in XY. The ramp is on the
    # closing side only. The radial shoulder catches the blade on reversal.
    beam = arc_strip(
        [
            (13, 29.1, 36.8),
            (24, 28.55, 36.8),
            (30, 28.55, 33.6),
            (36, 28.9, 32.6),
            (44, 29.55, 31.8),
            (71, 29.55, 31.8),
            (80, 29.55, 33.85),
            (82.55, 29.55, 33.85),
            (82.55, 29.55, 31.8),
            (103, 29.55, 31.8),
            (108, 32.45, 34.85),
            (112, 32.45, 34.85),
        ]
    )
    pad = arc_strip(
        [
            (96, 29.55, 31.8),
            (99, 29.55, 33.7),
            (103, 29.55, 33.7),
            (108, 32.45, 34.85),
            (112, 32.45, 34.85),
        ]
    )
    spring = beam.extrude(face + 4.4) + pad.extrude(face + 6.4)
    # Two shallow grip grooves identify the release on the flush outside face.
    for radius in (30.65, 32.1):
        spring -= sector(
            [(radius - 0.42, 0), (radius + 0.42, 0), (radius, 0.42)], 98, 9
        )
    return spring


def socket_half(base, face, half):
    # Leave a solid root, finger access behind the pad, and a stop inside
    # the tip of the thumb pad. All moving edges are clear from layer one.
    pocket = arc_strip(
        [(30, 27, 35.8), (93, 27, 35.8), (98, 27, 39), (111, 27, 39), (114, 27, 35.8)]
    )
    # At the end of the thumb pad, a fixed 1.6 mm-wide ledge limits travel.
    # Its base is anchored in the flange beyond the access window.
    stop = arc_strip(
        [(108, 27.5, 29.1), (112, 27.5, 29.1), (115, 27.5, 31.0), (125, 27.5, 33.4)]
    ).extrude(face + 3)
    # Flare the outer edge of the finger opening back into the socket wall
    # at 45 degrees so the thumb recess needs no support.
    relief = sector([(35.8, 0), (39, 0), (35.8, 3.2)], 93, 21)
    hub = (socket(half) - relief).translate((0, 0, face))
    # Mirror the lock features only: the selected spoke artwork keeps its hand.
    cut = pocket.extrude(face + 0.1).mirror((0, 1, 0))
    features = hub + latch(face) + stop
    return (base - cut) + features.mirror((0, 1, 0))


def keyed(half):
    inner = SLEEVE - 2.6
    body = sector(
        [
            (HUB - 3.2, 0),
            (HUB, 0),
            (HUB, half - 0.5),
            (HUB - 0.5, half),
            (SLEEVE, half),
            (SLEEVE, half + 14.3),
            (SLEEVE - 0.45, half + 14.8),
            (inner, half + 14.8),
            (inner, half - 1.8),
            (HUB - 3.2, half - 6),
        ]
    )
    for az in (0, 120, 240):
        # Three broad rigid lugs share axial load on an unbroken pilot.
        body += sector(
            [
                (SLEEVE - 0.45, half + 6.6),
                (LUG, half + 9.45),
                (LUG, half + 11.3),
                (SLEEVE - 0.45, half + 14.15),
            ],
            az - LUG_HALF_ANGLE,
            2 * LUG_HALF_ANGLE,
        )
        # Longitudinal ribs reach the socket flange. Any of the three entry
        # positions presents a solid blade to the single releasable pawl.
        body += sector(
            [
                (37.55, half - 5.8),
                (HUB - 1, half - 5.8),
                (SLEEVE, half + 0.6),
                (SLEEVE, 2 * half - 1.15),
                (SLEEVE - 0.5, 2 * half - 0.65),
                (32.6, 2 * half - 0.65),
                (32.6, half - 0.85),
            ],
            az + 60 - 7,
            14,
        )
    key = sector(
        [(HUB - 0.5, 0), (HUB + 1.9, 0), (HUB + 1.9, 2.8), (HUB - 0.5, 5.2)], -4, 8
    )
    return body + key


@lru_cache(maxsize=8)
def half_model(style, part, test=False):
    design(style)
    if part not in PARTS:
        raise ValueError("Choose a spool half.")
    _, _, face, spokes = STYLES[style]
    half = TEST_HALF if test else HALF
    base = annulus(27.5, 44).extrude(face) if test else flange(style, face, spokes)
    if part == "socket":
        solid = socket_half(base, face, half)
    else:
        solid = base + keyed(half).translate((0, 0, face))
    if test:
        # Three complete tracks, lugs and mating blades, supported by a common
        # ring. Omit unused barrel arcs so the fit check costs less to print.
        if part == "socket":
            windows = [(-109, 65)]  # mirrored socket track runs from -38 to +8
        else:
            windows = [(17, 31), (72, 30)]
        for index in (0, 120, 240):
            for start, sweep in windows:
                solid -= sector(
                    [
                        (34, face + 2),
                        (44.5, face + 2),
                        (44.5, 2 * half + face + 1),
                        (34, 2 * half + face + 1),
                    ],
                    start + index,
                    sweep,
                )
    return solid


def placed_key(style, turn=TURN, separation=0):
    return (
        half_model(style, "keyed")
        .rotate((180, 0, -turn))
        .translate((0, 0, design(style)["width"] + separation))
    )


def stl(solid):
    mesh = solid.to_mesh64()
    return binary_stl(mesh.vert_properties[mesh.tri_verts, :3].tolist())


@lru_cache(maxsize=12)
def model_file(style, view):
    if view == "lock-test":
        socket_ring = half_model(style, "socket", test=True)
        keyed_ring = half_model(style, "keyed", test=True)
        return stl(
            socket_ring.translate((-47, 0, 0)) + keyed_ring.translate((47, 0, 0))
        )
    if view in PARTS:
        return stl(half_model(style, view))
    if view not in ("assembled", "exploded"):
        raise ValueError("Choose an assembled or exploded preview.")
    model = half_model(style, "socket") + placed_key(
        style, TURN if view == "assembled" else 0, 0 if view == "assembled" else 78
    )
    return stl(model)


def part_name(style, part):
    return f"Lab-{design(style)['name']}-R2-{part}.stl"


@lru_cache(maxsize=2)
def kit(style):
    specs = design(style)
    output = io.BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as files:
        for part in PARTS:
            files.writestr(part_name(style, part), model_file(style, part))
        files.writestr(
            "Assembly.txt",
            (
                f"Lab Studio | {specs['name']} R2 refill spool\n\n"
                f"Rim 200 mm. Assembled width {specs['width']:g} mm. Hub 81.2 mm. "
                "Flange spacing 60.5 mm. For a notched refill core around 82 mm inside and 60 mm wide. "
                "Use two R2 halves. The original lock is incompatible.\n\n"
                "Print each STL at 100% on its own plate, flat flange down. Start with rigid PETG, "
                "a 0.4 mm nozzle, 0.20 mm layers and four walls. Keep support and brim out of the latch slot. "
                "The Lock test download in Spool maker prints both working hubs on one plate.\n\n"
                f"{ASSEMBLY}\n"
            ),
        )
    return output.getvalue()


def verify_plate_layout(project, style):
    """Check the project the slicer actually arranged before offering the download."""
    with ZipFile(io.BytesIO(project)) as archive:
        layout = ET.fromstring(archive.read("Metadata/model_settings.config"))
    objects = {
        obj.get("id"): name.get("value")
        for obj in layout.findall("object")
        for name in obj.findall("metadata[@key='name']")
    }
    plates = [
        [
            objects.get(ref.get("value"))
            for ref in plate.findall("model_instance/metadata[@key='object_id']")
        ]
        for plate in layout.findall("plate")
    ]
    expected = {part_name(style, part) for part in PARTS}
    if (
        len(plates) != 2
        or any(len(names) != 1 for names in plates)
        or {p[0] for p in plates} != expected
    ):
        raise ValueError("The slicer could not place each spool half on its own plate.")


def prepare_plates(store, device, data):
    from .print_plate import read_plates, slice_project
    from .print_profiles import project_file

    project, _, name = project_file(
        "reusable-spool",
        {
            "style": data.get("style"),
            "filament_id": data.get("filament_id", 0),
            "standard_machine": device["model"],
        },
        store,
    )
    filename, sliced, stats = slice_project(project, name, all_plates=True)
    plates = read_plates(sliced, device["model"])
    expected = {part_name(data["style"], part) for part in PARTS}
    if len(plates) != 2 or {p["name"] for p in plates} != expected:
        raise ValueError("The slicer could not place each spool half on its own plate.")
    return filename, sliced, stats
