"""Flush, nozzle-sized filament strokes on the finished model in print coordinates."""

import math
import re
from collections import defaultdict

from .design_stamps import closest_surface
from .marking_mesh import kernel
from .surface_library import number
from .surface_masks import mask_regions, mask_sets

# The Studio's supported P1S and P2S presets both use the 0.4 mm nozzle.
NOZZLE_MM = 0.4
MAX_STROKES = 256
MAX_POINTS = 8192


def validated(strokes, filaments, part_count):
    if not isinstance(strokes, list) or len(strokes) > MAX_STROKES:
        raise ValueError(f"Use up to {MAX_STROKES} freehand surface strokes.")
    result, ids, total = [], set(), 0
    for stroke in strokes:
        if not isinstance(stroke, dict):
            raise ValueError("Invalid freehand surface stroke.")
        key, ink = stroke.get("id"), stroke.get("filament")
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key) or key in ids:
            raise ValueError("Each freehand stroke needs a unique ID.")
        if type(ink) is not int or ink not in filaments:
            raise ValueError("Choose an owned brush filament or the eraser.")
        part, layers = stroke.get("part"), stroke.get("height_layers", 1)
        if part is not None and (type(part) is not int or not 0 <= part < part_count):
            raise ValueError("Choose an existing named part for this brush stroke.")
        if type(layers) is not int or not 1 <= layers <= 100:
            raise ValueError("Choose a side brush height of 1–100 whole print layers.")
        width = number(stroke.get("width_mm"), NOZZLE_MM, 40, "Brush width (mm)")
        points = stroke.get("points")
        if not isinstance(points, list) or not points:
            raise ValueError("A freehand stroke needs at least one surface point.")
        total += len(points)
        if total > MAX_POINTS:
            raise ValueError(f"Use up to {MAX_POINTS:,} freehand surface points per design.")
        anchors = []
        for row in points:
            if (not isinstance(row, list) or len(row) != 6
                    or any(type(a) not in (float, int) or not -2 <= a <= 2 for a in row)
                    or row[2] < -.5):
                raise ValueError("Choose finite model coordinates and an outward normal for each brush point.")
            length = math.hypot(*row[3:])
            if not .9 <= length <= 1.1:
                raise ValueError("A brush point needs an outward unit surface normal.")
            anchors.append(list(row) if abs(length-1) < 1e-12 else [*row[:3], *(a/length for a in row[3:])])
        ids.add(key)
        result.append(dict(id=key, filament=ink, width_mm=width, height_layers=layers, points=anchors,
                           **({"part": part} if part is not None else {})))
    return result


def first_region(doc):
    return len(doc["regions"]) + len(mask_regions(doc)) + len(doc.get("stamps", []))


def bed_stroke_width(doc, parts):
    strokes = doc.get("surface_strokes", [])
    painted_lines = doc.get("slice_paint", [])
    if not strokes and not painted_lines:
        return None
    start = first_region(doc)
    line_region = start + len(strokes)
    first_z = doc["layer"] / 2
    widths = []
    bed_inks = set()
    for region, ink, solid in parts:
        if not start <= region <= line_region:
            continue
        bounds = solid.bounding_box()
        if not bounds[2] <= first_z < bounds[5]:
            continue
        if region == line_region:
            bed_inks.add(ink)
        else:
            widths.append(strokes[region-start]["width_mm"])
    widths.extend(max(NOZZLE_MM, group["width"]) for group in painted_lines
                  if group["filament"] in bed_inks and group["z"]-group["height"] <= first_z < group["z"])
    return min(widths, default=None)


def part_owners(doc):
    owners = {i: i for i in range(len(doc.get("part_names", [])))}
    for part, start, masks in mask_sets(doc):
        if part is not None:
            owners.update(dict.fromkeys(range(start, start+len(masks["regions"])), part))
    return owners


def sample_path(stroke, doc):
    """Intermediate surface hits let a straight pointer segment follow a curved wall."""
    _, np = kernel()
    raw = np.asarray(stroke["points"], dtype=float)
    raw[:, :3] *= [doc["width"], doc["width"], doc["height"]]
    step = max(1.0, min(4., stroke["width_mm"] * 2))
    yield raw[0], True
    for a, b in zip(raw, raw[1:]):
        if np.dot(a[3:], b[3:]) < -.5:
            # Separate visible sides of a thin wall must not be joined through it.
            yield None, False
        else:
            count = math.ceil(np.linalg.norm(b[:3]-a[:3]) / step)
            for i in range(1, count):
                sample = a + (b-a)*(i/count)
                sample[3:] /= np.linalg.norm(sample[3:])
                yield sample, False
        yield b, True


