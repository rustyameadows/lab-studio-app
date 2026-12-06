"""Fit a filament's identifying fields inside the solid face of a swatch (mm)."""

import re
import textwrap
import unicodedata
from dataclasses import dataclass

from .catalog import MATERIALS

# Two 0.4 mm nozzle widths of clearance around the fitted lettering.
CHANNEL_MARGIN = 0.8


def channel_text_box(box):
    left, bottom, right, top = box
    width, height = right - left - 2 * CHANNEL_MARGIN, top - bottom - 2 * CHANNEL_MARGIN
    if width < 3 * .48 or height < 5.5 * .48:
        raise ValueError("The marking area is too small for a recessed channel. Enlarge the area or choose another relief.")
    return left + CHANNEL_MARGIN, bottom + CHANNEL_MARGIN, right - CHANNEL_MARGIN, top - CHANNEL_MARGIN


FIELDS = ("brand", "material", "color", "id")
# Left, bottom, right, top. The smaller box leaves the sticker pocket clear.
BOXES = {
    "tile": ((6, 4, 36, 29), (6, 2, 36, 20)),
    "medallion": ((9, 11, 35, 33), (9, 10.6, 35, 17.4)),
    "viewfinder": ((1.5, 1, 46.5, 15), (1.5, .7, 46.5, 5.1)),
    "capsule": ((15, 3, 47, 25), (15, 2, 47, 12)),
}


def marking_fields(data):
    if "fields" not in data:
        marked = data.get("label", True)
        if type(marked) is not bool:
            raise ValueError("Choose valid swatch markings.")
        return ["id"] if marked else []
    fields = data["fields"]
    if (not isinstance(fields, list) or len(fields) > len(FIELDS)
            or any(f not in FIELDS for f in fields) or len(fields) != len(set(fields))):
        raise ValueError("Choose each swatch marking field at most once.")
    return [f for f in FIELDS if f in fields]


def label_text(item):
    return f"F-{item['id']:04}" if item else "SAMPLE"


def printable(value):
    value = unicodedata.normalize("NFKD", value.upper().replace("×", "X").replace("–", "-").replace("—", "-"))
    value = "".join(c for c in value if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^A-Z0-9\s.+&/()?-]", "?", value).split())


@dataclass(frozen=True)
class Inscription:
    lines: tuple
    pixel: float
    left: float
    bottom: float
    shortened: bool = False
    missing: tuple = ()

    def __bool__(self):
        return bool(self.lines)

    def preview(self):
        return {"lines": self.lines, "shortened": self.shortened, "missing": self.missing}


def wrapped(parts, columns, rows, split_words=False):
    def wrap(value):
        return textwrap.wrap(value, width=columns, break_long_words=split_words, break_on_hyphens=False)
    # Prefer one field per line. Share lines when space is tighter.
    for lines in ([line for part in parts for line in wrap(part)], wrap(" ".join(parts))):
        if len(lines) <= rows and all(len(line) <= columns for line in lines):
            return lines
    return None


def abbreviate(field, value, budget, family):
    if len(value) <= budget:
        return value
    # Keep the polymer/grade at the end of names such as PolyFlex TPU95.
    words = value.split()
    tail = words[-1]
    if len(words) > 1 and len(tail) + 3 <= budget:
        prefix = " ".join(words[:-1])[:budget-len(tail)-2].rstrip()
        return prefix + ". " + tail
    if field == "material" and family:
        for word in words:
            if word.startswith(family) and len(word) <= budget:
                return word
        if len(family) <= budget:
            return family
    if field == "id":
        return "." + value[-(budget-1):] if budget > 1 else value[-1]
    return value[:budget-1].rstrip() + "." if budget > 1 else value[:1]


def inscription(style, row, fields, sticker, box=None):
    if not fields:
        return ""
    if box is None and (style not in BOXES or (fields == ["id"] and len(label_text(row)) <= 10)):
        return label_text(row)
    info = row or {"brand": "Maker", "material": "PLA", "name": "Sample"}
    catalog = MATERIALS.get(info.get("material_id"), {})
    values = {"brand": info.get("brand") or catalog.get("maker"),
              "material": catalog.get("name") or info.get("material"),
              "color": info.get("name"), "id": label_text(row)}
    values = {f: printable(values[f] or "") for f in fields}
    missing = tuple(f for f in fields if not values[f])
    present = [f for f in fields if values[f]]
    parts = [values[f] for f in present]
    if not parts:
        return Inscription((), 0, 0, 0, missing=missing)
    left, bottom, right, top = box or BOXES[style][int(sticker)]
    width, height = right-left, top-bottom
    # Preserve full words before splitting a long series name across lines.
    shortened = False
    lines = None
    for mode in ("fields", "words", "split"):
        for pixel in (.72, .66, .60, .54, .48):
            columns = int((width/pixel + 1) / 4)
            rows = int((height/pixel + 1.5) / 7)
            if mode == "fields":
                if pixel >= .54 and len(parts) <= rows and all(len(p) <= columns for p in parts):
                    lines = parts
            else:
                lines = wrapped(parts, columns, rows, mode == "split")
            if lines:
                break
        if lines:
            break
    if not lines:
        shortened = True
        budgets = [min(len(v), columns) for v in parts]
        family = printable(info.get("material") or "")
        # Divide the remaining space between fields, preserving the identifier.
        while True:
            short = [abbreviate(f, v, b, family) for f, v, b in zip(present, parts, budgets)]
            lines = wrapped(short, columns, rows)
            if lines:
                break
            candidates = [i for i, b in enumerate(budgets) if b > 1 and present[i] != "id"]
            if not candidates:  # Extremely large IDs on a one-line face.
                candidates = [i for i, b in enumerate(budgets) if b > 1]
            if not candidates:
                raise ValueError("The marking area is too small for these fields. Select fewer fields or use a larger area.")
            budgets[max(candidates, key=budgets.__getitem__)] -= 1
    longest = max(map(len, lines))
    x = (left + right - (longest * 4 - 1) * pixel) / 2
    y = (bottom + top - ((len(lines)-1)*7 + 5.5)*pixel) / 2
    return Inscription(tuple(lines), pixel, x, y, shortened, missing)


def preview(mark):
    return mark.preview() if isinstance(mark, Inscription) else {
        "lines": [mark] if mark else [], "shortened": False, "missing": []}

def marking_placement(data):
    face, relief = data.get("mark_face", "front"), data.get("mark_relief", "raised")
    if face not in ("front", "back") or relief not in ("raised", "recessed", "channel"):
        raise ValueError("Choose a marking face and a supported lettering relief.")
    return face, relief
