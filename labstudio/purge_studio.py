"""Design-project controls for native slicer flushing and a perforated recovery blank."""

import io
import json
import math
from xml.etree import ElementTree as ET
from zipfile import ZipFile

BEAD = "Lab recovery bead"
SETTINGS = "Metadata/project_settings.config"
CONFIG = "Metadata/model_settings.config"


def profile(settings):
    colors = settings.get("filament_type", [])
    matrix = settings.get("flush_volumes_matrix", [])
    if not 2 <= len(colors) <= 16 or len(matrix) != len(colors) ** 2:
        return None
    if any(material != "PLA" for material in colors):
        return None
    if settings.get("enable_prime_tower") != "1":
        return None
    try:
        values = [float(v) for v in matrix]
    except (ValueError, TypeError):
        return None
    if not all(math.isfinite(v) and v >= 0 for v in values):
        return None
    return values


def percent(value):
    if type(value) is not int or not 0 <= value <= 100:
        raise ValueError("Choose a flush percentage between 0 and 100.")
    return value


def plan(value, count, height):
    if not isinstance(value, dict) or value.keys() - {"percent", "pairs", "bead_height", "bead_diameter"}:
        raise ValueError("Invalid purge settings.")
    default = percent(value.get("percent", 100))
    pairs = value.get("pairs", {})
    valid = {f"{i}>{j}" for i in range(1, count + 1) for j in range(1, count + 1) if i != j}
    if not isinstance(pairs, dict) or pairs.keys() - valid:
        raise ValueError("Choose two different filaments from this plate.")
    bead = value.get("bead_height")
    if bead is not None and (type(bead) not in (int, float) or not 0 < bead <= height + .0001):
        raise ValueError("Choose a bead height within the design height.")
    diameter = value.get("bead_diameter")
    if diameter is not None and (bead is None or type(diameter) not in (int, float) or not 8 <= diameter <= 32):
        raise ValueError("Choose a bead diameter between 8 and 32 mm.")
    return dict(percent=default, pairs={k: percent(v) for k, v in pairs.items()},
                bead_height=bead, bead_diameter=diameter)


def bead_stl(height, diameter=None):
    from .marking_mesh import kernel
    from .swatches import binary_stl

    m, _ = kernel()
    radius = diameter / 2 if diameter else min(16, max(8, height / 5))
    solid = m.Manifold.cylinder(height, radius, radius, 48) - m.Manifold.cylinder(height, 2, 2, 32)
    mesh = solid.to_mesh()
    return binary_stl(mesh.vert_properties[mesh.tri_verts, :3].tolist())


def bead_object(config):
    for obj in config.findall("object"):
        for part in obj.findall("part"):
            if any(m.get("key") == "source_file" and m.get("value") == BEAD + ".stl"
                   for m in part.findall("metadata")):
                return obj
    return None


def configure(project, options, count):
    """Edit the slicer's own project, after it has resolved colors and arranged the plate."""
    out = io.BytesIO()
    with ZipFile(io.BytesIO(project)) as src, ZipFile(out, "w") as dst:
        settings = json.loads(src.read(SETTINGS))
        values = profile(settings)
        if not values or len(values) != count * count:
            raise ValueError("Purge Studio needs a multicolor PLA design and an enabled prime tower.")
        matrix = []
        for index, value in enumerate(values):
            src_tool, dst_tool = divmod(index, count)
            pair = f"{src_tool + 1}>{dst_tool + 1}"
            fraction = options["pairs"].get(pair, options["percent"])
            matrix.append(format(round(value * fraction / 100, 2), "g"))
        settings["flush_volumes_matrix"] = matrix
        changes = {SETTINGS: json.dumps(settings).encode()}
        if options["bead_height"] is not None:
            config = ET.fromstring(src.read(CONFIG))
            obj = bead_object(config)
            plates = config.findall("plate")
            if obj is None or len(plates) != 1 or len(plates[0].findall("model_instance")) != 2:
                raise ValueError("The bead and design could not be arranged on one plate.")
            ET.SubElement(obj, "metadata", key="flush_into_objects", value="1")
            changes[CONFIG] = ET.tostring(config, encoding="utf-8", xml_declaration=True)
        for item in src.infolist():
            dst.writestr(item, changes[item.filename] if item.filename in changes else src.read(item))
    return out.getvalue()
