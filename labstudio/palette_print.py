"""A proportional palette chip, with the same strips optionally spaced apart."""
from xml.etree import ElementTree as ET

from .store import Conflict, Missing
from .swatch_3mf import mesh_object, metadata, package_model


def block_faces(width, x):
    points = [(x + dx, y, z) for z in (0, 2.4) for y in (0, 28) for dx in (0, width)]
    for a, b, c, d in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4),
                        (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
        yield points[a], points[b], points[c]
        yield points[a], points[c], points[d]


def palette_file(data, store):
    palette = next((p for p in store.list("palettes") if p["id"] == data.get("palette_id")), None)
    if not palette:
        raise Missing()
    if data.get("version") != palette["version"]:
        raise Conflict("This palette changed. Reopen it before preparing the plate.")
    layout = data.get("layout", "pieces" if palette["focus"] == "Material" else "chip")
    if layout not in ("pieces", "chip"):
        raise ValueError("Choose a joined chip or separate pieces.")
    members = palette["members"]
    total = sum(m["parts"] for m in members)
    width = max(42, 0.8 * total / min(m["parts"] for m in members))
    if width > 210:
        raise ValueError("These proportions make a band too thin to print. Increase the smallest share.")
    model = ET.Element("model", {"unit": "millimeter", "xml:lang": "en-US",
        "xmlns": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"})
    ET.SubElement(model, "metadata", name="Application").text = "Lab Studio"
    resources = ET.SubElement(model, "resources")
    materials = ET.SubElement(resources, "basematerials", id="1")
    build = ET.SubElement(model, "build")
    config = ET.Element("config")
    parent_id = len(members) + 2
    if layout == "chip":
        spec = ET.SubElement(config, "object", id=str(parent_id))
        metadata(spec, "name", palette["name"])
        metadata(spec, "extruder", 1)
    x = y = 0
    placements = []
    for i, member in enumerate(members):
        name = " · ".join(filter(None, [member["name"], member["material"], member["role"]]))
        ET.SubElement(materials, "base", name=name, displaycolor=member["color"])
        span = width * member["parts"] / total
        ident = str(i + 2)
        mesh_object(resources, ident, name, i, block_faces(span, x if layout == "chip" else 0))
        if layout == "pieces":
            if x and x + span > 210:
                x, y = 0, y + 32
            placements.append((ident, x, y, span))
            obj = ET.SubElement(config, "object", id=ident)
            metadata(obj, "name", name)
            metadata(obj, "extruder", i + 1)
        else:
            obj = spec
        part = ET.SubElement(obj, "part", id=ident, subtype="normal_part")
        metadata(part, "name", name)
        metadata(part, "extruder", i + 1)
        x += span + (4 if layout == "pieces" else 0)
    if layout == "chip":
        obj = ET.SubElement(resources, "object", id=str(parent_id), type="model", name=palette["name"])
        components = ET.SubElement(obj, "components")
        for i in range(len(members)):
            ET.SubElement(components, "component", objectid=str(i + 2))
        placements = [(str(parent_id), 0, 0, width)]
    offset_x = (256 - max(x + w for _, x, _, w in placements)) / 2
    offset_y = (256 - y - 28) / 2
    plate = ET.SubElement(config, "plate")
    metadata(plate, "plater_id", 1)
    for ident, x, y, _ in placements:
        ET.SubElement(build, "item", objectid=ident, transform=f"1 0 0 0 1 0 0 0 1 {offset_x+x:.6f} {offset_y+y:.6f} 0")
        instance = ET.SubElement(plate, "model_instance")
        metadata(instance, "object_id", ident)
        metadata(instance, "instance_id", 0)
    return package_model(model, config), "model/3mf", f"palette-{palette['id']}-{layout}.3mf"
