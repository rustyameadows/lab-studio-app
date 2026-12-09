"""Named face selections on the untransformed source mesh, stored as inclusive runs."""

import base64
import hashlib
import re
from collections import deque
from dataclasses import dataclass

from .marking_mesh import kernel


@dataclass
class Topology:
    points: object
    faces: object
    source_order: object
    digest: str


def topology(solid):
    """Stable face IDs independent of kernel vertex/run ordering, resizing and printer choice."""
    _, np = kernel()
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
    return Topology(points, faces, order, digest.hexdigest())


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
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        raise ValueError("Unsupported surface mask version. Open this design with a compatible Studio.")
    topo = topology(solid)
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
    return dict(version=1, topology=topo.digest, regions=result)


def normal_vectors(points, faces):
    _, np = kernel()
    a, b, c = points[faces].transpose(1, 0, 2)
    normals = np.cross(b-a, c-a)
    norms = np.linalg.norm(normals, axis=1)
    return normals / np.maximum(norms[:, None], 1e-14)


def adjacency(faces):
    _, np = kernel()
    edges = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    edges.sort(axis=1)
    order = np.lexsort(edges[:, ::-1].T)
    equal = (edges[order[:-1]] == edges[order[1:]]).all(axis=1)
    left, right = order[:-1][equal], order[1:][equal]
    neighbors = np.full(len(faces)*3, -1, dtype=np.int32)
    neighbors[left], neighbors[right] = right//3, left//3
    return neighbors.reshape(-1, 3)


def fixture_groups(solid, topo):
    """Local labeled reference transfer, only for the bundled fused demo with known provenance."""
    from . import design_geometry

    _, np = kernel()
    assembly = design_geometry.stock_assembly("pocket-monster")
    names = {origin: name for name, _, part in assembly.parts for origin in part.to_mesh64().run_original_id}
    mesh = solid.to_mesh64()
    labels = np.repeat(mesh.run_original_id, np.diff(mesh.run_index)//3)[topo.source_order]
    return [(name, np.where(labels == origin)[0]) for origin, name in names.items()]


def suggest(topo, method="creases", count=8, *, solid=None, form=None):
    """Return tentative labels with actual source face IDs. Does not mutate a design."""
    _, np = kernel()
    if type(count) is not int or not 2 <= count <= 16:
        raise ValueError("Choose between 2 and 16 suggested regions.")
    if method == "reference":
        if form != "fused-monster" or solid is None:
            raise ValueError("A labeled reference is only available for the fused monster demo.")
        clusters = fixture_groups(solid, topo)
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
    return {"version": 1, "topology": topo.digest, "method": method,
            "regions": [{"id": f"{method}-{i+1}", "name": name, "ranges": ranges(group)}
                        for i, (name, group) in enumerate(clusters) if len(group)]}


def source_response(solid):
    topo = topology(solid)
    encode = lambda arr: base64.b64encode(arr.tobytes()).decode("ascii")
    return {"version": 1, "topology": topo.digest,
            "points": encode(topo.points.astype("<f4")), "faces": encode(topo.faces),
            "neighbors": encode(adjacency(topo.faces).astype("<i4"))}
