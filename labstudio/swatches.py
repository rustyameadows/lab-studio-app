"""Flat, orthogonal solids in millimeters. The same STL drives preview and export."""

import csv
import io
import re
import struct
import tempfile
import zipfile
from math import sqrt

from .store import Missing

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
CONFIGS = {"index": (64, 36), "tag": (56, 26)}
BASE, RELIEF = 2.4, 0.6
SLOT_WIDTH, SLOTS = 3.8, 6


def label_text(item):
    return f"F-{item['id']:04}"


def card(style, label, sticker):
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
    pitch = SLOT_WIDTH + 3
    depth = 3 + SLOTS * pitch
    patches = [(0, 0, 66, depth, 3)]
    for i in range(SLOTS + 1):
        y = i * pitch
        patches.append((0, y, 66, y + 3, 13))
    return patches


def triangles(patches):
    # A shared rectilinear grid ensures that every face boundary has the same
    # vertices on both sides, including the vertical sides of stepped features.
    patches = [tuple(round(v, 4) for v in patch) for patch in patches]
    xs = sorted({x for x, _, xx, _, _ in patches for x in (x, xx)})
    ys = sorted({y for _, y, _, yy, _ in patches for y in (y, yy)})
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


def stl(patches):
    data = io.BytesIO()
    data.write(b"Lab Studio | millimeters".ljust(80, b" ") + bytes(4))
    count = 0
    for a, b, c in triangles(patches):
        u = [b[k] - a[k] for k in range(3)]
        v = [c[k] - a[k] for k in range(3)]
        n = (
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        )
        length = sqrt(sum(x * x for x in n))
        data.write(struct.pack("<12fH", *(x / length for x in n), *a, *b, *c, 0))
        count += 1
    data.seek(80)
    data.write(struct.pack("<I", count))
    return data.getvalue()


def options(data):
    style = data.get("style", "index")
    label, sticker = data.get("label", True), data.get("sticker", False)
    if (
        not isinstance(style, str)
        or style not in CONFIGS
        or type(label) is not bool
        or type(sticker) is not bool
    ):
        raise ValueError("Choose a valid swatch style and options.")
    return style, label, sticker


def export(action, data, store):
    if action == "stand":
        return stl(stand()), "model/stl", "lab-studio-six-slot-stand.stl"
    style, show_label, sticker = options(data)
    if action == "swatch":
        label = data.get("text", "SAMPLE")
        if not isinstance(label, str) or not re.fullmatch(r"[A-Z0-9 -]{0,10}", label):
            raise ValueError(
                "Use up to 10 uppercase letters, digits, spaces or dashes."
            )
        name = label.strip().replace(" ", "-") if show_label else ""
        return (
            stl(card(style, label if show_label else "", sticker)),
            "model/stl",
            f"{name or 'blank'}-{style}.stl",
        )
    if action != "library":
        raise Missing()
    rows = store.list("filaments")
    if not rows:
        raise ValueError("Add a spool before exporting the library.")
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
            for row in rows:
                label = label_text(row)
                filename = f"{label}-{style}.stl"
                archive.writestr(
                    filename, stl(card(style, label if show_label else "", sticker))
                )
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
    return buf, "application/zip", f"lab-studio-{style}-library.zip"
