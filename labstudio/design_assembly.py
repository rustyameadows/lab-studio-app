"""Named, registered solids from a 3MF build or independent STL shells."""

import io
import json
import posixpath
import re
from collections import Counter
from dataclasses import dataclass
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

from .marking_mesh import kernel


@dataclass
class Assembly:
    parts: list  # (display name, optional source color, Manifold), in build order

    def bounding_box(self):
        boxes = [solid.bounding_box() for _, _, solid in self.parts]
        return tuple((min if i < 3 else max)(box[i] for box in boxes) for i in range(6))

    def scale_for(self, doc):
        a, b, c, x, y, z = self.bounding_box()
        xy = doc["width"] / max(x - a, y - b)
        return xy, xy, doc["height"] / (z - c)

    def whole(self):
        m, _ = kernel()
        return m.Manifold.batch_boolean([s for _, _, s in self.parts], m.OpType.Add)

    def metadata(self):
        return [dict(name=name, **({"color": color} if color else {})) for name, color, _ in self.parts]

    def centered(self):
        a, b, c, x, y, _ = self.bounding_box()
        offset = (-(a + x) / 2, -(b + y) / 2, -c)
        return Assembly([(n, col, s.translate(offset)) for n, col, s in self.parts])

    def check_interfaces(self):
        if len(self.parts) < 2:
            return
        total = sum(s.volume() for _, _, s in self.parts)
        # Shared faces have zero volume. Allow floating-point noise at joints.
        if total - self.whole().volume() > max(0.001, total * 1e-7):
            raise ValueError("Some parts occupy the same space. Trim their overlaps in the source model and import again.")

    def pack(self):
        _, np = kernel()
        arrays = {"parts": json.dumps(self.metadata())}
        for i, (_, _, s) in enumerate(self.parts):
            mesh = s.to_mesh()
            arrays[f"p{i}"] = mesh.vert_properties[:, :3]
            arrays[f"f{i}"] = mesh.tri_verts
        stream = io.BytesIO()
        np.savez_compressed(stream, **arrays)
        return stream.getvalue()

    @classmethod
    def unpack(cls, arrays):
        m, _ = kernel()
        return cls([(info["name"], info.get("color"), m.Manifold(m.Mesh(arrays[f"p{i}"], arrays[f"f{i}"])))
                    for i, info in enumerate(json.loads(str(arrays["parts"])))])


def from_stl(solid):
    m, _ = kernel()
    shells = solid.decompose()
    outer = [s for s in shells if s.volume() > 0]
    if not 1 < len(outer) <= 96:
        return None
    outer.sort(key=lambda s: s.bounding_box())
    holes = [[] for _ in outer]
    for shell in shells:
        if shell.volume() >= 0:
            continue
        mesh = shell.to_mesh64()
        # Reverse a cavity's inward winding to find its enclosing outer shell.
        void = m.Manifold(m.Mesh64(mesh.vert_properties[:, :3].copy(), mesh.tri_verts[:, ::-1].copy()))
        bounds = void.bounding_box()
        possible = []
        for i, body in enumerate(outer):
            box = body.bounding_box()
            if all(box[k] <= bounds[k] and box[k + 3] >= bounds[k + 3] for k in range(3)):
                possible.append(i)
        for i in sorted(possible, key=lambda j: outer[j].volume()):
            if (void - outer[i]).volume() < 1e-7:
                holes[i].append(void)
                break
        else:
            return None
    solids = [m.Manifold.batch_boolean([body, *cavities], m.OpType.Subtract) if cavities else body
              for body, cavities in zip(outer, holes)]
    return Assembly([(f"Part {i}", None, s) for i, s in enumerate(solids, 1)])


def from_3mf(raw):
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            return read_build(archive)
    except (BadZipFile, ET.ParseError, KeyError, IndexError, TypeError, OverflowError, RuntimeError) as exc:
        raise ValueError("Choose a 3MF with a printable model and closed mesh parts.") from exc


