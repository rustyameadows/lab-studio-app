"""Printable swatch holders. All geometry is in millimeters, with the floor at Z=0."""

import functools
import math
from dataclasses import dataclass, replace
from typing import NamedTuple

from .custom_swatches import is_custom
from .marking_mesh import kernel
from .markings import marking_fields
from .store import Conflict, SWATCH_STYLES
from .swatches import BASE, CONFIGS, RELIEF, binary_stl, join_stls, swatch_stl

FLOOR = 2.4
WALL = 2.4
RADIAL_LEAN = math.radians(35)
RADIAL_SPACING = 1.2
STAND_CAPACITIES = (6, 12, 24, 48)


class StandModel(NamedTuple):
    mesh: bytes
    size: tuple[float, float, float]
    filename: str
    preview_radius: float | None = None


@dataclass(frozen=True)
class StandSettings:
    layout: str = "strip"
    count: int = 12
    stacks: int = 1
    spacing_mm: float = 4
    clearance_mm: float = 0.6

    @classmethod
    def parse(cls, values):
        if not isinstance(values, dict) or values.keys() - (
            cls.__dataclass_fields__.keys() | {"capacity"}
        ):
            raise ValueError("Choose valid stand settings.")
        if "capacity" in values:
            values = dict(values)
            capacity = values.pop("capacity")
            if type(capacity) is not int or capacity not in STAND_CAPACITIES:
                raise ValueError("Choose a stand for 6, 12, 24 or 48 swatches.")
            stacked = values.get("layout") == "stacked"
            stacks = values.get("stacks", max(1, capacity // 12)) if stacked else 1
            if type(stacks) is not int or not 1 <= stacks <= 4 or capacity % stacks:
                raise ValueError("Choose one to four equal stacks for this capacity.")
            per_group = capacity // stacks
            if "count" in values and values["count"] != per_group:
                raise ValueError("The swatch count and capacity disagree.")
            values.update(count=per_group, stacks=stacks)
        if values.get("layout") == "radial":
            values = {"count": 24, "spacing_mm": RADIAL_SPACING, **values}
        s = cls(**values)
        if s.layout not in ("strip", "radial", "stacked"):
            raise ValueError("Choose a strip, radial or stacked stand.")
        for name, value, lo, hi in (
            ("Swatches", s.count, 1, 48),
            ("Stacks", s.stacks, 1, 4),
        ):
            if type(value) is not int or not lo <= value <= hi:
                raise ValueError(f"{name} must be a whole number from {lo} to {hi}.")
        if s.layout == "radial" and s.count not in STAND_CAPACITIES:
            raise ValueError("Choose a radial stand with 6, 12, 24 or 48 slots.")
        for name, value, lo, hi in (
            (
                "Spacing",
                s.spacing_mm,
                RADIAL_SPACING if s.layout == "radial" else 2,
                15,
            ),
            ("Clearance", s.clearance_mm, 0.2, 2),
        ):
            if type(value) not in (int, float) or not lo <= value <= hi:
                raise ValueError(f"{name} must be between {lo} and {hi} mm.")
        return s


@dataclass(frozen=True)
class Seat:
    x: float
    y: float
    z: float
    angle: float = 0
    lean: float = 0
    short_edge: bool = False


def box(width, depth, radius=0):
    m, _ = kernel()
    core = m.CrossSection.square((width - 2 * radius, depth - 2 * radius), center=True)
    return core.offset(radius, circular_segments=32) if radius else core


def union(shapes):
    m, _ = kernel()
    return m.CrossSection.batch_boolean(shapes, m.OpType.Add)


def strip_dimensions(width, slot, s):
    opening = width + s.clearance_mm
    pitch = slot + s.spacing_mm
    # Keep short strips linear. Fold long strips into parallel banks with a
    # shared divider, leaving placement margin on a 256 mm build plate.
    choices = []
    for banks in range(1, s.count + 1):
        if s.count % banks:
            continue
        across = banks * (opening + WALL) + WALL
        along = (s.count // banks) * pitch - s.spacing_mm + 2 * WALL
        choices.append((max(across, along), banks, across, along))
        if max(across, along) <= 240:
            return banks, across, along
    _, banks, across, along = min(choices)
    return banks, across, along


def strip(width, slot, grip, s):
    banks, across, along = strip_dimensions(width, slot, s)
    per_bank = s.count // banks
    pocket = box(width + s.clearance_mm, slot)
    seats = [
        Seat(
            (bank - (banks - 1) / 2) * (width + s.clearance_mm + WALL),
            (i - (per_bank - 1) / 2) * (slot + s.spacing_mm),
            FLOOR,
        )
        for bank in range(banks)
        for i in range(per_bank)
    ]
    floor = box(across, along, 1.5)
    openings = union([pocket.translate((seat.x, seat.y)) for seat in seats])
    return floor, floor - openings, grip, seats


def radial(width, depth, thickness, s):
    m, _ = kernel()
    short_edge = s.count < 48 and depth < width
    edge, upright = (depth, width) if short_edge else (width, depth)
    length = edge + s.clearance_mm
    cosine, sine = math.cos(RADIAL_LEAN), math.sin(RADIAL_LEAN)
    slope = math.tan(RADIAL_LEAN)
    mouth = (thickness + s.clearance_mm) / cosine

    def hub(count):
        return max(4, (mouth + s.spacing_mm) / (2 * math.tan(math.pi / count)))

    def pocket_depth(height):
        return min(height * 0.45, max(4, min(12, height * 0.20)))

    # Use the 48-slot enclosure as the common footprint and camera reference.
    # The smaller bodies target floor area proportional to their capacity.
    full_edge = hub(48) + width + s.clearance_mm
    full_outer = math.hypot(full_edge, slope * pocket_depth(depth) + mouth / 2) + WALL
    grip = pocket_depth(upright)
    side = slope * grip + mouth / 2
    inner = hub(s.count)
    closed_outer = math.hypot(inner + length, side) + WALL
    # Where the rim ends before the chip, keep the socket open and support
    # at least two thirds of its bottom edge so the chip rests over the base.
    minimum_outer = math.hypot(inner + 2 * length / 3, side) + WALL
    outer = min(closed_outer, max(minimum_outer, full_outer * math.sqrt(s.count / 48)))
    radius = inner + length / 2
    bore = max(1.5, inner - WALL)
    height = grip + FLOOR
    tallest = max(width, depth)
    sample_radius = math.hypot(full_edge, tallest * sine + thickness)
    preview_radius = math.hypot(
        max(full_outer, sample_radius), (FLOOR + tallest * cosine + thickness) / 2
    )
    bevel = min(0.8, (inner - bore) / 2)
    profile = m.CrossSection(
        [
            [
                (bore, 0),
                (outer - bevel, 0),
                (outer, bevel),
                (outer, height - bevel),
                (outer - bevel, height),
                (bore + bevel, height),
                (bore, height - bevel),
            ]
        ]
    )
    body = profile.revolve(192)
    cut_length = length if outer == closed_outer else max(length, outer - inner + WALL)
    cutter = (
        box(cut_length, mouth)
        .translate((inner + cut_length / 2, 0))
        .extrude(grip + 0.1)
    )
    cutter = cutter.transform([[1, 0, 0, 0], [0, 1, slope, 0], [0, 0, 1, FLOOR]])
    angles = [360 * i / s.count for i in range(s.count)]
    pockets = [cutter.rotate((0, 0, angle)) for angle in angles]
    # Rest the low corner on the pocket floor and center each chip in the same
    # sloping plane as its cutter. The preview and the STL share these seats.
    lift = thickness * sine / 2
    tangent = lift * slope
    seats = []
    for angle in angles:
        a = math.radians(angle)
        seats.append(
            Seat(
                radius * math.cos(a) - tangent * math.sin(a),
                radius * math.sin(a) + tangent * math.cos(a),
                FLOOR + lift,
                angle,
                RADIAL_LEAN,
                short_edge,
            )
        )
    return (
        m.Manifold.batch_boolean([body, *pockets], m.OpType.Subtract),
        seats,
        preview_radius,
    )


def stacked(mesh, width, depth, thickness, s):
    m, np = kernel()
    # A convex pocket follows a round coin, or the perimeter of an irregular
    # chip, without internal posts that could catch an opening during removal.
    verts = np.frombuffer(mesh, dtype=facet_type(), offset=84)["vertices"]
    outline = m.CrossSection.hull_points(
        verts.reshape(-1, 3)[:, :2].astype(float)
    ).translate((-width / 2, -depth / 2))
    pocket = outline.simplify(0.01).offset(s.clearance_mm / 2, circular_segments=48)
    outer = pocket.offset(WALL, circular_segments=48)
    step_x = width + s.clearance_mm + 2 * WALL + 3
    step_y = depth + s.clearance_mm + 2 * WALL + 3
    floors, walls, seats = [], [], []
    for i in range(s.stacks):
        col, row = i % 2, i // 2
        x, y = col * step_x, row * step_y
        floors.append(outer.translate((x, y)))
        if col:
            floors.append(box(step_x, 5).translate((x - step_x / 2, y)))
        if row:
            floors.append(box(5, step_y).translate((x, y - step_y / 2)))
        # Finger openings face outwards on each row.
        access = box(width * 0.54, step_y).translate(
            (0, step_y / 2 if row else -step_y / 2)
        )
        walls.append((outer - pocket - access).translate((x, y)))
        seats.extend(Seat(x, y, FLOOR + j * thickness) for j in range(s.count))
    return union(floors), union(walls), max(2.4, s.count * thickness - 1), seats


@functools.lru_cache(maxsize=1)
def facet_type():
    _, np = kernel()
    return np.dtype(
        [("normal", "<f4", (3,)), ("vertices", "<f4", (3, 3)), ("color", "<u2")]
    )


def preview_sample(blob, seats):
    """Reduce subpixel detail in large kits while retaining every occupied seat."""
    _, np = kernel()
    facets = np.frombuffer(blob, dtype=facet_type(), offset=84)
    target = max(1, 120_000 // seats)
    if len(facets) <= target:
        return blob

    # Cluster vertices in print coordinates before placing copies in the
    # stand. Keep more resolution through the thickness for lettering and lips.
    points, inverse = np.unique(
        facets["vertices"].reshape(-1, 3), axis=0, return_inverse=True
    )
    triangles = inverse.reshape(-1, 3)
    lower = points.min(axis=0)
    extent = points.max(axis=0) - lower
    step = max(extent[:2]) / 400
    for _ in range(12):
        pitch = np.array([step, step, min(step, extent[2] / 16)])
        cells = np.rint((points - lower) / np.maximum(pitch, 1e-12)).astype(np.int64)
        _, clusters, counts = np.unique(
            cells, axis=0, return_inverse=True, return_counts=True
        )
        clusters = clusters.ravel()
        indices = clusters[triangles]
        a, b, c = indices.T
        keep = (a != b) & (b != c) & (c != a)
        if keep.sum() <= target or step >= max(extent[:2]) / 4:
            break
        step *= 1.7
    centers = np.column_stack(
        [np.bincount(clusters, weights=v) / counts for v in points.T]
    )
    result = facets[keep].copy()
    result["vertices"] = centers[indices[keep]]
    return blob[:80] + len(result).to_bytes(4, "little") + result.tobytes()


def placed_sample(blob, seat, width, depth, thickness, flat):
    _, np = kernel()
    facets = np.frombuffer(blob, dtype=facet_type(), offset=84).copy()
    a = math.radians(seat.angle)
    c, s = math.cos(a), math.sin(a)
    yaw = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
    upright = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])
    if seat.lean:
        sine, cosine = math.sin(seat.lean), math.cos(seat.lean)
        basis = yaw @ [[1, 0, 0], [0, sine, -cosine], [0, cosine, sine]]
    else:
        basis = yaw if flat else yaw @ upright
    origin = (width / 2, depth / 2, 0) if flat else (width / 2, 0, thickness / 2)
    if seat.short_edge:
        # Turn the full-size chip in its own plane so its shorter edge rests in
        # the socket. In print coordinates the original left edge is now down.
        basis = basis @ [[0, -1, 0], [1, 0, 0], [0, 0, 1]]
        origin = (0, depth / 2, thickness / 2)
    # The kit renderer uses Y-up; the downloadable stand always uses Z-up.
    camera = upright.T
    basis = camera @ basis
    facets["vertices"] = (facets["vertices"] - origin) @ basis.T + camera @ [
        seat.x,
        seat.y,
        seat.z,
    ]
    facets["normal"] = facets["normal"] @ basis.T
    return blob[:84] + facets.tobytes()


def stand_model(data, store, preview=False):
    from .swatch_design import make_design

    house = store.swatch_style()
    if data.get("house_version", house["version"]) != house["version"]:
        raise Conflict(
            "The swatch style changed. Reopen the stand maker to use the latest shape."
        )
    settings = data.get("stand")
    if settings is None:
        settings = store.stand_style()
        settings.pop("version")
    s = StandSettings.parse(settings)
    style = data.get("style", house["style"])
    custom = store.custom_swatch(style) if is_custom(style) else None
    if not custom and style not in SWATCH_STYLES:
        raise ValueError("Choose a current swatch shape for the stand.")
    data = {**house, **data}
    fields = marking_fields(data)
    width, depth, base = (
        (custom["width"], custom["depth"], custom["thickness"])
        if custom
        else (*CONFIGS[style], BASE)
    )
    thickness = base + (RELIEF if fields and data["mark_relief"] == "raised" else 0)
    slot = thickness + s.clearance_mm
    grip = min(depth * 0.45, max(4, min(12, depth * 0.20)))
    preview_radius = None
    if s.layout == "radial":
        solid, seats, preview_radius = radial(width, depth, thickness, s)
    else:
        if s.layout == "stacked":
            mesh = custom["mesh"] if custom else swatch_stl(style, "", False)
            floor, walls, height, seats = stacked(mesh, width, depth, thickness, s)
            # Size the common view to the four-well holder. Explicit tall
            # single stacks also need space above the floor.
            margin = s.clearance_mm + 2 * WALL
            preview_radius = (
                math.hypot(
                    2 * (width + margin) + 3,
                    2 * (depth + margin) + 3,
                    FLOOR + max(12, s.count) * thickness,
                )
                / 2
            )
        else:
            floor, walls, height, seats = strip(width, slot, grip, s)
            # The longest dimension can occur at 24, before the 48-slot fold.
            footprints = (
                strip_dimensions(width, slot, replace(s, count=n))
                for n in (*STAND_CAPACITIES, s.count)
            )
            preview_radius = max(
                math.hypot(w, d, FLOOR + depth) / 2 for _, w, d in footprints
            )
        solid = floor.simplify(0.005).extrude(FLOOR) + walls.simplify(0.005).extrude(
            height
        ).translate((0, 0, FLOOR))
    x, y, z, xx, yy, zz = solid.bounding_box()
    size = (xx - x, yy - y, zz - z)
    mesh = solid.simplify(0.001).to_mesh64()
    verts = mesh.vert_properties[:, :3].tolist()
    faces = ((verts[a], verts[b], verts[c]) for a, b, c in mesh.tri_verts.tolist())
    name = (
        f"{s.layout}-{s.stacks}x{s.count}"
        if s.layout == "stacked"
        else f"{s.layout}-{s.count}"
    )
    if not preview:
        return StandModel(binary_stl(faces), size, f"{name}-stand.stl")
    parts = [binary_stl(faces, 1, lambda x, y, z: (x, z, -y))]
    ids = data.get("filament_ids", [])
    if (
        not isinstance(ids, list)
        or len(ids) > 6
        or any(type(i) is not int or i < 0 for i in ids)
    ):
        raise ValueError("Preview up to six library colors.")
    fill = data.get("fill", "full")
    if fill not in ("empty", "half", "full"):
        raise ValueError("Choose an empty, half-full or full preview.")
    if ids and fill != "empty":
        rows = {r["id"]: r for r in store.list("filaments")}
        if any(i and i not in rows for i in ids):
            raise ValueError("A preview filament is no longer available.")
        samples = []
        for i, filament in enumerate(ids[: len(seats)]):
            design = make_design(
                style, custom, rows.get(filament), fields, data["sticker"], data
            )
            samples.append(
                design.preview(2 + i, 8 if data["text_filament"] != "same" else 0)
            )
        if s.layout == "stacked":
            # Half-full wells must fill upwards from their floor, even when
            # each well holds an odd number of chips.
            occupied = [
                index
                for index in range(len(seats))
                if fill == "full"
                or index % s.count < (s.count + 1 - (index // s.count) % 2) // 2
            ]
        else:
            occupied = range(0, len(seats), 2 if fill == "half" else 1)
        samples = [preview_sample(blob, max(1, len(occupied))) for blob in samples]
        for j, index in enumerate(occupied):
            seat = seats[index]
            i = (j + (index // s.count if s.layout == "stacked" else 0)) % len(samples)
            parts.append(
                placed_sample(
                    samples[i], seat, width, depth, thickness, s.layout == "stacked"
                )
            )
    return StandModel(join_stls(parts), size, f"{name}-stand.stl", preview_radius)
