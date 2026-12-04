import unittest

from labstudio.catalog import CATALOG, MATERIALS, PROFILES


class CatalogTest(unittest.TestCase):
    def test_material_options_link_real_packages_gauges_and_named_colors(self):
        self.assertEqual(len(MATERIALS), len(CATALOG["materials"]))
        used = set()
        for m in MATERIALS.values():
            with self.subTest(m=m["id"]):
                self.assertTrue(m["options"])
                self.assertTrue(set(m["sources"]) <= CATALOG["sources"].keys())
                if m["maker"] != "Other":
                    self.assertTrue(m["sources"])
                keys = set()
                for opt in m["options"]:
                    p = PROFILES[opt["profile_id"]]
                    self.assertEqual(p["maker"], m["maker"])
                    if p["diameters_mm"]:
                        self.assertIn(opt["diameter_mm"], p["diameters_mm"])
                    self.assertTrue(opt["colors"])
                    for name in opt["colors"]:
                        self.assertRegex(m["colors"][name], r"^#[0-9A-Fa-f]{6}$")
                    key = (p["id"], opt["diameter_mm"])
                    self.assertNotIn(key, keys)
                    keys.add(key)
                    used.add(p["id"])
        self.assertEqual(used, PROFILES.keys())
        for line in ("p-basic", "p-matte", "p-silk"):
            self.assertEqual(
                {
                    PROFILES[o["profile_id"]]["format"]
                    for o in MATERIALS[line]["options"]
                },
                {"spool", "refill"},
            )

    def test_profiles_have_unique_ids_dimensions_and_resolvable_sources(self):
        self.assertEqual(len(CATALOG["profiles"]), len(PROFILES))
        for profile in PROFILES.values():
            with self.subTest(profile=profile["id"]):
                published = profile["published_mm"]
                estimated = profile["estimated_mm"]
                self.assertFalse(published.keys() & estimated.keys())
                dims = {**estimated, **published}
                self.assertEqual(set(dims), {"outer", "width", "barrel", "bore"})
                self.assertTrue(0 < dims["bore"] <= dims["barrel"] < dims["outer"])
                self.assertGreater(dims["width"], 0)
                if profile["maker"] != "Other":
                    self.assertTrue(profile["sources"])
                    self.assertTrue(profile["diameters_mm"])
                for source in profile["sources"]:
                    self.assertTrue(
                        CATALOG["sources"][source]["url"].startswith("https://")
                    )