def read_build(archive):
    m, np = kernel()
    docs, parts = {}, []
    units = {"millimeter": 1, "centimeter": 10, "meter": 1000, "micron": 0.001, "inch": 25.4, "foot": 304.8}
    budget = 32 * 1024**2
    triangles = visits = 0

    def read(path):
        nonlocal budget
        budget -= archive.getinfo(path).file_size
        if budget < 0:
            raise ValueError("Use up to 32 MiB of uncompressed model data.")
        return archive.read(path)

    def xml(path):
        return ET.fromstring(read(path))

    def document(path):
        if path not in docs:
            root = xml(path)
            scale = units[root.get("unit", "millimeter")]
            resources = {n.get("id"): n for n in root.findall("{*}resources/*")}
            docs[path] = root, scale, resources
        return docs[path]

    def visit(path, node, parent, ancestry, parent_id=None):
        nonlocal triangles, visits
        visits += 1
        if visits > 1024 or len(ancestry) > 24 or len(parts) >= 96:
            raise ValueError("Use up to 96 parts in a reference form.")
        _, unit, _ = document(path)
        matrix = np.eye(4)
        if node.get("transform"):
            values = np.array([float(n) for n in node.get("transform").split()]).reshape(4, 3)
            matrix[:3, :] = values.T
            matrix[:3, 3] *= unit
        matrix = parent @ matrix
        if not np.isfinite(matrix).all():
            raise ValueError("Invalid component transform.")
        target = next((v for k, v in node.attrib.items() if k.endswith("}path")), "")
        if target:
            path = posixpath.normpath(posixpath.join(posixpath.dirname(path), target)).lstrip("/")
        _, unit, resources = document(path)
        oid = node.attrib["objectid"]
        if (path, oid) in ancestry:
            raise ValueError("A 3MF component refers back to itself.")
        obj = resources[oid]
        part_id = (parent_id, oid)
        if part_id in helpers or (obj.get("type", "model") != "model" and part_id not in cutouts):
            return
        mesh = obj.find("{*}mesh")
        if mesh is None:
            children = obj.findall("{*}components/{*}component")
            if not children:
                raise ValueError("A component has no printable mesh.")
            first = len(parts)
            for child in children:
                before = len(parts)
                visit(path, child, matrix, ancestry | {(path, oid)}, oid)
                if (oid, child.get("objectid")) in cutouts and len(parts) > before:
                    # A negative volume cuts earlier siblings in this instance.
                    # Later inserts and other build items retain their own solids.
                    cutter = m.Manifold.batch_boolean([s for _, _, s in parts[before:]], m.OpType.Add)
                    kept = []
                    for name, color, body in parts[first:before]:
                        cut = body - cutter
                        if cut.status() != m.Error.NoError:
                            raise ValueError("The 3MF cutout could not be applied to its printable parts.")
                        if not cut.is_empty() and cut.volume() > 0:
                            kept.append((name, color, cut))
                    parts[first:] = kept
            return
        faces = mesh.findall("{*}triangles/{*}triangle")
        triangles += len(faces)
        if not faces or triangles > 165000:
            raise ValueError("Use a 3MF with up to 165,000 placed triangles.")
        points = np.array([[float(v.attrib[k]) for k in ("x", "y", "z")]
                           for v in mesh.findall("{*}vertices/{*}vertex")], dtype=np.float64)
        faces = np.array([[int(t.attrib[k]) for k in ("v1", "v2", "v3")] for t in faces])
        if not np.isfinite(points).all() or faces.min() < 0 or faces.max() >= len(points):
            raise ValueError("The 3MF contains invalid vertices or triangles.")
        solid = m.Manifold(m.Mesh64(points * unit, faces.astype(np.uint64))).transform(matrix[:3])
        if solid.status() != m.Error.NoError or solid.is_empty() or solid.volume() <= 0:
            raise ValueError("Each 3MF part must be a closed, outward-facing solid.")
        name = (labels.get((parent_id, oid)) or obj.get("name") or "").strip()[:80] or f"Part {len(parts) + 1}"
        color = None
        materials = resources.get(obj.get("pid"))
        if materials is not None:
            bases = materials.findall("{*}base")
            index = int(obj.get("pindex", "0"))
            if 0 <= index < len(bases):
                value = bases[index].get("displaycolor", "")
                if re.fullmatch(r"#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?", value):
                    color = value[:7]
        tool = channels.get((parent_id, oid), channels.get((parent_id or oid, None)))
        if tool and tool.isdecimal() and 0 < int(tool) <= len(palette):
            source = palette[int(tool) - 1]
            if isinstance(source, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?", source):
                color = source[:7]
        parts.append((name, color, solid))

    rels = xml("_rels/.rels")
    main = next((r.get("Target", "").lstrip("/") for r in rels if r.get("Type", "").endswith("/3dmodel")), "")
    labels, channels, helpers, cutouts = {}, {}, set(), set()
    palette = []
    if "Metadata/project_settings.config" in archive.namelist():
        project = json.loads(read("Metadata/project_settings.config"))
        if isinstance(project, dict) and isinstance(project.get("filament_colour"), list):
            palette = project["filament_colour"]
    if "Metadata/model_settings.config" in archive.namelist():
        for obj in xml("Metadata/model_settings.config").findall("object"):
            tool = obj.find("metadata[@key='extruder']")
            if tool is not None:
                channels[(obj.get("id"), None)] = tool.get("value")
            for part in obj.findall("part"):
                tool = part.find("metadata[@key='extruder']")
                if tool is not None:
                    channels[(obj.get("id"), part.get("id"))] = tool.get("value")
                if part.get("subtype") == "negative_part":
                    cutouts.add((obj.get("id"), part.get("id")))
                elif part.get("subtype", "normal_part") != "normal_part":
                    helpers.add((obj.get("id"), part.get("id")))
                meta = part.find("metadata[@key='name']")
                if meta is not None:
                    labels[(obj.get("id"), part.get("id"))] = meta.get("value")
    root, _, _ = document(main)
    for item in root.findall("{*}build/{*}item"):
        if item.get("printable", "1") not in ("0", "false"):
            visit(main, item, np.eye(4), set())
    if not parts:
        raise ValueError("This 3MF has no printable build items.")
    counts = Counter(name for name, _, _ in parts)
    seen = Counter()
    for i, (name, color, solid) in enumerate(parts):
        if counts[name] > 1:
            seen[name] += 1
            parts[i] = (f"{name} ({seen[name]})", color, solid)
    if len(parts) == 1:
        _, color, solid = parts[0]
        shells = from_stl(solid)
        if shells:
            parts = [(n, color, s) for n, _, s in shells.parts]
    assembly = Assembly(parts).centered()
    assembly.check_interfaces()
    return assembly
