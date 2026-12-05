"""A single-material build plate assembled from the printable swatch meshes."""

import io
import zipfile
from xml.etree import ElementTree as ET

from .store import SWATCH_STYLES, Conflict, Missing
from .swatches import CONFIGS, binary_stl, label_text, options, swatch_faces


def plate_parts(data, store):
    chosen = data.get("shapes")
    if (not isinstance(chosen, list) or not 1 <= len(chosen) <= len(SWATCH_STYLES)
            or any(s not in SWATCH_STYLES for s in chosen) or len(set(chosen)) != len(chosen)):
        raise ValueError("Choose one or more different swatch shapes.")
    house = store.swatch_style()
    if data.get("version") != house["version"]:
        raise Conflict("The swatch style changed. Reopen Print comparison to use the latest settings.")
    _, marked, sticker = options({**house, **{k: data[k] for k in ("label", "sticker") if k in data}})
    item = data.get("filament_id")
    if type(item) is not int or item < 0:
        raise ValueError("Choose a filament.")
    row = next((r for r in store.list("filaments") if r["id"] == item), None)
    if item and not row:
        raise Missing()
    label = label_text(row) if row else "SAMPLE"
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
            pieces.append((style, x, y + (height - depth) / 2, swatch_faces(style, label if marked else "", sticker)))
            x += width + gap
        y += height + gap
    return pieces, row, label


def plate_preview(data, store):
    parts, _, _ = plate_parts(data, store)
    return binary_stl(([(x + dx, y + dy, z) for x, y, z in face]
                       for _, dx, dy, faces in parts for face in faces))


def comparison_file(data, store):
    parts, row, label = plate_parts(data, store)
    model = ET.Element("model", {"unit": "millimeter", "xml:lang": "en-US",
                                 "xmlns": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"})
    resources = ET.SubElement(model, "resources")
    material = ET.SubElement(resources, "basematerials", id="1")
    name = f"{row['brand']} {row['material']} · {row['name']}".strip() if row else "Sample filament"
    ET.SubElement(material, "base", name=name, displaycolor=row["color"] if row else "#ADADAD")
    build = ET.SubElement(model, "build")
    for i, (style, x, y, faces) in enumerate(parts, 2):
        obj = ET.SubElement(resources, "object", id=str(i), type="model", name=style.title(), pid="1", pindex="0")
        mesh = ET.SubElement(obj, "mesh")
        vertices = ET.SubElement(mesh, "vertices")
        triangles = ET.SubElement(mesh, "triangles")
        indices = {}
        for face in faces:
            corners = []
            for vertex in face:
                point = tuple(round(v, 6) for v in vertex)
                if point not in indices:
                    indices[point] = str(len(indices))
                    ET.SubElement(vertices, "vertex", dict(zip(("x", "y", "z"), (f"{v:.6f}" for v in point))))
                corners.append(indices[point])
            ET.SubElement(triangles, "triangle", dict(zip(("v1", "v2", "v3"), corners)))
        ET.SubElement(build, "item", objectid=str(i), transform=f"1 0 0 0 1 0 0 0 1 {x} {y} 0")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        def write(path, content):
            # Stable package bytes let repeat opens reuse the slicer cache.
            archive.writestr(zipfile.ZipInfo(path), content, compress_type=zipfile.ZIP_DEFLATED)

        write("[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        write("_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="model" Target="/3D/3dmodel.model" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        write("3D/3dmodel.model", ET.tostring(model, encoding="utf-8", xml_declaration=True))
    return buf.getvalue(), "model/3mf", f"{label}-comparison.3mf"
