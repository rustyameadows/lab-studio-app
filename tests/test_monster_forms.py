import unittest

from labstudio import monster_forms, surface_masks
from labstudio.marking_mesh import kernel


class MonsterForms(unittest.TestCase):
    def test_all_sculpts_are_single_closed_floor_standing_forms(self):
        m, _ = kernel()
        for body in monster_forms.BODIES:
            for ears in monster_forms.EARS:
                for mood in monster_forms.EXPRESSIONS:
                    key = f"{body}-{ears}-{mood}"
                    with self.subTest(key=key):
                        solid = monster_forms.solid(key)
                        self.assertEqual(solid.status(), m.Error.NoError)
                        self.assertEqual(len(solid.decompose()), 1)
                        self.assertAlmostEqual(solid.bounding_box()[2], 0.0)
                        self.assertGreater(solid.volume(), 3000)

    def test_named_features_survive_uncached_rebuild(self):
        key = "pear-leaf-wink"

        def reference():
            solid = monster_forms.solid(key)
            topo = surface_masks.topology(solid)
            result = surface_masks.suggest(
                topo, "reference", solid=solid, form="fused-monster", shape=key
            )
            labels = {r["name"]: r["ranges"] for r in result["regions"]}
            self.assertTrue(
                all(
                    labels[s]
                    for s in ("Left eye", "Right eye", "Mouth", "Belly", "Right foot")
                )
            )
            amount = sum(hi - lo + 1 for spans in labels.values() for lo, hi in spans)
            self.assertEqual(amount, len(topo.faces))
            return topo.digest, labels

        saved = reference()
        monster_forms.parts.cache_clear()
        monster_forms.solid.cache_clear()
        self.assertEqual(reference(), saved)

    def test_unknown_shape_rejected(self):
        for key in (
            None,
            "dumpling-bear-tired",
            "unknown",
            "dumpling-bear-bright-extra",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                monster_forms.settings(key)

    def test_studio_painted_starters_cover_the_sculpt_once_and_keep_their_marking(self):
        catalog = monster_forms.study_markings()
        self.assertEqual(len(catalog), 15)
        for name, mark in catalog.items():
            with self.subTest(name=name):
                key = mark["shape"]
                result = monster_forms.editable_features(key, name)
                self.assertEqual(result["regions"][-1]["ranges"], mark["ranges"])
                self.assertEqual(result["regions"][-1]["name"], mark["name"])
                checked = surface_masks.validate(result, monster_forms.solid(key))
                faces = sum(
                    hi - lo + 1 for r in checked["regions"] for lo, hi in r["ranges"]
                )
                topo = surface_masks.topology(
                    monster_forms.solid(key), result["detail"]
                )
                self.assertEqual(faces, len(topo.faces))
        with self.assertRaises(ValueError):
            monster_forms.editable_features("pear-leaf-wink", "Miso")
