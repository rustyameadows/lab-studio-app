import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from labstudio import design_geometry, design_stamps, object_design
from labstudio.marking_mesh import kernel
from labstudio.store import Store


# Two separate glyphs. The first contains a hole with the same winding as its exterior.
LETTERING = [
    [[-0.5, -0.3], [0.1, -0.3], [0.1, 0.3], [-0.5, 0.3]],
    [[-0.35, -0.15], [-0.05, -0.15], [-0.05, 0.15], [-0.35, 0.15]],
    [[0.25, -0.2], [0.5, -0.2], [0.5, 0.2], [0.25, 0.2]],
]


class PrintStampTests(unittest.TestCase):
    def setUp(self):
        self.m, self.np = kernel()
        self.cube = design_geometry.stock("cube")
        self.top = dict(
            id="a",
            name="Crown",
            shape="star",
            anchor=[0, 0, 1],
            normal=[0, 0, 1],
            mode="raised",
            size=8.0,
            depth=1.0,
            rotation=0,
            repeat=1,
            filament=3,
        )

    def stamp(self, solid, stamps, parts=None):
        width, height = design_geometry.size(solid)
        parts = parts or [(0, 1, solid)]
        doc = dict(
            width=width,
            height=height,
            layer=0.2,
            regions=[{} for _ in parts],
            stamps=design_stamps.validated(stamps, {1, 2, 3}),
        )
        return design_stamps.apply_stamps(parts, doc)

    def assertRegistered(self, parts):
        for i, (_, _, piece) in enumerate(parts):
            self.assertEqual(piece.status(), self.m.Error.NoError)
            self.assertGreater(piece.volume(), 0)
            for _, _, other in parts[:i]:
                self.assertAlmostEqual((piece ^ other).volume(), 0, delta=0.00005)
        obj = self.m.Manifold.batch_boolean([p for _, _, p in parts], self.m.OpType.Add)
        self.assertEqual(len([s for s in obj.decompose() if s.volume() > 1e-5]), 1)
        self.assertAlmostEqual(obj.volume(), sum(p.volume() for _, _, p in parts), delta=0.001)
        return obj

    def test_parameter_validation_and_stable_native_recipe(self):
        raw = dict(self.top, normal=[0.1, 0.1, 0.98])
        canonical = design_stamps.validated([raw], {1, 3})
        self.assertEqual(design_stamps.validated(canonical, {1, 3}), canonical)
        self.assertEqual(design_stamps.validated(None, {1}), [])
        self.assertEqual(design_stamps.validated([dict(raw, mode="recessed")], {3})[0]["filament"], 0)
        for args in (
            dict(normal=[0, 0, 0]),
            dict(anchor=[0, 0, 10]),
            dict(normal=[10**500, 0, 0]),
            dict(size=0.5),
            dict(depth=float("nan")),
            dict(mode="paint"),
            dict(shape="glyph"),
            dict(filament=5),
            dict(repeat=False),
            dict(rotation=181),
        ):
            with self.subTest(args=args), self.assertRaises(ValueError):
                design_stamps.validated([dict(raw, **args)], {1, 3})
        with self.assertRaisesRegex(ValueError, "64 impressions"):
            design_stamps.validated([dict(raw, id=str(i), repeat=24) for i in range(3)], {1, 3})
        with self.assertRaisesRegex(ValueError, "unique ID"):
            design_stamps.validated([raw, raw], {3})

    def manual_pass(self, placements, **settings):
        mark = dict(self.top, placements=placements, **settings)
        del mark["anchor"], mark["normal"]
        return mark

    def test_placement_group_limits_and_errors(self):
        first = dict(anchor=[0, 0, 1], normal=[0, 0, 1])
        group = self.manual_pass([first] * 16, repeat=4)
        self.assertEqual(design_stamps.validated([group], {3}), [group])
        for changes, error in (
            (dict(repeat=5), "64 impressions"),
            (dict(placements=[]), "Add a placement"),
            (dict(anchor=[0, 0, 1]), "placements or a single stamp"),
            (dict(placements=[first, dict(first, normal=[0, 0, 0])]), "placement 2"),
        ):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                design_stamps.validated([dict(group, **changes)], {3})
        with self.assertRaisesRegex(ValueError, "64 impressions"):
            design_stamps.validated([group, dict(self.top, id="b")], {3})
        bad_edge = self.manual_pass([first, dict(first, anchor=[0.49, 0, 1])])
        with self.assertRaisesRegex(ValueError, r"placement 2\).*overhangs"):
            self.stamp(self.cube, [bad_edge])

    def test_five_placements_save_and_export_as_one_stamp(self):
        locations = [dict(anchor=[x, y, 1], normal=[0, 0, 1])
                     for x, y in ((-.25, -.25), (.25, -.25), (.25, .25), (-.25, .25), (0, 0))]
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "pass.db")
            body, ink = [
                store.save("filaments", dict(name=n, color=c, material="PLA"))["id"]
                for n, c in (("White", "#FFFFFF"), ("Red", "#FF0000"))
            ]
            group = self.manual_pass(locations, shape="dot", size=4, filament=ink, name="Five dots")
            doc = object_design.save(store, dict(name="Dice", form="cube", regions=[{"filament": body}], stamps=[group]))
            with store.transaction() as db:
                saved = object_design.document(db, doc["id"])
            self.assertEqual(saved["stamps"], [group])
            preview, _ = object_design.build_design(store.path, saved, True)
            count = struct.unpack_from("<I", preview)[0]
            groups = json.loads(preview[4:4 + count])["groups"]
            self.assertEqual([(g["region"], g["filament"]) for g in groups], [(0, body), (1, ink)])
            blob, _ = object_design.build_design(store.path, saved, False)
            with ZipFile(io.BytesIO(blob)) as z:
                model = ET.fromstring(z.read("3D/3dmodel.model"))
            stamps = model.findall(".//{*}object[@name='Five dots · Red']")
            self.assertEqual(len(stamps), 1)
            xyz = [[float(v.attrib[k]) for k in "xyz"] for v in stamps[0].findall(".//{*}vertex")]
            indices = [[int(t.attrib[k]) for k in ("v1", "v2", "v3")] for t in stamps[0].findall(".//{*}triangle")]
            shape = self.m.Manifold(self.m.Mesh64(self.np.array(xyz), self.np.array(indices, dtype="uint64")))
            self.assertEqual(len(shape.decompose()), 5)
            for placement in locations:
                x, y, _ = placement["anchor"]
                x, y, z = x * saved["width"], y * saved["width"], saved["height"]
                hits = shape.ray_cast((x, y, z+2), (x, y, z))
                self.assertAlmostEqual(hits[0].position[2], z + group["depth"], places=5)

    def test_repeated_placement_groups_overlap_and_recess(self):
        front = dict(anchor=[0, -.5, .3], normal=[0, -1, 0])
        higher = dict(front, anchor=[0, -.5, .7])
        group = self.manual_pass([front, higher, front], shape="dot", size=4, repeat=2)
        raised = self.stamp(self.cube, [group])
        assembled = self.assertRegistered(raised)
        self.assertEqual(len(raised), 2)
        self.assertEqual(len(raised[1][2].decompose()), 4)
        self.assertAlmostEqual(assembled.bounding_box()[1], -16, places=5)
        self.assertAlmostEqual(assembled.bounding_box()[4], 16, places=5)
        recessed = self.assertRegistered(self.stamp(self.cube, [dict(group, mode="recessed")]))
        self.assertAlmostEqual(self.cube.volume() - recessed.volume(), assembled.volume() - self.cube.volume(), places=4)

    def test_custom_stamp_validation(self):
        custom = dict(self.top, shape="custom", contours=LETTERING)
        self.assertEqual(design_stamps.validated([custom], {3}), [custom])
        for contours in (
            [],
            [LETTERING[0]] * 257,
            [LETTERING[0] * 1025],
            [[[-0.5, 0], [0.5, 0]]],
            [[[0.5, 0.5], [0.5, -0.5], [0, float("nan")]]],
            [LETTERING[0]] * 2,
            [[[0, 0], [0.5, 0], [0.5, 0.5]]],
        ):
            with self.subTest(length=len(contours)), self.assertRaises(ValueError):
                design_stamps.validated([dict(custom, contours=contours)], {3})

    def test_custom_lettering_save_preview_and_printed_outline(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "custom.db")
            body, ink = [
                store.save("filaments", dict(name=n, color=c, material="PLA"))["id"]
                for n, c in (("White", "#FFFFFF"), ("Black", "#000000"))
            ]
            mark = dict(self.top, name="Lettering", shape="custom", contours=LETTERING, filament=ink)
            doc = object_design.save(
                store, dict(name="Nameplate", form="cube", regions=[{"filament": body}], stamps=[mark])
            )
            self.assertEqual(doc["stamps"][0], mark)
            older = dict(doc, name="Renamed plate")
            del older["stamps"]
            doc = object_design.save(store, older, doc["id"])
            self.assertEqual(doc["stamps"][0]["contours"], LETTERING)
            preview, _ = object_design.build_design(store.path, doc, True)
            n = struct.unpack_from("<I", preview)[0]
            groups = json.loads(preview[4 : 4 + n])["groups"]
            self.assertEqual({(g["region"], g["filament"]) for g in groups}, {(0, body), (1, ink)})
            blob, _ = object_design.build_design(store.path, doc, False)
            with ZipFile(io.BytesIO(blob)) as z:
                scene = ET.fromstring(z.read("3D/3dmodel.model"))
            part = scene.find(".//{*}object[@name='Lettering · Black']")
            self.assertIsNotNone(part)
            xyz = [[float(v.attrib[k]) for k in "xyz"] for v in part.findall(".//{*}vertex")]
            indices = [
                [int(t.attrib[k]) for k in ("v1", "v2", "v3")] for t in part.findall(".//{*}triangle")
            ]
            mesh = self.m.Mesh64(self.np.array(xyz), self.np.array(indices, dtype="uint64"))
            printed = self.m.Manifold(mesh)
            self.assertEqual(printed.status(), self.m.Error.NoError)
            self.assertEqual(len(printed.decompose()), 2)
            section = printed.slice(doc["height"] + 0.5)
            self.assertEqual(len(section.to_polygons()), 3)
            self.assertAlmostEqual(section.area(), 0.37 * mark["size"] ** 2, places=4)
            for x, present in ((-3.5, True), (-1.5, False), (1.5, False), (2.5, True)):
                hits = printed.ray_cast((x, 0, doc["height"] + 2), (x, 0, doc["height"] + 0.5))
                self.assertEqual(bool(hits), present)

    def test_custom_recess_and_repeated_curved_impressions(self):
        mark = dict(self.top, shape="custom", contours=LETTERING)
        cut = self.assertRegistered(self.stamp(self.cube, [dict(mark, mode="recessed", rotation=90)]))
        self.assertAlmostEqual(self.cube.volume() - cut.volume(), 0.37 * 8**2, places=4)
        self.assertAlmostEqual(cut.ray_cast((0, -1.5, 32), (0, -1.5, 27))[0].position[2], 30, places=4)
        self.assertAlmostEqual(cut.ray_cast((0, 2.5, 32), (0, 2.5, 27))[0].position[2], 29, places=4)
        body = self.m.Manifold.cylinder(20, 10, circular_segments=96)
        ink = dict(mark, anchor=[0, -0.5, 0.5], normal=[0, -1, 0], repeat=2)
        parts = self.stamp(body, [ink])
        self.assertRegistered(parts)
        ink_solid = next(p for i, c, p in parts if i == 1 and c == 3)
        self.assertEqual(len(ink_solid.decompose()), 4)
        for direction in (-1, 1):
            for x, present in ((-3.5, True), (-1.5, False), (1.5, False), (2.5, True)):
                a, b = (x * -direction, direction * 13, 10), (x * -direction, direction * 8, 10)
                hits = ink_solid.ray_cast(a, b)
                self.assertEqual(bool(hits), present)
                if present:
                    support = body.ray_cast(a, b)[0].position
                    self.assertAlmostEqual(abs(hits[0].position[1] - support[1]), 1, delta=0.06)

    def test_saved_side_stamp_follows_resize_in_preview_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "stamp.db")
            body, ink = [
                store.save("filaments", dict(name=n, color=c, material="PLA"))["id"]
                for n, c in (("Gold", "#FFCC22"), ("Apricot", "#FE9846"))
            ]
            mark = dict(self.top, anchor=[0, -0.5, 0.35], normal=[0, -1, 0], filament=ink, shape="dot")
            first = object_design.save(
                store, dict(name="Sign", form="cube", regions=[{"filament": body}], stamps=[mark])
            )
            update = dict(first, width=42, height=36)
            del update["stamps"]
            # An older client can resize the form without moving the stamp or altering its millimetre size.
            doc = object_design.save(store, update, first["id"])
            self.assertEqual(doc["stamps"], first["stamps"])
            preview, _ = object_design.build_design(store.path, doc, True)
            count = struct.unpack_from("<I", preview)[0]
            header = json.loads(preview[4 : 4 + count])
            self.assertEqual(
                {(g["region"], g["filament"]) for g in header["groups"]}, {(0, body), (1, ink)}
            )
            blob, _ = object_design.build_design(store.path, doc, False)
            with ZipFile(io.BytesIO(blob)) as z:
                scene = ET.fromstring(z.read("3D/3dmodel.model"))
                config = ET.fromstring(z.read("Metadata/model_settings.config"))
            stamped = scene.find(".//{*}object[@name='Crown · Apricot']")
            self.assertIsNotNone(stamped)
            part = config.find(f".//part[@id='{stamped.attrib['id']}']/metadata[@key='extruder']")
            self.assertEqual(part.attrib["value"], "2")
            xyz = [[float(v.attrib[k]) for k in "xyz"] for v in stamped.findall(".//{*}vertex")]
            bounds = self.np.asarray(xyz)
            self.assertAlmostEqual(bounds[:, 1].min(), -22.0)
            self.assertAlmostEqual((bounds[:, 2].min() + bounds[:, 2].max()) / 2, 36 * 0.35, places=4)
            self.assertAlmostEqual(self.np.ptp(bounds[:, 2]), 8.0, places=4)

    def test_real_shape_cross_sections_depth_and_rotation(self):
        areas, volumes = {}, {}
        for shape in design_stamps.SHAPES:
            with self.subTest(shape=shape):
                parts = self.stamp(self.cube, [dict(self.top, shape=shape)])
                whole = self.assertRegistered(parts)
                mark = next(p for i, c, p in parts if i == 1 and c == 3)
                areas[shape] = mark.slice(30.5).area()
                volumes[shape] = whole.volume() - self.cube.volume()
                self.assertAlmostEqual(whole.bounding_box()[5], 31.0, places=5)
                if shape == "dome":
                    self.assertLess(mark.slice(30.9).area(), areas[shape] / 2)
                else:
                    self.assertAlmostEqual(mark.slice(30.9).area(), areas[shape], places=4)
            # A recess of the same profile removes the volume its positive adds.
            cut = self.stamp(self.cube, [dict(self.top, mode="recessed", shape=shape)])
            self.assertAlmostEqual(
                self.cube.volume() - self.assertRegistered(cut).volume(), volumes[shape], places=4
            )
        self.assertLess(areas["star"], areas["heart"])
        self.assertLess(areas["heart"], areas["dot"])
        self.assertAlmostEqual(volumes["dome"] / volumes["dot"], 2 / 3, delta=0.012)
        # A star tip rotates away from the same point near its original +Y tip.
        for degrees, present in ((0, True), (36, False)):
            shape = self.stamp(self.cube, [dict(self.top, rotation=degrees)])[-1][2]
            hits = shape.ray_cast((0, 3.6, 32), (0, 3.6, 30.5))
            self.assertEqual(bool(hits), present)

    def test_repeat_reprojects_on_elliptical_body_and_inherits_per_side(self):
        x = self.m.Manifold.cylinder(20, 9, circular_segments=96).scale((1.7, 1, 1))
        w, _ = design_geometry.size(x)
        right, left = x.split_by_plane((1, 0, 0), 0)
        mark = dict(
            self.top, shape="dome", anchor=[0, -9 / w, 0.5], normal=[0, -1, 0], repeat=4, filament=0, size=4
        )
        parts = self.stamp(x, [mark], [(0, 1, right), (1, 2, left)])
        assembled = self.assertRegistered(parts)
        self.assertEqual({c for i, c, p in parts if i == 2}, {1, 2})
        bbox = assembled.bounding_box()
        # Rotating the raw anchor would have placed the east/west copies inside.
        for actual, expected in zip(bbox, (-16.3, -10, 0, 16.3, 10, 20)):
            self.assertAlmostEqual(actual, expected, delta=0.03)
        self.assertEqual(
            sum(len([s for s in p.decompose() if s.volume() > 1e-4]) for i, c, p in parts if i == 2), 4
        )

    def test_overlapping_stamps_and_repeats_have_one_owner_and_support(self):
        stamps = [
            dict(self.top, shape="dot", repeat=4),
            dict(self.top, id="b", shape="heart", size=3, filament=2),
        ]
        parts = self.stamp(self.cube, stamps)
        self.assertEqual({ink for _, ink, _ in parts}, {1, 2, 3})
        assembled = self.assertRegistered(parts)
        self.assertAlmostEqual(assembled.bounding_box()[5], 32, places=5)
        self.assertEqual(assembled.bounding_box()[2], 0)
        single = self.stamp(self.cube, [dict(self.top, shape="dot")])
        repeated = self.stamp(self.cube, [dict(self.top, shape="dot", repeat=4)])
        self.assertAlmostEqual(
            sum(p.volume() for _, _, p in single), sum(p.volume() for _, _, p in repeated), places=5
        )

    def test_thin_walls_bottom_face_and_overhanging_footprints(self):
        cup = design_geometry.stock("pencil-cup")
        mark = dict(self.top, anchor=[0, -0.5, 0.5], normal=[0, -1, 0], mode="recessed", size=4, depth=0.3)
        self.assertRegistered(self.stamp(cup, [mark]))
        with self.assertRaisesRegex(ValueError, "puncture"):
            self.stamp(cup, [dict(mark, depth=8)])
        with self.assertRaisesRegex(ValueError, "above the bed"):
            self.stamp(self.cube, [dict(self.top, anchor=[0, 0, 0], normal=[0, 0, -1])])
        with self.assertRaisesRegex(ValueError, "overhangs an edge"):
            self.stamp(self.cube, [dict(self.top, anchor=[0.49, 0, 1])])
