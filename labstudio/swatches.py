"""Flat-bottom swatches in millimeters, shared by previews, STL and 3MF exports."""

import csv
import io
import re
import struct
import tempfile
import zipfile
from dataclasses import dataclass, replace
from math import atan2, ceil, cos, pi, sin, sqrt, tau

from .custom_swatches import is_custom
from .markings import Inscription, label_text, marking_fields, preview
from .store import SWATCH_STYLES, Conflict, Missing, valid_revision

# Three-column glyphs, each digit a three-bit scanline read from top to bottom.
FONT = dict(
    zip(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789- ",
        (
            "25755",
            "65656",
            "34443",
            "65556",
            "74647",
            "74644",
            "34553",
            "55755",
            "72227",
            "11152",
            "55655",
            "44447",
            "57755",
            "57775",
            "25552",
            "65644",
            "25531",
            "65655",
            "34216",
            "72222",
            "55557",
            "55552",
            "55775",
            "55255",
            "55222",
            "71247",
            "75557",
            "26227",
            "71247",
            "71217",
            "55711",
            "74617",
            "74657",
            "71111",
            "75757",
            "75717",
            "00700",
            "00000",
        ),
    )
)
FONT.update({".": "00002", "+": "02720", "&": "25253", "/": "11244",
             "(": "24442", ")": "21112", "?": "25102"})
CONFIGS = {"index": (64, 36), "tag": (56, 26), "medallion": (44, 44),
           "viewfinder": (48, 60), "tile": (42, 42), "capsule": (62, 28)}
BASE, RELIEF = 2.4, 0.6
SLOT_WIDTH, SLOTS = 3.8, 6
STAND_WIDTH, RAIL, FLOOR = 66, 3, 3


def filament_row(store, item, *, connection=None):
    if type(item) is not int or item < 0:
        raise ValueError("Choose a library filament.")
    if item:
        row = next((r for r in store.list("filaments", connection=connection) if r["id"] == item), None)
        if not row:
            raise Missing()
        return row


def text_filament(choice, store, *, connection=None):
    if choice == "same":
        return None
    if choice == "slicer":
        return {"name": "Text filament", "color": "#EEEEEE"}
    if type(choice) is not int or choice <= 0:
        raise ValueError("Choose a text filament.")
    return filament_row(store, choice, connection=connection)


def marking_previews(data, store):
    fields = marking_fields(data)
    _, _, sticker = options(data)
    row = filament_row(store, data.get("filament_id", 0))
    from .swatch_design import make_design
    styles = data.get("shapes", list(SWATCH_STYLES))
    if not isinstance(styles,list) or len(styles)>64 or any(s not in SWATCH_STYLES and not is_custom(s) for s in styles):
        raise ValueError("Choose valid swatch shapes.")
    results = {}
    for style in styles:
        custom = store.custom_swatch(style) if is_custom(style) else None
        try:
            results[style] = preview(make_design(style,custom,row,fields,sticker,data).mark)
        except ValueError as error:
            results[style] = {"error":str(error)}
    return results


def card(style, label, sticker, part="whole"):
    width, depth = CONFIGS[style]
    # Later rectangles replace the previous height inside their footprint.
    patches = [(0, 0, width, depth, BASE)]
    if style == "tag":
        patches += [(0, depth - 4, 3, depth, 0), (5, depth - 9, 10, depth - 4, 0)]
    else:
        patches.append((width - 8, depth - 3, width, depth, 0))
    if sticker:
        left = 14 if style == "tag" else 4
        patches.append((left, depth - 13, left + 24, depth - 3, BASE - 0.6))
    for i in range(5):
        x = width - 16 + i * 2.4
        patches.append((x, depth - 14, x + 1.2, depth - 6, BASE + RELIEF))
    if part == "body":
        return patches
    if part == "text":
        patches = []
    for index, char in enumerate(label):
        x = 4 + index * 4.8
        for line, mask in enumerate(FONT[char]):
            bits = f"{int(mask):03b}"
            for run in re.finditer("1+", bits):
                y = 3 + (4 - line) * 1.45
                patches.append(
                    (
                        x + run.start() * 1.2,
                        y,
                        x + run.end() * 1.2,
                        y + 1.1,
                        BASE + RELIEF,
                    )
                )
    return patches


