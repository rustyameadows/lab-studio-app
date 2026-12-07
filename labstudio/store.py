"""Studio records and optimistic concurrency, shared by the local API clients."""

import base64
import binascii
import colorsys
import json
import os
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from .catalog import (
    MATERIAL_ALIASES,
    MATERIALS,
    PROFILES,
    packaging_fields,
    resolve_legacy_carrier,
)
from .custom_swatches import import_stl, is_custom
from .markings import marking_fields, marking_placement
from .sync import initialize_sync

KINDS = ("filaments", "devices", "preferences", "palettes", "parts")
FIELDS = {
    "parts": ("name", "category", "specification", "material", "kit", "location", "notes"),
    "palettes": ("name", "focus", "notes"),
    "filaments": (
        "name",
        "material",
        "brand",
        "finish",
        "color",
        "location",
        "code",
        "url",
        "notes",
    ),
    "devices": ("name", "model", "location", "notes"),
    "preferences": ("name", "category", "material", "printer", "notes"),
}
CATEGORIES = ("Slicer", "Supports", "Material", "Other")
SWATCH_STYLES = ("medallion", "viewfinder", "tile", "capsule")


class Missing(Exception):
    pass


class Conflict(Exception):
    pass


class StudioChanged(Conflict):
    pass


def valid_revision(value):
    return type(value) is int and 0 <= value < 2**63


def default_database():
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return base / "lab-studio-app" / "studio.sqlite3"


def color_family(color):
    r, g, b = (int(color[i : i + 2], 16) / 255 for i in (1, 3, 5))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    if l < 0.08:
        return "black"
    if l > 0.94:
        return "white"
    if s < 0.13:
        return "gray grey silver"
    hue = h * 360
    if hue < 42 and l < 0.36 and hue > 8:
        return "brown"
    if (hue < 20 or hue > 310) and l > 0.68:
        return "pink"
    for limit, family in [
        (15, "red"),
        (45, "orange"),
        (68, "yellow"),
        (160, "green"),
        (190, "teal cyan"),
        (258, "blue"),
        (300, "purple"),
        (345, "pink"),
    ]:
        if hue < limit:
            return family
    return "red"


def matches(row, query, material=""):
    if material and row.get("material", "").casefold() != material.casefold():
        return False
    words = [
        str(row.get(key, ""))
        for key in (
            "name",
            "material",
            "brand",
            "finish",
            "location",
            "code",
            "color",
            "model",
            "category",
            "printer",
            "notes",
        )
    ]
    if row.get("material_id") in MATERIALS:
        material_line = MATERIALS[row["material_id"]]
        words.extend((material_line["maker"], material_line["name"]))
    if row.get("profile_id") in PROFILES:
        profile = PROFILES[row["profile_id"]]
        words.extend((profile["maker"], profile["name"], profile["format"]))
    if row.get("diameter_mm"):
        words.append(str(row["diameter_mm"]) + " mm")
    if "color" in row:
        words.append(color_family(row["color"]))
    for member in row.get("members", []):
        words.extend(
            [
                member["name"],
                member["material"],
                member["brand"],
                member["role"],
                color_family(member["color"]),
            ]
        )
    words.append(row.get("focus", ""))
    haystack = " ".join(words).casefold()
    return all(token in haystack for token in query.casefold().split())


def part_terms(text):
    # M3x8, M3 × 8 and M3 x 8 share a spelling in search. Keep M30,
    # fractional inches and thread pitches distinct from smaller dimensions.
    text = re.sub(r"(?<=\d)\s*[x×]\s*(?=\d)", " ", text.casefold())
    text = re.sub(r"(?<=\d)mm\b", " mm", text)
    return re.findall(r"[^\W_]+(?:[./-][^\W_]+)*", text)


def matches_part(row, terms):
    words = part_terms(" ".join(row[field] for field in FIELDS["parts"]))
    return all(any(word.startswith(term) for word in words) if term.isalpha()
               else term in words for term in terms)


