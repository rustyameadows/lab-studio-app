"""Named face selections on the untransformed source mesh, stored as inclusive runs."""

import base64
import hashlib
import re
from collections import deque
from dataclasses import dataclass
from functools import lru_cache

from .marking_mesh import kernel


@dataclass
class Topology:
    points: object
    faces: object
    source_order: object
    digest: str
    detail: int = 0
    base_digest: str = ""
    # Edges whose midpoints were appended at each level; also interpolate
    # transformed coordinates after a nonlinear form edit such as chess waist.
    midpoints: tuple = ()


PAINT_FACE_LIMIT = 350_000
MAX_DETAIL = 6


def max_detail(face_count):
    level = 0
    while level < MAX_DETAIL and face_count * 4 <= PAINT_FACE_LIMIT:
        face_count *= 4
        level += 1
    return level


@lru_cache(maxsize=5, typed=True)
def topology(solid, detail=0):
    """Stable face IDs independent of kernel vertex/run ordering, resizing and printer choice."""
    _, np = kernel()
    if type(detail) is not int or not 0 <= detail <= MAX_DETAIL:
        raise ValueError("Choose an available brush detail level.")
    if detail:
        base = topology(solid)
        if detail > max_detail(len(base.faces)):
            raise ValueError("This mesh is already at its finest available brush detail.")
        previous = topology(solid, detail - 1)
        # Share each midpoint between neighboring faces. The four children
        # remain consecutive and preserve the winding of their source face.
        a, b, c = previous.faces.T
        edges = previous.faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
        edges.sort(axis=1)
        unique, links = np.unique(edges, axis=0, return_inverse=True)
        ab, bc, ca = (len(previous.points) + links.reshape(-1, 3)).T
        faces = np.stack((a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca), axis=1)
        points = np.concatenate((previous.points, previous.points[unique].mean(axis=1)))
        digest = hashlib.sha256(f"lab-face-mask-v2:{base.digest}:{detail}".encode()).hexdigest()
        return Topology(points, np.ascontiguousarray(faces.reshape(-1, 3), dtype="<u4"),
                        np.repeat(previous.source_order, 4), digest, detail, base.digest,
                        previous.midpoints + (unique,))
    mesh = solid.to_mesh64()
    points, mapping = np.unique(mesh.vert_properties[:, :3], axis=0, return_inverse=True)
    points[points == 0] = 0  # Canonical positive zero.
    tris = mapping[mesh.tri_verts]
    # Preserve outward winding while canonicalizing the first corner.
    tris = np.take_along_axis(tris, (tris.argmin(axis=1)[:, None] + np.arange(3)) % 3, axis=1)
    order = np.lexsort(tris[:, ::-1].T)
    faces = np.ascontiguousarray(tris[order], dtype="<u4")
    digest = hashlib.sha256(b"lab-face-mask-v1\0")
    digest.update(points.astype("<f8").tobytes())
    digest.update(faces.tobytes())
    key = digest.hexdigest()
    return Topology(points, faces, order, key, base_digest=key)


def ranges(indices):
    result = []
    for i in sorted(indices):
        i = int(i)
        if result and i == result[-1][1] + 1:
            result[-1][1] = i
        else:
            result.append([i, i])
    return result


def validate(data, solid):
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] not in (1, 2):
        raise ValueError("Unsupported surface mask version. Open this design with a compatible Studio.")
    detail = data.get("detail", 0)
    if (data["version"] == 1) != (detail == 0):
        raise ValueError("The mask version and brush detail do not match.")
    topo = topology(solid, detail)
    if data.get("topology") != topo.digest:
        raise ValueError("The source mesh topology has changed. Reopen the original mesh or clear and repaint its masks.")
    groups = data.get("regions")
    if not isinstance(groups, list) or len(groups) > 48:
        raise ValueError("Use up to 48 named surface masks.")
    ids, seen, result = set(), bytearray(len(topo.faces)), []
    for group in groups:
        if not isinstance(group, dict):
            raise ValueError("Invalid surface mask.")
        key, name, runs = group.get("id"), group.get("name"), group.get("ranges")
        if not isinstance(key, str) or not re.fullmatch("[a-zA-Z0-9_-]{1,64}", key) or key in ids:
            raise ValueError("Each surface mask needs a unique ID.")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64:
            raise ValueError("Name each surface mask using up to 64 characters.")
        if not isinstance(runs, list) or len(runs) > len(seen):
            raise ValueError("Invalid mask face ranges.")
        ids.add(key)
        last = -1
        for pair in runs:
            if not isinstance(pair, list) or len(pair) != 2 or any(type(i) is not int for i in pair):
                raise ValueError("Use integer face ranges for each mask.")
            first, end = pair
            if not last < first <= end < len(seen) or any(seen[first:end+1]):
                raise ValueError("Surface masks must use disjoint faces from this mesh.")
            seen[first:end+1] = b"\1" * (end-first+1)
            last = end
        result.append({"id": key, "name": name.strip(), "ranges": runs})
    data = dict(version=data["version"], topology=topo.digest, regions=result)
    if detail:
        data["detail"] = detail
    return data


def mask_sets(doc):
    """Public region IDs follow the base regions, then the masks in numeric part order."""
    start = len(doc["regions"])
    if doc.get("surface_masks"):
        yield None, start, doc["surface_masks"]
        start += len(doc["surface_masks"]["regions"])
    for key in sorted(doc.get("part_masks", {}), key=int):
        masks = doc["part_masks"][key]
        yield int(key), start, masks
        start += len(masks["regions"])


