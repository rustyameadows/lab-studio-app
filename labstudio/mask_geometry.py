"""Convert painted source faces into registered surface material volumes for ordinary 3MFs."""

import heapq

from .marking_mesh import kernel
from .surface_masks import topology
from .surface_mesh import relief


def placed_points(topo, doc):
    from .design_geometry import CHESS

    _, np = kernel()
    pts = topo.points.copy()
    size = np.ptp(pts, axis=0)
    xy = doc["width"] / max(size[:2])
    pts *= [xy, xy, doc["height"] / size[2]]
    if doc["form"] in CHESS and doc["waist"] != 100:
        t = np.clip((pts[:, 2] / doc["height"] - .18) / .48, 0, 1)
        pts[:, :2] *= (1 + (doc["waist"]/100 - 1) * np.sin(np.pi*t)**2)[:, None]
    return pts


def vertex_normals(points, faces):
    """Angle-weighted directions avoid pulling narrow triangles toward large neighbors."""
    _, np = kernel()
    pts = points[faces]
    raw = np.cross(pts[:, 1]-pts[:, 0], pts[:, 2]-pts[:, 0])
    normals = raw / np.maximum(np.linalg.norm(raw, axis=1)[:, None], 1e-14)
    result = np.zeros_like(points)
    for i in range(3):
        a, b = pts[:, (i+1)%3] - pts[:, i], pts[:, (i+2)%3] - pts[:, i]
        angle = np.arctan2(np.linalg.norm(np.cross(a, b), axis=1), (a*b).sum(axis=1))
        np.add.at(result, faces[:, i], normals*angle[:, None])
    return result / np.maximum(np.linalg.norm(result, axis=1)[:, None], 1e-14)


def edges_of(faces):
    _, np = kernel()
    oriented = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    unique, first, counts = np.unique(np.sort(oriented, axis=1), axis=0, return_index=True, return_counts=True)
    return unique, oriented[first[counts == 1]]


def edge_fade(points, faces, distance):
    """Geodesic distance to the selection boundary, capped at the taper width."""
    _, np = kernel()
    edges, boundary = edges_of(faces)
    fade = np.full(len(points), distance, dtype=float)
    if not len(boundary):
        return fade / distance
    graph = [[] for _ in points]
    lengths = np.linalg.norm(points[edges[:, 0]] - points[edges[:, 1]], axis=1)
    for (a, b), length in zip(edges.tolist(), lengths.tolist()):
        graph[a].append((b, length))
        graph[b].append((a, length))
    queue = [(0., i) for i in np.unique(boundary).tolist()]
    for _, i in queue:
        fade[i] = 0
    while queue:
        dist, i = heapq.heappop(queue)
        if dist > fade[i]:
            continue
        for j, step in graph[i]:
            updated = dist + step
            if updated < fade[j]:
                fade[j] = updated
                heapq.heappush(queue, (updated, j))
    return fade / distance


def prism_union(outer, inner, triangles):
    # At creases the six corners of an inset patch are not always a valid
    # manifold prism. Union convex hulls before splitting the source; a folded
    # shell can otherwise create overlapping positive and negative volumes.
    m, np = kernel()
    prisms = [m.Manifold.hull_points(vertices) for vertices in
              np.concatenate((outer[triangles], inner[triangles]), axis=1)]
    return m.Manifold.batch_boolean(prisms, m.OpType.Add)


