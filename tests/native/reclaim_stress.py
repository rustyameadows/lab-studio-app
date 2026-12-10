"""Adversarial inputs for the native P2S reclaim matrix."""

import random

from labstudio import object_design


def stress_cases(store, colors):
    colors = [
        *colors,
        store.save(
            "filaments", {"name": "Juniper", "material": "PLA", "color": "#0E7769"}
        )["id"],
    ]
    coarse = {
        "name": "Four-band handle",
        "form": "cylinder",
        "height": 9.24,
        "width": 18,
        "layer": 0.28,
        "standard_machine": "P2S",
        "cuts": [1.12, 3.36, 7.84],
        "regions": [{"filament": i} for i in colors],
    }
    fine = object_design.save(
        store,
        {
            "name": "Fine ringed peg",
            "form": "cylinder",
            "height": 8.4,
            "width": 10,
            "layer": 0.12,
            "cuts": [0.12, 0.24],
            "regions": [{"filament": i} for i in colors[:3]],
        },
    )
    # The thicker token provides a third, independent native layer schedule.
    chip = object_design.save(
        store,
        {
            "name": "Thick token",
            "form": "poker-chip",
            "width": 15,
            "height": 3.2,
            "layer": 0.32,
            "regions": [{"filament": colors[-1]}],
        },
    )
    groups = [
        {"design_id": fine["id"], "count": 2, "preferred_tool": 1},
        {"design_id": chip["id"], "count": 2, "preferred_tool": 4},
        {"form": "cylinder", "width": 6, "height": 12, "count": 1, "preferred_tool": 2},
    ]
    # Group the same form twice to keep independent layer bookmarks and color preferences.
    twins = [
        {"form": "cylinder", "height": 14, "width": 15, "count": 2, "preferred_tool": i}
        for i in (1, 4)
    ]
    small = [{"form": "cylinder", "height": 5, "width": 6, "count": 32}]
    preferred_missing = [{"form": "cylinder", "count": 1, "preferred_tool": 5}]
    no_profile = {k: v for k, v in coarse.items() if k != "standard_machine"}
    mono = dict(coarse, regions=[{"filament": colors[0]}] * 4)
    return [
        ("mixed-pitches-balanced", coarse, groups, "balanced", (False, True)),
        ("mixed-pitches-color", coarse, groups, "complementary", (False, True)),
        ("duplicate-forms-by-color", coarse, twins, "complementary", (False, True)),
        ("32-small-receivers", coarse, small, "balanced", (False, True)),
        ("single-filament-four-bands", mono, small, "balanced", ()),
        (
            "missing-display-profile",
            no_profile,
            groups,
            "balanced",
            "choose a bambu p2s print profile",
        ),
        (
            "p1s-profile",
            dict(coarse, standard_machine="P1S"),
            groups,
            "balanced",
            "needs a Bambu P2S profile",
        ),
        (
            "missing-preferred-filament",
            coarse,
            preferred_missing,
            "complementary",
            "missing from the display slice",
        ),
        ("33-receivers", coarse, [dict(small[0], count=33)], "balanced", "up to 32"),
    ]


def generated_cases(store, seed, count):
    """Sample supported print profiles and sizes, with the same inputs for a given seed."""
    rng = random.Random(seed)
    inks = [
        f["id"]
        for f in store.list("filaments")
        if f["name"] in ("Indigo", "Ivory", "Tangerine", "Juniper")
    ]
    for n in range(count):
        chosen = rng.sample(inks, rng.randint(2, len(inks)))
        form = rng.choice(("pawn", "rook", "pencil-cup", "vase", "cylinder"))
        pitch = rng.choice((0.12, 0.16, 0.2, 0.24, 0.28))
        start = rng.randint(5, 15)
        # Alternate simple band changes and short mixed-color collars.
        sectors = len(chosen) if n % 2 else 1
        ink_order = [chosen[0], chosen[1]] if sectors == 1 else [chosen[0], *chosen]
        display = {
            "name": f"{form} – sample {n + 1}",
            "form": form,
            "standard_machine": "P2S",
            "width": rng.randint(20, 38),
            "height": round(pitch * rng.randint(80, 135), 3),
            "layer": pitch,
            "cuts": [
                round(start * pitch, 3),
                round((start + rng.randint(3, 8)) * pitch, 3),
            ],
            "band_sectors": [1, sectors, 1],
            "rotation": rng.randint(-179, 179),
            "regions": [{"filament": i} for i in [*ink_order, chosen[-1]]],
        }
        groups = [
            {
                "form": rng.choice(
                    ("cylinder", "poker-chip", "pawn", "rook", "pencil-cup")
                ),
                "width": rng.randint(9, 18),
                "height": rng.randint(5, 22),
                "count": rng.randint(1, 2),
            }
            for _ in range(rng.randint(1, 3))
        ]
        yield (
            f"seed-{seed}-{n + 1:02}",
            display,
            groups,
            rng.choice(("balanced", "complementary")),
            (False, True),
        )