def stand():
    pitch = SLOT_WIDTH + RAIL
    depth = RAIL + SLOTS * pitch
    patches = [(0, 0, STAND_WIDTH, depth, FLOOR)]
    for i in range(SLOTS + 1):
        y = i * pitch
        patches.append((0, y, STAND_WIDTH, y + RAIL, 13))
    return patches


def triangles(patches, y_breaks=()):
    # A shared rectilinear grid ensures that every face boundary has the same
    # vertices on both sides, including the vertical sides of stepped features.
    patches = [tuple(round(v, 4) for v in patch) for patch in patches]
    xs = sorted({x for x, _, xx, _, _ in patches for x in (x, xx)})
    ys = sorted({y for _, y, _, yy, _ in patches for y in (y, yy)}.union(y_breaks))
    levels = sorted({0, *(p[4] for p in patches)})
    nx, ny = len(xs) - 1, len(ys) - 1
    heights = [[0] * ny for _ in range(nx)]
    for x0, y0, x1, y1, z in patches:
        for i in range(xs.index(x0), xs.index(x1)):
            for j in range(ys.index(y0), ys.index(y1)):
                heights[i][j] = z

    def quad(a, b, c, d):
        yield a, b, c
        yield a, c, d

    for i in range(nx):
        for j in range(ny):
            h = heights[i][j]
            if not h:
                continue
            x, xx = xs[i : i + 2]
            y, yy = ys[j : j + 2]
            corners = [(x, y), (xx, y), (xx, yy), (x, yy)]
            yield from quad(*[(a, b, h) for a, b in corners])
            yield from quad(*[(a, b, 0) for a, b in reversed(corners)])
            neighbors = [(i, j - 1), (i + 1, j), (i, j + 1), (i - 1, j)]
            for k, (ni, nj) in enumerate(neighbors):
                other = heights[ni][nj] if 0 <= ni < nx and 0 <= nj < ny else 0
                a, b = corners[k], corners[(k + 1) % 4]
                for lo, hi in zip(levels, levels[1:]):
                    if other <= lo < hi <= h:
                        yield from quad((*a, lo), (*b, lo), (*b, hi), (*a, hi))


def medallion_faces(patches):
    # Match the marked rectangular core edge for edge with a circular outer band.
    left, bottom, right, top, _ = patches[0]
    for face in triangles(patches):
        if any(all(p[axis] == edge for p in face) for axis, edge in
               ((0, left), (0, right), (1, bottom), (1, top))):
            continue
        yield face
    xs = sorted({round(x, 4) for p in patches for x in (p[0], p[2])})
    ys = sorted({round(y, 4) for p in patches for y in (p[1], p[3])})
    core = ([(x, bottom) for x in xs[:-1]] + [(right, y) for y in ys[:-1]] +
            [(x, top) for x in reversed(xs[1:])] + [(left, y) for y in reversed(ys[1:])])
    angles = [atan2(y - 22, x - 22) for x, y in core]

    def rim(angle):
        return (round(22 + 22 * cos(angle), 6), round(22 + 22 * sin(angle), 6))

    for i, a in enumerate(core):
        j = (i + 1) % len(core)
        b = core[j]
        delta = (angles[j] - angles[i]) % tau
        # Include the cardinal points for an exact 44 mm outside diameter.
        start, stop = angles[i], angles[i] + delta
        steps = [k * pi / 64 for k in range(ceil(start * 64 / pi), ceil(stop * 64 / pi))
                 if start + 1e-8 < k * pi / 64 < stop - 1e-8]
        arc = [rim(start), *(rim(t) for t in steps), rim(angles[j])]
        surface = [(a, arc[-1], b)]
        for u, v in zip(arc, arc[1:]):
            surface.append((a, u, v))
            yield (*u, 0), (*v, 0), (*v, BASE)
            yield (*u, 0), (*v, BASE), (*u, BASE)
        for face in surface:
            yield tuple((*p, BASE) for p in face)
            yield tuple((*p, 0) for p in reversed(face))


