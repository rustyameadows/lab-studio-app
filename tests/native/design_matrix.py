"""Check authored design treatments against native P2S toolpaths in a disposable studio."""

import argparse
import base64
import hashlib
import io
import json
import re
import struct
import tempfile
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from labstudio import design_geometry, design_slice, object_design, surface_masks
from labstudio.marking_mesh import kernel
from labstudio.print_plate import slice_project_report
from labstudio.store import Store

PALETTE = ("#314570", "#F47E25", "#3EAC8A", "#D8DCF5")


def setup(store):
    colors = [
        store.save("filaments", {"name": name, "color": hexcode, "material": "PLA"})[
            "id"
        ]
        for name, hexcode in zip(
            ("Slate", "Apricot", "Jade", "Cloud"), PALETTE, strict=True
        )
    ]
    base, orange, jade, ivory = colors

    def recipe(form, inks, **extra):
        return dict(
            form=form, regions=[{"filament": i} for i in inks], layer=0.2, **extra
        )

    wall = {
        "id": "wall",
        "filament": jade,
        "width_mm": 0.4,
        "height_layers": 1,
        "points": [[-0.34, -0.5, 0.5, 0, -1, 0], [0.34, -0.5, 0.5, 0, -1, 0]],
    }
    underside = {
        "id": "floor",
        "filament": orange,
        "width_mm": 0.4,
        "points": [[-0.34, 0, 0, 0, 0, -1], [0.34, 0, 0, 0, 0, -1]],
    }
    recipe_paint = recipe(
        "cube", [base], width=16, height=6, surface_strokes=[underside, wall]
    )
    stamps = [
        {
            "id": "pair",
            "name": "Two stars",
            "shape": "star",
            "mode": "raised",
            "size": 5,
            "depth": 1,
            "placements": [
                {"anchor": [x, 0, 1], "normal": [0, 0, 1]} for x in (-0.25, 0.25)
            ],
            "filament": orange,
        },
        {
            "id": "notch",
            "name": "Circular notch",
            "shape": "dot",
            "mode": "recessed",
            "size": 5,
            "depth": 1,
            "anchor": [0, 0.22, 1],
            "normal": [0, 0, 1],
        },
    ]
    pattern = {
        "shape": "cube",
        "name": "Half-check",
        "rows": [[0, 1], [1, 0]],
        "palette": [orange, jade],
        "phase": 0,
        "stretch": 3,
        "repeats": 1,
    }
    check = recipe(
        "fused-monster",
        [base, orange, base],
        cuts=[6, 10],
        width=20,
        height=20,
        pattern_specs={"study-check": pattern},
    )
    check["regions"][1]["pattern"] = "study-check"

    ribs = recipe("cylinder", [base, base], cuts=[6], width=18, height=12)
    ribs["regions"][0].update(
        surface="3@1",
        surface_inks=True,
        surface_settings={
            "height": 1.2,
            "pitch": 4,
            "angle": 20,
            "color_stops": [22, 70],
            "bindings": {"ground": base, "relief": orange, "crest": jade},
        },
    )
    variable = recipe(
        "cylinder",
        [base, orange, jade, orange, jade, ivory],
        width=18,
        height=8,
        cuts=[1.6, 4.8],
        band_sectors=[1, 4, 1],
        rotation=22.5,
    )
    variable["layer"] = 0.16
    topo = surface_masks.topology(design_geometry.stock("cube"), 1)
    topfaces = np.flatnonzero(np.all(topo.points[topo.faces, 2] > 29.99, axis=1))
    tri = int(topfaces[len(topfaces) // 2])
    mask = {
        "version": 2,
        "detail": 1,
        "topology": topo.digest,
        "regions": [
            {
                "id": "patch",
                "name": "Top triangle",
                "filament": orange,
                "ranges": [[tri, tri]],
            }
        ],
    }
    chip = recipe(
        "poker-chip",
        [base, jade] * 3,
        sectors=6,
        face_inlays={
            "front": {"filament": orange, "layers": 3},
            "back": {"filament": ivory, "layers": 2},
        },
    )
    m, _ = kernel()
    box = m.Manifold.cube((9, 14, 6))
    hole = m.Manifold.cylinder(6, 2, 2, 60).translate((0, 0, 0))
    half = box.translate((-9, -7, 0)) - hole
    other = box.translate((0, -7, 0)) - hole
    name = "Two jaws"
    raw, _ = design_geometry.project(
        [(0, base, half), (1, orange, other)],
        {"name": name, "part_names": ["Left jaw", "Right jaw"], "regions": [{}, {}]},
        {f["id"]: f for f in store.list("filaments")},
    )
    key = object_design.register(
        store, {"name": name, "model_base64": base64.b64encode(raw).decode()}
    )["key"]
    part_stroke = {
        "id": "join",
        "filament": jade,
        "width_mm": 2,
        "height_layers": 2,
        "part": 0,
        "points": [[-0.28, 0.21, 1, 0, 0, 1], [0.22, 0.21, 1, 0, 0, 1]],
    }
    multipart = recipe(
        key, [base, orange], layout="parts", surface_strokes=[part_stroke]
    )
    narrow_layer = {
        "filament": orange,
        "z": 3.2,
        "height": 0.2,
        "width": 0.42,
        "lines": [[-4, -4, 4, -4]],
    }
    wide_layer = {
        "filament": jade,
        "z": 6,
        "height": 0.2,
        "width": 1,
        "lines": [[-4, 2, 4, 2]],
    }

    def dabs(z, normal):
        return [
            {
                "id": f"dab-{n}",
                "filament": ink,
                "width_mm": w,
                "points": [[x, -0.5 if normal[1] else 0, z, *normal]],
            }
            for n, (ink, x, w) in enumerate(
                ((orange, -0.25, 0.4), (jade, 0, 0.8), (ivory, 0.25, 1.2))
            )
        ]

    bed_lines = [
        {"filament": ink, "z": 0.2, "height": 0.2, "width": w, "lines": [[-4, y, 4, y]]}
        for ink, y, w in ((orange, -3, 0.4), (jade, 0, 0.42), (ivory, 3, 0.5))
    ]
    return {
        "bed-slice-paint": recipe(
            "cube", [base], width=16, height=6, slice_paint=bed_lines
        ),
        "upper-face-dabs": recipe(
            "cube", [base], width=16, height=6, surface_strokes=dabs(1, [0, 0, 1])
        ),
        "wall-dabs": recipe(
            "cube", [base], width=16, height=6, surface_strokes=dabs(0.5, [0, -1, 0])
        ),
        "sub-nozzle-line": recipe(
            "cube",
            [base],
            width=16,
            height=6,
            slice_paint=[dict(bed_lines[0], width=0.08, z=4)],
        ),
        "max-96-regions": recipe(
            "cylinder",
            [base, orange] * 24 + [jade, ivory] * 24,
            width=28,
            height=6,
            cuts=[3],
            band_sectors=[48, 48],
            rotation=3,
        ),
        "over-96-regions": recipe(
            "cylinder",
            [base] * 97,
            width=28,
            height=6,
            cuts=[2, 4],
            band_sectors=[48, 48, 1],
        ),
        "variable-bands": variable,
        "figurine-pattern": check,
        "colored-relief": ribs,
        "nozzle-width-paint": recipe_paint,
        "multi-stamp": recipe("cube", [base], width=22, height=6, stamps=stamps),
        "custom-stamp": recipe(
            "cube",
            [base],
            width=18,
            height=6,
            stamps=[
                {
                    "id": "mark",
                    "name": "Hollow square",
                    "shape": "custom",
                    "mode": "raised",
                    "size": 8,
                    "depth": 1,
                    "anchor": [0, 0, 1],
                    "normal": [0, 0, 1],
                    "filament": jade,
                    "contours": [
                        [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]],
                        [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]],
                    ],
                }
            ],
        ),
        "two-face-inlay": chip,
        "imported-part-paint": multipart,
        "buried-and-top-slice-paint": recipe(
            "cube", [base], width=16, height=6, slice_paint=[narrow_layer, wide_layer]
        ),
        "triangle-mask": recipe("cube", [base], width=14, height=6, surface_masks=mask),
        "zero-stamp-normal": recipe(
            "cube", [base], stamps=[dict(stamps[1], normal=[0, 0, 0])]
        ),
        "overhanging-stamp": recipe(
            "cube",
            [base],
            width=14,
            height=6,
            stamps=[dict(stamps[1], anchor=[0.5, 0.5, 1])],
        ),
    }


