"""A disposable, self-contained studio for trying the real application."""

import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from .catalog import MATERIALS
from .server import make_server


# Exact fixtures also identify these sample models in existing disposable studios.
SAMPLE_PRINT_MODELS = {
    ("Ice Blue", "Desk tray", "2026-10-12"): "blue-tray",
    ("Ice Blue", "Viewfinder sample", "2026-10-14"): "frame",
    ("Black", "Bracket prototype", "2026-10-16"): "bracket",
    ("Blue", "Press-fit foot", "2026-10-18"): "foot",
}

def seed_parts(store):
    fasteners = "Metric fastener kit"
    for category, name, size, material, count, kit, location in (
        ("Screws & bolts", "Socket head cap screw", "M3 × 8 mm", "Stainless steel", 24, fasteners, "Drawer A · A1"),
        ("Screws & bolts", "Socket head cap screw", "M3 × 12 mm", "Stainless steel", 12, fasteners, "Drawer A · A2"),
        ("Screws & bolts", "Socket head cap screw", "M4 × 16 mm", "Stainless steel", 8, fasteners, "Drawer A · A3"),
        ("Nuts", "Hex nut", "M3", "Stainless steel", 30, fasteners, "Drawer A · B1"),
        ("Nuts", "Hex nut", "M4", "Stainless steel", 0, fasteners, "Drawer A · B2"),
        ("Washers", "Flat washer", "M3", "Stainless steel", None, fasteners, "Drawer A · C1"),
        ("Threaded inserts", "Heat-set insert", "M3 · Ø 4.6 × 5 mm", "Brass", 10, "Insert assortment", "Drawer B · A1"),
    ):
        store.save("parts", dict(name=name, category=category, specification=size, material=material,
                                 quantity=count, kit=kit, location=location))


def seed_surfaces(store):
    from .surface_library import plan, register, samples, observe
    from .surface_library import profiles, save
    owned = {f["name"]: f["id"] for f in store.list("filaments")}
    existing = {p["name"]: p for p in profiles(store)}
    for name, source, colors in (
        ("Porcelain dots", "Coarse Bump", ("Ice Blue", "Jade White")),
        ("Signal ribs", "Ribbed Grip", ("Dark Green", "Ice Blue", "Lemon Yellow")),
    ):
        if name not in existing and source in existing and all(c in owned for c in colors):
            bindings = dict(zip(("ground", "relief", "crest"), (owned[c] for c in colors)))
            save(store, dict(existing[source], name=name, bindings=bindings))
    # Illustrative observations belong only to a disposable tester.
    if samples(store, 5):
        return
    spool = next((f for f in store.list("filaments") if f["name"] == "Ice Blue"), None)
    if spool:
        tiles = plan(store, dict(id=5, revision=1, filaments=[spool["id"]], mode="relief"))
        register(store, tiles)
        observe(store, tiles[1]["code"], dict(notes="Demo example · Preferred rib height for a drawer pull.", favorite=True))


def seed_pattern(store):
    """A four-filament draft the tester can open and edit immediately."""
    from .patterns import list_designs, save
    if any(p["name"] == "Signal stripe" for p in list_designs(store)):
        return
    owned = {row["name"]: row["id"] for row in store.list("filaments")}
    colors = ("Ice Blue", "Jade White", "Pumpkin Orange", "Lavender Purple")
    if all(name in owned for name in colors):
        rows = [[1] * 4 if i < 6 else [0] * 4 for i in range(16)]
        for i in range(2, 6):
            rows[i][1] = 2
        for i in range(10, 14):
            rows[i][3] = 2
        for i in (3, 6, 8, 10, 12):
            rows[i][2] = 3
        save(store, dict(name="Signal stripe", palette=[owned[c] for c in colors],
                         rows=rows, shape="spindle", repeats=5, stretch=2))


