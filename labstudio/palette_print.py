"""A proportional palette chip, with the same strips optionally spaced apart."""
from xml.etree import ElementTree as ET

from .store import Conflict, Missing, valid_revision
from .swatch_3mf import mesh_object, metadata, package_model


def block_faces(width, x=0, y=0):
    points = [(x + dx, y + dy, z) for z in (0, 2.4) for dy in (0, 28) for dx in (0, width)]
    for a, b, c, d in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4),
                        (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
        yield points[a], points[b], points[c]
        yield points[a], points[c], points[d]


def band_layout(parts, layout):
    if layout not in ("pieces", "chip"):
        raise ValueError("Choose a joined chip or separate pieces.")
    if not isinstance(parts, list) or not 2 <= len(parts) <= 32:
        raise ValueError("Choose between 2 and 32 filaments.")
    if any(type(n) is not int or not 1 <= n <= 99 for n in parts):
        raise ValueError("Relative parts must be whole numbers from 1 to 99.")
    total = sum(parts)
    width = max(42, 0.8 * total / min(parts))
    if width > 210:
        raise ValueError("These proportions make a band too thin to print. Increase the smallest share.")
    x = y = 0
    bands = []
    for share in parts:
        span = width * share / total
        if layout == "pieces" and x and x + span > 210:
            x, y = 0, y + 32
        bands.append((x, y, span))
        x += span + (4 if layout == "pieces" else 0)
    return bands


def palette_preview(data):
    from .swatches import binary_stl, join_stls
    bands = band_layout(data.get("parts"), data.get("layout"))
    # The renderer uses Y-up. The exported plate uses Z-up.
    return join_stls([binary_stl(block_faces(span, x, y), i + 1, lambda x, y, z: (x, z, -y))
                      for i, (x, y, span) in enumerate(bands)])


def palette_selection(data, store):
    with store.transaction(begin="BEGIN") as db:
        palette = next((p for p in store.list("palettes", connection=db) if p["id"] == data.get("palette_id")), None)
        if palette is None:
            raise Missing()
        if data.get("version") != palette["version"]:
            raise Conflict("This palette changed. Reopen it before preparing the plate.")
        library = {row["id"]: row for row in store.list("filaments", connection=db)}
        try:
            rows = [library[member["spool_id"]] for member in palette["members"]]
        except KeyError:
            raise Conflict("This palette changed. Reopen it before preparing the plate.") from None
    if "filament_versions" in data:
        versions = data["filament_versions"]
        if not isinstance(versions, list) or not all(valid_revision(version) for version in versions):
            raise ValueError("Use an ordered list of palette filament revisions.")
        if versions != [row["version"] for row in rows]:
            raise Conflict("A palette filament changed. Review the palette before preparing the plate.")
    return palette, rows


def palette_file(data, store):
    palette, _ = palette_selection(data, store)
    return render_palette_file(data, palette)


def render_palette_file(data, palette):
    layout = data.get("layout", "pieces" if palette["focus"] == "Material" else "chip")
    members = palette["members"]
    bands = band_layout([member["parts"] for member in members], layout)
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
    placements = []
    for i, (member, (x, y, span)) in enumerate(zip(members, bands)):
        name = " · ".join(filter(None, [member["name"], member["material"], member["role"]]))
        ET.SubElement(materials, "base", name=name, displaycolor=member["color"])
        ident = str(i + 2)
        mesh_object(resources, ident, name, i, block_faces(span, x if layout == "chip" else 0))
        if layout == "pieces":
            placements.append((ident, x, y))
            obj = ET.SubElement(config, "object", id=ident)
            metadata(obj, "name", name)
            metadata(obj, "extruder", i + 1)
        else:
            obj = spec
        part = ET.SubElement(obj, "part", id=ident, subtype="normal_part")
        metadata(part, "name", name)
        metadata(part, "extruder", i + 1)
    if layout == "chip":
        obj = ET.SubElement(resources, "object", id=str(parent_id), type="model", name=palette["name"])
        components = ET.SubElement(obj, "components")
        for i in range(len(members)):
            ET.SubElement(components, "component", objectid=str(i + 2))
        placements = [(str(parent_id), 0, 0)]
    offset_x = (256 - max(x + span for x, _, span in bands)) / 2
    offset_y = (256 - max(y + 28 for _, y, _ in bands)) / 2
    plate = ET.SubElement(config, "plate")
    metadata(plate, "plater_id", 1)
    for ident, x, y in placements:
        ET.SubElement(build, "item", objectid=ident, transform=f"1 0 0 0 1 0 0 0 1 {offset_x+x:.6f} {offset_y+y:.6f} 0")
        instance = ET.SubElement(plate, "model_instance")
        metadata(instance, "object_id", ident)
        metadata(instance, "instance_id", 0)
    return package_model(model, config), "model/3mf", f"palette-{palette['id']}-{layout}.3mf"