def validate(kind, data):
    if kind not in KINDS or not isinstance(data, dict):
        raise ValueError("Expected a studio record.")
    row = {}
    for field in FIELDS[kind]:
        value = data.get(field, "")
        limit = 2000 if field in ("notes", "url") else 120
        if not isinstance(value, str) or len(value) > limit:
            raise ValueError(f"Check the {field} field (maximum {limit} characters).")
        row[field] = value.strip()
    required = {
        "filaments": ("name", "material"),
        "devices": ("name", "model"),
        "palettes": ("name", "focus"),
        "parts": ("name",),
        "preferences": ("name", "category") if data.get("print_profile") else ("name", "notes", "category"),
    }[kind]
    for field in required:
        if not row[field]:
            raise ValueError(f"Enter a {field}.")
    if kind == "parts":
        row["category"] = row["category"] or "Other"
        quantity = data.get("quantity")
        if quantity is not None and (type(quantity) is not int or not 0 <= quantity <= 2**53 - 1):
            raise ValueError("Enter a nonnegative whole quantity within the supported range, or leave it blank if uncounted.")
        row["quantity"] = quantity
    if kind == "palettes" and row["focus"] not in (
        "Color",
        "Material",
        "Color & material",
    ):
        raise ValueError("Choose a palette type.")
    if kind == "preferences" and row["category"] not in CATEGORIES:
        raise ValueError("Choose a preference category.")
    if kind == "preferences" and "print_profile" in data:
        from .print_profiles import validate_profile
        row["print_profile"] = validate_profile(data["print_profile"])
    if kind == "devices":
        row["brand"] = "Bambu Lab"
    if kind == "filaments":
        row.update(packaging_fields(data))
        row["color"] = row["color"] or "#888888"
        if not re.fullmatch(r"#[a-fA-F0-9]{6}", row["color"]):
            raise ValueError("Choose a valid display color.")
        if row["url"]:
            parts = urlsplit(row["url"])
            if (
                parts.scheme not in ("https", "http")
                or not parts.hostname
                or parts.username
                or parts.password
            ):
                raise ValueError(
                    "Enter a product URL beginning with https:// or http://."
                )
        grams = data.get("grams")
        if grams is not None and (type(grams) is not int or not 0 <= grams <= 100000):
            raise ValueError("Remaining grams must be a whole number from 0 to 100000.")
        row["grams"] = grams
        row["swatched"] = data.get("swatched", False)
        if type(row["swatched"]) is not bool:
            raise ValueError("Choose a valid swatch status.")
    return row


