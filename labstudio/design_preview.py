"""Draw the visible relief and its color contours without constructing buried print interfaces."""

import json
import struct

from . import design_geometry as geometry
from .marking_mesh import kernel
from .surface_library import DEFAULT_COLOR_STOPS, RELIEF_TYPES


def split_contour(points, faces, levels, stop):
    """Split triangles at an interpolated height, preserving winding and shading."""
    _, np = kernel()
    high = levels[faces] >= stop
    count = high.sum(axis=1)
    low_faces, high_faces = [faces[count == 0]], [faces[count == 3]]
    vertices, values = [points], [levels]
    size = len(points)
    for inside, select, odd_faces, rest_faces in (
        (1, high, high_faces, low_faces),
        (2, ~high, low_faces, high_faces),
    ):
        mask = count == inside
        rows = faces[mask]
        if not len(rows):
            continue
        odd = select[mask].argmax(axis=1)
        a, b, c = rows[
            np.arange(len(rows))[:, None], (odd[:, None] + np.arange(3)) % 3
        ].T

        def intersection(other):
            t = ((stop - levels[a]) / (levels[other] - levels[a]))[:, None]
            return points[a] + t * (points[other] - points[a])

        vertices.extend((intersection(b), intersection(c)))
        values.append(np.full(len(rows) * 2, stop, dtype=levels.dtype))
        ab = np.arange(size, size + len(rows), dtype=np.uint32)
        ac = ab + len(rows)
        size += len(rows) * 2
        odd_faces.append(np.column_stack((a, ab, ac)))
        rest_faces.extend((np.column_stack((ab, b, c)), np.column_stack((ab, c, ac))))
    return (
        np.concatenate(vertices),
        np.concatenate(values),
        np.concatenate(low_faces),
        np.concatenate(high_faces),
    )


def display_relief(volume, doc, profile, band, sector):
    _, np = kernel()
    warp, field = geometry.relief_mapping(volume, doc, profile, band, sector)
    step = max(0.38, profile["pitch"] / 6, max(doc["height"], doc["width"]) / 140)
    skin = (
        volume.refine_to_length(step)
        .warp_batch(warp)
        .simplify(min(0.04, profile["height"] / 18))
    )
    mesh = skin.calculate_normals(0, 40).to_mesh()
    points, faces = mesh.vert_properties[:, :6], mesh.tri_verts
    amounts, coverage = field(points[:, :3])
    levels = np.where(coverage > 0.001, amounts, 0).astype(np.float32)
    lower, upper = profile.get("color_stops", DEFAULT_COLOR_STOPS)
    points, levels, ground, raised = split_contour(points, faces, levels, lower / 100)
    points, _, relief, crest = split_contour(points, raised, levels, upper / 100)
    return points, (ground, relief, crest)


