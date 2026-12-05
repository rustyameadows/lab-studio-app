"""Arrange the selected swatches on one build plate."""

from .swatch_3mf import swatch_project

from .markings import inscription, label_text, marking_fields
from .store import SWATCH_STYLES, Conflict
from .swatches import CONFIGS, binary_stl, filament_row, options, swatch_faces, text_filament, preview_part


def plate_parts(data, store):
    chosen = data.get("shapes")
    if (not isinstance(chosen, list) or not 1 <= len(chosen) <= len(SWATCH_STYLES)
            or any(s not in SWATCH_STYLES for s in chosen) or len(set(chosen)) != len(chosen)):
        raise ValueError("Choose one or more different swatch shapes.")
    house = store.swatch_style()
    if data.get("version") != house["version"]:
        raise Conflict("The swatch style changed. Reopen Print comparison to use the latest settings.")
    _, _, sticker = options({**house, "sticker": data.get("sticker", house["sticker"])})
    fields = marking_fields(data if "fields" in data or "label" in data else house)
    row = filament_row(store, data.get("filament_id"))
    label = label_text(row)
    # Center the group within a compact 180 mm bed, clear of the front edge.
    pieces = []
    ordered = [s for s in SWATCH_STYLES if s in chosen]
    lines = [ordered[i:i + 2] for i in range(0, len(ordered), 2)]
    heights = [max(CONFIGS[s][1] for s in line) for line in lines]
    gap = 6
    y = (180 - sum(heights) - gap * (len(lines) - 1)) / 2
    for line, height in zip(lines, heights):
        x = (180 - sum(CONFIGS[s][0] for s in line) - gap * (len(line) - 1)) / 2
        for style in line:
            width, depth = CONFIGS[style]
            pieces.append((style, x, y + (height - depth) / 2, inscription(style, row, fields, sticker)))
            x += width + gap
        y += height + gap
    accent = text_filament(data.get("text_filament", house.get("text_filament", "same")), store) if fields else None
    return pieces, row, label, sticker, accent


def plate_preview(data, store):
    parts, _, _, sticker, accent = plate_parts(data, store)
    return binary_stl(([(x + dx, y + dy, z) for x, y, z in face]
                       for style, dx, dy, mark in parts for face in swatch_faces(style, mark, sticker)),
                      part=preview_part if accent else 0)


def comparison_file(data, store):
    parts, row, label, sticker, accent = plate_parts(data, store)
    return swatch_project(parts, row, sticker, accent), "model/3mf", f"{label}-comparison.3mf"
