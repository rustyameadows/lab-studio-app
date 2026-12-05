"""Arrange the selected swatches on one build plate."""

from .custom_swatches import is_custom
from .markings import label_text, marking_fields
from .store import SWATCH_STYLES, Conflict
from .swatch_3mf import swatch_project
from .swatch_design import make_design
from .swatches import CONFIGS, filament_row, join_stls, options, text_filament


def plate_parts(data, store):
    chosen = data.get("shapes")
    if (
        not isinstance(chosen, list)
        or not 1 <= len(chosen) <= 64
        or any(s not in SWATCH_STYLES and not is_custom(s) for s in chosen)
        or len(set(chosen)) != len(chosen)
    ):
        raise ValueError("Choose one or more different swatch shapes.")
    house = store.swatch_style()
    if data.get("version") != house["version"]:
        raise Conflict(
            "The swatch style changed. Reopen Print comparison to use the latest settings."
        )
    _, _, sticker = options({**house, "sticker": data.get("sticker", house["sticker"])})
    fields = marking_fields(data if "fields" in data or "label" in data else house)
    row = filament_row(store, data.get("filament_id"))
    label = label_text(row)
    # Center the group within a compact 180 mm bed, clear of the front edge.
    pieces = []
    sizes = dict(CONFIGS)
    custom = {}
    gap, bed = 6, 180
    for style in chosen:
        if is_custom(style):
            model = store.custom_swatch(style)
            custom[style] = model
            sizes[style] = (model["width"], model["depth"])
            if sum(len(m["mesh"]) for m in custom.values()) > 8 * 1024 * 1024:
                raise ValueError("Choose fewer custom swatches for one plate.")
    ordered = [s for s in (*SWATCH_STYLES, *custom) if s in chosen]
    lines = []
    for style in ordered:
        width, depth = sizes[style]
        if width > bed or depth > bed:
            raise ValueError("A selected swatch exceeds the 180 mm comparison plate.")
        if (
            not lines
            or len(lines[-1]) >= 2
            or sizes[lines[-1][0]][0] + gap + width > bed
        ):
            lines.append([])
        lines[-1].append(style)
    heights = [max(sizes[s][1] for s in line) for line in lines]
    if sum(heights) + gap * (len(lines) - 1) > bed:
        raise ValueError("Choose fewer shapes to fit the 180 mm comparison plate.")
    y = (bed - sum(heights) - gap * (len(lines) - 1)) / 2
    for line, height in zip(lines, heights):
        x = (bed - sum(sizes[s][0] for s in line) - gap * (len(line) - 1)) / 2
        for style in line:
            width, depth = sizes[style]
            geometry = make_design(
                style, custom.get(style), row, fields, sticker, {**house, **data}
            )
            pieces.append((geometry, x, y + (height - depth) / 2))
            x += width + gap
        y += height + gap
    accent = None
    if fields:
        accent = text_filament(data.get("text_filament", house["text_filament"]), store)
    return pieces, row, label, accent


def plate_preview(data, store):
    parts, _, _, accent = plate_parts(data, store)
    return join_stls(
        [
            design.preview(
                1 if accent or (design.relief == "recessed" and design.mark != "") else 0,
                2 if accent else 0,
                shade_recess=design.relief == "recessed" and not accent,
                design_front=False,
                transform=lambda x, y, z, dx=dx, dy=dy: (x + dx, y + dy, z),
            )
            for design, dx, dy in parts
        ]
    )


def comparison_file(data, store):
    parts, row, label, accent = plate_parts(data, store)
    return swatch_project(parts, row, accent), "model/3mf", f"{label}-comparison.3mf"
