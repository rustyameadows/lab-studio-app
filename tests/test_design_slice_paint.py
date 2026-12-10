import io
import unittest
from xml.etree import ElementTree as ET

from labstudio import design_slice, design_slice_paint as paint
from labstudio.marking_mesh import kernel


class SlicePaintTest(unittest.TestCase):
    def test_real_width_layer_height_and_material_precedence(self):
        m, _ = kernel()
        body = m.Manifold.cube((6, 6, 2))
        # Cross a prior stroke on only the overlapping half of its height.
        strokes = [
            dict(filament=2, z=1.2, height=0.2, width=0.42, lines=[[-1, 3, 7, 3]]),
            dict(filament=3, z=1.3, height=0.2, width=0.42, lines=[[3, 1, 3, 5]]),
        ]
        doc = dict(regions=[{}], slice_paint=paint.validated(strokes, {1, 2, 3}))
        parts = paint.apply_paint([(0, 1, body)], doc)
        by_color = {ink: part for _, ink, part in parts}
        self.assertEqual(set(by_color), {1, 2, 3})
        self.assertAlmostEqual(
            sum(p.volume() for p in by_color.values()), body.volume(), places=6
        )
        self.assertAlmostEqual((by_color[2] ^ by_color[3]).volume(), 0.0, places=7)
        self.assertAlmostEqual(by_color[2].bounding_box()[2], 1.0)
        self.assertAlmostEqual(by_color[2].bounding_box()[5], 1.2)
        self.assertGreater(
            by_color[2].slice(1.05).area(), by_color[2].slice(1.15).area()
        )
        self.assertLessEqual(by_color[2].bounding_box()[3], 6.0)

    def test_dab_outside_body_or_same_color_never_creates_extra_material(self):
        m, _ = kernel()
        body = m.Manifold.cube((6, 6, 2))
        for ink, x in [(1, 2), (2, 15)]:
            doc = dict(
                regions=[{}],
                slice_paint=[
                    dict(
                        filament=ink,
                        z=0.2,
                        height=0.2,
                        width=0.45,
                        lines=[[x, 2, x, 2]],
                    )
                ],
            )
            result = paint.apply_paint([(0, 1, body)], doc)
            self.assertEqual(len(result), 1)
            self.assertAlmostEqual(result[0][2].volume(), body.volume())

    def test_invalid_paint_is_rejected(self):
        valid = dict(filament=1, z=1.2, height=0.2, width=0.42, lines=[[0, 0, 1, 1]])
        for fields in (
            dict(filament=0),
            dict(filament=9),
            dict(height=-0.1),
            dict(width=float("nan")),
            dict(lines=[]),
            dict(lines=[[0, 1, 2]]),
            dict(lines=[[0, 0, 1, 1]] * (paint.MAX_SEGMENTS + 1)),
        ):
            with self.subTest(fields=list(fields)), self.assertRaises(ValueError):
                paint.validated([{**valid, **fields}], {1, 2})

    def test_slicer_recenters_single_volume_before_rotating_it_onto_plate(self):
        config = ET.fromstring("""<config><object id="2"><part id="1">
            <metadata key="source_offset_x" value="-2"/>
            <metadata key="source_offset_y" value="3"/>
            <metadata key="source_offset_z" value="2.5"/>
            </part></object></config>""")
        model = b"""<model><resources><object id="2"><components>
            <component objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
            </components></object></resources><build>
            <item objectid="2" transform="0 1 0 -1 0 0 0 0 1 127 128 2.5"/>
            </build></model>"""
        placement = design_slice.design_placement(io.BytesIO(model), config=config)
        self.assertEqual(placement, [0, 1, 0, -1, 0, 0, 0, 0, 1, 130, 130, 0])
        # In a multipart project the component can already carry the offset.
        multi = model.replace(b'1 0 0 0"/>', b'1 -2 3 2.5"/>')
        placement = design_slice.design_placement(io.BytesIO(multi), config=config)
        self.assertEqual(placement[9:], [127, 128, 2.5])

    def test_auxiliary_deposition_is_displayed_and_excluded_from_paint(self):
        src = io.BytesIO(
            b"; Z_HEIGHT: 0.2\nM83\nT1\n; FEATURE: Brim\nG1 X1 E1\n"
            b"; FEATURE: Support interface\nG1 X2 E1\n"
            b"T0\n; FEATURE: Outer wall\nG1 X3 E1\n"
            b"T1\n; start printing object, unique label id: 7\nG1 X4 E1\n"
        )
        used = set()
        layers, _, roads, _ = design_slice.deposition(src, {1: {}, 2: {}}, b"7", object_tools=used)
        self.assertEqual(used, {1})
        self.assertEqual(len(roads) // design_slice.STRIDE, 4)
        self.assertEqual(layers[0]["unpaintable"], [[0, 2], [3, 4]])
