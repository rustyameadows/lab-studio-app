"""Exercise real P2S slicing and reclaim export. Run manually with Bambu Studio installed.

From the repository root: python -m tests.native.reclaim_matrix --output /tmp/reclaim-results
"""

import argparse
import base64
import json
import tempfile
import traceback
from pathlib import Path
from types import SimpleNamespace

from labstudio import clone_studio, object_design, surface_mesh
from labstudio.marking_mesh import kernel
from labstudio.store import Store
from tests.native.reclaim_audit import audit_plate, audit_receiver_view
from tests.native.reclaim_shapes import extra_cases
from tests.native.reclaim_stress import generated_cases, stress_cases


def desk_objects():
    m, _ = kernel()

    def rounded(width, depth, radius):
        return m.CrossSection.square(
            (width - 2 * radius, depth - 2 * radius), center=True
        ).offset(radius, circular_segments=32)

    # Open-ended slots hold charging leads of up to 3.6 mm.
    comb = rounded(44, 15, 2.5)
    for x in (-15, -5, 5, 15):
        slot = m.CrossSection.square((3.8, 10), center=True).translate((x, 5))
        slot += m.CrossSection.circle(1.9, 32).translate((x, 0))
        comb -= slot
    tray = rounded(52, 32, 5).extrude(8)
    tray -= rounded(48.8, 28.8, 3.4).extrude(8).translate((0, 0, 1.6))
    return {"Cable comb": comb.extrude(3.2), "Parts tray": tray}


def setup(store, output):
    parts = {}
    for name, solid in desk_objects().items():
        raw = surface_mesh.stl(solid)
        (output / (name + ".stl")).write_bytes(raw)
        parts[name] = object_design.register(
            store, {"name": name, "stl_base64": base64.b64encode(raw).decode()}
        )["key"]
    colors = [
        store.save("filaments", {"name": name, "color": color, "material": "PLA"})["id"]
        for name, color in (
            ("Indigo", "#304698"),
            ("Ivory", "#F6EFDA"),
            ("Tangerine", "#FA823A"),
        )
    ]

    def display(name, form, inks, layer=0.2, **settings):
        return dict(
            name=name,
            form=form,
            standard_machine="P2S",
            layer=layer,
            regions=[{"filament": colors[i]} for i in inks],
            **settings,
        )

    cup = display(
        "Signal pencil cup",
        "pencil-cup",
        [0] + [1, 2] * 4 + [0],
        cuts=[9.6, 14.4],
        band_sectors=[1, 8, 1],
    )
    sparse = display("Two-tone pencil cup", "pencil-cup", [0, 1], cuts=[9.6])
    saucer = display(
        "Striped parts tray", parts["Parts tray"], [2, 0, 1], sectors=3, layer=0.16
    )
    vase = display(
        "Banded bud vase",
        "vase",
        [0, 2, 0, 1, 0],
        width=36,
        height=64,
        layer=0.24,
        cuts=[10.08, 13.92, 31.92, 35.04],
    )
    mono = display("Single-color pencil cup", "pencil-cup", [0])
    # Saved designs preserve user-visible names in the planner.
    comb = object_design.save(store, display("Cable comb", parts["Cable comb"], [2]))
    tray = object_design.save(store, display("Parts tray", parts["Parts tray"], [1]))
    desk = [
        {"design_id": comb["id"], "count": 2},
        {"design_id": tray["id"], "count": 1},
    ]
    return (
        [
            ("pencil-cup-desk-set", cup, desk, "complementary", (False, True)),
            (
                "pencil-cup-two-trays",
                cup,
                [
                    {"design_id": comb["id"], "count": 1},
                    {"design_id": tray["id"], "count": 2},
                ],
                "complementary",
                (False,),
            ),
            ("single-swap-desk-set", sparse, desk, "balanced", (False, True)),
            (
                "tall-body-after-last-swap",
                sparse,
                [{"form": "cylinder", "width": 10, "height": 35, "count": 1}],
                "balanced",
                (False, True),
            ),
            (
                "parts-tray-to-combs",
                saucer,
                [{"design_id": comb["id"], "count": 2}],
                "balanced",
                (False,),
            ),
            (
                "tray-to-pen-pot",
                saucer,
                [{"form": "pencil-cup", "width": 48, "height": 70, "count": 1}],
                "complementary",
                (False, True),
            ),
            (
                "vase-to-tokens",
                vase,
                [{"form": "poker-chip", "width": 20, "height": 3.2, "count": 3}],
                "complementary",
                (False, True),
            ),
            (
                "vase-short-and-tall",
                vase,
                [
                    {"design_id": comb["id"], "count": 1},
                    {"form": "cylinder", "width": 10, "height": 35, "count": 1},
                ],
                "balanced",
                (False, True),
            ),
            (
                "crowded-plate",
                cup,
                [{"design_id": tray["id"], "count": 32}],
                "balanced",
                (),
            ),
            (
                "too-tall",
                sparse,
                [{"form": "cylinder", "width": 16, "height": 145, "count": 1}],
                "balanced",
                (),
            ),
            ("single-color", mono, desk, "balanced", ()),
        ]
        + extra_cases(store, output, colors)
        + stress_cases(store, colors)
        + [
            (
                "unsupported-matching-display",
                display(
                    "Pocket mascot",
                    "pocket-monster",
                    [0, 1],
                    cuts=[13.2],
                    width=25,
                    height=29,
                ),
                None,
                "balanced",
                "floating regions",
            )
        ]
    )