def rounded_faces(patches, radius, hole=False):
    # The rectangular middle carries the markings. Two rounded ends share
    # its exact edge vertices, including the subdivisions from the lettering.
    left, _, right, height, _ = patches[0]
    # Short seam segments keep the bore triangulation visible from each
    # segment's endpoints, even when the middle has no lettering or pocket.
    breaks = range(2, height, 2) if hole else ()
    for face in triangles(patches, breaks):
        if not any(all(p[0] == edge for p in face) for edge in (left, right)):
            yield face
    ys = sorted({round(y, 4) for p in patches for y in (p[1], p[3])}.union(breaks))
    levels = sorted({0, BASE, *(p[4] for p in patches if p[4] < BASE)})
    perimeter = [(left, y) for y in ys]
    for cy, start in ((height - radius, pi / 2), (radius, pi)):
        for step in range(33):
            angle = start + step * pi / 64
            point = (round(left + radius * cos(angle), 6), round(cy + radius * sin(angle), 6))
            if point != perimeter[-1] and point != perimeter[0]:
                perimeter.append(point)

    def end_faces(pierced):
        center = (left - radius / 2, height / 2)
        for i, a in enumerate(perimeter):
            b = perimeter[(i + 1) % len(perimeter)]
            if not (a[0] == b[0] == left):
                for lo, hi in zip(levels, levels[1:]):
                    yield (*a, lo), (*b, lo), (*b, hi)
                    yield (*a, lo), (*b, hi), (*a, hi)
            surfaces = [(center, a, b)]
            if pierced:
                # Subdivide the bore independently so its circular wall stays
                # smooth even beside a long, unsplit edge of the middle.
                start, finish = (atan2(p[1] - center[1], p[0] - center[0]) for p in (a, b))
                delta = (finish - start) % tau
                steps = max(1, ceil(delta / (pi / 32)))
                arc = [(round(center[0] + 2.5 * cos(start + delta * j / steps), 6),
                        round(center[1] + 2.5 * sin(start + delta * j / steps), 6))
                       for j in range(steps + 1)]
                surfaces = [(a, b, arc[-1])]
                for u, v in zip(arc, arc[1:]):
                    surfaces.append((a, v, u))
                    yield (*v, 0), (*u, 0), (*u, BASE)
                    yield (*v, 0), (*u, BASE), (*v, BASE)
            for face in surfaces:
                yield tuple((*p, BASE) for p in face)
                yield tuple((*p, 0) for p in reversed(face))

    yield from end_faces(hole)
    for face in end_faces(False):
        yield tuple((left + right - x, y, z) for x, y, z in reversed(face))


def lettering_faces(patches):
    # Close the lettering at its contact plane, in the body's coordinate system.
    relief = [(x, y, xx, yy, RELIEF) for x, y, xx, yy, _ in patches]
    for face in triangles(relief):
        yield tuple((x, y, round(z + BASE, 4)) for x, y, z in face)


def glyph_patches(label, mark_center=0, baseline=0):
    patches = []
    if isinstance(label, Inscription):
        lines, pixel, left, bottom = label.lines, label.pixel, label.left, label.bottom
        row_step, ink_height = pixel * 1.125, pixel
    else:
        # Keep the existing ID and literal-text layout byte-compatible.
        lines = [label] if label else []
        pixel = min(0.68, 26 / (4 * len(label) - 1)) if label else 0
        left = mark_center - (4 * len(label) - 1) * pixel / 2
        bottom, row_step, ink_height = baseline, 0.85, 0.68
    for line_index, text in enumerate(reversed(lines)):
        for i, char in enumerate(text):
            x = left + i * 4 * pixel
            for line, mask in enumerate(FONT[char]):
                y = bottom + line_index * pixel * 7 + (4 - line) * row_step
                for run in re.finditer("1+", f"{int(mask):03b}"):
                    patches.append((x + run.start() * pixel, y, x + run.end() * pixel,
                                    y + ink_height, BASE + RELIEF))
                # Join continuous strokes across scanlines. Leave diagonal-only
                # neighbors separate so no two raised solids meet along an edge.
                if isinstance(label, Inscription) and line:
                    shared = int(mask) & int(FONT[char][line-1])
                    for run in re.finditer("1+", f"{shared:03b}"):
                        patches.append((x + run.start() * pixel, y + ink_height,
                                        x + run.end() * pixel, y + row_step, BASE + RELIEF))
    return patches


