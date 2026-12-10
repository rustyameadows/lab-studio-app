"""Imported non-chess models for the native reclaim field tests."""

import base64

from labstudio import design_geometry, object_design, surface_mesh
from labstudio.marking_mesh import kernel


def cord_winder(m):
    def circle(x, y, radius):
        return m.CrossSection.circle(radius, 60).translate((x, y))

    profile = m.CrossSection.square((52, 20), center=True).offset(3)
    for side in (-1, 1):
        profile -= circle(0, side * 22, 13.5)
        profile -= m.CrossSection.square((14, 2.2), center=True).translate(
            (side * 29, 0)
        )
        profile -= circle(side * 22.6, 0, 1.9)
    return profile.extrude(4)


def zipper_pull(m):
    def rounded(x, y, w, h, radius):
        return m.CrossSection.square((w, h)).translate((x, y)).offset(radius)

    body = rounded(-8, -4.1, 16, 8.2, 2.1) - rounded(-7.8, -1.8, 1.1, 3.6, 0.95)
    ribs = [
        rounded(x, -3.35, 0.45, 6.7, 0.45).extrude(0.6).translate((0, 0, 2.2))
        for x in (-3.6, -1.2, 1.2, 3.6, 6.0)
    ]
    return body.extrude(2.2), m.Manifold.batch_boolean(ribs, m.OpType.Add)


def pebble_mascot(m):
    # A flat-bottom body, two horns growing out of its shoulders, and flush eyes.
    body = m.Manifold.sphere(1, 64).scale((14, 9, 12)).translate((0, 0, 9))
    body = body.trim_by_plane((0, 0, 1), 0)
    for side in (-1, 1):
        ear = m.Manifold.cylinder(8, 3.3, 0.65, 32).rotate((0, side * 12, 0))
        body += ear.translate((side * 6.7, 0, 17.2))
    eyes = m.Manifold.batch_boolean(
        [
            m.Manifold.sphere(1, 36)
            .scale((1.65, 2, 2.2))
            .translate((side * 5, -8.1, 12))
            for side in (-1, 1)
        ],
        m.OpType.Add,
    )
    iris, coat = body.split(eyes)
    return coat, iris


def extra_cases(store, output, colors):
    m, _ = kernel()

    def display(name, form, inks, **kwargs):
        return dict(
            name=name,
            form=form,
            layer=0.2,
            standard_machine="P2S",
            regions=[{"filament": colors[i]} for i in inks],
            **kwargs,
        )

    def register(name, raw):
        return object_design.register(
            store, {"name": name, "model_base64": base64.b64encode(raw).decode()}
        )["key"]

    library = {f["id"]: f for f in store.list("filaments")}

    def multipart(name, solids, names):
        doc = {"name": name, "part_names": names, "regions": [{} for _ in names]}
        raw, _ = design_geometry.project(
            [(i, colors[i], s) for i, s in enumerate(solids)], doc, library
        )
        (output / (name + ".3mf")).write_bytes(raw)
        return register(name, raw)

    winder = register("Earbud winder", surface_mesh.stl(cord_winder(m)))
    pull = multipart(
        "Ribbed zipper pull", zipper_pull(m), ["Loop and grip", "Raised ribs"]
    )
    saved = object_design.save(
        store, display("Ribbed zipper pull", pull, [0, 1], layout="parts")
    )
    mascot = multipart("Pebble mascot", pebble_mascot(m), ["Coat and horns", "Eyes"])
    face = display("Pebble mascot", mascot, [0, 1], layout="parts")
    split = display("Split-field earbud winder", winder, [0, 1], sectors=2)
    striped = display("Two-tone earbud winder", winder, [0, 1], cuts=[2])
    unsupported = display(
        "Pocket mascot",
        "pocket-monster",
        [0, 1, 2],
        cuts=[5.6, 13.2],
        width=25,
        height=29,
    )
    petg = store.save(
        "filaments",
        {"name": "PETG receiver stock", "material": "PETG", "color": "#D3D4D2"},
    )["id"]
    petg_token = object_design.save(
        store,
        {
            "name": "Original PETG game counter",
            "form": "poker-chip",
            "width": 22,
            "height": 3.2,
            "regions": [{"filament": petg}],
        },
    )
    pulls = [{"design_id": saved["id"], "count": 2}]
    return [
        (
            "cord-winder-to-18-pulls",
            split,
            [{"design_id": saved["id"], "count": 18}],
            "complementary",
            (False,),
        ),
        (
            "cord-winder-to-pulls",
            split,
            [{"design_id": saved["id"], "count": 19}],
            "complementary",
            (False, True),
        ),
        ("banded-winder-to-pulls", striped, pulls, "balanced", (False, True)),
        (
            "pebble-to-pulls",
            face,
            [{"form": pull, "count": 4}],
            "complementary",
            (False,),
        ),
        (
            "pla-into-petg-design",
            split,
            [{"design_id": petg_token["id"], "count": 1}],
            "balanced",
            (False,),
        ),
        (
            "unsupported-mascot-display",
            unsupported,
            pulls,
            "balanced",
            "floating regions",
        ),
        (
            "unsupported-mascot-receiver",
            split,
            [{"form": "pocket-monster", "count": 1}],
            "balanced",
            "floating regions",
        ),
    ]