def dab(contact, stroke, layer, circle, top_layer):
    """Tangent footprint, inset into the visible material and capped at its local thickness."""
    _, np = kernel()
    point, normal, thickness, _ = contact
    width, side_height = stroke["width_mm"], layer * stroke["height_layers"]
    horizontal = math.hypot(*normal[:2])
    u = np.array([-normal[1], normal[0], 0.])/horizontal if horizontal > 1e-10 else np.array([1., 0., 0.])
    v = np.cross(normal, u)
    side = horizontal >= abs(normal[2])
    inset_direction = normal
    if side:
        # Center the nominal side height on complete deposited layers. In
        # particular a horizontal one-layer line stays on one physical layer.
        first = math.floor(point[2]/layer - stroke["height_layers"]/2 + .5)
        first = max(0, min(first, top_layer - stroke["height_layers"]))
        center_z = (first + stroke["height_layers"]/2) * layer
        inset_direction = np.array([normal[0]/horizontal, normal[1]/horizontal, 0.])
        # Follow the sloping side at the snapped Z. Insetting horizontally keeps
        # the channel within precisely these layers even on a chamfer.
        v = np.array([0.,0.,1.]) - inset_direction * (normal[2]/horizontal)
        point = point + (center_z - point[2]) * v
        radius_v = side_height/2
    else:
        radius_v = .5 * math.hypot(width * normal[2], side_height * horizontal)
    ring = point + circle[:, :1] * (width/2) * u + circle[:, 1:] * radius_v * v
    depth = min(max(NOZZLE_MM*2*horizontal, 2*layer), thickness * .75)
    outer = max(.025, min(.15, width/10))
    if side:
        outer += abs(normal[2]/horizontal)*layer/2
    return np.vstack((ring + inset_direction*outer, ring - inset_direction*depth)), side


def cutter(body, stroke, doc):
    m, np = kernel()
    width, layer = stroke["width_mm"], doc["layer"]
    phi = np.arange(32) * (math.tau/32)
    circle = np.column_stack((np.cos(phi), np.sin(phi)))
    bounds = body.bounding_box()
    length = math.dist(bounds[:3], bounds[3:]) + width + 1
    top_layer = math.ceil(bounds[5]/layer - 1e-8)
    solids, sections = [], defaultdict(list)
    previous = None
    for sample, anchor in sample_path(stroke, doc):
        contact = None
        if sample is not None:
            normal = sample[3:]
            horizontal = math.hypot(*normal[:2])
            if horizontal >= abs(normal[2]):
                normal = np.array([normal[0]/horizontal,normal[1]/horizontal,0.])
            contact = closest_surface(body, sample[:3], normal, length)
        # A named-part stroke must never jump to a distant part face along its
        # normal. Unrestricted authored anchors can follow a raised stamp on resize.
        local = not anchor or "part" in stroke or not doc.get("stamps")
        if contact is None or contact[2] < 1e-6 or (local and contact[3] > max(1., width/2)):
            previous = None
            continue
        current = dab(contact, stroke, layer, circle, top_layer)
        vertices = np.vstack((previous[0], current[0])) if previous is not None else current[0]
        sweep = m.Manifold.hull_points(vertices)
        if current[1] and (previous is None or previous[1]):
            lo, hi = vertices[:,2].min(), vertices[:,2].max()
            for k in range(max(0, math.ceil(lo/layer-.5-1e-8)), math.floor(hi/layer-.5+1e-8)+1):
                section = sweep.slice((k + .5) * layer)
                if not section.is_empty():
                    sections[k].append(section)
        else:
            solids.append(sweep)
        previous = current
    for k, pieces in sections.items():
        section = m.CrossSection.batch_boolean(pieces, m.OpType.Add)
        solids.append(section.extrude(layer).translate((0, 0, k*layer)))
    return m.Manifold.batch_boolean(solids, m.OpType.Add) if solids else m.Manifold()


def apply_strokes(parts, doc, piece_owners=None):
    """Later paint wins. An eraser reserves its area for the original underlying material."""
    m, _ = kernel()
    start, owners = first_region(doc), part_owners(doc)
    bodies, cuts = {}, []
    for i, stroke in enumerate(doc["surface_strokes"]):
        part = stroke.get("part")
        if not stroke["filament"] and not cuts:
            continue
        if part not in bodies:
            source = [s for idx, _, s in parts if part is None or owners.get(idx) == part]
            if not source:
                raise ValueError("The painted part has no remaining printable material.")
            bodies[part] = source[0] if len(source) == 1 else m.Manifold.batch_boolean(source, m.OpType.Add)
        volume = cutter(bodies[part], stroke, doc)
        if not volume.is_empty():
            cuts.append((start+i, stroke["filament"], part, volume, volume.bounding_box()))
    original, painted = [], defaultdict(list)
    for idx, ink, solid in parts:
        bounds = solid.bounding_box()
        lower, unchanged = solid, []
        for region, color, part, volume, box in reversed(cuts):
            if part is not None and owners.get(idx) != part:
                continue
            if any(bounds[k+3] <= box[k] or box[k+3] <= bounds[k] for k in range(3)):
                continue
            inside, lower = lower.split(volume)
            if inside.status() != m.Error.NoError or lower.status() != m.Error.NoError:
                raise ValueError("A freehand stroke could not be registered to this surface.")
            if inside.volume() > 1e-9:
                if color == 0:
                    unchanged.append(inside)
                else:
                    # During preview, retain the owner under each portion of an
                    # unscoped stroke so a later part-restricted brush can hit it.
                    owner = owners.get(idx, -1) if piece_owners is not None else -1
                    painted[region, color, owner].append(inside)
        if lower.volume() > 1e-9:
            unchanged.append(lower)
        if unchanged:
            original.append((idx, ink, unchanged[0] if len(unchanged) == 1 else
                             m.Manifold.batch_boolean(unchanged, m.OpType.Add)))
    for (region, color, owner), pieces in sorted(painted.items()):
        volume = pieces[0] if len(pieces)==1 else m.Manifold.batch_boolean(pieces, m.OpType.Add)
        if volume.status() != m.Error.NoError:
            raise ValueError("A freehand stroke could not be converted to a printable material volume.")
        original.append((region, color, volume))
        if owner >= 0:
            piece_owners[volume] = owner
    return original
