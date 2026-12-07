"""Flush filament inserts registered to the two center faces of the poker chip."""

from .marking_mesh import kernel
from .patterns import integer
from .surface_library import number

FACES = {"front": -1, "back": -2}
CENTER_RATIO = 27.2 / 39


def face_thickness(ratio, height):
    # The first slope of the circular groove runs from r=13.6 to r=13.9.
    slope = min(1, max(0, (ratio * 19.5 - 13.6) / 0.3))
    return height * (1 - 0.25 * slope)


def validated(data, form, height, layer, filaments):
    if not isinstance(data, dict) or data.keys() - FACES.keys():
        raise ValueError("Choose a front or back center inlay.")
    if data and form != "poker-chip":
        raise ValueError("Center face inlays apply to the poker chip.")
    result = {}
    for side, entry in data.items():
        if not isinstance(entry, dict):
            raise ValueError("Choose a filament for the center face.")
        color = entry.get("filament")
        if type(color) is not int or color not in filaments:
            raise ValueError(
                "Choose a library filament or Unassigned for the center face."
            )
        fraction = entry.get("diameter_ratio", CENTER_RATIO)
        number(fraction, 0.05, 0.95, "Center diameter as a fraction of chip width")
        layers = integer(entry.get("layers", 3), 1, 2048, "Inlay layers")
        result[side] = dict(filament=color, layers=layers, diameter_ratio=fraction)
    # Check the depth at each disk and where the two disks overlap.
    for entry in result.values():
        if (
            entry["layers"] * layer
            > face_thickness(entry["diameter_ratio"], height) + 1e-6
        ):
            raise ValueError("Reduce inlay layers to fit the chip thickness.")
    if len(result) == 2:
        overlap = min(f["diameter_ratio"] for f in result.values())
        if (
            sum(f["layers"] for f in result.values()) * layer
            > face_thickness(overlap, height) + 1e-6
        ):
            raise ValueError("Reduce inlay layers to fit the chip thickness.")
    return result


def apply_inlays(parts, doc):
    from .design_geometry import stock

    m, _ = kernel()
    body = stock("poker-chip").scale(
        (doc["width"] / 39, doc["width"] / 39, doc["height"] / 3.2)
    )
    for face, entry in doc["face_inlays"].items():
        depth = entry["layers"] * doc["layer"]
        radius = entry["diameter_ratio"] * doc["width"] / 2
        disk = m.Manifold.cylinder(
            doc["height"],
            radius,
            circular_segments=128,
        )
        # Measure inward from the actual surface, including grooves and spots.
        shift = -depth if face == "front" else depth
        mask = disk - body.translate((0, 0, shift))
        kept, fill = [], []
        for region, ink, piece in parts:
            inner, outer = piece.split(mask)
            if outer.volume() > 1e-7:
                kept.append((region, ink, outer))
            if inner.volume() > 1e-7:
                fill.append(inner)
        if fill:
            kept.append(
                (
                    FACES[face],
                    entry["filament"],
                    m.Manifold.batch_boolean(fill, m.OpType.Add),
                )
            )
        parts = kept
    return parts