def paint_meshes(solid, doc, profiles, masks, base_index, first_region, scale=None):
    """Paint the exact exterior faces directly; buried color interfaces are export geometry."""
    from .mask_geometry import (compact_detail, patch_levels, placed_points, relief_patch_skin,
                                shading_normals, subdivided_corners, vertex_normals)
    from .surface_library import applied_profile
    from .surface_masks import topology

    _, np = kernel()
    detail = masks.get("detail", 0)
    base = topology(solid)
    positions = placed_points(base, doc, scale)
    normals = shading_normals(solid, base, positions)
    corners = np.concatenate((positions[base.faces], normals), axis=2)
    count = 4 ** detail
    owner = np.zeros(len(base.faces) * count, dtype=np.uint8)
    for index, mask in enumerate(masks["regions"], 1):
        for lo, hi in mask["ranges"]:
            owner[lo:hi + 1] = index
    owners = owner.reshape(-1, count)
    whole = (owners == owners[:, :1]).all(axis=1)
    vertices, tags = corners[whole], owners[whole, 0]
    if not whole.all():
        # Only split faces crossed by a paint edge. Even fine masks over an
        # entire named part can therefore render with the original mesh size.
        mixed = subdivided_corners(corners[~whole], detail)
        vertices = np.concatenate((vertices, mixed))
        tags = np.concatenate((tags, owners[~whole].reshape(-1)))
    faces = np.arange(len(vertices) * 3, dtype="<u4").reshape(-1, 3)
    groups, skins = [], []
    geometry_at = None
    for tag, settings in enumerate([doc["regions"][base_index], *masks["regions"]]):
        region = first_region + tag - 1 if tag else base_index
        tri = faces[tags == tag]
        if not len(tri):
            continue
        profile = profiles.get(settings["surface"])
        if profile and profile["kind"] in RELIEF_TYPES:
            if geometry_at is None:
                geometry_at = patch_levels(solid, doc, scale)
            level, spans = compact_detail(settings["ranges"], detail)
            topo, points, directions = geometry_at(level)
            selected = np.concatenate([np.arange(lo, hi+1) for lo, hi in spans])
            if settings.get("surface_settings"):
                profile = applied_profile(profile, settings["surface_settings"])
            skin, top_faces, _, _ = relief_patch_skin(points, topo.faces[selected], directions,
                                                       max(.8, 3*doc["layer"]), profile)
            used, local = np.unique(top_faces, return_inverse=True)
            skin = skin[used]
            local = local.reshape(-1, 3)
            skins.append((np.column_stack((skin, vertex_normals(skin, local))),
                          [(region, settings["filament"], local)]))
        else:
            groups.append((region, settings["filament"], tri))
    if groups:
        yield vertices.reshape(-1, 6), groups
    yield from skins


def painted_height_bands(solid, doc, profiles, patterns):
    """Clip the colored exterior at the same physical planes used by the export."""
    _, np = kernel()
    regions = doc["regions"]
    bounds = [0, *doc["cuts"], doc["height"]]
    for points, groups in paint_meshes(solid, doc, profiles, doc["surface_masks"], 0, len(regions)):
        for owner, ink, faces in groups:
            heights = points[faces, 2]
            low, high = heights.min(axis=1), heights.max(axis=1)
            for i, base in enumerate(regions):
                if base["pattern"]:
                    continue
                bottom, top = bounds[i:i+2]
                selected = (high >= bottom) & (low <= top)
                if not selected.any():
                    continue
                tri = faces[selected]
                cloud = points[tri].reshape(-1, 6)
                tri = np.arange(len(cloud), dtype="<u4").reshape(-1, 3)
                if i and cloud[:, 2].min() < bottom:
                    cloud, _, _, tri = split_contour(cloud, tri, cloud[:, 2], bottom)
                if i + 1 < len(regions):
                    cloud, _, tri, _ = split_contour(cloud, tri, cloud[:, 2], top)
                if tri.size:
                    region, filament = (owner, ink) if owner >= len(regions) else (i, base["filament"])
                    yield cloud, [(region, filament, tri)]
    for i, band, sector, volume, profile in geometry.placed_regions(solid, doc, profiles):
        if regions[i]["pattern"]:
            pieces = geometry.region_pieces(volume, doc, profile, patterns, i, band, sector)
            yield from geometry.preview_meshes((i, ink, piece) for ink, piece in pieces if piece.volume() > 1e-7)


