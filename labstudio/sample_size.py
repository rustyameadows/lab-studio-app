"""Finished sample dimensions in millimeters and physical print layers."""

FORMS = {
    "tile": (42, 4, 16),
    "cube": (28, 28, 28),
    "cylinder": (20, 20, 52),
    "sphere": (32, 32, 30),
    "spindle": (32, 32, 36),
}
SIZE_KEYS = (
    "sample_width_mm",
    "sample_depth_mm",
    "sample_diameter_mm",
    "sample_height_mm",
    "sample_layers",
)
MAX_MM = 200


def dimension(value, minimum, label):
    if type(value) not in (int, float) or not minimum <= value <= MAX_MM:
        raise ValueError(f"{label} must be between {minimum:g} and {MAX_MM} mm.")
    return value


def size_fields(data):
    return {key: data[key] for key in SIZE_KEYS if data.get(key) is not None}


def size_options(data, shape, layer, minimum_height=None):
    options = size_fields(data)
    rectangular = shape in ("tile", "cube")
    for key in options.keys() - {"sample_height_mm", "sample_layers"}:
        if rectangular == (key == "sample_diameter_mm"):
            raise ValueError(
                "Choose width and depth for rectangular samples or diameter for round forms."
            )
        dimension(options[key], 3, key[7:-3].capitalize())
    minimum = layer if minimum_height is None else minimum_height
    if "sample_layers" in options:
        layers = options["sample_layers"]
        if type(layers) is not int or layers < 1 or "sample_height_mm" in options:
            raise ValueError(
                "Choose a positive whole layer count or a height in millimeters."
            )
        if layers > int(MAX_MM / layer + 1e-8):
            raise ValueError(f"Sample height exceeds {MAX_MM} mm at this layer height.")
        dimension(round(layers * layer, 6), minimum, "Sample height")
    if "sample_height_mm" in options:
        dimension(options["sample_height_mm"], minimum, "Sample height")
    return options


def pattern_height(spec):
    if spec.get("sample_layers") is not None:
        return round(spec["sample_layers"] * spec["layer"], 6)
    return spec.get("sample_height_mm", FORMS[spec["shape"]][2])


def target_axes(size):
    diameter = size.get("sample_diameter_mm")
    return (
        diameter or size.get("sample_width_mm"),
        diameter or size.get("sample_depth_mm"),
        size.get("sample_height_mm"),
    )


def fit_parts(parts, size):
    """Apply a single transform to every material so the finished envelope is exact."""
    targets = target_axes(size)
    if not any(targets):
        return parts
    boxes = [solid.bounding_box() for _, _, solid in parts if not solid.is_empty()]
    lower = [min(box[i] for box in boxes) for i in range(3)]
    spans = [max(box[i + 3] for box in boxes) - lower[i] for i in range(3)]
    factors = [
        target / extent if target else 1 for target, extent in zip(targets, spans)
    ]
    return [(label, filament, solid.scale(factors)) for label, filament, solid in parts]