def mask_regions(doc):
    return [region for _, _, masks in mask_sets(doc) for region in masks["regions"]]


def normal_vectors(points, faces):
    _, np = kernel()
    a, b, c = points[faces].transpose(1, 0, 2)
    normals = np.cross(b-a, c-a)
    norms = np.linalg.norm(normals, axis=1)
    return normals / np.maximum(norms[:, None], 1e-14)


def paired_edges(faces):
    _, np = kernel()
    edges = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    edges.sort(axis=1)
    order = np.lexsort(edges[:, ::-1].T)
    equal = (edges[order[:-1]] == edges[order[1:]]).all(axis=1)
    left, right = order[:-1][equal], order[1:][equal]
    neighbors = np.full(len(faces)*3, -1, dtype=np.int32)
    neighbors[left], neighbors[right] = right, left
    return neighbors


def adjacency(faces):
    return paired_edges(faces).reshape(-1, 3) // 3


def source_groups(solid, topo):
    _, np = kernel()
    mesh = solid.to_mesh64()
    return np.repeat(mesh.run_original_id, np.diff(mesh.run_index)//3)[topo.source_order]


def fixture_groups(solid, topo, shape=None):
    """Local labeled reference transfer, only for the bundled fused demo with known provenance."""
    from . import design_geometry

    _, np = kernel()
    if shape:
        from . import monster_forms
        assembly = monster_forms.parts(shape)
    else:
        assembly = design_geometry.stock_assembly("pocket-monster")
    names = {origin: name for name, _, part in assembly.parts for origin in part.to_mesh64().run_original_id}
    labels = source_groups(solid, topo)
    return [(name, np.where(labels == origin)[0]) for origin, name in names.items()]


def suggest(topo, method="creases", count=8, *, solid=None, form=None, shape=None):
    """Return tentative labels with actual source face IDs. Does not mutate a design."""
    _, np = kernel()
    if type(count) is not int or not 2 <= count <= 16:
        raise ValueError("Choose between 2 and 16 suggested regions.")
    if method == "reference":
        if form != "fused-monster" or solid is None:
            raise ValueError("A labeled reference is only available for the fused monster demo.")
        clusters = fixture_groups(solid, topo, shape)
    elif method == "height":
        heights = topo.points[topo.faces, 2].mean(axis=1)
        bounds = np.linspace(topo.points[:, 2].min(), topo.points[:, 2].max(), count+1)
        ids = np.searchsorted(bounds[1:-1], heights)
        clusters = [(f"Height {i+1}", np.where(ids == i)[0]) for i in range(count)]
    elif method == "creases":
        neighbors = adjacency(topo.faces)
        normals = normal_vectors(topo.points, topo.faces)
        dots = (normals[:, None, :]*normals[neighbors]).sum(axis=2)
        neighbors[(dots < .92) | (neighbors < 0)] = -1
        unseen = bytearray(b"\1") * len(topo.faces)
        clusters = []
        for start in range(len(unseen)):
            if not unseen[start]:
                continue
            queue, group = deque([start]), []
            unseen[start] = 0
            while queue:
                current = queue.popleft()
                group.append(current)
                for other in neighbors[current]:
                    if other >= 0 and unseen[other]:
                        unseen[other] = 0
                        queue.append(other)
            clusters.append(group)
        clusters.sort(key=len, reverse=True)
        clusters = [(f"Surface {i+1}", g) for i,g in enumerate(clusters[:count])]
    else:
        raise ValueError("Choose the local reference, creases, or height suggestion method.")
    return {"version": 2 if topo.detail else 1, "detail": topo.detail, "topology": topo.digest, "method": method,
            "regions": [{"id": f"{method}-{i+1}", "name": name, "ranges": ranges(group)}
                        for i, (name, group) in enumerate(clusters) if len(group)]}


def source_response(solid, detail=0, *, form=None, shape=None, placement=None, scale=None):
    from .mask_geometry import placed_points, shading_normals, subdivided_corners

    _, np = kernel()
    topo = topology(solid, detail)
    encode = lambda arr: base64.b64encode(arr.tobytes()).decode("ascii")
    base = topology(solid)
    if placement:
        points = placed_points(topo, placement, scale)
    else:
        points = topo.points
    tris = points[base.faces]
    lengths = np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2)
    median, p95 = np.percentile(lengths, [50, 95]) / (2 ** detail)
    normals = subdivided_corners(shading_normals(solid, base, points), detail)
    normals /= np.maximum(np.linalg.norm(normals, axis=2, keepdims=True), 1e-14)
    reference = (suggest(topo, "reference", solid=solid, form=form, shape=shape)["regions"]
                 if form == "fused-monster" else [])
    return {"version": 2 if detail else 1, "topology": topo.digest, "base_topology": base.digest,
            "detail": detail, "max_detail": max_detail(len(base.faces)),
            "face_edge_mm": float(median), "face_edge_p95_mm": float(p95), "reference_regions": reference,
            "points": encode(points.astype("<f4")), "placed": bool(placement), "faces": encode(topo.faces),
            "corner_normals": encode(np.round(normals * 127).astype("i1")),
            "neighbors": encode(adjacency(topo.faces).astype("<i4"))}