def native_tool_layers(source, first_tool):
    """Independent read of native P2S object extrusion, including very short moves."""
    tool, layer = first_tool, None
    feature = b""
    tower = swap = False
    layers = {}
    previous = (None, None)
    for raw in source:
        line = raw.strip()
        if line.startswith(b"; Z_HEIGHT:"):
            layer = round(float(line.partition(b":")[2]), 3)
        elif line.startswith(b"; MACHINE_END_GCODE_START"):
            break
        elif line.startswith(b"; FEATURE:"):
            feature = line.partition(b":")[2].strip().lower()
        elif line == b"; WIPE_TOWER_START":
            tower = True
        elif line == b"; WIPE_TOWER_END":
            tower = False
        elif line.startswith(b";======== P2S filament_change gcode"):
            swap = True
        elif line == b"; FilamentChangeGCodeEnd":
            swap = False
        elif re.fullmatch(rb"T[0-9]+", line):
            tool = int(line[1:]) + 1
        elif line.startswith((b"G1 ", b"G0 ", b"G2 ", b"G3 ")):
            words = line.partition(b";")[0].split()
            pos = {
                w[:1]: float(w[1:]) for w in words[1:] if w[:1] in (b"X", b"Y", b"E")
            }
            xy = (pos.get(b"X", previous[0]), pos.get(b"Y", previous[1]))
            moving = xy != previous or words[0] in (b"G2", b"G3")
            previous = xy
            if (
                layer
                and moving
                and pos.get(b"E", 0) > 0
                and not (tower or swap)
                and feature not in (b"", b"custom")
                and not any(
                    skip in feature
                    for skip in (b"tower", b"raft", b"brim", b"skirt", b"support")
                )
            ):
                layers.setdefault(tool, set()).add(layer)
    return layers