def seed_object_designs(store):
    """Editable studies for disposable studios, using their own filament IDs."""
    from .object_design import library, save
    from .pattern_collection import get_study
    from .surface_library import profiles
    if library(store)["designs"]:
        return
    spools = {f["name"]: f["id"] for f in store.list("filaments")}
    needed = ("Ice Blue","Mint Green","Lemon Yellow","Sakura Pink","Lavender Purple","Jade White","Dark Green")
    if any(c not in spools for c in needed):
        return
    ribs = next(p for p in profiles(store) if p["kind"]=="ribs")
    rib_ref = f"{ribs['id']}@{ribs['revision']}"
    def region(name, surface="", pattern=""):
        return dict(filament=spools[name],surface=surface,pattern=pattern)
    save(store, dict(name="Purge study chip", form="poker-chip", width=30, height=3.2, sectors=2,
        regions=[region("Ice Blue"), region("Lemon Yellow")]))
    save(store, dict(name="Fluted pawn", form="pawn", cuts=[11.2,29], regions=[
        region("Dark Green"),region("Jade White",rib_ref),region("Mint Green")]))
    sequence = ("Ice Blue","Mint Green","Lemon Yellow")
    save(store, dict(name="Eighteen-sector rook", form="rook", sectors=18, rotation=10,
        band_repeats=[[spools[c] for c in sequence]],
        regions=[region(sequence[i%3]) for i in range(18)]))
    study = dict(get_study("herringbone"),palette=[spools["Sakura Pink"],spools["Lavender Purple"]])
    save(store, dict(name="Herringbone knight", form="knight", cuts=[8.4],
        regions=[region("Sakura Pink",pattern="study-herringbone"),region("Jade White")],
        pattern_specs={"study-herringbone":study}))


def seed_crown_pair(store):
    """Open the measured three-color chess study directly from Saved designs."""
    from .object_design import save
    from .reclaim_chess import court_recipe

    with store.transaction(begin="BEGIN") as db:
        if db.execute("SELECT 1 FROM object_designs WHERE json_extract(body,'$.form')='crown-pair'").fetchone():
            return
    filaments = store.list("filaments")
    if sum(f["material"] == "PLA" for f in filaments) >= 3:
        save(store, court_recipe(filaments))


def seed_chess_collection(store):
    """Two disposable studies sharing a printable base, an owned spool and a finish."""
    from . import design_collections, object_design

    with store.transaction() as db:
        if db.execute("SELECT 1 FROM design_collections WHERE name='Chess studies'").fetchone():
            return
    colors = {r["name"]: r["id"] for r in store.list("filaments")}
    if not {"Ice Blue", "Jade White"} <= colors.keys():
        return
    members = []
    for form in ("pawn", "rook"):
        doc = object_design.save(store, dict(name=f"Collection {form}", form=form, cuts=[8.4],
            regions=[{"filament": colors["Ice Blue"], "surface": "5@1"}, {"filament": colors["Jade White"]}]))
        members.append(doc["id"])
    design_collections.save(store, dict(name="Chess studies", members=members, variables=[
        dict(key="base-height", name="Base height", type="length", value=8.4),
        dict(key="base-filament", name="Base filament", type="filament", value=colors["Ice Blue"]),
        dict(key="base-finish", name="Base finish", type="surface", value="5@1"),
    ], bindings=[dict(design_id=member, variable=key, target=target, index=0)
        for member in members for key, target in [
            ("base-height", "cut"), ("base-filament", "region_filament"), ("base-finish", "region_surface")]]))