def decode_photo(value):
    if value is None:
        return None
    if not isinstance(value, str) or not value.startswith("data:image/jpeg;base64,"):
        raise ValueError("Use a JPEG photo.")
    try:
        photo = base64.b64decode(value.split(",", 1)[1], validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("Invalid photo data.") from None
    if (
        not photo.startswith(b"\xff\xd8\xff")
        or not photo.endswith(b"\xff\xd9")
        or len(photo) > 900_000
    ):
        raise ValueError("Use a JPEG smaller than 900 KB.")
    return photo


def stored_fields(body):
    fields = json.loads(body)
    if fields.get("material_id") in MATERIAL_ALIASES:
        fields["material_id"] = MATERIAL_ALIASES[fields["material_id"]]
    return resolve_legacy_carrier(fields)


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("BEGIN IMMEDIATE")
            from .surface_library import initialize
            initialize(db)
            from .object_design import initialize as initialize_design
            initialize_design(db)
            db.execute("""CREATE TABLE IF NOT EXISTS records (
                id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, version INTEGER NOT NULL,
                updated TEXT NOT NULL, body TEXT NOT NULL, photo BLOB)""")

            from .print_jobs import init as init_print_jobs
            init_print_jobs(db)
            db.execute("""CREATE TABLE IF NOT EXISTS palette_members (
                palette_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
                position INTEGER NOT NULL,
                spool_id INTEGER NOT NULL REFERENCES records(id) ON DELETE RESTRICT,
                role TEXT NOT NULL, parts INTEGER NOT NULL,
                PRIMARY KEY(palette_id, position), UNIQUE(palette_id, spool_id))""")
            db.execute("""CREATE TABLE IF NOT EXISTS device_loads (
                device_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
                slot TEXT NOT NULL,
                filament_id INTEGER NOT NULL REFERENCES records(id) ON DELETE RESTRICT,
                PRIMARY KEY(device_id, slot))""")
            db.execute("""CREATE TABLE IF NOT EXISTS ams_confirmations (
                device_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE, slot TEXT NOT NULL,
                filament_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE, observation TEXT NOT NULL,
                PRIMARY KEY(device_id, slot))""")
            db.execute("""CREATE TABLE IF NOT EXISTS filament_prints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filament_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
                name TEXT NOT NULL, printed_on TEXT NOT NULL, photo BLOB)""")
            db.execute("""CREATE INDEX IF NOT EXISTS prints_by_filament
                ON filament_prints(filament_id, printed_on DESC, id DESC)""")

            db.execute("""CREATE TABLE IF NOT EXISTS stand_style (
                id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL, version INTEGER NOT NULL)""")
            db.execute("INSERT OR IGNORE INTO stand_style VALUES(1, '{}', 1)")
            db.execute("""CREATE TABLE IF NOT EXISTS custom_swatches (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, width REAL NOT NULL, depth REAL NOT NULL,
                thickness REAL NOT NULL, mesh BLOB NOT NULL)""")
            custom_columns = {r[1] for r in db.execute("PRAGMA table_info(custom_swatches)")}
            if "mark_areas" not in custom_columns:
                db.execute("ALTER TABLE custom_swatches ADD COLUMN mark_areas TEXT NOT NULL DEFAULT '{}'")
                db.execute("ALTER TABLE custom_swatches ADD COLUMN version INTEGER NOT NULL DEFAULT 1")
            db.execute("""CREATE TABLE IF NOT EXISTS swatch_style (
                id INTEGER PRIMARY KEY CHECK(id=1), style TEXT NOT NULL, label INTEGER NOT NULL,
                sticker INTEGER NOT NULL, version INTEGER NOT NULL)""")
            columns = {col[1] for col in db.execute("PRAGMA table_info(swatch_style)")}
            if "mark_face" not in columns:
                db.execute("ALTER TABLE swatch_style ADD COLUMN mark_face TEXT NOT NULL DEFAULT 'front'")
                db.execute("ALTER TABLE swatch_style ADD COLUMN mark_relief TEXT NOT NULL DEFAULT 'raised'")
                # Existing imported models printed as authored, even with hidden fields set.
                if "fields" in columns:
                    db.execute("UPDATE swatch_style SET fields='[]', label=0, version=version+1 WHERE style LIKE 'custom-%'")
            if "fields" not in columns:
                db.execute("ALTER TABLE swatch_style ADD COLUMN fields TEXT")
            if "separate_text" not in columns:
                db.execute("ALTER TABLE swatch_style ADD COLUMN separate_text INTEGER NOT NULL DEFAULT 0")
                db.execute("ALTER TABLE swatch_style ADD COLUMN text_filament_id INTEGER REFERENCES records(id) ON DELETE SET NULL")
            db.execute("INSERT OR IGNORE INTO swatch_style(id,style,label,sticker,version) VALUES (1, 'medallion', 1, 0, 1)")
            initialize_sync(db)

    @staticmethod
    def _custom_row(row):
        return {**row, "mark_areas":json.loads(row["mark_areas"])}

    def custom_swatches(self, *, connection=None):
        with self.transaction(connection) as db:
            return [self._custom_row(row) for row in db.execute(
                "SELECT id,name,width,depth,thickness,mark_areas,version FROM custom_swatches ORDER BY name COLLATE NOCASE,id")]

    def register_custom_swatch(self, data):
        from .custom_swatches import template_areas, validate_areas
        values = import_stl(data)
        areas = None
        if "template" in data or "mark_areas" in data:
            raw = template_areas(data["template"]) if "template" in data else data["mark_areas"]
            areas = validate_areas(raw, values[2:4])
        with closing(self.connect()) as db, db:
            db.execute("INSERT OR IGNORE INTO custom_swatches(id,name,width,depth,thickness,mesh) VALUES(?,?,?,?,?,?)", values)
            change = {}
            if areas is not None:
                encoded = json.dumps(areas,sort_keys=True)
                updated = db.execute("UPDATE custom_swatches SET mark_areas=?, version=version+1 WHERE id=? AND mark_areas!=?",
                                     (encoded, values[0], encoded))
                if updated.rowcount:
                    house = self._saved_style(db)
                    if house["style"] == values[0]:
                        if house["fields"]:
                            from .marking_mesh import marking_box
                            area = areas.get(house["mark_face"])
                            marking_box(values[-1], house["mark_face"], house["mark_relief"], tuple(area) if area else None)
                        db.execute("UPDATE swatch_style SET version=version+1 WHERE id=1")
                        change["previous_style_version"] = house["version"]
            row = db.execute("SELECT id,name,width,depth,thickness,mark_areas,version FROM custom_swatches WHERE id=?",
                             (values[0],)).fetchone()
            return {**self._custom_row(row), **change}

    def custom_swatch(self, style, *, connection=None):
        with self.transaction(connection) as db:
            row = db.execute("SELECT * FROM custom_swatches WHERE id=?", (style,)).fetchone()
            if row is None:
                raise ValueError("This custom swatch is unavailable in this studio.")
            return self._custom_row(row)

    def stand_style(self, *, connection=None):
        from dataclasses import asdict
        from .stands import STAND_CAPACITIES, StandSettings
        with self.transaction(connection) as db:
            body, version = db.execute("SELECT body,version FROM stand_style WHERE id=1").fetchone()
        values = json.loads(body)
        if values.get("layout") == "radial" and values.get("count") not in STAND_CAPACITIES:
            # Older studios allowed any capacity. Preserve room for all their swatches.
            values["count"] = next(n for n in STAND_CAPACITIES if n >= values.get("count", 8))
        return {**asdict(StandSettings.parse(values)), "version": version}

    def save_stand_style(self, data):
        from dataclasses import asdict
        from .stands import StandSettings
        data = dict(data)
        version = data.pop("version", None)
        if not valid_revision(version):
            raise ValueError("The stand settings revision is required.")
        settings = asdict(StandSettings.parse(data))
        with closing(self.connect()) as db, db:
            changed = db.execute("UPDATE stand_style SET body=?,version=version+1 WHERE id=1 AND version=?",
                                 (json.dumps(settings), version))
            if not changed.rowcount:
                raise Conflict("Stand settings changed. Reopen the maker to see the latest version.")
        return {**settings, "version": version + 1}

    def swatch_style(self, *, connection=None):
        with self.transaction(connection) as db:
            return self._saved_style(db)

    @staticmethod
    def _saved_style(db):
        row = dict(db.execute("""SELECT style,label,sticker,version,fields,mark_face,mark_relief,
            CASE WHEN separate_text THEN COALESCE(text_filament_id, 'slicer') ELSE 'same' END AS text_filament
            FROM swatch_style WHERE id=1""").fetchone())
        row["fields"] = json.loads(row["fields"]) if row["fields"] is not None else (["id"] if row["label"] else [])
        return {**row, "label": bool(row["label"]), "sticker": bool(row["sticker"])}

    def save_swatch_style(self, data):
        style, sticker, version = (data.get(k) for k in ("style", "sticker", "version"))
        fields = marking_fields(data)
        label = bool(fields)
        if not is_custom(style) and style not in SWATCH_STYLES:
            raise ValueError("Choose a swatch shape.")
        if type(sticker) is not bool:
            raise ValueError("Choose a swatch shape and valid marking options.")
        if not valid_revision(version):
            raise ValueError("The swatch style revision is required.")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            face, relief = marking_placement({**self._saved_style(db), **data})
            if is_custom(style):
                row = db.execute("SELECT mesh,mark_areas FROM custom_swatches WHERE id=?", (style,)).fetchone()
                if row is None:
                    raise ValueError("This custom swatch is unavailable in this studio.")
                if fields:
                    from .marking_mesh import marking_box
                    area = json.loads(row["mark_areas"]).get(face)
                    marking_box(row["mesh"], face, relief, tuple(area) if area else None)
            changed = db.execute("""UPDATE swatch_style SET style=?, label=?, sticker=?, fields=?, mark_face=?, mark_relief=?, version=version+1
                                 WHERE id=1 AND version=?""", (style, label, sticker, json.dumps(fields), face, relief, version))
            if not changed.rowcount:
                raise Conflict("The swatch style changed in another window. Reopen it to see the latest settings.")
            if "text_filament" in data:
                choice = data["text_filament"]
                if choice not in ("same", "slicer"):
                    if type(choice) is not int or not 0 < choice < 10**18 or not db.execute(
                        "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (choice,)
                    ).fetchone():
                        raise ValueError("Choose a text filament from the library.")
                db.execute("UPDATE swatch_style SET separate_text=?, text_filament_id=? WHERE id=1",
                           (choice != "same", choice if type(choice) is int else None))
            return self._saved_style(db)

    def connect(self):
        conn = sqlite3.connect(self.path, timeout=8)
        conn.execute("PRAGMA foreign_keys=ON")
        conn.row_factory = sqlite3.Row
        return conn

    @contextmanager
    def transaction(self, connection=None, *, begin=None):
        if connection is not None:
            yield connection
            return
        with closing(self.connect()) as db, db:
            if begin:
                db.execute(begin)
            yield db

    def list(self, kind, query="", material="", *, connection=None):
        with self.transaction(connection, begin="BEGIN") as db:
            rows = db.execute(
                """SELECT id, version, updated, body, photo IS NOT NULL AS has_photo
                                FROM records WHERE kind=? ORDER BY id""",
                (kind,),
            )
            result = [
                dict(
                    stored_fields(r["body"]),
                    id=r["id"],
                    version=r["version"],
                    updated=r["updated"],
                    has_photo=bool(r["has_photo"]),
                )
                for r in rows
            ]
            if kind == "devices":
                by_id = {r["id"]: r for r in result}
                for row in result:
                    row.setdefault("accessory", "")
                    row.setdefault("status", "")
                    row.setdefault("last_used", "")
                    row["loads"] = {}
                for device, slot, filament in db.execute("SELECT device_id, slot, filament_id FROM device_loads"):
                    by_id[device]["loads"][slot] = filament
            if kind == "palettes":
                by_id = {r["id"]: r for r in result}
                for r in result:
                    r["members"] = []
                for (
                    member
                ) in db.execute("""SELECT pm.*, r.body AS spool FROM palette_members pm
                        JOIN records r ON r.id=pm.spool_id ORDER BY pm.palette_id, pm.position"""):
                    spool = json.loads(member["spool"])
                    data = {k: spool[k] for k in ("name", "material", "brand", "color")}
                    by_id[member["palette_id"]]["members"].append(
                        dict(
                            data,
                            spool_id=member["spool_id"],
                            role=member["role"],
                            parts=member["parts"],
                        )
                    )
        if kind == "parts":
            if material:
                result = [r for r in result if r["material"].casefold() == material.casefold()]
            terms = part_terms(query)
            return [r for r in result if matches_part(r, terms)] if terms else result
        return [row for row in result if matches(row, query, material)]

    def photo(self, item, *, expected_version=None):
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT photo, version FROM records WHERE kind='filaments' AND id=?", (item,)
            ).fetchone()
            if row is None or row[0] is None:
                raise Missing()
            if expected_version is not None and row[1] != expected_version:
                raise Conflict("The filament changed. Open its current label photo.")
            return row[0]

    def list_prints(self, filament_id):
        with self.transaction(begin="BEGIN") as db:
            if not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (filament_id,)
            ).fetchone():
                raise Missing()
            return [
                {**dict(r), "has_photo": bool(r["has_photo"])}
                for r in db.execute(
                    """SELECT id, name, printed_on, photo IS NOT NULL AS has_photo
                   FROM filament_prints WHERE filament_id=? ORDER BY printed_on DESC, id DESC""",
                    (filament_id,),
                )
            ]

    def log_print(self, filament_id, data, *, connection=None):
        name = data.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
            raise ValueError("Enter a print name of up to 120 characters.")
        day = data.get("printed_on")
        try:
            if date.fromisoformat(day).isoformat() != day:
                raise ValueError()
        except (TypeError, ValueError):
            raise ValueError("Enter a valid print date.") from None
        photo = decode_photo(data.get("photo"))
        with self.transaction(connection) as db:
            cursor = db.execute(
                """INSERT INTO filament_prints(filament_id,name,printed_on,photo)
                   SELECT id,?,?,? FROM records WHERE id=? AND kind='filaments'""",
                (name.strip(), day, photo, filament_id),
            )
            if not cursor.rowcount:
                raise Missing()
            return {
                "id": cursor.lastrowid,
                "name": name.strip(),
                "printed_on": day,
                "has_photo": photo is not None,
            }

    def print_photo(self, filament_id, print_id):
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT photo FROM filament_prints WHERE filament_id=? AND id=?",
                (filament_id, print_id),
            ).fetchone()
            if row is None or row[0] is None:
                raise Missing()
            return row[0]

    def remove_print(self, filament_id, print_id):
        with closing(self.connect()) as db, db:
            if not db.execute(
                "DELETE FROM filament_prints WHERE filament_id=? AND id=?",
                (filament_id, print_id),
            ).rowcount:
                raise Missing()

    def save(self, kind, data, item=None, *, connection=None):
        row = validate(kind, data)
        photo = decode_photo(data.get("photo")) if kind == "filaments" else None
        updated = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with self.transaction(connection, begin="BEGIN IMMEDIATE") as db:
            if (
                kind == "filaments"
                and item is not None
                and not {"profile_id", "diameter_mm", "material_id"} <= data.keys()
            ):
                # Clients predating the catalog do not send packaging fields.
                old = db.execute(
                    "SELECT body FROM records WHERE kind=? AND id=?", (kind, item)
                ).fetchone()
                if old:
                    previous = stored_fields(old[0])
                    for field in ("profile_id", "diameter_mm", "material_id"):
                        if field not in data and field in previous:
                            row[field] = previous[field]
            if kind == "preferences" and item is not None and "print_profile" not in data:
                old = db.execute("SELECT body FROM records WHERE kind='preferences' AND id=?", (item,)).fetchone()
                if old and json.loads(old[0]).get("print_profile"):
                    row["print_profile"] = json.loads(old[0])["print_profile"]
            if kind == "filaments":
                resolve_legacy_carrier(row)
            if kind == "devices":
                old = db.execute("SELECT body FROM records WHERE kind='devices' AND id=?", (item,)).fetchone()
                previous = json.loads(old[0]) if old else {}
                accessory = data.get("accessory", previous.get("accessory", ""))
                if accessory not in ("", "ams-2-pro"):
                    raise ValueError("Choose a supported feeder.")
                row["accessory"] = accessory
                status = data.get("status", previous.get("status", ""))
                if status not in ("", "Ready", "Printing", "Paused", "Maintenance", "Offline"):
                    raise ValueError("Choose a recorded printer status.")
                last_used = data.get("last_used", previous.get("last_used", ""))
                if last_used != "":
                    try:
                        if date.fromisoformat(last_used).isoformat() != last_used:
                            raise ValueError()
                    except (TypeError, ValueError):
                        raise ValueError("Choose a valid last-used date.") from None
                row.update(status=status, last_used=last_used)
            body = json.dumps(row, ensure_ascii=False)
            if item is None:
                cursor = db.execute(
                    "INSERT INTO records(kind,version,updated,body,photo) VALUES(?,1,?,?,?)",
                    (kind, updated, body, photo),
                )
                item, version = cursor.lastrowid, 1
            else:
                version = data.get("version")
                if not valid_revision(version):
                    raise ValueError("The record revision is required.")
                cursor = db.execute(
                    """UPDATE records SET body=?,updated=?,version=version+1,
                    photo=CASE WHEN ? THEN ? ELSE photo END WHERE kind=? AND id=? AND version=?""",
                    (body, updated, "photo" in data, photo, kind, item, version),
                )
                self.check_change(db, cursor, kind, item)
                version += 1
            if kind == "devices":
                if not accessory:
                    db.execute("DELETE FROM device_loads WHERE device_id=? AND slot!='rear'", (item,))
                if "loads" in data:
                    self.replace_loads(db, item, data["loads"], accessory)
                db.execute("""DELETE FROM ams_confirmations WHERE device_id=? AND NOT EXISTS (
                    SELECT 1 FROM device_loads d WHERE d.device_id=ams_confirmations.device_id
                    AND d.slot=ams_confirmations.slot AND d.filament_id=ams_confirmations.filament_id)""", (item,))
                row["loads"] = dict(db.execute("SELECT slot, filament_id FROM device_loads WHERE device_id=?", (item,)))
            if kind == "palettes":
                self.replace_members(db, item, data.get("members"))
            has_photo = db.execute(
                "SELECT photo IS NOT NULL FROM records WHERE id=?", (item,)
            ).fetchone()[0]
        return dict(
            row, id=item, version=version, updated=updated, has_photo=bool(has_photo)
        )

    def ams_confirmations(self, device):
        with closing(self.connect()) as db:
            return {slot: (item, stamp) for slot, item, stamp in db.execute(
                "SELECT slot,filament_id,observation FROM ams_confirmations WHERE device_id=?", (device,))}

    def confirm_ams(self, device, slot, spool, stamp, version):
        if not valid_revision(version):
            raise ValueError("The printer revision is required.")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute("""UPDATE records SET version=version+1, updated=?
                WHERE id=? AND kind='devices' AND version=?""",
                (datetime.now(timezone.utc).isoformat(timespec="seconds"), device, version))
            self.check_change(db, cursor, "devices", device)
            db.execute("DELETE FROM device_loads WHERE device_id=? AND slot=?", (device,slot))
            db.execute("DELETE FROM ams_confirmations WHERE device_id=? AND slot=?", (device,slot))
            if spool is not None:
                if type(spool) is not int or not 0 < spool < 2**63 or not db.execute(
                    "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (spool,)).fetchone():
                    raise ValueError("Choose a filament from this library.")
                db.execute("INSERT INTO device_loads VALUES(?,?,?)", (device, slot, spool))
                db.execute("INSERT INTO ams_confirmations VALUES(?,?,?,?)", (device, slot, spool, stamp))

    @staticmethod
    def replace_loads(db, item, loads, accessory):
        slots = {"rear", "ams1", "ams2", "ams3", "ams4"} if accessory else {"rear"}
        if not isinstance(loads, dict) or not loads.keys() <= slots:
            raise ValueError("Choose slots on the configured printer or feeder.")
        db.execute("DELETE FROM device_loads WHERE device_id=?", (item,))
        for slot, filament in loads.items():
            if type(filament) is not int or not 0 < filament < 2**63 or not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (filament,)
            ).fetchone():
                raise ValueError("Choose an existing library filament for each loaded spool.")
            db.execute("INSERT INTO device_loads VALUES (?,?,?)", (item, slot, filament))

    @staticmethod
    def replace_members(db, item, members):
        if not isinstance(members, list) or not 2 <= len(members) <= 32:
            raise ValueError("Choose between 2 and 32 different spools.")
        db.execute("DELETE FROM palette_members WHERE palette_id=?", (item,))
        seen = set()
        for position, member in enumerate(members):
            if not isinstance(member, dict):
                raise ValueError("Choose a spool for each palette entry.")
            spool, role, parts = (
                member.get("spool_id"),
                member.get("role", ""),
                member.get("parts", 1),
            )
            if type(spool) is not int or not 0 < spool <= 2**63 - 1 or spool in seen:
                raise ValueError("Choose a different spool for each entry.")
            if type(parts) is not int or not 1 <= parts <= 99:
                raise ValueError("Relative parts must be whole numbers from 1 to 99.")
            if not isinstance(role, str) or len(role) > 120:
                raise ValueError("Keep each role within 120 characters.")
            if not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (spool,)
            ).fetchone():
                raise ValueError("One of these spools is no longer in the library.")
            seen.add(spool)
            db.execute(
                "INSERT INTO palette_members VALUES (?,?,?,?,?)",
                (item, position, spool, role.strip(), parts),
            )

    @staticmethod
    def check_change(db, cursor, kind, item):
        if cursor.rowcount:
            return
        if not db.execute(
            "SELECT 1 FROM records WHERE kind=? AND id=?", (kind, item)
        ).fetchone():
            raise Missing()
        raise Conflict(
            "This item changed in another window. Close and reopen it to edit the latest version."
        )

    def remove(self, kind, item, version, *, connection=None):
        if not valid_revision(version):
            raise ValueError("The record revision is required.")
        with self.transaction(connection, begin="BEGIN IMMEDIATE") as db:
            if kind == "filaments":
                db.execute("UPDATE swatch_style SET version=version+1 WHERE text_filament_id=?", (item,))
            try:
                cursor = db.execute(
                    "DELETE FROM records WHERE kind=? AND id=? AND version=?",
                    (kind, item, version),
                )
            except sqlite3.IntegrityError:
                if db.execute("SELECT 1 FROM device_loads WHERE filament_id=?", (item,)).fetchone():
                    raise Conflict("Unload this filament from its printer before deleting it.") from None
                raise Conflict(
                    "This spool belongs to a palette. Update that palette before deleting the spool."
                ) from None
            self.check_change(db, cursor, kind, item)
