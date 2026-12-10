"""Slice a Bambu cutout before and after a Studio library round trip."""

import argparse
import base64
import json
import struct
import tempfile
from pathlib import Path

import numpy as np

from labstudio import design_slice, object_design, print_profiles
from labstudio.print_plate import slice_project_report
from labstudio.store import Store
from tests.test_design_assembly import cut_plate_file


def check_opening(plate, report, insert):
    payload = design_slice.preview_plate(plate, "P2S", report)
    size = struct.unpack_from("<I", payload)[0]
    meta = json.loads(payload[4 : 4 + size])
    roads = np.frombuffer(payload, dtype="<f4", offset=4 + size).reshape(
        -1, design_slice.STRIDE
    )
    last = 0
    inserts = gap_hits = 0
    for layer in meta["layers"]:
        keep = np.ones(layer["end"] - last, dtype=bool)
        for lo, hi in layer.get("unpaintable", []):
            keep[lo - last : hi - last] = False
        moves = roads[last : layer["end"]][keep]
        last = layer["end"]
        lo = np.minimum(moves[:, :2].min(0), moves[:, 3:5].min(0))
        hi = np.maximum(moves[:, :2].max(0), moves[:, 3:5].max(0))
        assert np.allclose(hi - lo, (24, 14), atol=0.8), "tile dimensions shifted"
        center = (lo + hi) * 0.5
        samples = []
        for road in moves:
            a, b = road[:2] - center, road[3:5] - center
            # Sample along the whole extrusion so long infill crossing the hole counts.
            samples.append(
                np.linspace(a, b, max(2, int(np.linalg.norm(b - a) / 0.25) + 1))
            )
        xy = np.concatenate(samples)
        dx, dy = abs(xy[:, 0] - 3), abs(xy[:, 1])
        opening = (dx < 3) & (dy < 3)
        island = (dx < 1.2) & (dy < 1.2)
        gap_hits += np.count_nonzero(opening & ~island)
        inserts += int(np.any(island))
    assert len(meta["layers"]) == 25
    assert gap_hits == 0, "extrusion crosses the opening"
    assert inserts == (25 if insert else 0), (
        "the later insert was lost or the hole was filled"
    )
    return {
        "layerCount": 25,
        "clearGapHits": int(gap_hits),
        "layersWithInsert": inserts,
    }


def run(out):
    out.mkdir(parents=True, exist_ok=True)
    results = []
    with tempfile.TemporaryDirectory() as scratch:
        db = Path(scratch) / "studio.sqlite3"
        store = Store(db)
        ink = store.save(
            "filaments", {"name": "Mint", "color": "#79CCAF", "material": "PLA"}
        )
        for insert in (False, True):
            name = "window-with-insert" if insert else "open-window"
            doc = {"name": name, "standard_machine": "P2S", "layer": 0.2}
            design = (cut_plate_file(plug=insert), name + ".3mf", [ink], 0.2)
            authored, _, _ = print_profiles.project_file(
                "design", doc, store, design_project=design
            )
            imported = object_design.register(
                store,
                {"name": name, "model_base64": base64.b64encode(authored).decode()},
            )
            doc.update(
                form=imported["key"],
                layout="parts" if insert else "regions",
                regions=[{"filament": ink["id"]} for _ in range(2 if insert else 1)],
            )
            saved = object_design.save(store, doc)
            restored, _ = object_design.build_design(
                str(db), {**saved, "standard_machine": "P2S"}, False
            )
            for stage, project in [("authored", authored), ("reimported", restored)]:
                (out / f"{name}-{stage}.3mf").write_bytes(project)
                _, plate, report = slice_project_report(project, name + ".3mf")
                (out / f"{name}-{stage}.gcode.3mf").write_bytes(plate)
                row = {
                    "shape": name,
                    "stage": stage,
                    **check_opening(plate, report, insert),
                }
                results.append(row)
                print(name, stage, row["layerCount"], "layers checked")
    (out / "results.json").write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args().output)