def seed(store):
    sample = Path(__file__).resolve().parents[1] / "examples/switchback/Switchback.stl"
    store.register_custom_swatch({"name": sample.stem, "stl_base64": base64.b64encode(sample.read_bytes()).decode(),
                                 "template": json.loads(sample.with_suffix(".swatch.json").read_text())})
    # Resolve colors and carriers from the same catalog used by the material picker.
    samples = [
        ("ele-pla-matte", "Ice Blue", "elegoo-card"),
        ("b-matte", "Lemon Yellow", "bambu-refill"),
        ("poly-polyflex-tpu95", "Blue", "polymaker-card-750g"),
        ("ele-rapid-petg", "Black", "elegoo-card"),
        ("b-basic", "Pumpkin Orange", "bambu-abs"),
        ("ele-pla-matte", "Mint Green", "elegoo-card"),
        ("b-matte", "Scarlet Red", "bambu-refill"),
        ("ele-pla-matte", "Lavender Purple", "elegoo-card"),
        ("b-basic", "Jade White", "bambu-abs"),
        ("prusa-prusament-petg", "Urban Grey", "prusa-opt"),
        ("b-matte", "Dark Green", "bambu-refill"),
        ("ele-pla-matte", "Sakura Pink", "elegoo-card"),
    ]
    spools = {}
    for i, (key, name, profile) in enumerate(samples):
        line = MATERIALS[key]
        option = next(o for o in line["options"] if o["profile_id"] == profile and name in o["colors"])
        spools[name] = store.save("filaments", {
            "name": name, "material_id": key, "profile_id": profile,
            "material": line["material"], "finish": line["finish"], "brand": line["maker"],
            "color": line["colors"][name], "diameter_mm": option["diameter_mm"],
            "swatched": i in (1, 4, 6, 9), "location": ("Wall shelf", "Dry box", "Sample drawers")[i % 3],
        })["id"]
    for model, location, status, last_used, accessory, loaded in (
        ("P1S", "Fabrication bench", "Ready", "2026-10-18", "", {"rear": "Blue"}),
        ("P2S", "Color bench", "Paused", "2026-10-14", "ams-2-pro", {"ams1": "Ice Blue", "ams2": "Mint Green",
                                             "ams3": "Lemon Yellow", "ams4": "Scarlet Red", "rear": "Black"}),
    ):
        store.save("devices", dict(name=model, model=model, location=location, accessory=accessory,
                                   status=status, last_used=last_used,
                                   loads={slot: spools[color] for slot, color in loaded.items()}))
    for name, category, material, printer, notes in (
        ("Presentation faces", "Slicer", "PLA", "P2S", "Orient the visible face up on presentation models."),
        ("Support access", "Supports", "", "", "Leave room to remove supports by hand."),
        ("Flexible feet", "Material", "TPU", "P1S", "Print one foot and check the fit before making the set."),
        ("First sample", "Other", "", "P2S", "Keep the first swatch beside the approved color sample."),
    ):
        values = dict(name=name, category=category, material=material, printer=printer, notes=notes)
        if name == "Presentation faces":
            values["print_profile"] = dict(machine="P2S", preset="0.20mm Standard @BBL P2S",
                                           plate="Textured PEI Plate", layer_height=0.16, supports="off")
        store.save("preferences", values)
    for name, focus, notes, members in (
        ("Poolside", "Color", "A cool field with a narrow yellow edge.", [("Ice Blue", "Field", 5), ("Mint Green", "Inset", 2), ("Lemon Yellow", "Edge", 1)]),
        ("Bench feet", "Material", "A rigid bracket and a separately printed grip.", [("Black", "Bracket", 4), ("Blue", "Grip", 1)]),
        ("Signal flags", "Color & material", "Small desk markers with a high-contrast base.", [("Pumpkin Orange", "Flag", 3), ("Jade White", "Lettering", 1), ("Urban Grey", "Base", 2)]),
    ):
        store.save("palettes", dict(name=name, focus=focus, notes=notes, members=[
            dict(spool_id=spools[color], role=role, parts=parts) for color, role, parts in members]))
    for color, name, day in SAMPLE_PRINT_MODELS:
        store.log_print(spools[color], dict(name=name, printed_on=day))
    seed_parts(store)
    seed_surfaces(store)
    seed_pattern(store)
    seed_object_designs(store)
    seed_chess_collection(store)
    seed_crown_pair(store)


def serve_demo(port):
    # Never accept a database path here or fall back to an existing listener.
    with TemporaryDirectory(prefix="lab-studio-demo-") as directory:
        with make_server(Path(directory) / "demo.sqlite3", port, demo=True) as server:
            seed(server.store)
            print(f"Lab Studio demo at http://127.0.0.1:{server.server_port} (restart to reset)", flush=True)
            server.serve_forever()