def swatch_faces(style, label, sticker, part="whole"):
    if style in ("index", "tag"):
        patches = card(style, label, sticker, part)
        return lettering_faces(patches) if part == "text" else triangles(patches)
    width, height = CONFIGS[style]
    mark_center = width / 2 + (3 if style == "capsule" else 0)
    if style == "medallion":
        patches = [(8, 10, 36, 34, BASE)]
        baseline, pocket_y = 11, 18
    elif style == "viewfinder":
        # A square opening with a 4 mm frame and a wider foot for identification.
        patches = [(0, 0, width, height, BASE), (4, 16, width - 4, height - 4, 0)]
        baseline, pocket_y = (1, 5.6) if label and sticker else (6, 3)
    else:
        radius = 5 if style == "tile" else height / 2
        patches = [(radius, 0, width - radius, height, BASE)]
        baseline, pocket_y = (7, 21) if style == "tile" else (5, 13)
    if sticker:
        patches.append((mark_center - 12, pocket_y, mark_center + 12, pocket_y + 10, BASE - RELIEF))
    geometry_count = len(patches)
    if part == "body":
        label = ""
    patches.extend(glyph_patches(label, mark_center, baseline))
    if part == "text":
        return lettering_faces(patches[geometry_count:])
    if style in ("tile", "capsule"):
        return rounded_faces(patches, radius, hole=style == "capsule")
    return medallion_faces(patches) if style == "medallion" else triangles(patches)


def swatch_stl(style, label, sticker):
    return binary_stl(swatch_faces(style, label, sticker))


def stl(patches):
    return binary_stl(triangles(patches))


def binary_stl(faces, part=0, transform=None):
    data = io.BytesIO()
    data.write(b"Lab Studio | millimeters".ljust(80, b" ") + bytes(4))
    count = 0
    for face in faces:
        material = part(face) if callable(part) else part
        a, b, c = (transform(*v) for v in face) if transform else face
        u = [b[k] - a[k] for k in range(3)]
        v = [c[k] - a[k] for k in range(3)]
        n = (
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        )
        length = sqrt(sum(x * x for x in n))
        data.write(struct.pack("<12fH", *(x / length for x in n), *a, *b, *c, material))
        count += 1
    data.seek(80)
    data.write(struct.pack("<I", count))
    return data.getvalue()


def options(data):
    style = data.get("style", "index")
    label, sticker = data.get("label", True), data.get("sticker", False)
    if (
        not isinstance(style, str)
        or (style not in CONFIGS and not is_custom(style))
        or type(label) is not bool
        or type(sticker) is not bool
    ):
        raise ValueError("Choose a valid swatch style and options.")
    return style, label, sticker


