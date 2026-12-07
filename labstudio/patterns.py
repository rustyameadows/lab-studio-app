"""Printable repeats. Row zero is the first physical course above the build plate."""

import hashlib
import json
import math
from contextlib import closing
from functools import lru_cache

from .marking_mesh import kernel
from .sample_size import FORMS, size_options, pattern_height
from .store import Conflict, Missing
from .surface_library import number, string


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be a whole number from {low} to {high}.")
    return value


def validate(data):
    name = string(data.get("name", ""), 80, "Pattern name").strip()
    if not name:
        raise ValueError("Name your pattern.")
    shape = data.get("shape")
    if not isinstance(shape, str) or shape not in FORMS:
        raise ValueError("Choose a sample form.")
    palette = data.get("palette")
    if not isinstance(palette, list) or not 1 <= len(palette) <= 8:
        raise ValueError("Choose one to eight library filaments.")
    for entry in palette:
        integer(entry, 1, 2**31 - 1, "Filament ID")
    if len(set(palette)) != len(palette):
        raise ValueError("Use each filament once in the palette.")
    rows = data.get("rows")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 192:
        raise ValueError("Use one to 192 courses per repeat.")
    width = len(rows[0]) if isinstance(rows[0], list) else 0
    integer(width, 1, 8, "Columns")
    for row in rows:
        if not isinstance(row, list) or len(row) != width:
            raise ValueError("Each course needs the same number of columns.")
        for index in row:
            integer(index, 0, len(palette) - 1, "Palette index")
    layer = number(data.get("layer", 0.2), 0.12, 0.28, "Layer height")
    if layer not in (0.12, 0.16, 0.2, 0.24, 0.28):
        raise ValueError("Choose a supported layer height.")
    size = size_options(data, shape, layer)
    return dict(
        **size,
        name=name,
        shape=shape,
        palette=palette,
        rows=rows,
        layer=layer,
        repeats=integer(data.get("repeats", 4), 1, 12, "Horizontal repeats"),
        stretch=integer(data.get("stretch", 1), 1, 8, "Layers per course"),
        phase=integer(data.get("phase", 0), 0, len(rows) - 1, "Starting course"),
    )


def record(row):
    if row is None:
        raise Missing()
    return dict(json.loads(row["body"]), id=row["id"], revision=row["revision"])


def list_designs(store):
    with closing(store.connect()) as db:
        return [
            record(r)
            for r in db.execute("SELECT * FROM pattern_designs ORDER BY id DESC")
        ]


def read(store, item):
    with closing(store.connect()) as db:
        return record(
            db.execute("SELECT * FROM pattern_designs WHERE id=?", (item,)).fetchone()
        )


def save(store, data, item=None):
    spec = validate(data)
    with closing(store.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        for key in spec["palette"]:
            if not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (key,)
            ).fetchone():
                raise ValueError("Replace the missing filament in the palette.")
        body = json.dumps(spec)
        if item is None:
            item = db.execute(
                "INSERT INTO pattern_designs(revision,body) VALUES(1,?)", (body,)
            ).lastrowid
            revision = 1
        else:
            prev = record(
                db.execute(
                    "SELECT * FROM pattern_designs WHERE id=?", (item,)
                ).fetchone()
            )
            if prev["revision"] != data.get("revision"):
                raise Conflict(
                    "Another editor saved this pattern. Save a copy or reopen the latest version."
                )
            revision = prev["revision"] + 1
            db.execute(
                "UPDATE pattern_designs SET revision=?,body=? WHERE id=?",
                (revision, body, item),
            )
    return dict(spec, id=item, revision=revision)


