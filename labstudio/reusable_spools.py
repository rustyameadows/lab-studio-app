"""Original two-piece refill reels. Dimensions in mm, both print faces on Z=0."""

import io
import math
from functools import lru_cache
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
SLEEVE = 35.55
SOCKET = 36.0
LUG = 37.65
TURN = 30
SEGMENTS = 240
PARTS = ("socket", "keyed")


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


def socket():
    # Local Z=0 is the flange's inside face. The grooves are blind from the
    # outside, so the cardboard core sees a continuous winding surface.
    m, _ = kernel()
    body = sector(
        [
            (SOCKET, 0),
            (HUB, 0),
            (HUB, HALF - 0.6),
            (HUB - 0.6, HALF),
            (SOCKET + 0.45, HALF),
            (SOCKET, HALF - 0.45),
        ]
    )
    track = []
    for az in (0, 120, 240):
        entry = sector(
            [(34, HALF - 13), (38.15, HALF - 13), (38.15, HALF + 1), (34, HALF + 1)],
            az - 5.8,
            11.6,
        )
        # Chamfered ceiling can be printed from the flange without supports.
        path = sector(
            [
                (34, HALF - 13),
                (36.15, HALF - 13),
                (38.15, HALF - 11),
                (38.15, HALF - 8),
                (36.15, HALF - 6),
                (34, HALF - 6),
            ],
            az - 5.8,
            TURN + 11.6,
        )
        if az == 0:
            # A rounded cam across this groove compresses only the spring lug.
            cam = m.Manifold.cylinder(15, 1.85, circular_segments=48).translate(
                (*polar(39.12, 17), HALF - 15)
            )
            path -= cam
        track.extend((entry, path))
    return (body - m.Manifold.batch_boolean(track, m.OpType.Add)).mirror((0, 1, 0))


def keyed():
    # Our slide-in pilot carries three lugs. Slits beside the first lug let it
    # flex inward over the cam, then recover when the twist reaches the stop.
    inner = SLEEVE - 1.8
    body = sector(
        [
            (HUB - 3.2, 0),
            (HUB, 0),
            (HUB, HALF - 0.5),
            (HUB - 0.5, HALF),
            (SLEEVE, HALF),
            (SLEEVE, HALF + 13.2),
            (SLEEVE - 0.45, HALF + 13.8),
            (inner, HALF + 13.8),
            (inner, HALF - 1.8),
            (HUB - 3.2, HALF - 5.45),
        ]
    )
    for az in (0, 120, 240):
        body += sector(
            [
                (35.25, HALF + 6.65),
                (LUG, HALF + 9.05),
                (LUG, HALF + 10.4),
                (35.25, HALF + 12.8),
            ],
            az - 4.9,
            9.8,
        )
    for az in (-7, 7):
        body -= sector(
            [(32, HALF + 0.4), (39, HALF + 0.4), (39, HALF + 15), (32, HALF + 15)],
            az - 0.9,
            1.8,
        )
    # Refill core locating block, with a lead-in and room for the refill strap.
    key = sector(
        [(HUB - 0.5, 0), (HUB + 1.9, 0), (HUB + 1.9, 2.8), (HUB - 0.5, 5.2)], -4, 8
    )
    return body + key


@lru_cache(maxsize=4)
def half_model(style, part):
    design(style)
    if part not in PARTS:
        raise ValueError("Choose a spool half.")
    _, _, face, spokes = STYLES[style]
    hub = socket() if part == "socket" else keyed()
    return flange(style, face, spokes) + hub.translate((0, 0, face))


def placed_key(style, turn=TURN, separation=0):
    return (
        half_model(style, "keyed")
        .rotate((180, 0, -turn))
        .translate((0, 0, design(style)["width"] + separation))
    )


def stl(solid):
    mesh = solid.to_mesh64()
    return binary_stl(mesh.vert_properties[mesh.tri_verts, :3].tolist())


@lru_cache(maxsize=10)
def model_file(style, view):
    if view in PARTS:
        return stl(half_model(style, view))
    if view not in ("assembled", "exploded"):
        raise ValueError("Choose an assembled or exploded preview.")
    model = half_model(style, "socket") + placed_key(
        style, TURN if view == "assembled" else 0, 0 if view == "assembled" else 78
    )
    return stl(model)


def part_name(style, part):
    return f"Lab-{design(style)['name']}-{part}.stl"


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
                f"Lab Studio | {specs['name']} refill spool\n\n"
                f"Rim 200 mm. Assembled width {specs['width']:g} mm. Hub 81.2 mm. "
                "Flange spacing 60.5 mm. For a notched refill core around 82 mm inside and 60 mm wide. "
                "Check your core before printing. Pair Lab Studio halves.\n\n"
                "Print one of each STL at 100% in millimeters, on separate plates, flat flange down. "
                "Start with a rigid filament, 0.4 mm nozzle and 0.20 mm layers. "
                "Keep the original bed orientation. Try the lock empty first.\n\n"
                "Keep the refill straps on. Fit the core notch over the keyed half's block. "
                "Align the three lugs with the socket openings. Press the halves together and turn "
                "the keyed half clockwise, viewed from its outside face, 30 degrees to the stop. "
                "Check the flanges resist pulling apart before removing the straps. "
                "Turn back to release. The paired holes near the rim hold a filament end.\n"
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