def design_preview(solid, doc, profiles, patterns, *, exterior_only=False):
    if doc.get("surface_strokes") and doc.get("part_names"):
        owners = {}
        parts = geometry.make_parts(solid, doc, profiles, patterns, piece_owners=owners)
        return geometry.preview(parts, doc["height"], doc, owners)
    if doc.get("stamps") or doc.get("slice_paint") or doc.get("surface_strokes"):
        return geometry.preview(geometry.make_parts(solid, doc, profiles, patterns), doc["height"], doc)
    if doc.get("part_masks"):
        from itertools import chain
        from .surface_masks import mask_sets

        # Flat painted faces can render directly. A raised or patterned mask
        # needs the printable mesh, including any clipping at a neighboring part.
        flat = {i: (start, masks) for i, start, masks in mask_sets(doc)
                if all(not r["pattern"] and profiles.get(r["surface"], {}).get("kind", "smooth") == "smooth"
                       for r in [doc["regions"][i], *masks["regions"]])}
        scale = solid.scale_for(doc)
        pieces = geometry.assembly_pieces(solid, doc, profiles, patterns, skip=flat)
        painted = (mesh for i, (start, masks) in flat.items() for mesh in
                   paint_meshes(solid.parts[i][2], doc, profiles, masks, i, start, scale))
        return geometry.pack_preview(chain(geometry.preview_meshes(pieces), painted), doc["height"], doc)
    masks = doc.get("surface_masks")
    if (exterior_only and masks and doc["cuts"] and len(doc["regions"]) == len(doc["cuts"]) + 1
            and any(r["pattern"] for r in doc["regions"]) and not doc.get("face_inlays")
            and all(not r["pattern"] for r in masks["regions"])
            and all(not r.get("surface_inks") and profiles.get(r["surface"], {}).get("kind", "smooth") == "smooth"
                    for r in [*doc["regions"], *masks["regions"]])):
        return geometry.pack_preview(painted_height_bands(solid, doc, profiles, patterns), doc["height"])
    if masks and len(doc["regions"]) == 1 and not doc.get("face_inlays"):
        base = doc["regions"][0]
        if (not base["pattern"] and profiles.get(base["surface"], {}).get("kind", "smooth") == "smooth"
                and all(not r["pattern"] and profiles.get(r["surface"], {}).get("kind", "smooth") in ("smooth", *RELIEF_TYPES)
                        for r in masks["regions"])):
            meshes = paint_meshes(solid, doc, profiles, masks, 0, 1)
            return geometry.pack_preview(meshes, doc["height"])
    # Chip inlays intersect arbitrary region finishes. Use their exact cut faces.
    if doc.get("face_inlays") or doc.get("part_names") or doc.get("surface_masks"):
        return geometry.preview(
            geometry.make_parts(solid, doc, profiles, patterns), doc["height"], doc
        )
    vertices, faces, groups = [], [], []
    nv = ni = 0
    for index, band, sector, volume, profile in geometry.placed_regions(
        solid, doc, profiles
    ):
        region = doc["regions"][index]
        if profile and profile["kind"] in RELIEF_TYPES and not region["pattern"]:
            points, contours = display_relief(volume, doc, profile, band, sector)
            bindings = profile.get("bindings", {})
            ground = (
                region.get("surface_settings", {}).get("bindings", {}).get("ground")
                or region["filament"]
            )
            relief = bindings.get("relief") or ground
            colors = (ground, relief, bindings.get("crest") or relief)
            base_bindings = profiles[region["surface"]].get("bindings", {})
            meshes = [
                (
                    points,
                    [
                        (
                            tri,
                            color if region["surface_inks"] else region["filament"],
                            {"ink": role, "bindings": base_bindings},
                        )
                        for tri, color, role in zip(
                            contours, colors, ("ground", "relief", "crest")
                        )
                    ],
                )
            ]
        else:
            meshes = []
            for color, piece in geometry.region_pieces(
                volume, doc, profile, patterns, index, band, sector
            ):
                if piece.volume() > 1e-7:
                    mesh = piece.calculate_normals(0, 40).to_mesh()
                    meshes.append(
                        (mesh.vert_properties[:, :6], [(mesh.tri_verts, color, {})])
                    )
        for points, entries in meshes:
            points = points.copy()
            points[:, 2] -= doc["height"] / 2
            vertices.append(points.astype("<f4", copy=False).tobytes())
            for tris, color, metadata in entries:
                if not tris.size:
                    continue
                faces.append((tris + nv).astype("<u4", copy=False).tobytes())
                groups.append(
                    dict(
                        region=index,
                        filament=color,
                        role=len(groups),
                        offset=ni,
                        count=tris.size,
                        **metadata,
                    )
                )
                ni += tris.size
            nv += len(points)
    header = json.dumps({"vertices": nv, "groups": groups}).encode()
    header += b" " * (-len(header) % 4)
    return b"".join([struct.pack("<I", len(header)), header, *vertices, *faces])
