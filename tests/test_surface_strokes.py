import io
import json
import shutil
import struct
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import design_geometry as geometry, object_design, surface_strokes
from labstudio.design_assembly import Assembly
from labstudio.design_preview import design_preview
from labstudio.marking_mesh import kernel
from labstudio.store import Store


class SurfaceStrokeTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(Path(folder.name) / "studio.sqlite")
        self.inks = [self.store.save("filaments", dict(name=name, color=color, material="PLA"))["id"]
                     for name, color in [("Body","#123456"), ("Base mark","#EEDDCC"), ("Side mark","#CC3322")]]
        self.bottom = dict(id="bottom", filament=self.inks[1], width_mm=.4,
                           points=[[x,0,0,0,0,-1] for x in (-.35,.35)])
        self.wall = dict(id="wall", filament=self.inks[2], width_mm=.4, height_layers=1,
                         points=[[x,-.5,.5,0,-1,0] for x in (-.35,.35)])
        self.recipe = dict(name="Painted block", form="cube", width=12, height=6, layer=.2,
                           regions=[dict(filament=self.inks[0])], surface_strokes=[self.bottom,self.wall])

    def parts(self, data):
        doc, source, profiles, patterns, library = object_design.validated(self.store, data)
        return doc, geometry.make_parts(source, doc, profiles, patterns), library

    def test_dimensions_resize_save_reopen_undo_and_registered_export(self):
        m, np = kernel()
        saved = object_design.save(self.store, self.recipe)
        older = {k:v for k,v in saved.items() if k != "surface_strokes"}
        saved = object_design.save(self.store, dict(older, name="Rename"), saved["id"])
        self.assertEqual(saved["surface_strokes"][0]["points"], self.bottom["points"])
        with self.store.transaction() as db:
            self.assertEqual(object_design.document(db, saved["id"]), saved)
        for width, height in ((12,6), (20,12)):
            doc, parts, library = self.parts(dict(saved, width=width, height=height))
            vols = {i:s for i,_,s in parts}
            np.testing.assert_allclose(vols[1].bounding_box(), [-.35*width-.2,-.2,0,.35*width+.2,.2,.4], atol=.00001)
            np.testing.assert_allclose(vols[2].bounding_box(), [-.35*width-.2,-width/2,height/2,
                                       .35*width+.2,-width/2+.8,height/2+.2], atol=.00001)
            self.assertAlmostEqual(sum(s.volume() for s in vols.values()), width*width*height, places=5)
            self.assertAlmostEqual((vols[0]^vols[2]).volume(), 0, places=8)
            self.assertEqual(vols[1].status(),m.Error.NoError)
        blob, _ = geometry.project(parts, doc, library)
        with ZipFile(io.BytesIO(blob)) as package:
            config = ET.fromstring(package.read("Metadata/model_settings.config"))
            self.assertEqual({n.get("value") for n in config.findall(".//part/metadata[@key='name']")},
                             {"Region 01 · Body", "Brush stroke 1 · Base mark", "Brush stroke 2 · Side mark"})
        src, source, profiles, patterns, _ = object_design.validated(self.store, saved)
        preview = design_preview(source,src,profiles,patterns,exterior_only=True)
        n = struct.unpack_from("<I",preview)[0]
        self.assertEqual([(g["region"],g.get("stroke")) for g in json.loads(preview[4:4+n])["groups"]],
                         [(0,None),(1,"bottom"),(2,"wall")])
        cleared = object_design.save(self.store, dict(saved, surface_strokes=[]), saved["id"])
        self.assertNotIn("surface_strokes", cleared)
        self.assertEqual(len(self.parts(cleared)[1]),1)

    def test_eraser_exposes_undercoat_and_slice_paint_is_last(self):
        strokes = [dict(self.wall, id="wide", width_mm=1.6, height_layers=5),
                   dict(self.wall, id="inner", filament=self.inks[1], width_mm=.6, height_layers=3),
                   dict(self.wall, id="erase", filament=0, points=[[0,-.5,.5,0,-1,0]])]
        recipe = dict(self.recipe, surface_strokes=strokes)
        doc, parts, _ = self.parts(recipe)
        def color_at(parts, x, z):
            hits = [(h[0].distance, ink) for _,ink,s in parts if (h:=s.ray_cast((x,-8,z),(x,1,z)))]
            return min(hits)[1]
        self.assertEqual(color_at(parts,0,3.1), self.inks[0])
        self.assertEqual(color_at(parts,2,3.1), self.inks[1])
        self.assertEqual(color_at(parts,2,2.70), self.inks[2])
        self.assertAlmostEqual(sum(s.volume() for _,_,s in parts), 864, places=6)
        recipe["slice_paint"] = [dict(filament=self.inks[2],z=3.2,height=.2,width=.42,lines=[[-1,-6,1,-6]])]
        doc, parts, _ = self.parts(recipe)
        self.assertEqual(color_at(parts,0,3.1), self.inks[2])
        self.assertEqual(geometry.part_label(4, doc), "Slice paint")

    def test_painting_a_stamp_and_limiting_a_stroke_to_one_named_part(self):
        m, _ = kernel()
        stamp = dict(id="dot",name="Dot",shape="dot",mode="raised",anchor=[0,0,1],normal=[0,0,1],
                     size=4,depth=1,filament=self.inks[1])
        mark = dict(id="crown",filament=self.inks[2],width_mm=.6,points=[[0,0,7/6,0,0,1]])
        doc, pieces, _ = self.parts(dict(self.recipe, stamps=[stamp], surface_strokes=[mark]))
        crown = next(s for idx,_,s in pieces if idx == 2)
        self.assertAlmostEqual(crown.bounding_box()[5],7,places=5)
        self.assertGreater(crown.bounding_box()[2],6)
        # Two touching blocks share a top face, and the brush spans their join.
        block = m.Manifold.cube((6,12,6))
        left, right = block.translate((-6,-6,0)), block.translate((0,-6,0))
        assembly = Assembly([("Left",None,left),("Right",None,right)])
        mark = dict(id="join",filament=self.inks[2],width_mm=2,height_layers=1,part=0,points=[[-.02,0,1,0,0,1]])
        doc = dict(doc, layout="parts", part_names=["Left","Right"], stamps=[], surface_strokes=[mark],
                   regions=[dict(doc["regions"][0]),dict(doc["regions"][0])])
        pieces = geometry.make_parts(assembly, doc, {}, {})
        patch = next(s for idx,_,s in pieces if idx==2)
        self.assertAlmostEqual((right^patch).volume(),0,places=7)
        self.assertAlmostEqual((patch-left).volume(),0,places=7)
        self.assertAlmostEqual(patch.bounding_box()[3],0)
        preview = design_preview(assembly, doc, {}, {})
        n = struct.unpack_from("<I",preview)[0]
        group = next(g for g in json.loads(preview[4:4+n])["groups"] if "stroke" in g)
        self.assertEqual((group["part"],group["stroke"]), (0,"join"))
        del mark["part"]
        preview = design_preview(assembly, doc, {}, {})
        n = struct.unpack_from("<I",preview)[0]
        self.assertEqual({(g["region"],g["part"]) for g in json.loads(preview[4:4+n])["groups"] if g.get("stroke")=="join"},
                         {(2,0),(2,1)})

    def test_pawn_bevel_horizontal_stroke_stays_within_one_layer(self):
        _, np = kernel()
        pawn = geometry.stock("pawn")
        width, height = geometry.size(pawn)
        points = []
        for x in np.linspace(-4,4,17):
            hit = pawn.ray_cast((x,-50,1.1),(x,0,1.1))[0]
            points.append([hit.position[0]/width,hit.position[1]/width,hit.position[2]/height,*hit.normal])
        stroke = dict(id="stripe",filament=self.inks[1],width_mm=.9,height_layers=1,points=points)
        recipe = dict(name="Painted bevel",form="pawn",regions=[dict(filament=self.inks[0])],surface_strokes=[stroke])
        _, parts, _ = self.parts(recipe)
        stripe = next(s for _,ink,s in parts if ink==self.inks[1])
        np.testing.assert_allclose(stripe.bounding_box()[2::3], [1,1.2], atol=1e-7)

    def test_first_layer_width_tracks_surviving_slice_paint(self):
        road = dict(filament=self.inks[1], z=.2, height=.2, width=.42, lines=[[-3,0,3,0]])
        for changes, expected in (({}, .42), ({"z":1}, None), ({"width":.1}, .4),
                                  ({"lines":[[15,20,20,20]]}, None)):
            doc, parts, _ = self.parts(dict(self.recipe, surface_strokes=[], slice_paint=[dict(road, **changes)]))
            with self.subTest(changes=changes):
                self.assertEqual(surface_strokes.bed_stroke_width(doc, parts), expected)

    def test_invalid_strokes(self):
        for update in (dict(height_layers=1.5),dict(width_mm=.39),dict(width_mm=float("nan")),dict(points=[]),
                       dict(points=[[0,0,1,0,0,0]]),dict(points=[[0,0,float("nan"),0,0,1]]),
                       dict(part=True),dict(part=1),dict(filament=999),dict(points=[self.wall["points"][0]]*8193)):
            with self.subTest(update=list(update)), self.assertRaises(ValueError):
                object_design.validated(self.store, dict(self.recipe, surface_strokes=[dict(self.wall,**update)]))
        with self.assertRaisesRegex(ValueError, "unique ID"):
            surface_strokes.validated([self.wall,self.wall], self.inks, 0)

    @unittest.skipUnless(shutil.which("bambu-studio"), "Bambu Studio is required for the physical slicing check")
    def test_nozzle_width_bed_and_single_layer_wall_have_real_toolpaths(self):
        from labstudio.design_slice import preview_plate
        from labstudio.print_plate import slice_project_report
        _, np = kernel()
        project, name = object_design.build_design(self.store.path, dict(self.recipe,standard_machine="P2S"), False)
        with ZipFile(io.BytesIO(project)) as package:
            config = json.loads(package.read("Metadata/project_settings.config"))
        self.assertEqual(float(config["initial_layer_line_width"]),.4)
        _, sliced, reports = slice_project_report(project,name)
        packet = preview_plate(sliced, "P2S", reports)
        n, = struct.unpack_from("<I", packet)
        header = json.loads(packet[4:4+n])
        roads = np.frombuffer(packet,offset=4+n,dtype="<f4").reshape(-1,9)
        channels = {c["name"]:c["id"] for c in header["channels"]}
        for name, expected in (("Base mark",[.2,.4]),("Side mark",[3.2])):
            selected = roads[roads[:,8] == channels[name]]
            np.testing.assert_allclose(np.unique(selected[:,5]),expected,atol=1e-4)
            self.assertGreater(np.linalg.norm(selected[:,3:6]-selected[:,:3],axis=1).sum(),8)
