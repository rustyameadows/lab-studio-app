"""Convert painted source faces into registered surface material volumes for ordinary 3MFs."""

import heapq

from .marking_mesh import kernel
from .surface_masks import paired_edges, source_groups, topology
from .surface_mesh import relief


STAMP_OVERLAP_MM = .002


def placed_points(topo, doc):
    from .design_geometry import CHESS

    _, np = kernel()
    source_count = len(topo.points) - sum(len(edges) for edges in topo.midpoints)
    pts = topo.points[:source_count].copy()
    size = np.ptp(pts, axis=0)
    xy = doc["width"] / max(size[:2])
    pts *= [xy, xy, doc["height"] / size[2]]
    if doc["form"] in CHESS and doc["waist"] != 100:
        t = np.clip((pts[:, 2] / doc["height"] - .18) / .48, 0, 1)
        pts[:, :2] *= (1 + (doc["waist"]/100 - 1) * np.sin(np.pi*t)**2)[:, None]
    for edges in topo.midpoints:
        pts = np.concatenate((pts, pts[edges].mean(axis=1)))
    return pts


def compact_detail(runs, detail):
    """If whole parent faces are painted, retain the same boundary with fewer prisms."""
    factor = 1
    while detail and all(lo % (factor * 4) == 0 and (hi + 1) % (factor * 4) == 0 for lo, hi in runs):
        factor *= 4
        detail -= 1
    return detail, [(lo // factor, hi // factor) for lo, hi in runs]


def paint_faces_by_detail(runs, detail, face_count):
    """Collapse each complete group of siblings, even when another face has a brush cut."""
    _, np = kernel()
    selected = np.zeros(face_count * 4 ** detail, dtype=bool)
    for lo, hi in runs:
        selected[lo:hi + 1] = True
    for level in range(detail, 0, -1):
        children = selected.reshape(-1, 4)
        parents = children.all(axis=1)
        children[parents] = False
        if children.any():
            yield level, np.flatnonzero(selected)
        selected = parents
    if selected.any():
        yield 0, np.flatnonzero(selected)


def corner_contributions(points, faces):
    _, np = kernel()
    pts = points[faces]
    raw = np.cross(pts[:, 1]-pts[:, 0], pts[:, 2]-pts[:, 0])
    normals = raw / np.maximum(np.linalg.norm(raw, axis=1)[:, None], 1e-14)
    weighted = np.empty_like(pts)
    for i in range(3):
        a, b = pts[:, (i+1)%3] - pts[:, i], pts[:, (i+2)%3] - pts[:, i]
        angle = np.arctan2(np.linalg.norm(np.cross(a, b), axis=1), (a*b).sum(axis=1))
        weighted[:, i] = normals * angle[:, None]
    return normals, weighted


def vertex_normals(points, faces):
    """Angle-weighted directions avoid pulling narrow triangles toward large neighbors."""
    _, np = kernel()
    _, weights = corner_contributions(points, faces)
    result = np.zeros_like(points)
    np.add.at(result, faces.ravel(), weights.reshape(-1, 3))
    return result / np.maximum(np.linalg.norm(result, axis=1)[:, None], 1e-14)


def shading_normals(solid, topo, points):
    """Average only across a connected smooth fan of corners from the same sculpt."""
    _, np = kernel()
    flat, weighted = corner_contributions(points, topo.faces)
    paired = paired_edges(topo.faces)
    corner = np.arange(len(paired), dtype=np.int32)
    face, neighbor = corner // 3, paired // 3
    groups = source_groups(solid, topo)
    smooth = ((paired >= 0) & (groups[face] == groups[neighbor])
              & (np.sum(flat[face] * flat[neighbor], axis=1) >= np.cos(np.deg2rad(40))))
    left, other = corner[smooth], paired[smooth]
    right = (other // 3) * 3 + (other + 1) % 3
    roots = corner.copy()
    while True:
        a, b = roots[left], roots[right]
        if np.array_equal(a, b):
            break
        np.minimum.at(roots, np.maximum(a, b), np.minimum(a, b))
        roots = roots[roots]
    totals = np.zeros_like(weighted.reshape(-1, 3))
    np.add.at(totals, roots, weighted.reshape(-1, 3))
    totals /= np.maximum(np.linalg.norm(totals, axis=1)[:, None], 1e-14)
    return totals[roots].reshape(-1, 3, 3)


def subdivided_corners(corners, detail):
    """Interpolate XYZ or lighting at the canonical child corners."""
    _, np = kernel()
    for _ in range(detail):
        a, b, c = corners.transpose(1, 0, 2)
        ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
        corners = np.stack((a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca), axis=1).reshape(-1, 3, corners.shape[2])
    return corners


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


def relief_patch_skin(points, faces, normals, depth, profile):
    """Displace the selected exterior using the same mesh for display and export."""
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
    epsilon = STAMP_OVERLAP_MM
    upper = p + n*epsilon
    lower = p - n*depth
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
    return vertices, top_faces, inner, active


def patch(points, faces, normals, depth, profile):
    m, _ = kernel()
    vertices, _, inner, active = relief_patch_skin(points, faces, normals, depth, profile)
    stamp = prism_union(points + normals*STAMP_OVERLAP_MM, points - normals*depth, faces)
    if stamp.status() != m.Error.NoError or stamp.volume() <= 0:
        raise ValueError("This selection contains no printable surface. Grow the mask before export.")
    raised = prism_union(vertices, inner, active)
    if raised.status() != m.Error.NoError or raised.volume() <= 0:
        raise ValueError("This surface relief exceeds the resolution of the selection. Reduce the relief or enlarge its area.")
    return stamp, raised


def patch_levels(solid, doc):
    _, np = kernel()
    base_topo = topology(solid)
    base_points = placed_points(base_topo, doc)
    levels = {0: (base_topo, base_points, vertex_normals(base_points, base_topo.faces))}

    def geometry_at(level):
        if level not in levels:
            topo = topology(solid, level)
            points, normals = levels[0][1:]
            for edges in topo.midpoints:
                points = np.concatenate((points, points[edges].mean(axis=1)))
                n = normals[edges].mean(axis=1)
                n /= np.maximum(np.linalg.norm(n, axis=1)[:, None], 1e-14)
                normals = np.concatenate((normals, n))
            levels[level] = topo, points, normals
        return levels[level]
    return geometry_at


def apply_masks(parts, solid, doc, profiles, patterns):
    from .design_geometry import patterned
    from .surface_library import applied_profile

    m, np = kernel()
    detail = doc["surface_masks"].get("detail", 0)
    geometry_at = patch_levels(solid, doc)
    base_topo = geometry_at(0)[0]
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
        profile = profiles.get(region.get("surface"))
        if profile and region.get("surface_settings"):
            profile = applied_profile(profile, region["surface_settings"])
        depth = max(.8, 3*doc["layer"])
        if profile and profile["kind"] != "smooth":
            # The texture must taper only at the true mask outline. Keep a
            # conforming surface across both fine and coarsely painted regions.
            level, spans = compact_detail(runs, detail)
            topo, points, normals = geometry_at(level)
            indices = np.concatenate([np.arange(lo, hi+1) for lo, hi in spans])
            stamp, raised = patch(points, topo.faces[indices], normals, depth, profile)
        else:
            stamps = []
            for level, indices in paint_faces_by_detail(runs, detail, len(base_topo.faces)):
                topo, points, normals = geometry_at(level)
                stamps.append(prism_union(points + normals*STAMP_OVERLAP_MM, points - normals*depth, topo.faces[indices]))
            stamp = m.Manifold.batch_boolean(stamps, m.OpType.Add)
            raised = None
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