class TestHost:
    def __init__(self, database):
        self.server = SimpleNamespace(
            store=Store(database),
            build_design=lambda data, preview, **options: object_design.build_design(
                str(database), data, preview, **options
            ),
        )

    def reply(self, status, body, *args):
        assert status == 200
        return body


def exercise(host, case, output):
    name, display, group, mode, policies = case
    base = output / name
    request = dict(display, allocation=mode)
    if group is not None:
        request["receiver_set"] = group
    try:
        plan = clone_studio.route(host, "analyze", request)
    except ValueError as error:
        if isinstance(policies, str) and policies.casefold() in str(error).casefold():
            print(name, str(error), flush=True)
            return {"name": name, "blocked": str(error)}
        raise
    assert not isinstance(policies, str), f"{name} should have been rejected"
    print(
        name,
        len(plan["events"]),
        "changes;",
        round(plan["available"]),
        "mm3;",
        round(plan["totalCapacity"]),
        "mm3 needed;",
        plan["layoutReason"],
        flush=True,
    )
    job = host.server.clone_jobs[plan["id"]]
    if name.startswith("mixed-pitches-"):
        assert [piece["layerVolumes"][0][0] for piece in job["plan"]["receivers"]] == [
            0.12,
            0.12,
            0.32,
            0.32,
            0.28,
        ]
    stock = job["display"]
    row = {
        "name": name,
        "changes": len(plan["events"]),
        "available": plan["available"],
        "capacity": plan["totalCapacity"],
        "layer": display["layer"],
        "stockSeconds": plan["seconds"],
        "fit": len(plan["slots"]),
        "reason": plan["layoutReason"],
        "density": plan["density"],
        "variants": [],
    }
    if not policies:
        assert not plan["comparison_options"]
        if name == "crowded-plate":
            assert (
                plan["available"] > 0
                and not plan["slots"]
                and plan["layoutLimit"] == "depth"
            )
        elif name == "too-tall":
            assert not plan["slots"] and plan["layoutLimit"] == "height"
        else:
            assert not plan["events"] and plan["available"] == 0
        try:
            clone_studio.route(
                host,
                "verify",
                {
                    "id": plan["id"],
                    "count": sum(g["count"] for g in group),
                    "finish": False,
                },
            )
        except ValueError as error:
            row["blocked"] = str(error)
        else:
            raise AssertionError("An infeasible job was exportable")
        return row
    assert len(plan["slots"]) == sum(g["count"] for g in group)
    base.mkdir(exist_ok=True)
    (base / "display.3mf").write_bytes(
        host.server.build_design(display, preview=False)[0]
    )
    # Keep the positioned stock slice so the exported plate can be audited independently.
    (base / "stock.gcode.3mf").write_bytes(stock)
    previous_ticket = None
    for finish in policies:
        if finish and plan["totalCapacity"] <= plan["available"]:
            continue
        result = clone_studio.route(
            host,
            "verify",
            {"id": plan["id"], "count": len(plan["slots"]), "finish": finish},
        )
        ticket = {"id": plan["id"], "ticket": result["ticket"]}
        filename = ("finished" if finish else "reclaim-only") + ".gcode.3mf"
        artifact = clone_studio.route(host, "download", ticket)
        (base / filename).write_bytes(artifact)
        if finish or plan["totalCapacity"] <= plan["available"]:
            assert result["completed"] == len(plan["receivers"])
        assert abs(result["recovered"] + result["remaining"] - plan["available"]) < 0.05
        assert (
            abs(result["recovered"] - min(plan["totalCapacity"], plan["available"]))
            < 0.05
        )
        assert finish or result["freshGrams"] == 0
        if name in (
            "pencil-cup-desk-set",
            "pencil-cup-two-trays",
            "parts-tray-to-combs",
            "cord-winder-to-18-pulls",
        ):
            assert (
                result["completed"] == len(plan["slots"]) and result["freshGrams"] == 0
            )
        if name == "single-swap-desk-set" and not finish:
            assert (
                len(plan["events"]) == 1
                and result["completed"] == 0
                and result["remaining"] < 0.05
            )
        if name == "vase-short-and-tall" and not finish:
            assert [r["complete"] for r in result["pieces"]] == [True, False]
        entry = {k: v for k, v in result.items() if k != "ticket"}
        entry.update(finish=finish, file=filename)
        entry["audit"] = audit_plate(
            stock,
            artifact,
            plan,
            result,
            finish=finish,
            donors=host.server.clone_jobs[plan["id"]]["donor"],
        )
        if name == "mixed-pitches-color":
            option = plan["comparison_options"].index(
                {"count": len(plan["receivers"]), "finish": finish}
            )
            comparison = clone_studio.route(
                host, "compare", {"id": plan["id"], "option": option}
            )
            assert all(
                comparison[k] == result[k]
                for k in ("completed", "pieces", "recovered", "freshGrams", "seconds")
            )
            checked = []
            for piece, geometry in zip(
                result["pieces"], plan["receivers"], strict=True
            ):
                if piece["deposited"]:
                    view = clone_studio.route(
                        host, "view", dict(ticket, receiver=piece["id"])
                    )
                    checked.append(audit_receiver_view(view, piece, geometry))
            entry["audit"]["previewedRoads"] = checked
            if previous_ticket:
                try:
                    clone_studio.route(host, "download", previous_ticket)
                except ValueError as error:
                    assert "Verify this selection again" in str(error)
                else:
                    raise AssertionError(
                        "An outdated verified plate remained downloadable"
                    )
            previous_ticket = ticket
        row["variants"].append(entry)
        print(
            name,
            filename,
            result["completed"],
            "complete;",
            round(result["freshGrams"], 2),
            "g top-up",
            flush=True,
        )
        (
            base / ("verify-finished.json" if finish else "verify-reclaim-only.json")
        ).write_text(json.dumps(entry))
    (base / "analysis.json").write_text(json.dumps(plan))
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--case", action="append", help="Run only this named case; may be repeated."
    )
    parser.add_argument(
        "--generated",
        type=int,
        default=0,
        metavar="COUNT",
        help="Run COUNT seeded combinations in place of the fixed scenarios.",
    )
    parser.add_argument(
        "--seed", type=int, default=73421, help="Seed for generated scenarios."
    )
    args = parser.parse_args()
    if args.generated < 0:
        parser.error("--generated must be nonnegative")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lab-reclaim-matrix-") as tmp:
        host = TestHost(Path(tmp) / "studio.sqlite3")
        cases = setup(host.server.store, output)
        if args.generated:
            cases = list(generated_cases(host.server.store, args.seed, args.generated))
        selected = args.case or [case[0] for case in cases]
        if set(selected) - {case[0] for case in cases}:
            parser.error("Unknown case")
        failures = []
        for case in cases:
            if case[0] in selected:
                if args.generated:
                    (output / (case[0] + "-input.json")).write_text(
                        json.dumps(
                            {
                                "display": case[1],
                                "receivers": case[2],
                                "allocation": case[3],
                            },
                            indent=2,
                        )
                    )
                try:
                    row = exercise(host, case, output)
                except Exception as error:  # noqa: BLE001 -- record the failed case and run the rest
                    error.add_note(f"Reclaim case: {case[0]}")
                    traceback.print_exception(error)
                    failures.append(case[0])
                    row = {
                        "name": case[0],
                        "failed": type(error).__name__,
                        "message": str(error),
                    }
                    print(case[0], row["failed"], row["message"], flush=True)
                (output / (case[0] + ".json")).write_text(
                    json.dumps(row, indent=2) + "\n"
                )

        if failures:
            parser.exit(1, f"Failed reclaim cases: {', '.join(failures)}\n")


if __name__ == "__main__":
    main()