def paths_and_channels(blob, report):
    with ZipFile(io.BytesIO(blob)) as archive:
        key = "Metadata/plate_1.gcode"
        assert (
            hashlib.md5(archive.read(key)).hexdigest()
            == archive.read(key + ".md5").decode().strip().lower()
        )
        cfg = json.loads(archive.read("Metadata/project_settings.config"))
        ink_for_tool = [c[:7].upper() for c in cfg["filament_colour"]]
        first_tool = (
            json.loads(archive.read("Metadata/plate_1.json"))["first_extruder"] + 1
        )
        with archive.open(key) as source:
            direct = native_tool_layers(source, first_tool)
    packed = design_slice.preview_plate(blob, "P2S", report)
    n = struct.unpack_from("<I", packed)[0]
    meta = json.loads(packed[4 : 4 + n])
    roads = np.frombuffer(packed, dtype="<f4", offset=4 + n).reshape(
        -1, design_slice.STRIDE
    )
    keep = np.ones(len(roads), dtype=bool)
    for layer in meta["layers"]:
        for lo, hi in layer.get("unpaintable", []):
            keep[lo:hi] = False
    roads = roads[keep]
    # Register physical bead centers in object coordinates as the editor does on a re-slice.
    transform = np.asarray(meta["placement"])
    mid = ((roads[:, :3] + roads[:, 3:6]) / 2 - transform[9:]) @ np.linalg.inv(
        transform[:9].reshape(3, 3)
    )
    # Z is the physical layer top, which is preserved by these upright projects.
    mid[:, 2] = np.round(roads[:, 5], 3)
    length = np.linalg.norm(roads[:, :2] - roads[:, 3:5], axis=1)
    result = {
        PALETTE.index(color): mid[(roads[:, 8] == tool) & (length > 0.01)]
        for tool, color in enumerate(ink_for_tool, 1)
        if (roads[:, 8] == tool).any()
    }
    raw_by_ink = {
        PALETTE.index(ink_for_tool[t - 1]): layers for t, layers in direct.items()
    }
    shown = {}
    for r in roads:
        if r[0] != r[3] or r[1] != r[4]:
            ink = PALETTE.index(ink_for_tool[int(r[8]) - 1])
            shown.setdefault(ink, set()).add(round(float(r[5]), 3))
    assert raw_by_ink == shown, (
        "native model colors or layers disagree with slice preview"
    )
    return result, meta