def kit_preview(data, store=None):
    from .swatch_design import make_design
    style, label, sticker = options(data)
    texts = data.get("texts")
    custom = store.custom_swatch(style) if is_custom(style) and store else None
    if custom and (custom["width"] > STAND_WIDTH or custom["thickness"] >= SLOT_WIDTH):
        raise ValueError("This swatch is too large for the six-slot stand.")
    if not custom and style not in SWATCH_STYLES:
        raise ValueError("Choose a swatch shape.")
    if "filament_ids" in data:
        ids = data["filament_ids"]
        if not isinstance(ids, list) or len(ids) != SLOTS or any(type(i) is not int or i < 0 for i in ids):
            raise ValueError("Choose six library swatches.")
        rows = {r["id"]: r for r in store.list("filaments")}
        if any(i and i not in rows for i in ids):
            raise Missing()
        fields = marking_fields(data)
        designs = [make_design(style,custom,rows.get(i),fields,sticker,data) for i in ids]
    else:
        if (not isinstance(texts, list) or len(texts) != SLOTS
                or not all(isinstance(s, str) and re.fullmatch(r"[A-Z0-9 -]{0,10}", s) for s in texts)):
            raise ValueError("Choose a swatch shape and six sample labels.")
        designs = [make_design(style,custom,None,["id"] if label else [],sticker,data,s if label else "") for s in texts]
    # This preview uses camera Y-up. Facet attributes index its color palette.
    base = ([(x, z, -y) for x, y, z in face] for face in triangles(stand()))
    parts = [binary_stl(base, 1)]
    width = custom["width"] if custom else CONFIGS[style][0]
    inset = (STAND_WIDTH - width) / 2
    for i, design in enumerate(designs):
        slot = RAIL + SLOT_WIDTH / 2 + i * (RAIL + SLOT_WIDTH)
        thickness = design.size[2] + (RELIEF if design.raised else 0)
        if thickness >= SLOT_WIDTH:
            raise ValueError("The marked swatch is too thick for the six-slot stand.")
        text = 8 if data.get("text_filament", "same") != "same" else 0
        parts.append(design.preview(i+2, text, transform=lambda x,y,z,t=thickness,s=slot: (inset+x, FLOOR+y, z-t/2-s)))
    return join_stls(parts)


