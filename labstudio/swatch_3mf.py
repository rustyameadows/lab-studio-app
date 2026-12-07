"""3MF geometry and optional Bambu Studio per-part filament assignments."""

import io
import zipfile
from xml.etree import ElementTree as ET


def mesh_elements(resources, obj_id, name, material):
    obj = ET.SubElement(resources, "object", id=str(obj_id), type="model", name=name,
                        pid="1", pindex=str(material))
    mesh = ET.SubElement(obj, "mesh")
    vertices = ET.SubElement(mesh, "vertices")
    triangles = ET.SubElement(mesh, "triangles")
    return vertices, triangles


def indexed_mesh_object(resources, obj_id, name, material, mesh):
    # Two shells can touch at a point or edge without sharing topological vertices.
    vertices, triangles = mesh_elements(resources, obj_id, name, material)
    for x, y, z in mesh.vert_properties[:, :3].tolist():
        ET.SubElement(vertices, "vertex", x=f"{x:.12g}", y=f"{y:.12g}", z=f"{z:.12g}")
    for a, b, c in mesh.tri_verts.tolist():
        ET.SubElement(triangles, "triangle", v1=str(a), v2=str(b), v3=str(c))


def mesh_object(resources, obj_id, name, material, faces):
    vertices, triangles = mesh_elements(resources, obj_id, name, material)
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


def metadata(parent, key, value):
    ET.SubElement(parent, "metadata", key=key, value=str(value))


def swatch_project(pieces, row, accent=None):
    # All volumes share coordinates. Only the assembly is placed on the plate.
    model = ET.Element("model", {"unit": "millimeter", "xml:lang": "en-US",
        "xmlns": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"})
    if accent:
        ET.SubElement(model, "metadata", name="Application").text = "Lab Studio"
    resources = ET.SubElement(model, "resources")
    materials = ET.SubElement(resources, "basematerials", id="1")
    base = row or {"name": "Sample filament", "color": "#ADADAD"}
    for filament in ([base, accent] if accent else [base]):
        name = " · ".join(filter(None, [filament.get("brand"), filament.get("material"), filament["name"]]))
        ET.SubElement(materials, "base", name=name, displaycolor=filament["color"])
    config = ET.Element("config") if accent else None
    build = ET.SubElement(model, "build")
    next_id = 2
    for design, x, y in pieces:
        name = design.name
        obj_id = next_id
        if accent:
            parts = [(f"Body · {base['name']}", "body", 0)]
            if design.mark:
                text_name = {"raised": "Raised text", "recessed": "Text inlay", "channel": "Channel lettering"}[design.relief]
                if accent.get("id"):
                    text_name += f" · {accent['name']}"
                parts.append((text_name, "text", 1))
            obj_id = next_id + len(parts)
            spec = ET.SubElement(config, "object", id=str(obj_id))
            metadata(spec, "name", name)
            metadata(spec, "extruder", 1)
            for i, (part_name, part, material) in enumerate(parts, next_id):
                faces = design.faces(part)
                mesh_object(resources, i, part_name, material, faces)
                volume = ET.SubElement(spec, "part", id=str(i), subtype="normal_part")
                metadata(volume, "name", part_name)
                metadata(volume, "extruder", material + 1)
            obj = ET.SubElement(resources, "object", id=str(obj_id), type="model", name=name)
            components = ET.SubElement(obj, "components")
            for i in range(next_id, obj_id):
                ET.SubElement(components, "component", objectid=str(i))
        else:
            faces = design.faces()
            mesh_object(resources, obj_id, name, 0, faces)
        ET.SubElement(build, "item", objectid=str(obj_id), transform=f"1 0 0 0 1 0 0 0 1 {x} {y} 0")
        next_id = obj_id + 1
    if accent:
        plate = ET.SubElement(config, "plate")
        metadata(plate, "plater_id", 1)
        for item in build:
            instance = ET.SubElement(plate, "model_instance")
            metadata(instance, "object_id", item.get("objectid"))
            metadata(instance, "instance_id", 0)
    return package_model(model, config)


def package_model(model, config):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        def write(path, content):
            # Stable package bytes let repeat opens reuse the slicer cache.
            archive.writestr(zipfile.ZipInfo(path), content, compress_type=zipfile.ZIP_DEFLATED)

        write("[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="config" ContentType="application/octet-stream"/>'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        write("_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="model" Target="/3D/3dmodel.model" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        write("3D/3dmodel.model", ET.tostring(model, encoding="utf-8", xml_declaration=True))
        if config is not None:
            write("Metadata/model_settings.config", ET.tostring(config, encoding="utf-8", xml_declaration=True))
    return buf.getvalue()