def verify(name, pts, meta):
    def zset(ink):
        return {round(float(z), 3) for z in pts[ink][:, 2]}

    def check(condition, explanation):
        if not condition:
            raise AssertionError(explanation)

    if name == "bed-slice-paint":
        for i, y in ((1, -3), (2, 0), (3, 3)):
            check(
                zset(i) == {0.2}
                and np.max(np.abs(pts[i][:, 1] - y)) < 0.4
                and np.ptp(pts[i][:, 0]) > 3,
                "first-layer paint disappeared or moved",
            )
    elif name in ("upper-face-dabs", "wall-dabs"):
        for i, x in ((1, -4), (2, 0), (3, 4)):
            check(
                i in pts and np.max(np.abs(pts[i][:, 0] - x)) < 0.8,
                "isolated dab missing or displaced",
            )
            if name == "upper-face-dabs":
                check(
                    max(zset(i)) == 6 and min(zset(i)) >= 5.8,
                    "top dab entered wrong layers",
                )
            else:
                check(
                    zset(i) == {3.2} and max(pts[i][:, 1]) < -7,
                    "side dab left its layer",
                )
    elif name == "sub-nozzle-line":
        check(
            (1 in pts and zset(1) == {4} and not meta["unprinted_filaments"])
            or (set(pts) == {0} and meta["unprinted_filaments"] == ["Apricot"]),
            "a disappeared sub-nozzle feature was reported as deposited",
        )
    elif name == "max-96-regions":
        for i in range(4):
            z = 2.0 if i < 2 else 5.0
            check(
                (max(zset(i)) <= 3 if i < 2 else min(zset(i)) > 3),
                "color crossed the 48-sector band boundary",
            )
            points = pts[i][np.isclose(pts[i][:, 2], z)]
            outer = points[np.linalg.norm(points[:, :2], axis=1) > 13]
            sectors = (
                ((np.degrees(np.arctan2(outer[:, 1], outer[:, 0])) - 3) % 360) // 7.5
            ).astype(int)
            check(
                set(sectors) >= set(range(i % 2, 48, 2)),
                "one or more of the 48 exterior sectors disappeared",
            )
    elif name == "variable-bands":
        check(set(pts) == {0, 1, 2, 3}, "missing band/sector ink")
        check(max(zset(0)) == 1.6 and min(zset(3)) == 4.96, "band boundaries shifted")
        check(
            zset(1) == zset(2) and min(zset(1)) == 1.76 and max(zset(2)) == 4.8,
            "sector layer coverage",
        )
        for i, q in ((1, 0), (2, 1)):
            chunk = pts[i]
            # Away from seams, the two azimuthal quadrants assigned to each ink must alternate.
            angles = (np.degrees(np.arctan2(chunk[:, 1], chunk[:, 0])) - 22.5) % 360
            interior = (
                (angles % 90 > 7)
                & (angles % 90 < 83)
                & (np.linalg.norm(chunk[:, :2], axis=1) > 6)
            )
            check(
                interior.any()
                and np.mean((angles[interior] // 90).astype(int) % 2 == q) > 0.98,
                "rotated sectors disagree with authored quadrants",
            )
    elif name == "figurine-pattern":
        check(set(pts) == {0, 1, 2}, "missing pattern ink")
        check(
            zset(1) == zset(2) and min(zset(1)) >= 6.0 and max(zset(1)) <= 10.0,
            "pattern leaked out of the middle band",
        )
        slice_inks = pts[1]
        sides = []
        for z in (6.2, 6.8, 7.4, 8.0):
            group = slice_inks[np.isclose(slice_inks[:, 2], z)]
            check(len(group) > 0, "missing patterned layer")
            sides.append(np.sign(np.median(group[:, 1])))
        check(
            sides[0] != 0
            and sides[0] == sides[2]
            and sides[1] == sides[3]
            and sides[0] != sides[1],
            "pattern never alternated around the figurine",
        )
    elif name == "colored-relief":
        check(
            set(pts) == {0, 1, 2} and max(zset(1) | zset(2)) <= 6.001,
            "relief lost its inks or crossed the band boundary",
        )
        upper = pts[0][pts[0][:, 2] > 7]
        check(
            np.linalg.norm(pts[2][:, :2], axis=1).max()
            > np.linalg.norm(upper[:, :2], axis=1).max() + 0.25,
            "colored relief is flat",
        )
    elif name == "nozzle-width-paint":
        check(set(pts) == {0, 1, 2}, "nozzle-width surface mark missing")
        check(
            zset(1) == {0.2, 0.4} and np.max(np.abs(pts[1][:, 1])) < 0.5,
            "underside painted outside its line",
        )
        check(
            len(zset(2)) == 1 and 3 <= min(zset(2)) <= 3.2 and pts[2][:, 1].max() < -7,
            "side mark misplaced or exceeds one layer",
        )
    elif name in ("multi-stamp", "custom-stamp"):
        ink = 1 if name == "multi-stamp" else 2
        high = pts[ink][pts[ink][:, 2] > 6.001]
        check(
            len(high) > 0 and max(zset(ink)) >= 6.8,
            "stamp did not stand above the stock surface",
        )
        if name == "multi-stamp":
            check(
                (high[:, 0] < -4).any()
                and (high[:, 0] > 4).any()
                and np.abs(high[:, 0]).min() > 2,
                "separate stars merged or missed",
            )
            top = pts[0][np.isclose(pts[0][:, 2], 6)]
            check(
                np.linalg.norm(top[:, :2] - [0, 4.84], axis=1).min() > 1.5,
                "recess is filled",
            )
        else:
            check(
                np.max(np.abs(high[:, :2]), axis=1).min() > 1.3,
                "custom stamp hole filled",
            )
    elif name == "two-face-inlay":
        check(
            set(pts) == {0, 1, 2, 3} and min(zset(1)) >= 2.79 and max(zset(3)) <= 0.4,
            "top/bottom inlay depth or extruder incorrect",
        )
        check(
            np.linalg.norm(pts[1][:, :2], axis=1).min() < 4
            and np.linalg.norm(pts[3][:, :2], axis=1).min() < 4,
            "a face center is missing its inlay",
        )
    elif name == "imported-part-paint":
        check(set(pts) == {0, 1, 2}, "part-scoped paint missing")
        check(
            pts[2][:, 0].min() < -3 and pts[2][:, 0].max() <= 0.15,
            "brush crossed the imported part seam",
        )
        check(zset(2) == {5.8, 6.0}, "part brush reached the wrong layers")
    elif name == "buried-and-top-slice-paint":
        check(
            set(pts) == {0, 1, 2},
            "slice-painted channel missing from the physical paths",
        )
        for i, y, z in ((1, -4, 3.2), (2, 2, 6)):
            check(
                zset(i) == {z}
                and np.max(np.abs(pts[i][:, 1] - y)) < 0.6
                and np.ptp(pts[i][:, 0]) > 3,
                "slice paint displaced from the selected road",
            )
    elif name == "triangle-mask":
        check(
            set(pts) == {0, 1} and max(zset(1)) == 6 and min(zset(1)) > 5,
            "surface mask is missing or crosses too many layers",
        )
        check(
            np.ptp(pts[1][:, 0]) < 8 and np.ptp(pts[1][:, 1]) < 8,
            "refined face expanded to the whole cap",
        )
    check(
        meta["seconds"] > 0 and meta["layers"],
        "an empty slice was reported as printable",
    )


def run(output, selected):
    output.mkdir(parents=True, exist_ok=True)
    rows = []
    with tempfile.TemporaryDirectory(prefix="lab-design-matrix-") as directory:
        store = Store(Path(directory) / "studio.sqlite3")
        cases = setup(store)
        if set(selected) - cases.keys():
            raise ValueError("Unknown design test case")
        for name, recipe in cases.items():
            if selected and name not in selected:
                continue
            print(name, flush=True)
            row = {"case": name}
            errors = {
                "over-96-regions": "up to 96 regions",
                "zero-stamp-normal": "surface normal",
                "overhanging-stamp": "overhangs",
            }
            try:
                doc = object_design.save(store, dict(recipe, name=name))
                with store.transaction() as db:
                    assert object_design.document(db, doc["id"]) == doc
                data = dict(doc, standard_machine="P2S")
                preview, _ = object_design.build_design(store.path, data, True)
                n = struct.unpack_from("<I", preview)[0]
                preview_inks = {
                    g["filament"] for g in json.loads(preview[4 : 4 + n])["groups"]
                }
                project, filename = object_design.build_design(store.path, data, False)
                if name in errors:
                    raise AssertionError("invalid design exported")
                (output / (name + ".3mf")).write_bytes(project)
                _, blob, stats = slice_project_report(project, filename)
                (output / (name + ".gcode.3mf")).write_bytes(blob)
                pts, meta = paths_and_channels(blob, stats)
                row.update(
                    layers=len(meta["layers"]),
                    seconds=meta["seconds"],
                    tools={PALETTE[k]: len(v) for k, v in pts.items()},
                    tool_z={
                        PALETTE[k]: [
                            round(float(v[:, 2].min()), 3),
                            round(float(v[:, 2].max()), 3),
                        ]
                        for k, v in pts.items()
                    },
                    warning=meta["slicer_warning"],
                )
                missing_inks = (
                    {2} if name == "sub-nozzle-line" and 1 not in pts else set()
                )
                assert {i + 1 for i in pts} | missing_inks == preview_inks, (
                    "editor and slice disagree on used inks"
                )
                assert bool(meta["unprinted_filaments"]) == bool(missing_inks), (
                    "incorrect omitted-ink report"
                )
                row["unprinted_filaments"] = meta["unprinted_filaments"]
                verify(name, pts, meta)
                row["result"] = (
                    "warning"
                    if meta["slicer_warning"] or meta["unprinted_filaments"]
                    else "passed"
                )
            except ValueError as exc:
                if name in errors and errors[name] in str(exc):
                    row.update(result="rejected", reason=str(exc))
                else:
                    row.update(result="failed", reason=repr(exc))
            except Exception as exc:  # noqa: BLE001 -- Record each failure and finish the remaining plates.
                row.update(result="failed", reason=f"{type(exc).__name__}: {exc}")
            print(row, flush=True)
            rows.append(row)
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--case", action="append", default=[])
    args = parser.parse_args()
    rows = run(args.output, args.case)
    (args.output / "results.json").write_text(json.dumps(rows, indent=2) + "\n")
    raise SystemExit(int(any(r["result"] == "failed" for r in rows)))
