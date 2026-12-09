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
