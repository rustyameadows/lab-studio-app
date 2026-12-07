"""Immutable FDM surface recipes, prepared tile identities and physical print observations."""

import hashlib
import json
import math
from contextlib import closing
from datetime import datetime, timezone

from .sample_size import size_options
from .store import Conflict, Missing, decode_photo, valid_revision
from .surface_forms import shape_name

TYPES = ("smooth", "bumps", "stipple", "ribs", "knurl", "weave", "layered_check")
RELIEF_TYPES = ("bumps", "ribs", "stipple", "knurl")
DEFAULT_COLOR_STOPS = (18, 62)
STARTERS = (
    (
        "Smooth Show Face",
        "smooth",
        0,
        2,
        0,
        "A plain face for comparing sheen and layer finish.",
    ),
    (
        "Fine Bump",
        "bumps",
        0.32,
        1.8,
        0,
        "Closely spaced rounded dots for a lightly textured face.",
    ),
    (
        "Coarse Bump",
        "bumps",
        0.68,
        3.4,
        0,
        "Larger rounded dots with room between them.",
    ),
    (
        "Matte Stipple",
        "stipple",
        0.42,
        1.9,
        0,
        "An irregular field of pebbles with a repeatable seed.",
    ),
    (
        "Ribbed Grip",
        "ribs",
        0.60,
        2.4,
        0,
        "Parallel rounded ribs for a directional grip.",
    ),
    (
        "Diamond Knurl",
        "knurl",
        0.72,
        3.6,
        45,
        "Crossing diagonal grooves define a field of diamond peaks.",
    ),
)


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS pattern_designs (
        id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS surface_revisions (
        profile_id INTEGER, revision INTEGER, body TEXT NOT NULL,
        PRIMARY KEY(profile_id, revision))""")
    db.execute("""CREATE TABLE IF NOT EXISTS surface_tiles (
        code TEXT PRIMARY KEY, snapshot TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS surface_results (
        id INTEGER PRIMARY KEY, code TEXT NOT NULL REFERENCES surface_tiles(code),
        created TEXT NOT NULL, notes TEXT NOT NULL, favorite INTEGER NOT NULL, photo BLOB)""")
    for i, (name, kind, height, pitch, angle, description) in enumerate(STARTERS, 1):
        fields = {
            "name": name,
            "kind": kind,
            "height": height,
            "pitch": pitch,
            "angle": angle,
            "seed": 17,
            "description": description,
            "notes": "",
            "nozzle": 0.4,
            "layer": 0.16,
            "wall": 1.2,
            "process": "FDM",
        }
        db.execute(
            "INSERT OR IGNORE INTO surface_revisions VALUES (?,1,?)",
            (i, json.dumps(fields)),
        )

    # A studio may already have allocated the next ID to a personal finish.
    for key, fields in (
        (
            "basket-weave",
            dict(
                name="Basket Weave",
                kind="weave",
                height=1.2,
                pitch=6,
                description="Broad ribbons cross over and under each other on a solid ground.",
            ),
        ),
        (
            "layered-check",
            dict(
                name="Layered Check",
                kind="layered_check",
                pitch=7.8,
                layer=0.2,
                band_layers=39,
                edge_layers=4,
                description="Plain rows alternate ground and column colors. In the band rows, continuous band-colored edges enclose crossings that alternate filament on each interior layer.",
            ),
        ),
    ):
        if not db.execute(
            """SELECT 1 FROM surface_revisions WHERE revision=1
                AND json_extract(body,'$.starter')=?""",
            (key,),
        ).fetchone():
            db.execute(
                """INSERT INTO surface_revisions SELECT COALESCE(MAX(profile_id),0)+1,1,?
                FROM surface_revisions""",
                (json.dumps(dict(validated(fields), starter=key)),),
            )

    # Only stock revisions retain the starter marker. Keep copies, user edits and
    # the immutable recipes referenced by earlier exports intact.
    db.execute("""INSERT INTO surface_revisions
        SELECT r.profile_id, r.revision + 1, json_set(r.body, '$.edge_layers', 4, '$.band_layers', 39)
        FROM surface_revisions r WHERE json_extract(r.body,'$.starter')='layered-check'
        AND json_extract(r.body,'$.band_layers')=47 AND json_extract(r.body,'$.edge_layers')=8
        AND NOT EXISTS (SELECT 1 FROM surface_revisions s
                        WHERE s.profile_id=r.profile_id AND s.revision>r.revision)""")


def number(value, low, high, label):
    if (
        type(value) not in (int, float)
        or not math.isfinite(value)
        or not low <= value <= high
    ):
        raise ValueError(f"{label} must be between {low} and {high}.")
    return round(value, 3)


def string(value, size, label):
    if not isinstance(value, str) or len(value) > size:
        raise ValueError(f"{label} must be text of up to {size} characters.")
    return value.strip()


def validated(data):
    kind = data.get("kind")
    if kind not in TYPES:
        raise ValueError("Choose a supported surface texture.")
    name = string(data.get("name"), 72, "Profile name")
    if not name:
        raise ValueError("Name this surface profile.")
    seed = data.get("seed", 17)
    if type(seed) is not int or not 0 <= seed <= 65535:
        raise ValueError("Use a seed from 0 to 65535.")
    weave = {}
    if kind in RELIEF_TYPES and "color_stops" in data:
        stops = data["color_stops"]
        if (not isinstance(stops, list) or len(stops) != 2
                or any(type(stop) is not int for stop in stops)
                or not 1 <= stops[0] < stops[1] <= 99):
            raise ValueError("Set two increasing color boundaries from 1 to 99 percent of relief height.")
        if tuple(stops) != DEFAULT_COLOR_STOPS:
            weave["color_stops"] = stops
    if kind == "weave":
        weave["band_width"] = number(
            data.get("band_width", 60), 40, 92, "Ribbon width (%)"
        )
    if kind == "layered_check":
        layers = data.get("band_layers", 39)
        if type(layers) is not int or not 4 <= layers <= 80:
            raise ValueError("Choose 4 to 80 print layers per band.")
        edges = data.get("edge_layers", min(4, (layers - 2) // 2))
        if type(edges) is not int or not 1 <= edges <= (layers - 2) // 2:
            raise ValueError(
                "Each edge needs at least one layer. Leave two or more layers for the striped crossing."
            )
        weave.update(band_layers=layers, edge_layers=edges)
        paint = data.get("line_paint", {})
        if not isinstance(paint, dict) or len(paint) > 320:
            raise ValueError(
                "Use numbered lines in the crossing, plain row or either edge."
            )
        from .layered_check import ROLES

        for key, pair in paint.items():
            zone, _, line = str(key).partition(":")
            if (
                zone not in ("plain", "crossing", "lower", "upper")
                or not line.isascii()
                or not line.isdigit()
                or len(line) > 2
                or not 1 <= int(line) <= 80
                or str(int(line)) != line
            ):
                raise ValueError(
                    "Painted lines use a section and a line number from 1 to 80."
                )
            if (
                not isinstance(pair, list)
                or len(pair) != 2
                or any(role not in ROLES for role in pair)
            ):
                raise ValueError(
                    "Assign a ground, warp or weft filament role to each half of a line."
                )
            if zone in ("lower", "upper") and pair[0] != pair[1]:
                raise ValueError("Use one filament across a continuous edge.")
        if paint:
            weave["line_paint"] = paint
    if kind in (*RELIEF_TYPES, "weave", "layered_check"):
        roles = ("ground", "relief", "crest") if kind in RELIEF_TYPES else ("ground", "warp", "weft")
        assignments = data.get("bindings", {})
        if not isinstance(assignments, dict) or any(
            role not in roles or type(key) is not int or key < 1
            for role, key in assignments.items()
        ):
            raise ValueError("Assign library filament IDs to " + ", ".join(roles) + ".")
        if assignments or kind not in RELIEF_TYPES:
            weave["bindings"] = assignments
    return {
        **weave,
        "name": name,
        "kind": kind,
        "process": "FDM",
        "height": 0
        if kind in ("smooth", "layered_check")
        else number(data.get("height"), 0.12, 1.8, "Relief"),
        "pitch": number(
            data.get("pitch", 7.8 if kind == "layered_check" else 2.4), 1.2, 10, "Pitch"
        ),
        "angle": 0
        if kind == "layered_check"
        else number(data.get("angle", 0), -180, 180, "Angle"),
        "seed": seed,
        "description": string(data.get("description", ""), 800, "Description"),
        "notes": string(data.get("notes", ""), 1600, "Notes"),
        "layer": number(data.get("layer", 0.2), 0.12, 0.28, "Print layer height")
        if kind == "layered_check"
        else number(data.get("layer", 0.16), 0.05, 0.6, "Suggested layer height"),
        "nozzle": number(data.get("nozzle", 0.4), 0.2, 1.2, "Suggested nozzle"),
        "wall": number(data.get("wall", 1.2), 0.4, 6, "Suggested minimum wall"),
    }


def applied_profile(profile, settings):
    """Resolve one object's local settings against its immutable library revision."""
    bindings = {**profile.get("bindings", {}), **settings.get("bindings", {})}
    return {**profile, **settings, "bindings": {k: v for k, v in bindings.items() if v}}


def application_settings(profile, data, filaments):
    if not isinstance(data, dict):
        raise ValueError("Use an object for local surface settings.")
    if not data:
        return {}
    kind = profile["kind"] if profile else "smooth"
    if kind not in (*RELIEF_TYPES, "weave"):
        raise ValueError("Select a relief surface before adjusting its settings.")
    keys = {"height", "pitch", "angle", "bindings"}
    keys.add("band_width" if kind == "weave" else "color_stops")
    if kind == "stipple":
        keys.add("seed")
    if data.keys() - keys:
        raise ValueError("These controls do not apply to the selected surface.")
    bindings = data.get("bindings", {})
    roles = (
        ("ground", "warp", "weft") if kind == "weave" else ("ground", "relief", "crest")
    )
    if not isinstance(bindings, dict) or any(
        role not in roles or type(key) is not int or (key != 0 and key not in filaments)
        for role, key in bindings.items()
    ):
        raise ValueError(
            "Choose an owned filament or inherit the color for each surface role."
        )
    resolved = validated(applied_profile(profile, data))
    settings = {k: resolved[k] for k in data if k not in ("bindings", "color_stops")}
    if "color_stops" in data:
        settings["color_stops"] = list(resolved.get("color_stops", DEFAULT_COLOR_STOPS))
    if bindings:
        settings["bindings"] = dict(bindings)
    return settings


def profile(row):
    if not row:
        raise Missing()
    return dict(json.loads(row["body"]), id=row["profile_id"], revision=row["revision"])


def profiles(store, *, connection=None):
    with store.transaction(connection) as db:
        return [
            profile(r)
            for r in db.execute("""SELECT r.* FROM surface_revisions r
            JOIN (SELECT profile_id,MAX(revision) AS revision FROM surface_revisions GROUP BY profile_id)
            USING(profile_id,revision) ORDER BY profile_id""")
        ]


def read(store, item, revision=None):
    with closing(store.connect()) as db:
        return profile(
            db.execute(
                """SELECT * FROM surface_revisions WHERE profile_id=?
            AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1""",
                (item, revision, revision),
            ).fetchone()
        )


def save(store, data, item=None, *, connection=None):
    body = validated(data)
    if item is not None and not valid_revision(data.get("revision")):
        raise ValueError("The surface profile revision is required.")
    with store.transaction(connection, begin="BEGIN IMMEDIATE") as db:
        for key in body.get("bindings", {}).values():
            if not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (key,)
            ).fetchone():
                raise ValueError(
                    "A surface filament is missing from the library."
                )
        if item is None:
            item = db.execute(
                "SELECT COALESCE(MAX(profile_id),0)+1 FROM surface_revisions"
            ).fetchone()[0]
            revision = 1
        else:
            previous = profile(
                db.execute(
                    "SELECT * FROM surface_revisions WHERE profile_id=? ORDER BY revision DESC LIMIT 1",
                    (item,),
                ).fetchone()
            )
            if data.get("revision") != previous["revision"]:
                raise Conflict("This profile changed. Reopen it before saving.")
            if {k: v for k, v in previous.items() if k not in ("id", "revision", "starter")} == body:
                return previous
            revision = previous["revision"] + 1
        db.execute(
            "INSERT INTO surface_revisions VALUES (?,?,?)",
            (item, revision, json.dumps(body)),
        )
        return dict(body, id=item, revision=revision)


def plan(store, data):
    shape = shape_name(data.get("shape", "tile"))
    ids = data.get("filaments")
    if (
        not isinstance(ids, list)
        or not 1 <= len(ids) <= 3
        or any(type(i) is not int for i in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("Choose one to three distinct library filaments.")
    rows = {r["id"]: r for r in store.list("filaments")}
    if any(i not in rows for i in ids):
        raise ValueError("A selected filament is missing from the library.")
    mode = data.get("mode", "single")
    if mode not in ("single", "relief", "filaments", "profiles") or (
        mode != "filaments" and len(ids) != 1
    ):
        raise ValueError("Choose a valid comparison and filament count.")
    chosen = data.get("profiles") if mode == "profiles" else [data]
    if not isinstance(chosen, list) or not 1 <= len(chosen) <= 6:
        raise ValueError("Choose one to six saved finishes.")
    recipes = []
    for selected in chosen:
        if not isinstance(selected, dict) or any(
            type(selected.get(k)) is not int for k in ("id", "revision")
        ):
            raise ValueError("Choose a saved profile and revision.")
        recipes.append(read(store, selected["id"], selected["revision"]))
    if len({p["id"] for p in recipes}) != len(recipes):
        raise ValueError("Choose distinct finishes.")
    variants = [(p, p["height"]) for p in recipes]
    if mode == "relief":
        recipe = recipes[0]
        if recipe["kind"] in ("smooth", "layered_check"):
            raise ValueError("This finish has no relief to compare.")
        centre = max(0.24, min(1.2, recipe["height"]))
        heights = {round(centre * 0.5, 3), recipe["height"], round(centre * 1.5, 3)}
        if len(heights) < 3:
            heights.add(centre)
        variants = [(recipe, h) for h in sorted(heights)]
    if len({p["layer"] for p in recipes if data.get("sample_layers") or p["kind"] == "layered_check"}) > 1:
        raise ValueError(
            "Use matching print layer heights for one plate when the samples specify a layer count."
        )
    tiles = []

    def snapshot(key):
        return {
            f: rows[key].get(f)
            for f in (
                "id",
                "name",
                "brand",
                "material",
                "material_id",
                "color",
                "diameter_mm",
            )
        }

    for key in ids:
        spool = snapshot(key)
        for recipe, height in variants:
            tile = {
                "generator": 3 if recipe["kind"] == "layered_check" else 1,
                "profile": recipe,
                "filament": spool,
                "height": height,
            }
            if recipe["kind"] in ("weave", "layered_check"):
                bindings = recipe.get("bindings", {})
                yarns = {}
                for role in ("warp", "weft"):
                    fil = data.get(role + "_id", bindings.get(role, key))
                    if type(fil) is not int or fil not in rows:
                        raise ValueError(f"Choose an available {role} filament.")
                    yarns[role] = snapshot(fil)
                tile["yarns"] = yarns
            if recipe["kind"] in RELIEF_TYPES:
                bindings = recipe.get("bindings", {})
                # An omitted override uses the saved binding. Zero explicitly
                # follows the preceding color, including on comparison plates.
                raised = data.get("relief_id", bindings.get("relief", 0))
                crest = data.get("crest_id", bindings.get("crest", 0))
                for selected in (raised, crest):
                    if type(selected) is not int or (selected and selected not in rows):
                        raise ValueError("Choose an available surface filament.")
                raised = raised or key
                crest = crest or raised
                if raised != key or crest != key:
                    tile["accents"] = {"relief": snapshot(raised), "crest": snapshot(crest)}
            size = size_options(data, shape, recipe["layer"], minimum_height=.05)
            if "sample_layers" in size:
                size["sample_height_mm"] = round(size["sample_layers"] * recipe["layer"], 6)
            tile.update(size)
            if shape != "tile":  # Preserve the identity of existing flat samples.
                tile["shape"] = shape
            signature = json.dumps(tile, sort_keys=True, separators=(",", ":")).encode()
            tile["code"] = hashlib.sha256(signature).hexdigest()[:10].upper()
            tiles.append(tile)
    return tiles


def register(store, tiles):
    with closing(store.connect()) as db, db:
        for t in tiles:
            body = json.dumps(t, sort_keys=True)
            db.execute(
                "INSERT OR IGNORE INTO surface_tiles VALUES (?,?)", (t["code"], body)
            )
            if (
                db.execute(
                    "SELECT snapshot FROM surface_tiles WHERE code=?", (t["code"],)
                ).fetchone()[0]
                != body
            ):
                raise Conflict("Tile identifier collision.")


def samples(store, item):
    with closing(store.connect()) as db:
        tiles = [
            json.loads(r[0])
            for r in db.execute(
                "SELECT snapshot FROM surface_tiles WHERE json_extract(snapshot,'$.profile.id')=? ORDER BY rowid DESC",
                (item,),
            )
        ]
        for t in tiles:
            t["results"] = [
                dict(r)
                for r in db.execute(
                    "SELECT id,created,notes,favorite,photo IS NOT NULL AS has_photo FROM surface_results WHERE code=? ORDER BY id DESC",
                    (t["code"],),
                )
            ]
        return tiles


def observe(store, code, data, *, connection=None):
    notes = string(data.get("notes", ""), 2000, "Print notes")
    photo = decode_photo(data.get("photo"))
    favorite = data.get("favorite", False)
    if type(favorite) is not bool or not (notes or photo or favorite):
        raise ValueError("Add a print note, photo or favorite.")
    with store.transaction(connection) as db:
        if not db.execute(
            "SELECT 1 FROM surface_tiles WHERE code=?", (code,)
        ).fetchone():
            raise Missing()
        created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        result = db.execute(
            "INSERT INTO surface_results(code,created,notes,favorite,photo) VALUES(?,?,?,?,?)",
            (code, created, notes, favorite, photo),
        )
        return {
            "id": result.lastrowid,
            "code": code,
            "created": created,
            "favorite": favorite,
            "notes": notes,
            "has_photo": bool(photo),
        }


def photo(store, item):
    with closing(store.connect()) as db:
        row = db.execute(
            "SELECT photo FROM surface_results WHERE id=?", (item,)
        ).fetchone()
        if not row or not row[0]:
            raise Missing()
        return row[0]