@lru_cache(maxsize=128)
def template(
    shape,
    columns,
    repeats,
    sample_height_mm=None,
    sample_width_mm=None,
    sample_depth_mm=None,
    sample_diameter_mm=None,
):
    """One common perimeter and height profile for both the preview and exported solid."""
    if not isinstance(shape, str) or shape not in FORMS:
        raise ValueError("Unknown sample form.")
    integer(columns, 1, 8, "Columns")
    integer(repeats, 1, 12, "Repeats")
    size_options(
        dict(
            sample_height_mm=sample_height_mm,
            sample_width_mm=sample_width_mm,
            sample_depth_mm=sample_depth_mm,
            sample_diameter_mm=sample_diameter_mm,
        ),
        shape,
        0.12,
    )
    w, d, h = FORMS[shape]
    w, d = (
        sample_width_mm or sample_diameter_mm or w,
        sample_depth_mm or sample_diameter_mm or d,
    )
    h = sample_height_mm or h
    n = columns * repeats
    points, roles = [], []
    if shape in ("cube", "tile"):
        corners = [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)]
        for face, (x, y) in enumerate(corners):
            ex, ey = corners[(face + 1) % 4]
            count = 1 if shape == "tile" and x == ex else n
            for i in range(count):
                points.append([x + (ex - x) * i / count, y + (ey - y) * i / count])
                if shape == "tile" and x == ex:
                    role = columns - 1 if x > 0 else 0
                else:
                    role = (n - 1 - i if shape == "tile" and face == 2 else i) % columns
                roles.append(role)
    else:
        per = max(1, round(96 / n))
        if sample_diameter_mm:
            multiple = 4 // math.gcd(4, n)
            per = multiple * math.ceil(per / multiple)
        for i in range(n * per):
            a = 2 * math.pi * i / (n * per)
            points.append([w * math.cos(a) / 2, d * math.sin(a) / 2])
            roles.append(i // per % columns)
    rings = [[0, 1], [h, 1]]
    if shape == "spindle":
        rings = [
            [h * i / 24, (13 + 3 * math.cos(2 * math.pi * i / 24)) / 16]
            for i in range(25)
        ]
    if shape == "sphere":
        # Latitude spacing retains a round crown and a flat foot on the build plate.
        start = math.asin(-14 / 16)
        angles = [start + (math.pi / 2 - start) * i / 40 for i in range(41)]
        if sample_diameter_mm and 0 not in angles:
            angles = sorted([*angles, 0])
        rings = [[(14 + 16 * math.sin(a)) * h / 30, math.cos(a)] for a in angles]
        rings[0][0], rings[-1] = 0, [h, 0]
    return dict(dimensions=[w, d, h], points=points, columns=roles, rings=rings)


def tile_for(store, data):
    spec = validate(data)
    library = {row["id"]: row for row in store.list("filaments")}
    count = math.ceil(
        round(pattern_height(spec) / (spec["layer"] * spec["stretch"]), 8)
    )
    rows = spec["rows"]
    used = sorted(
        {
            i
            for course in range(count)
            for i in rows[(course + spec["phase"]) % len(rows)]
        }
    )
    try:
        materials = {
            i: {
                k: library[spec["palette"][i]].get(k)
                for k in (
                    "id",
                    "name",
                    "brand",
                    "material",
                    "material_id",
                    "color",
                    "diameter_mm",
                )
            }
            for i in used
        }
    except KeyError:
        raise ValueError("Replace the missing filament before exporting.") from None
    first, *rest = used
    code = (
        hashlib.sha256(json.dumps(spec, sort_keys=True).encode())
        .hexdigest()[:10]
        .upper()
    )
    return dict(
        code=code,
        shape=spec["shape"],
        profile=dict(spec, kind="pattern"),
        height=0,
        filament=materials[first],
        yarns={str(i): materials[i] for i in rest},
    )


def solid_for(mesh):
    m, np = kernel()
    points, rings = mesh["points"], mesh["rings"]
    # Construct the same ruled exterior used by the renderer. Weld the sphere pole.
    vertices, faces, prev = [], [], []
    for z, scale in rings:
        ring = []
        for x, y in points if scale else [(0, 0)]:
            ring.append(len(vertices))
            vertices.append([scale * x, scale * y, z])
        if len(ring) == 1:
            ring *= len(points)
        if prev:
            for i in range(len(points)):
                j = (i + 1) % len(points)
                faces.append([prev[i], prev[j], ring[j]])
                if ring[i] != ring[j]:
                    faces.append([prev[i], ring[j], ring[i]])
        else:
            center = len(vertices)
            vertices.append([0, 0, z])
            faces.extend(
                [center, ring[(i + 1) % len(ring)], ring[i]] for i in range(len(ring))
            )
        prev = ring
    if prev[0] != prev[1]:
        center = len(vertices)
        vertices.append([0, 0, rings[-1][0]])
        faces.extend(
            [center, prev[i], prev[(i + 1) % len(prev)]] for i in range(len(prev))
        )
    return m.Manifold(
        m.Mesh64(np.array(vertices, dtype=np.float64), np.array(faces, dtype=np.uint64))
    )


def material_parts(tile):
    m, _ = kernel()
    spec = tile["profile"]
    rows = spec["rows"]
    mesh = template(
        spec["shape"],
        len(rows[0]),
        spec["repeats"],
        pattern_height(spec),
        spec.get("sample_width_mm"),
        spec.get("sample_depth_mm"),
        spec.get("sample_diameter_mm"),
    )
    whole = solid_for(mesh)
    materials = {f["id"]: f for f in (tile["filament"], *tile["yarns"].values())}
    if len(materials) == 1:
        return [(spec["name"], tile["filament"], whole)]
    w, d, h = mesh["dimensions"]
    # The first column continues into the core. Other colors occupy a 1.2 mm skin.
    inner = whole.scale(((w - 2.4) / w, (d - 2.4) / d, 1))
    outer = whole - inner
    columns = []
    for c in range(1, len(rows[0])):
        wedges = []
        for i, col in enumerate(mesh["columns"]):
            if col == c:
                p, q = mesh["points"][i], mesh["points"][(i + 1) % len(mesh["points"])]
                wedges.append(
                    m.CrossSection(
                        [[(0, 0), (2 * p[0], 2 * p[1]), (2 * q[0], 2 * q[1])]]
                    )
                )
        mask = (
            m.CrossSection.batch_boolean(wedges, m.OpType.Add)
            .extrude(h + 2)
            .translate((0, 0, -1))
        )
        columns.append(outer ^ mask)
    columns.insert(
        0, whole - m.Manifold.batch_boolean(columns, m.OpType.Add) if columns else whole
    )
    pieces = {k: [] for k in materials}
    step = spec["layer"] * spec["stretch"]
    for c, column in enumerate(columns):
        runs = {}
        for i in range(math.ceil(round(h / step, 8))):
            key = spec["palette"][rows[(i + spec["phase"]) % len(rows)][c]]
            spans = runs.setdefault(key, [])
            if spans and spans[-1][1] == i:
                spans[-1][1] += 1
            else:
                spans.append([i, i + 1])
        rest = column
        for index, (key, spans) in enumerate(runs.items()):
            if index == len(runs) - 1:
                pieces[key].append(rest)
            else:
                slabs = [
                    m.Manifold.cube((w + 2, d + 2, (b - a) * step)).translate(
                        (-w / 2 - 1, -d / 2 - 1, a * step)
                    )
                    for a, b in spans
                ]
                part, rest = rest.split(m.Manifold.batch_boolean(slabs, m.OpType.Add))
                pieces[key].append(part)
    return [
        (
            materials[k]["name"],
            materials[k],
            m.Manifold.batch_boolean(parts, m.OpType.Add),
        )
        for k, parts in pieces.items()
        if parts
    ]
