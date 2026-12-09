import io
import base64
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import design_geometry as geometry, object_design, surface_masks
from labstudio.design_preview import design_preview
from labstudio.marking_mesh import kernel
from labstudio.store import Store


class SurfaceMaskTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(Path(folder.name)/"studio.sqlite")
        self.eyes = self.store.save("filaments", {"name":"Eyes", "material":"PLA", "color":"#273656"})["id"]
        self.shirt = self.store.save("filaments", {"name":"Shirt", "material":"PLA", "color":"#F4A147"})["id"]

    def monster(self):
        mesh = geometry.stock("fused-monster")
        topo = surface_masks.topology(mesh)
        data = surface_masks.suggest(topo, "reference", 8, solid=mesh, form="fused-monster")
        data["regions"] = [dict(g, filament=self.eyes if "eye" in g["name"] else self.shirt)
                           for g in data["regions"] if g["name"] in ("Left eye","Shirt")]
        return dict(name="Painted monster", form="fused-monster", regions=[{}], surface_masks=data)

    def test_stable_topology_resize_save_preserve_clear(self):
        original = self.monster()
        saved = object_design.save(self.store, original)
        mask = saved["surface_masks"]["regions"][0]
        mask["name"] = "Sweater"
        saved = object_design.save(self.store, dict(saved, width=38), saved["id"])
        self.assertEqual(saved["surface_masks"]["regions"][0]["name"], "Sweater")
        self.assertEqual(saved["surface_masks"]["topology"], original["surface_masks"]["topology"])
        # A client without the new field must not destroy masks on a routine rename.
        masks = saved.pop("surface_masks")
        renamed = object_design.save(self.store, dict(saved, name="Renamed"), saved["id"])
        self.assertEqual(renamed["surface_masks"], masks)
        cleared = object_design.save(self.store, dict(renamed, surface_masks=None), saved["id"])
        self.assertNotIn("surface_masks", cleared)
        with self.assertRaisesRegex(ValueError, "topology has changed"):
            object_design.validated(self.store, dict(original, form="sphere"))
        groups = original["surface_masks"]["regions"]
        groups[1]["ranges"] = groups[0]["ranges"]
        with self.assertRaisesRegex(ValueError, "disjoint"):
            object_design.validated(self.store, original)

    def test_ordinary_registered_3mf_volumes_and_source_preservation(self):
        m, np = kernel()
        data = self.monster()
        doc, source, profiles, patterns, library = object_design.validated(self.store, data)
        self.assertEqual(len(source.decompose()), 1)
        parts = geometry.make_parts(source, doc, profiles, patterns)
        self.assertEqual(set(c for _,c,_ in parts), {0,self.eyes,self.shirt})
        # Faces become thin material volumes. They are not inferred printable body parts.
        for i, (_, _, piece) in enumerate(parts):
            self.assertEqual(piece.status(), m.Error.NoError)
            for _, _, previous in parts[:i]:
                self.assertAlmostEqual((piece ^ previous).volume(), 0, delta=.015)
            significant = [q for q in piece.decompose() if q.volume() > .01]
            self.assertEqual(len(significant), 1)
        merged = m.Manifold.batch_boolean([p for _,_,p in parts], m.OpType.Add)
        self.assertAlmostEqual(merged.volume(), source.volume(), delta=.025)
        self.assertAlmostEqual(sum(p.volume() for _,_,p in parts), merged.volume(), delta=.025)
        self.assertAlmostEqual((source - merged).volume(), 0, delta=.025)
        self.assertTrue(np.allclose(merged.bounding_box(), source.bounding_box(), atol=.001))
        blob, rows = geometry.project(parts, doc, library)
        self.assertEqual(len(rows),3)
        with ZipFile(io.BytesIO(blob)) as archive:
            model = ET.fromstring(archive.read("3D/3dmodel.model"))
            config = ET.fromstring(archive.read("Metadata/model_settings.config"))
        self.assertEqual(len(model.findall(".//{*}component")),3)
        names = {p.find("metadata[@key='name']").get("value") for p in config.iter("part")}
        self.assertIn("Left eye · Eyes", names)
        self.assertIn("Shirt · Shirt", names)

    def test_curved_finish_tapers_at_mask_boundary(self):
        _, np = kernel()
        mesh = geometry.stock("sphere")
        topo = surface_masks.topology(mesh)
        suggested = surface_masks.suggest(topo, "height")
        belt = suggested["regions"][4]
        suggested["regions"] = [dict(belt, surface="5@1", filament=self.shirt)]
        doc, solid, profiles, patterns, _ = object_design.validated(self.store,
            dict(name="Ribbed sphere", form="sphere", regions=[{}], surface_masks=suggested))
        parts = geometry.make_parts(solid, doc, profiles, patterns)
        self.assertGreater(sum(v.volume() for _,_,v in parts), solid.volume()+2)
        bottom, top = np.min(topo.points[:,2]), np.max(topo.points[:,2])
        union = kernel()[0].Manifold.batch_boolean([piece for _,_,piece in parts], kernel()[0].OpType.Add)
        self.assertAlmostEqual(union.bounding_box()[2],bottom,places=4)
        self.assertAlmostEqual(union.bounding_box()[5],top,places=4)
        # Every relief extrusion is confined to the selected belt (with ≤ max relief).
        tris = topo.faces[np.concatenate([np.arange(i,j+1) for i,j in belt["ranges"]])]
        lo, hi = topo.points[tris, 2].min(), topo.points[tris, 2].max()
        for outside in (q for q in (union-solid).decompose() if q.volume() > .0001):
            self.assertGreaterEqual(outside.bounding_box()[2],lo-.61)
            self.assertLessEqual(outside.bounding_box()[5],hi+.61)

        with patch.object(geometry, "make_parts", side_effect=AssertionError("preview built buried interfaces")):
            preview = design_preview(solid,doc,profiles,patterns)
        n = struct.unpack_from("<I",preview)[0]
        header = json.loads(preview[4:4+n])
        self.assertIn(self.shirt, [r["filament"] for r in header["groups"]])
        points = np.frombuffer(preview, offset=4+n, count=header["vertices"]*6, dtype="<f4").reshape(-1,6)
        indices = np.frombuffer(preview, offset=4+n+points.nbytes, dtype="<u4")
        visible = points[indices,:3].copy()
        visible[:,2] += doc["height"]/2
        np.testing.assert_allclose(np.r_[visible.min(axis=0),visible.max(axis=0)], union.bounding_box(), atol=.015)

    def test_suggestions_always_reference_existing_faces(self):
        for form in ("fused-monster","knight","pencil-cup"):
            model = geometry.stock(form)
            topo = surface_masks.topology(model)
            for method in ("height","creases"):
                result = surface_masks.suggest(topo, method, 6)
                self.assertEqual(result["topology"],topo.digest)
                self.assertLessEqual(len(result["regions"]),6)
                surface_masks.validate(result,model)
        with self.assertRaisesRegex(ValueError, "only available"):
            surface_masks.suggest(topo,"reference",solid=model,form=form)

    def test_refinement_keeps_authored_labels_and_original_face_coordinates(self):
        _, np = kernel()
        solid = geometry.stock("fused-monster")
        coarse, fine = surface_masks.topology(solid), surface_masks.topology(solid, 1)
        self.assertEqual(fine.base_digest, coarse.digest)
        self.assertEqual(len(fine.faces), 4 * len(coarse.faces))
        self.assertTrue(np.array_equal(fine.points[fine.faces[::4, 0]], coarse.points[coarse.faces[:, 0]]))
        reference = surface_masks.suggest(coarse, "reference", solid=solid, form="fused-monster")
        response = surface_masks.source_response(solid, 1, form="fused-monster")
        self.assertEqual(response["version"], 2)
        self.assertEqual(response["max_detail"], 2)
        self.assertLess(response["face_edge_p95_mm"], 1.1)
        for previous, current in zip(reference["regions"], response["reference_regions"], strict=True):
            self.assertEqual([previous["name"], previous["id"]], [current["name"], current["id"]])
            self.assertEqual(current["ranges"], [[a*4,b*4+3] for a,b in previous["ranges"]])
        with self.assertRaisesRegex(ValueError, "finest"):
            surface_masks.topology(solid, 3)
        with self.assertRaisesRegex(ValueError, "detail"):
            surface_masks.validate(dict(version=2, detail=True, topology=fine.digest, regions=[]), solid)

    def test_subface_paint_preview_and_print_share_the_same_patch(self):
        m, np = kernel()
        solid = geometry.stock("cube")
        base = surface_masks.topology(solid)
        top = int(np.argmax(base.points[base.faces, 2].mean(axis=1)))
        # Only the central quarter of ONE top triangle is painted.
        painted = top * 4 + 3
        fine = surface_masks.topology(solid, 1)
        mask = dict(id="inset", name="Inset", ranges=[[painted,painted]], filament=self.eyes)
        data = dict(name="Painted cube", form="cube", regions=[dict(filament=self.shirt)],
                    surface_masks=dict(version=2,detail=1,topology=fine.digest,regions=[mask]))
        saved = object_design.save(self.store, data)
        doc, subject, profiles, patterns, library = object_design.validated(self.store, saved)
        with patch.object(geometry, "make_parts", side_effect=AssertionError("display requested interior CSG")):
            preview = design_preview(subject,doc,profiles,patterns)
        n = struct.unpack_from("<I", preview)[0]
        header = json.loads(preview[4:4+n])
        self.assertEqual(sum(g["count"] for g in header["groups"]) // 3, len(base.faces) + 3)
        group = next(g for g in header["groups"] if g["filament"] == self.eyes)
        self.assertEqual(group["count"], 3)
        points = np.frombuffer(preview, offset=4+n, count=header["vertices"]*6, dtype="<f4").reshape(-1,6)
        indices = np.frombuffer(preview, offset=4+n+points.nbytes+4*group["offset"], count=3, dtype="<u4")
        expected = fine.points[fine.faces[painted]].copy()
        expected[:, 2] -= doc["height"]/2
        np.testing.assert_allclose(points[indices,:3],expected)
        parts = geometry.make_parts(subject,doc,profiles,patterns)
        self.assertEqual({p[1] for p in parts}, {self.eyes,self.shirt})
        color = next(p for _,ink,p in parts if ink == self.eyes)
        self.assertEqual(color.status(),m.Error.NoError)
        # Slice just beneath the exterior. The colored channel covers one quarter
        # of just one of the original two square-face triangles.
        self.assertAlmostEqual(color.slice(doc["height"]-.01).area(),doc["width"]**2/8,delta=.5)
        self.assertAlmostEqual(sum(p.volume() for _,_,p in parts),subject.volume(),places=3)
        _, rows = geometry.project(parts, doc, library)
        self.assertEqual(len(rows), 2)

    def test_only_incomplete_parent_faces_require_fine_extrusion_geometry(self):
        from labstudio.mask_geometry import paint_faces_by_detail
        groups = dict(paint_faces_by_detail([[0,317]], 2, 20))
        self.assertEqual(groups[0].tolist(), list(range(19)))
        self.assertEqual(groups[1].tolist(), [76,77,78])
        self.assertEqual(groups[2].tolist(), [316,317])

    def registered_blocks(self):
        m, _ = kernel()
        left = m.Manifold.cube((8, 12, 10)).translate((-8, -6, 0))
        right = m.Manifold.cube((6, 8, 4)).translate((0, -4, 3))
        library = {0: dict(name="Clay", color="#987654")}
        blob, _ = geometry.project([(0, 0, left), (1, 0, right)],
                                   dict(name="Blocks", part_names=["Left", "Right"], regions=[{}, {}]), library)
        obj = object_design.register(self.store, dict(name="Blocks", model_base64=base64.b64encode(blob).decode()))
        return obj["key"], object_design.object_model(self.store, obj["key"], parts=True)

    def test_part_paint_atlas_save_preview_print_and_reopen(self):
        from types import SimpleNamespace
        from labstudio import design_assembly
        _, np = kernel()
        form, assembly = self.registered_blocks()
        recipe = dict(name="Painted blocks", layout="parts", form=form, width=28, height=30,
                      regions=[dict(filament=self.eyes), dict(filament=self.shirt)], part_masks={})
        expected_face = {}
        for i in (1, 0):  # Save in reverse map order, use the same mask ID on both parts.
            handler = SimpleNamespace(server=SimpleNamespace(store=self.store),
                path=f"/mask-topology?part={i}&detail=1&width=28&height=30",
                reply=lambda status, body: body,
                body=lambda: dict(part=i, detail=1, method="height", width=28, height=30))
            src = object_design.route(handler, ["objects", form, "mask-topology"], "GET")
            suggestion = object_design.route(handler, ["objects", form, "mask-suggestions"], "POST")
            solid = assembly.parts[i][2]
            fine = surface_masks.topology(solid, 1)
            source = np.frombuffer(base64.b64decode(src["points"]), dtype="<f4").reshape(-1, 3)
            np.testing.assert_allclose(source, fine.points * [2, 2, 3])
            self.assertTrue(src["placed"])
            self.assertEqual(suggestion["topology"], src["topology"])
            surface_masks.validate(suggestion, solid)
            parent = np.argmax(surface_masks.topology(solid).points[surface_masks.topology(solid).faces, 2].mean(axis=1))
            child = int(parent * 4 + 3)
            expected_face[i] = source[fine.faces[child]]
            mask = dict(id="accent", name="Accent", filament=self.shirt if i == 0 else self.eyes,
                        ranges=[[child, child]])
            recipe["part_masks"][str(i)] = dict(version=2, detail=1, topology=src["topology"], regions=[mask])
        saved = object_design.save(self.store, recipe)
        old_client = dict(saved)
        del old_client["part_masks"]
        renamed = object_design.save(self.store, dict(old_client, name="New name"), saved["id"])
        with self.store.transaction() as db:
            reopened = object_design.document(db, saved["id"])
        self.assertEqual(reopened["part_masks"], renamed["part_masks"])
        self.assertEqual(reopened["part_masks"], saved["part_masks"])
        doc, subject, profiles, patterns, library = object_design.validated(self.store, reopened)
        preview = design_preview(subject, doc, profiles, patterns)
        n = struct.unpack_from("<I", preview)[0]
        header = json.loads(preview[4:4+n])
        vertices = np.frombuffer(preview, dtype="<f4", offset=4+n, count=6*header["vertices"]).reshape(-1, 6)
        triangles = np.frombuffer(preview, dtype="<u4", offset=4+n+vertices.nbytes)
        for i in range(2):
            group = next(g for g in header["groups"] if g["region"] == 2+i)
            self.assertEqual((group["part"], group["count"]), (i, 3))
            points = vertices[triangles[group["offset"]:group["offset"]+3], :3] + [0, 0, 15]
            np.testing.assert_allclose(points, expected_face[i])
        volumes = geometry.make_parts(subject, doc, profiles, patterns)
        for i in range(2):
            part = assembly.parts[i][2].scale((2, 2, 3))
            base = next(vol for region, ink, vol in volumes if region == i)
            patch = next(vol for region, ink, vol in volumes if region == 2+i)
            self.assertAlmostEqual((patch - part).volume(), 0, places=5)
            self.assertAlmostEqual((base ^ patch).volume(), 0, places=5)
            self.assertAlmostEqual((base + patch).volume(), part.volume(), places=4)
            # A horizontal slice through the inlay touches just the central subtriangle.
            a, b, c = expected_face[i]
            self.assertAlmostEqual(patch.slice(a[2] - .001).area(), np.linalg.norm(np.cross(b-a, c-a))/2, delta=.06)
        blob, _ = geometry.project(volumes, doc, library)
        exported = design_assembly.from_3mf(blob)
        self.assertEqual(len(exported.parts), 4)
        for i in range(2):
            self.assertTrue(any(name.startswith(doc["part_names"][i] + " · Accent · ") for name, _, _ in exported.parts))
        for changes in (dict(part_masks={"2": {}}), dict(part_masks={"01": {}}),
                        dict(part_masks={"1": recipe["part_masks"]["0"]})):
            with self.assertRaises(ValueError):
                object_design.validated(self.store, dict(recipe, **changes))
        with self.assertRaisesRegex(ValueError, "Choose a part"):
            handler.path = "/mask-topology?part=99"
            object_design.route(handler, ["objects", form, "mask-topology"], "GET")

    def test_placed_brush_interpolates_after_waist_and_preserves_sharp_edges(self):
        _, np = kernel()
        from labstudio.mask_geometry import placed_points, shading_normals, subdivided_corners
        from types import SimpleNamespace

        # Match the exact request the painter uses, including string URL parameters.
        handler = SimpleNamespace(server=SimpleNamespace(store=self.store),
            path="/mask-topology?detail=1&width=42&height=70&waist=73",
            reply=lambda status, data: data)
        response = object_design.route(handler, ["objects","pawn","mask-topology"], "GET")
        self.assertTrue(response["placed"])
        placed = np.frombuffer(base64.b64decode(response["points"]),dtype="<f4").reshape(-1,3)
        solid = geometry.stock("pawn")
        topo = surface_masks.topology(solid)
        raw = placed_points(topo, dict(form="pawn",width=42,height=70,waist=73))
        fine = surface_masks.topology(solid,1)
        np.testing.assert_allclose(placed[fine.faces],subdivided_corners(raw[topo.faces],1),atol=.00001)
        normals = np.frombuffer(base64.b64decode(response["corner_normals"]),dtype="i1")
        self.assertEqual(normals.size, fine.faces.size*3)
        cube = geometry.stock("cube")
        topo = surface_masks.topology(cube)
        normals = shading_normals(cube,topo,topo.points)
        exact = surface_masks.normal_vectors(topo.points,topo.faces)
        for corner in range(3):
            np.testing.assert_allclose(normals[:,corner], exact)

    def test_part_relief_at_shared_joint_and_pattern_filaments(self):
        _, np = kernel()
        form, assembly = self.registered_blocks()
        topo = surface_masks.topology(assembly.parts[1][2])
        centers = topo.points[topo.faces].mean(axis=1)
        x0 = topo.points[:, 0].min()
        joint = np.flatnonzero(np.isclose(centers[:, 0], x0))
        outer = np.flatnonzero(np.isclose(centers[:, 0], topo.points[:, 0].max()))
        masks = [
            dict(id="joint", name="Joint", filament=self.shirt, surface="5@1", ranges=surface_masks.ranges(joint)),
            dict(id="stripe", name="Outer", pattern="study-stripe", ranges=surface_masks.ranges(outer)),
        ]
        pattern = dict(name="Stripe", shape="tile", palette=[self.eyes, self.shirt], rows=[[0], [1]])
        saved = object_design.save(self.store, dict(
            name="Painted joints", form=form, layout="parts", regions=[{}, {}], pattern_specs={"study-stripe": pattern},
            part_masks={"1": dict(version=1, topology=topo.digest, regions=masks)}))
        old_client = {k: v for k, v in saved.items() if k not in ("part_masks", "pattern_specs")}
        updated = object_design.save(self.store, old_client, saved["id"])
        doc, subject, profiles, patterns, _ = object_design.validated(self.store, updated)
        parts = geometry.make_parts(subject, doc, profiles, patterns)
        left = next(vol for region, _, vol in parts if region == 0)
        self.assertAlmostEqual(left.volume(), assembly.parts[0][2].volume(), places=5)
        for region, _, vol in parts:
            if region != 0:
                self.assertAlmostEqual((vol ^ left).volume(), 0, places=6)
        self.assertEqual({ink for region, ink, _ in parts if region == 3}, {self.eyes, self.shirt})
        self.assertAlmostEqual(sum(v.volume() for _, _, v in parts), assembly.whole().volume(), places=2)
        preview = design_preview(subject, doc, profiles, patterns)
        n = struct.unpack_from("<I", preview)[0]
        groups = json.loads(preview[4:4+n])["groups"]
        self.assertEqual([(g["region"], g["filament"]) for g in groups], [(r, f) for r, f, _ in parts])
        self.assertTrue(all(g["part"] == (0 if g["region"] == 0 else 1) for g in groups))

    def test_paint_on_existing_part_relief_preserves_the_finished_shape(self):
        m, np = kernel()
        form, assembly = self.registered_blocks()
        data = dict(name="Ribbed block", form=form, layout="parts", regions=[{}, dict(surface="5@1")])
        doc, subject, profiles, patterns, _ = object_design.validated(self.store, data)
        original = geometry.make_parts(subject, doc, profiles, patterns)
        topo = surface_masks.topology(assembly.parts[1][2], 1)
        bounds = assembly.parts[1][2].bounding_box()
        all_outer = np.flatnonzero(np.isclose(topo.points[topo.faces, 0].mean(axis=1), bounds[3]))
        # Paint just a central child of one triangle on the exposed sidewall.
        child = int(all_outer[3])
        region = dict(id="mark", name="Mark", filament=self.eyes, ranges=[[child, child]])
        data["part_masks"] = {"1": dict(version=2, detail=1, topology=topo.digest, regions=[region])}
        doc, subject, profiles, patterns, _ = object_design.validated(self.store, data)
        parts = geometry.make_parts(subject, doc, profiles, patterns)
        merged = m.Manifold.batch_boolean([p for _, _, p in parts], m.OpType.Add)
        original_shape = m.Manifold.batch_boolean([p for _, _, p in original], m.OpType.Add)
        self.assertAlmostEqual((original_shape - merged).volume(), 0, places=5)
        self.assertAlmostEqual((merged - original_shape).volume(), 0, places=5)
        mark = next(p for r, _, p in parts if r == 2)
        raised = mark - assembly.parts[1][2]
        self.assertGreater(raised.volume(), .01)
        self.assertAlmostEqual((mark ^ original[0][2]).volume(), 0, places=6)
        footprint = topo.points[topo.faces[child]].copy()
        # Ribs outside the original solid are painted only inside this triangle’s projection.
        vertices = raised.to_mesh64().vert_properties[:, :3]
        vertices = vertices[vertices[:, 0] > bounds[3] + .01]
        barycentric = np.linalg.solve((footprint[1:, 1:] - footprint[0, 1:]).T,
                                      (vertices[:, 1:] - footprint[0, 1:]).T)
        self.assertTrue((barycentric >= -.0001).all())
        self.assertTrue((barycentric.sum(axis=0) <= 1.0001).all())
        region["surface"] = "5@1"
        with self.assertRaisesRegex(ValueError, "raised finish"):
            object_design.validated(self.store, data)

    def test_fused_monster_middle_band_reaches_preview_and_exported_exterior(self):
        _, np = kernel()
        model = geometry.stock("fused-monster")
        masks = surface_masks.suggest(surface_masks.topology(model), "reference", solid=model, form="fused-monster")
        for mask in masks["regions"]:
            mask["filament"] = self.shirt if mask["name"] == "Shirt" else 0
        pattern = dict(name="Check", shape="tile", rows=[[0,1],[1,0]], palette=[self.eyes,self.shirt],
                       repeats=1, stretch=4)
        data = dict(name="Striped monster", form="fused-monster", cuts=[13.2,26.4], regions=[{},dict(pattern="study-check"),{}],
                    pattern_specs={"study-check":pattern}, surface_masks=masks)
        saved = object_design.save(self.store, data)
        doc, subject, profiles, patterns, library = object_design.validated(self.store, saved)

        def exterior(triangles, z):
            # Ray through x=.31, z=z. Check both visible ends, away from any sector seam.
            hits = []
            for ink, tri in triangles:
                a, b, c = tri.transpose(1, 0, 2)
                e, f = b-a, c-a
                det = e[:,0]*f[:,2]-e[:,2]*f[:,0]
                dx, dz = .31-a[:,0], z-a[:,2]
                with np.errstate(divide="ignore", invalid="ignore"):
                    u, v = (dx*f[:,2]-dz*f[:,0])/det, (e[:,0]*dz-e[:,2]*dx)/det
                    inside = (abs(det) > 1e-10) & (u>=0) & (v>=0) & (u+v<=1)
                y = a[inside,1]+u[inside]*e[inside,1]+v[inside]*f[inside,1]
                if len(y):
                    hits.extend([(y.min(),ink), (y.max(),ink)])
            return min(hits)[1], max(hits)[1]

        def preview_triangles(preview):
            n = struct.unpack_from("<I", preview)[0]
            meta = json.loads(preview[4:4+n])
            p = np.frombuffer(preview, dtype="<f4", offset=4+n, count=meta["vertices"]*6).reshape(-1,6)
            faces = np.frombuffer(preview, dtype="<u4", offset=4+n+p.nbytes)
            return [(g["filament"], p[faces[g["offset"]:g["offset"]+g["count"]],:3].reshape(-1,3,3) + [0,0,doc["height"]/2])
                    for g in meta["groups"]]

        with patch.object(geometry, "make_parts", side_effect=AssertionError("full-view preview built buried inlays")):
            preview = preview_triangles(design_preview(subject, doc, profiles, patterns, exterior_only=True))
        parts = geometry.make_parts(subject, doc, profiles, patterns)
        with patch.object(geometry, "make_parts", return_value=parts) as build:
            exact_preview = preview_triangles(design_preview(subject, doc, profiles, patterns))
            build.assert_called_once()
        blob, rows = geometry.project(parts, doc, library)
        with ZipFile(io.BytesIO(blob)) as archive:
            root = ET.fromstring(archive.read("3D/3dmodel.model"))
        ids = {r["name"]: key for key, r in library.items()}
        exported = []
        for obj in root.findall("{*}resources/{*}object"):
            mesh = obj.find("{*}mesh")
            if mesh is None:
                continue
            points = np.array([[float(v.get(axis)) for axis in "xyz"] for v in mesh.find("{*}vertices")])
            faces = [[int(t.get(k)) for k in ("v1","v2","v3")] for t in mesh.find("{*}triangles")]
            ink = ids[rows[int(obj.get("pindex"))]["name"]]
            exported.append((ink, points[faces]))
        for triangles in (preview, exact_preview, exported):
            self.assertEqual(exterior(triangles, 9.1), (self.shirt, self.shirt))
            self.assertEqual(exterior(triangles, 18.05), (self.shirt, self.eyes))
            self.assertEqual(exterior(triangles, 18.85), (self.eyes, self.shirt))
            self.assertEqual(exterior(triangles, 31.1), (0, 0))
        saved["regions"][1]["pattern"] = ""
        restored = object_design.save(self.store, saved, saved["id"])
        self.assertEqual(restored["surface_masks"], saved["surface_masks"])
        preview = design_preview(subject, restored, profiles, patterns)
        self.assertEqual(exterior(preview_triangles(preview), 18.85), (self.shirt,self.shirt))

    def test_band_recolors_mask_relief_and_preserves_local_print_pattern(self):
        _, np = kernel()
        solid = geometry.stock("cube")
        topo = surface_masks.topology(solid)
        x = topo.points[topo.faces, 0].mean(axis=1)
        masks = dict(version=1, topology=topo.digest, regions=[
            dict(id="local", name="Pattern", ranges=surface_masks.ranges(np.flatnonzero(x==x.max())), pattern="study-local"),
            dict(id="ribs", name="Ribs", ranges=surface_masks.ranges(np.flatnonzero(x==x.min())), surface="5@1")])
        pattern = dict(name="Ink", shape="tile", rows=[[0]], repeats=1)
        recipe = dict(name="Relief under band", form="cube", width=10, height=10, cuts=[3,7],
                      regions=[{},dict(pattern="study-band"),{}], surface_masks=masks,
                      pattern_specs={"study-band":dict(pattern,palette=[self.shirt]),"study-local":dict(pattern,palette=[self.eyes])})
        doc, solid, profiles, patterns, _ = object_design.validated(self.store, recipe)
        parts = geometry.make_parts(solid, doc, profiles, patterns)
        rays = [((30,.15,4.91), (0,.15,4.91)), ((-30,.15,4.91), (0,.15,4.91))]
        for ray, expected in zip(rays, [(3,self.eyes), (1,self.shirt)]):
            nearest = min((h[0].distance,i,ink) for i,ink,v in parts if (h:=v.ray_cast(*ray)))
            self.assertEqual(nearest[1:], expected)
        middle = next(v for i,_,v in parts if i == 1)
        self.assertLess(middle.bounding_box()[0], -5.001)
        self.assertAlmostEqual(middle.bounding_box()[2], 3)
        self.assertAlmostEqual(middle.bounding_box()[5], 7)
