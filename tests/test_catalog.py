import unittest

from labstudio.catalog import (
    CATALOG,
    MATERIALS,
    PROFILES,
    packaging_fields,
    resolve_legacy_carrier,
)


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
                    if opt.get("line_specification"):
                        self.assertEqual(opt["colors"], [])
                        self.assertEqual(p["format"], "unspecified")
                        self.assertIn(
                            opt["diameter_mm"], m["family_reference"]["diameters_mm"]
                        )
                    else:
                        self.assertTrue(opt["colors"])
                    for name in opt["colors"]:
                        self.assertRegex(m["colors"][name], r"^#[0-9A-Fa-f]{6}$")
                    key = (p["id"], opt["diameter_mm"])
                    self.assertNotIn(key, keys)
                    keys.add(key)
                    used.add(p["id"])
        self.assertEqual(
            used, {p["id"] for p in PROFILES.values() if not p.get("legacy")}
        )
        for line in ("p-basic", "p-matte", "p-silk"):
            self.assertEqual(
                {
                    PROFILES[o["profile_id"]]["format"]
                    for o in MATERIALS[line]["options"]
                },
                {"spool", "refill"},
            )

    def test_every_branded_pack_has_a_reviewed_appearance(self):
        for material in MATERIALS.values():
            if material["maker"] == "Other":
                continue
            for option in material["options"]:
                profile = PROFILES[option["profile_id"]]
                with self.subTest(material=material["id"], package=profile["id"]):
                    self.assertNotEqual(profile["appearance"]["face"], "spokes")
                    refs = option["package_references"]
                    self.assertEqual(set(refs), set(option["listings"]))
                    for ref in refs.values():
                        if ref["basis"] == "unverified":
                            self.assertEqual(profile["appearance"]["face"], "unverified")
                            self.assertNotIn("photo", ref)
                        else:
                            self.assertNotEqual(profile["appearance"]["face"], "unverified")
                            self.assertTrue(ref["photo"].startswith("https://"))
                            if "source" in ref:
                                self.assertIn(ref["source"], CATALOG["sources"])

    def test_saved_placeholder_resolves_by_material_and_retains_the_shade(self):
        for material, shade, sku, old, expected in (
            ("bambu-pla-pure", "Apricot", "17300", "bambu-spool-1000g", "bambu-abs"),
            ("bambu-pla-cf", "Iris Purple", "14700", "bambu-spool-1000g", "bambu-smoke-1000g"),
            ("poly-polyflex-tpu95", "Blue", "", "poly-spool-750g", "polymaker-card-750g"),
        ):
            fields = dict(material_id=material, name=shade, code=sku, profile_id=old, diameter_mm=1.75)
            self.assertEqual(resolve_legacy_carrier(fields.copy()), {**fields, "profile_id": expected})
        self.assertEqual(PROFILES["polymaker-card-750g"]["published_mm"]["width"], 50.6)

    def test_elegoo_carriers_follow_product_and_label(self):
        def options(line):
            return {o["profile_id"] for o in MATERIALS[line]["options"]}

        self.assertEqual(options("ele-pla-matte"), {"elegoo-card", "elegoo-reuse"})
        self.assertEqual(options("ele-basic"), {"elegoo-refill", "elegoo-reuse"})
        self.assertEqual(options("ele-pla-silk"), {"elegoo-clear"})
        self.assertEqual(options("ele-abs-cf"), {"elegoo-dark-card"})
        old = {
            "material_id": "ele-abs",
            "profile_id": "ele-spool-1000g",
            "name": "Black",
            "diameter_mm": 1.75,
        }
        self.assertEqual(
            resolve_legacy_carrier(old.copy())["profile_id"], "elegoo-card"
        )
        old.update(material_id="ele-pla-matte", name="Unknown label")
        self.assertEqual(resolve_legacy_carrier(old)["profile_id"], "ele-spool-1000g")
        old.update(name="Beige")
        self.assertEqual(
            resolve_legacy_carrier(old.copy())["profile_id"], "ele-spool-1000g"
        )
        for sku, expected in (
            ("SPUS-EL-MAT-111", "elegoo-card"),
            ("SPUS-EL-3DF-PMC1023", "elegoo-reuse"),
        ):
            self.assertEqual(
                resolve_legacy_carrier({**old, "code": sku})["profile_id"], expected
            )
        self.assertEqual(
            MATERIALS["generic"]["options"][0]["profile_id"], "generic-coil"
        )

    def test_branded_options_have_color_evidence_and_valid_codes(self):
        makers = {m["maker"] for m in MATERIALS.values()} - {"Other"}
        self.assertEqual(
            makers,
            {
                "Bambu Lab",
                "ELEGOO",
                "eSUN",
                "HATCHBOX",
                "OVERTURE",
                "Polymaker",
                "Prusament",
                "SUNLU",
            },
        )
        for m in MATERIALS.values():
            if m["maker"] == "Other":
                continue
            with self.subTest(material=m["id"]):
                self.assertTrue(m["material"])
                self.assertEqual(
                    set(m["colors"]), {n for o in m["options"] for n in o["colors"]}
                )
                for o in m["options"]:
                    self.assertEqual(
                        set(o["colors"]),
                        {n for names in o["listings"].values() for n in names},
                    )
                    self.assertLessEqual(o["listings"].keys(), set(m["sources"]))
                    self.assertLessEqual(o.get("codes", {}).keys(), set(o["colors"]))
                for n in m["colors"]:
                    basis = m.get("color_origins", {}).get(n, m["color_basis"])
                    self.assertIn(
                        basis, ("manufacturer", "sampled", "estimate", "unavailable")
                    )
                if m.get("guide_source"):
                    self.assertIn(m["guide_source"], m["sources"])
                for low, high in m.get("print_settings", {}).values():
                    self.assertTrue(0 <= low <= high < 600)

    def test_strand_diameter_is_specific_to_the_product_and_color(self):
        soft = MATERIALS["bambu-tpu-75a"]
        self.assertEqual({o["diameter_mm"] for o in soft["options"]}, {2.85})
        self.assertEqual(soft["colors"]["Grass Green"], "#7CCC6C")
        self.assertIn("56501", soft["options"][0]["codes"]["Grass Green"])
        self.assertEqual(soft["print_settings"]["nozzle_c"], [200, 250])
        hatch = MATERIALS["hatch-pla"]["options"]
        large = next(o for o in hatch if o["diameter_mm"] == 3.0)
        self.assertIn("Black", large["colors"])
        self.assertNotIn("Baby Blue", large["colors"])
        self.assertIn(
            2.85, {o["diameter_mm"] for o in MATERIALS["polylite"]["options"]}
        )
        self.assertEqual(
            {o["diameter_mm"] for o in MATERIALS["b-basic"]["options"]}, {1.75}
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

    def test_family_chart_preserves_unconfirmed_gauge_color_pairings(self):
        line = MATERIALS["sun-pla"]
        family = line["family_reference"]
        self.assertEqual(family["diameters_mm"], [1.75, 2.85, 3.0])
        self.assertIn("Olive Green", family["colors"])
        self.assertIn(family["source"], line["sources"])
        for option in line["options"]:
            if option["diameter_mm"] in (2.85, 3.0):
                self.assertTrue(option["line_specification"])
                self.assertEqual(option["colors"], [])

    def test_maker_spelling_changes_preserve_the_line_and_its_formats(self):
        canonical = packaging_fields({"material_id": "sun-petg2-0"})["material_id"]
        self.assertEqual(canonical, "sun-petg-2-0")
        for line in (canonical, "esun-petg-luminous"):
            formats = {
                PROFILES[o["profile_id"]]["format"] for o in MATERIALS[line]["options"]
            }
            self.assertLessEqual({"spool", "refill"}, formats)

    def test_hatchbox_nozzle_setting_references_the_selected_product(self):
        line = MATERIALS["hatch-pla"]
        sources = CATALOG["sources"]
        black = [
            sources[key]
            for option in line["options"]
            if option["diameter_mm"] == 1.75
            for key, names in option["listings"].items()
            if "Black" in names
        ]
        self.assertTrue(
            any(
                s.get("print_settings", {}).get("nozzle_c") == [180, 220] for s in black
            )
        )