def join_stls(parts):
    count = sum((len(part) - 84) // 50 for part in parts)
    return parts[0][:80] + struct.pack("<I", count) + b"".join(part[84:] for part in parts)


def swatch_file(design, name, row, accent):
    if accent:
        from .swatch_3mf import swatch_project
        width, height, _ = design.size
        pieces = [(design, (180-width)/2, (180-height)/2)]
        return swatch_project(pieces,row,accent), "model/3mf", f"{name}-{design.stem}.3mf"
    mesh = design.custom["mesh"] if design.custom and not design.mark else binary_stl(design.faces())
    return mesh, "model/stl", f"{name}-{design.stem}.stl"


class SwatchStyleConflict(Conflict):
    pass


@dataclass(frozen=True)
class SwatchSelection:
    settings: dict
    style: str
    show_label: bool
    sticker: bool
    fields: list
    custom: dict | None
    accent: dict | None
    rows: list


def reviewed_filament(data, key, read, message):
    if key not in data:
        return read()
    if not valid_revision(data[key]):
        raise ValueError("Use a valid filament revision.")
    try:
        row = read()
    except Missing:
        raise Conflict(message) from None
    if row is None or row.get("version") != data[key]:
        raise Conflict(message)
    return row


def library_selection(data, rows):
    waiting_only = data.get("pending_only", False)
    if type(waiting_only) is not bool:
        raise ValueError("Choose a valid print queue filter.")
    if waiting_only:
        rows = [row for row in rows if not row["swatched"]]
    if "expected_filaments" in data:
        expected = data["expected_filaments"]
        if not isinstance(expected, list) or not all(
            isinstance(item, dict) and item.keys() == {"id", "version"}
            and valid_revision(item["id"]) and item["id"] > 0 and valid_revision(item["version"])
            for item in expected
        ):
            raise ValueError("Use an ordered list of swatch queue filament IDs and revisions.")
        if expected != [{"id": row["id"], "version": row["version"]} for row in rows]:
            raise Conflict("The swatch queue changed. Review the queue before preparing it.")
    if not rows:
        if waiting_only:
            raise ValueError("All library swatches are marked printed.")
        raise ValueError("Add a spool before exporting the library.")
    return rows


def swatch_selection(action, data, store):
    with store.transaction(begin="BEGIN") as db:
        if "style" not in data or "house_version" in data:
            house = store.swatch_style(connection=db)
            if "house_version" in data and data["house_version"] != house["version"]:
                raise SwatchStyleConflict("The swatch style changed. Refresh the studio to use the latest style.")
            if "label" in data and "fields" not in data:
                data = {**data, "fields": marking_fields(data)}
            data = {**house, **data}
        style, show_label, sticker = options(data)
        fields = marking_fields(data)
        accent = reviewed_filament(
            data, "text_filament_version",
            lambda: text_filament(data.get("text_filament", "same"), store, connection=db) if fields else None,
            "The text filament changed. Review the swatch before preparing it.",
        )
        if action == "library":
            rows = library_selection(data, store.list("filaments", connection=db))
        else:
            rows = [reviewed_filament(
                data, "filament_version", lambda: filament_row(store, data.get("filament_id", 0), connection=db),
                "The swatch filament changed. Review the swatch before preparing it.",
            )]
        custom = store.custom_swatch(style, connection=db) if is_custom(style) else None
    return SwatchSelection(data, style, show_label, sticker, fields, custom, accent, rows)


def render_swatch_file(selection, *, preview=False):
    from .swatch_design import make_design
    data, custom, fields, accent = selection.settings, selection.custom, selection.fields, selection.accent
    row = selection.rows[0]
    literal = None
    name = label_text(row)
    if "filament_id" not in data and ("text" in data or (not custom and "fields" not in data)):
        literal = data.get("text", "SAMPLE") if selection.show_label and fields else ""
        if not isinstance(literal, str) or not re.fullmatch(r"[A-Z0-9 -]{0,10}", literal):
            raise ValueError("Use up to 10 uppercase letters, digits, spaces or dashes.")
        name = literal.strip().replace(" ", "-") or "blank"
    design = make_design(selection.style, custom, row, fields, selection.sticker, data, literal)
    if preview and fields and (design.relief == "channel" or (design.relief == "recessed" and not accent)):
        return design.preview(1, 2 if accent else 0, shade_recess=True), "model/stl", "preview.stl"
    if preview and (not custom or design.mark or accent):
        return design.preview(1 if accent else 0, 2 if accent else 0), "model/stl", "preview.stl"
    return swatch_file(design, name, row, accent)


def export(action, data, store, *, preview=False):
    from .swatch_design import make_design
    if (data.get("print_profile_id") is not None or data.get("standard_machine") is not None) and not preview and action != "library":
        from .print_profiles import project_file
        return project_file(action, data, store)
    if action == "palette":
        from .palette_print import palette_file
        return palette_file(data, store)
    if action == "comparison":
        from .comparison import comparison_file
        return comparison_file(data, store)
    if action == "stand":
        from .stands import stand_model
        model = stand_model(data, store)
        return model.mesh, "model/stl", model.filename
    if action == "swatch":
        return render_swatch_file(swatch_selection(action, data, store), preview=preview)
    if action != "library":
        raise Missing()
    selection = swatch_selection(action, data, store)
    buf = tempfile.SpooledTemporaryFile(max_size=2_000_000)
    try:
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
            manifest = io.StringIO(newline="")
            writer = csv.writer(manifest)
            writer.writerow(
                (
                    "file",
                    "spool_id",
                    "name",
                    "material",
                    "brand",
                    "color",
                    "location",
                    "swatched",
                )
            )
            for row in selection.rows:
                label = label_text(row)
                if data.get("print_profile_id") is not None or data.get("standard_machine") is not None:
                    from .print_profiles import project_file
                    reviewed = replace(selection, settings={**selection.settings, "filament_id": row["id"]}, rows=[row])
                    mesh, _, filename = project_file("swatch", data, store, swatch=reviewed)
                else:
                    design = make_design(selection.style, selection.custom, row, selection.fields,
                                         selection.sticker, selection.settings)
                    mesh, _, filename = swatch_file(design, label, row, selection.accent)
                archive.writestr(filename, mesh)
                values = [
                    row[key]
                    for key in (
                        "id",
                        "name",
                        "material",
                        "brand",
                        "color",
                        "location",
                        "swatched",
                    )
                ]
                writer.writerow(
                    [
                        filename,
                        *[
                            (
                                "'" + v
                                if isinstance(v, str)
                                and v.startswith(("=", "+", "-", "@"))
                                else v
                            )
                            for v in values
                        ],
                    ]
                )
            archive.writestr("index.csv", manifest.getvalue())
        buf.seek(0)
    except BaseException:
        buf.close()
        raise
    return buf, "application/zip", f"lab-studio-{selection.style}-library.zip"
