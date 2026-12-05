"""Immutable FDM surface recipes, prepared tile identities and physical print observations."""
import hashlib
import json
import math
from contextlib import closing
from datetime import datetime, timezone

from .store import Conflict, Missing, decode_photo

TYPES = ("smooth", "bumps", "stipple", "ribs", "knurl")
STARTERS = (
    ("Smooth Show Face", "smooth", 0, 2, 0, "A plain face for comparing sheen and layer finish."),
    ("Fine Bump", "bumps", .32, 1.8, 0, "Closely spaced rounded dots for a lightly textured face."),
    ("Coarse Bump", "bumps", .68, 3.4, 0, "Larger rounded dots with room between them."),
    ("Matte Stipple", "stipple", .42, 1.9, 0, "An irregular field of pebbles with a repeatable seed."),
    ("Ribbed Grip", "ribs", .60, 2.4, 0, "Parallel rounded ribs for a directional grip."),
    ("Diamond Knurl", "knurl", .72, 3.6, 45, "Crossing diagonal grooves define a field of diamond peaks."),
)


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS surface_revisions (
        profile_id INTEGER, revision INTEGER, body TEXT NOT NULL,
        PRIMARY KEY(profile_id, revision))""")
    db.execute("""CREATE TABLE IF NOT EXISTS surface_tiles (
        code TEXT PRIMARY KEY, snapshot TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS surface_results (
        id INTEGER PRIMARY KEY, code TEXT NOT NULL REFERENCES surface_tiles(code),
        created TEXT NOT NULL, notes TEXT NOT NULL, favorite INTEGER NOT NULL, photo BLOB)""")
    for i, (name, kind, height, pitch, angle, description) in enumerate(STARTERS, 1):
        fields = dict(name=name, kind=kind, height=height, pitch=pitch, angle=angle, seed=17,
                      description=description, notes="", nozzle=.4, layer=.16, wall=1.2, process="FDM")
        db.execute("INSERT OR IGNORE INTO surface_revisions VALUES (?,1,?)", (i, json.dumps(fields)))


def number(value, low, high, label):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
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
    return dict(name=name, kind=kind, process="FDM",
                height=0 if kind == "smooth" else number(data.get("height"), .12, 1.8, "Relief"),
                pitch=number(data.get("pitch", 2.4), 1.2, 10, "Pitch"),
                angle=number(data.get("angle", 0), -180, 180, "Angle"), seed=seed,
                description=string(data.get("description", ""), 800, "Description"),
                notes=string(data.get("notes", ""), 1600, "Notes"),
                layer=number(data.get("layer", .16), .05, .6, "Suggested layer height"),
                nozzle=number(data.get("nozzle", .4), .2, 1.2, "Suggested nozzle"),
                wall=number(data.get("wall", 1.2), .4, 6, "Suggested minimum wall"))


def profile(row):
    if not row:
        raise Missing()
    return dict(json.loads(row["body"]), id=row["profile_id"], revision=row["revision"])


def profiles(store):
    with closing(store.connect()) as db:
        return [profile(r) for r in db.execute("""SELECT r.* FROM surface_revisions r
            JOIN (SELECT profile_id,MAX(revision) AS revision FROM surface_revisions GROUP BY profile_id)
            USING(profile_id,revision) ORDER BY profile_id""")]


def read(store, item, revision=None):
    with closing(store.connect()) as db:
        return profile(db.execute("""SELECT * FROM surface_revisions WHERE profile_id=?
            AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1""", (item, revision, revision)).fetchone())


def save(store, data, item=None):
    body = validated(data)
    with closing(store.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if item is None:
            item = db.execute("SELECT COALESCE(MAX(profile_id),0)+1 FROM surface_revisions").fetchone()[0]
            revision = 1
        else:
            previous = profile(db.execute("SELECT * FROM surface_revisions WHERE profile_id=? ORDER BY revision DESC LIMIT 1", (item,)).fetchone())
            if data.get("revision") != previous["revision"]:
                raise Conflict("This profile changed. Reopen it before saving.")
            if all(previous[k] == v for k, v in body.items()):
                return previous
            revision = previous["revision"] + 1
        db.execute("INSERT INTO surface_revisions VALUES (?,?,?)", (item, revision, json.dumps(body)))
        return dict(body, id=item, revision=revision)


def plan(store, data):
    item, revision = data.get("id"), data.get("revision")
    if type(item) is not int or type(revision) is not int:
        raise ValueError("Choose a saved profile and revision.")
    recipe = read(store, item, revision)
    ids = data.get("filaments")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 3 or any(type(i) is not int for i in ids) or len(set(ids)) != len(ids):
        raise ValueError("Choose one to three distinct library filaments.")
    rows = {r["id"]: r for r in store.list("filaments")}
    if any(i not in rows for i in ids):
        raise ValueError("A selected filament is missing from the library.")
    mode = data.get("mode", "single")
    if mode not in ("single", "relief", "filaments") or (mode != "filaments" and len(ids) != 1):
        raise ValueError("Choose a valid comparison and filament count.")
    heights = [recipe["height"]]
    if mode == "relief":
        if recipe["kind"] == "smooth":
            raise ValueError("A smooth face has no relief to compare.")
        # Shift the series as a group at either limit, keeping three distinct printable levels.
        centre = max(.24, min(1.2, recipe["height"]))
        heights = sorted({round(centre * .5, 3), recipe["height"], round(centre * 1.5, 3)})
        if len(heights) < 3:
            heights = sorted({*heights, centre})
    tiles = []
    for key in ids:
        spool = {f: rows[key].get(f) for f in ("id", "name", "brand", "material", "material_id", "color")}
        for height in heights:
            tile = dict(generator=1, profile=recipe, filament=spool, height=height)
            signature = json.dumps(tile, sort_keys=True, separators=(",", ":")).encode()
            tile["code"] = hashlib.sha256(signature).hexdigest()[:10].upper()
            tiles.append(tile)
    return tiles


def register(store, tiles):
    with closing(store.connect()) as db, db:
        for t in tiles:
            body = json.dumps(t, sort_keys=True)
            db.execute("INSERT OR IGNORE INTO surface_tiles VALUES (?,?)", (t["code"], body))
            if db.execute("SELECT snapshot FROM surface_tiles WHERE code=?", (t["code"],)).fetchone()[0] != body:
                raise Conflict("Tile identifier collision.")


def samples(store, item):
    with closing(store.connect()) as db:
        tiles = [json.loads(r[0]) for r in db.execute("SELECT snapshot FROM surface_tiles WHERE json_extract(snapshot,'$.profile.id')=? ORDER BY rowid DESC", (item,))]
        for t in tiles:
            t["results"] = [dict(r) for r in db.execute("SELECT id,created,notes,favorite,photo IS NOT NULL AS has_photo FROM surface_results WHERE code=? ORDER BY id DESC", (t["code"],))]
        return tiles


def observe(store, code, data):
    notes = string(data.get("notes", ""), 2000, "Print notes")
    photo = decode_photo(data.get("photo"))
    favorite = data.get("favorite", False)
    if type(favorite) is not bool or not (notes or photo or favorite):
        raise ValueError("Add a print note, photo or favorite.")
    with closing(store.connect()) as db, db:
        if not db.execute("SELECT 1 FROM surface_tiles WHERE code=?", (code,)).fetchone():
            raise Missing()
        created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        result = db.execute("INSERT INTO surface_results(code,created,notes,favorite,photo) VALUES(?,?,?,?,?)",
                            (code, created, notes, favorite, photo))
        return dict(id=result.lastrowid, code=code, created=created, favorite=favorite, notes=notes, has_photo=bool(photo))


def photo(store, item):
    with closing(store.connect()) as db:
        row = db.execute("SELECT photo FROM surface_results WHERE id=?", (item,)).fetchone()
        if not row or not row[0]:
            raise Missing()
        return row[0]
