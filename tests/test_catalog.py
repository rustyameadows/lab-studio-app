import unittest

from labstudio.catalog import CATALOG, PROFILES


class CatalogTest(unittest.TestCase):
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
