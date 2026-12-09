import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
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

        header = design_preview(solid,doc,profiles,patterns)
        n = struct.unpack_from("<I",header)[0]
        self.assertIn(self.shirt, [r["filament"] for r in json.loads(header[4:4+n])["groups"]])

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