def patch(points, faces, normals, depth, profile):
    m, np = kernel()
    ids, selected = np.unique(faces, return_inverse=True)
    tri = selected.reshape(-1, 3)
    p, n = points[ids], normals[ids]
    _, boundary = edges_of(tri)
    a, b = boundary.T
    count = len(ids)
    faces = np.vstack((tri, tri[:, ::-1]+count,
                       np.column_stack((a, a+count, b+count)), np.column_stack((a, b+count, b))))
    # Extend a tiny amount outside the source for reliable intersection at coplanar faces.
    # The stamp itself is never exported. The body supplies the exact outer geometry.
    epsilon = .002
    upper = p + n*epsilon
    lower = p - n*depth
    stamp = prism_union(upper, lower, tri)
    if stamp.status() != m.Error.NoError or stamp.volume() <= 0:
        raise ValueError("This selection contains no printable surface. Grow the mask before export.")
    if not profile or profile["kind"] == "smooth":
        return stamp, None

    raw = np.vstack((np.column_stack((upper, n, np.ones(count))),
                     np.column_stack((lower, n, np.zeros(count)))))
    source = m.Manifold(m.Mesh64(raw, faces.astype(np.uint64)))
    if source.status() != m.Error.NoError or source.volume() <= 0:
        raise ValueError("This brush selection folds across a thin wall. Shrink or simplify the mask before export.")
    step = max(.28, profile["pitch"] / 6)
    if source.surface_area() / step**2 > 150000:
        raise ValueError("This texture is too dense for the painted area. Increase its pitch or split the mask.")
    refined = source.refine_to_length(step).to_mesh64()
    props = refined.vert_properties
    vertices = props[:, :3].copy()
    top = props[:, 6] > .999999
    top_faces = refined.tri_verts[top[refined.tri_verts].all(axis=1)]
    if not len(top_faces):
        raise ValueError("This selection is too thin to texture.")
    fade = edge_fade(vertices, top_faces, .75)
    moved = np.where(top)[0]
    n = props[moved, 3:6]
    n = n / np.maximum(np.linalg.norm(n, axis=1)[:, None], 1e-14)
    x, y, z = vertices[moved].T
    # Triplanar projection avoids a pole or wrap seam on non-cylindrical forms.
    weight = n**4
    weight /= np.maximum(weight.sum(axis=1)[:, None], 1e-14)
    amount = (weight[:, 0]*relief(y,z,profile) + weight[:, 1]*relief(x,z,profile) +
              weight[:, 2]*relief(x,y,profile))
    fade = np.minimum(fade[moved], np.clip(z/.75, 0, 1))
    vertices[moved] += n * (profile["height"]*amount*fade-epsilon)[:, None]
    inner = props[:, :3] - .02 * props[:, 3:6]
    shifted = np.linalg.norm(vertices - props[:, :3], axis=1)
    active = top_faces[np.max(shifted[top_faces], axis=1) > epsilon*2]
    if not len(active):
        raise ValueError("This selection is too small to resolve the chosen texture. Grow it or reduce the pitch.")
    raised = prism_union(vertices, inner, active)
    if raised.status() != m.Error.NoError or raised.volume() <= 0:
        raise ValueError("This surface relief exceeds the resolution of the selection. Reduce the relief or enlarge its area.")
    return stamp, raised


def apply_masks(parts, solid, doc, profiles, patterns):
    from .design_geometry import patterned
    from .surface_library import applied_profile

    m, np = kernel()
    topo = topology(solid)
    points = placed_points(topo, doc)
    normals = vertex_normals(points, topo.faces)
    # Claim shared subsurface space in saved order; face ownership itself is disjoint.
    base = parts
    claimed, assigned = [], []
    for i, region in enumerate(doc["surface_masks"]["regions"]):
        runs = region["ranges"]
        if not runs:
            continue
        if (not region.get("pattern") and not region.get("surface") and
                all(ink == region["filament"] for _, ink, _ in parts)):
            # A label can be useful to edit later without introducing a seam,
            # an additional shell or a tool change in the printed object.
            continue
        faces = topo.faces[np.concatenate([np.arange(lo, hi+1) for lo,hi in runs])]
        profile = profiles.get(region.get("surface"))
        if profile and region.get("surface_settings"):
            profile = applied_profile(profile, region["surface_settings"])
        stamp, raised = patch(points, faces, normals, max(.8, 3*doc["layer"]), profile)
        next_base, taken = [], []
        for idx, ink, piece in base:
            inside, outside = piece.split(stamp)
            if inside.volume() > 1e-8:
                taken.append(inside)
            if outside.volume() > 1e-8:
                next_base.append((idx, ink, outside))
        base = next_base
        if raised is not None:
            # Reserve all existing geometry, including base texture, for its owner.
            exterior = m.Manifold.batch_boolean([raised, *(v for _, _, v in parts), *claimed], m.OpType.Subtract)
            if exterior.volume() > 1e-8:
                taken.append(exterior)
        if not taken:
            raise ValueError(f"The mask {region['name']} contains no printable material at this scale.")
        area = m.Manifold.batch_boolean(taken, m.OpType.Add)
        if area.status() != m.Error.NoError:
            raise ValueError(f"The mask {region['name']} could not be converted to a closed surface volume.")
        if region["pattern"]:
            colors = patterned(area, patterns[region["pattern"]], doc["layer"], 0)
        else:
            colors = [(region["filament"], area)]
        assigned.extend((len(doc["regions"])+i, ink, volume) for ink,volume in colors if volume.volume() > 1e-8)
        if raised is not None:
            claimed.append(area)
    output = []
    for idx, ink, volume in base + assigned:
        # Boolean intersections on coincident facets can leave zero-volume
        # sheets. Retain enclosed cavities (negative signed volume) in place.
        shells = [s for s in volume.decompose() if abs(s.volume()) > 1e-6]
        if shells:
            cleaned = shells[0] if len(shells) == 1 else m.Manifold.compose(shells)
            output.append((idx, ink, cleaned))
    return output
