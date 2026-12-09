"""Named groups of editable designs with shared, typed native parameters."""

import copy
import json
import math
import re

from . import surface_library
from .store import Conflict, Missing

TARGETS = {"cut": "length", "region_filament": "filament", "region_surface": "surface"}


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS design_collections(
        id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, name TEXT NOT NULL, variables TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS design_collection_members(
        collection_id INTEGER NOT NULL REFERENCES design_collections(id) ON DELETE CASCADE,
        design_id INTEGER NOT NULL REFERENCES object_designs(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, PRIMARY KEY(collection_id, design_id))""")
    db.execute("""CREATE INDEX IF NOT EXISTS design_collections_for_member
        ON design_collection_members(design_id)""")
    db.execute("""CREATE TABLE IF NOT EXISTS design_collection_bindings(
        collection_id INTEGER NOT NULL, design_id INTEGER NOT NULL, target TEXT NOT NULL,
        idx INTEGER NOT NULL, variable TEXT NOT NULL, position INTEGER NOT NULL,
        PRIMARY KEY(design_id,target,idx), FOREIGN KEY(collection_id,design_id)
        REFERENCES design_collection_members(collection_id,design_id) ON DELETE CASCADE)""")
    # Removing a saved study (including Explore's revert) changes the collection.
    db.execute("""CREATE TRIGGER IF NOT EXISTS collection_unlink_design BEFORE DELETE ON object_designs BEGIN
        UPDATE design_collections SET revision=revision+1 WHERE id IN
        (SELECT collection_id FROM design_collection_members WHERE design_id=OLD.id);
    END""")


def read(db, item):
    row = db.execute("SELECT id,revision,name,variables FROM design_collections WHERE id=?", (item,)).fetchone()
    if row is None:
        raise Missing()
    members = [r[0] for r in db.execute(
        "SELECT design_id FROM design_collection_members WHERE collection_id=? ORDER BY position", (item,))]
    bindings = [dict(r) for r in db.execute("""
        SELECT design_id,variable,target,idx AS 'index' FROM design_collection_bindings
        WHERE collection_id=? ORDER BY position""", (item,))]
    return {**dict(row), "members": members, "variables": json.loads(row["variables"]), "bindings": bindings}


def all_collections(db):
    return [read(db, row[0]) for row in db.execute("SELECT id FROM design_collections ORDER BY id")]


def named(value, label):
    text = surface_library.string(value, 80, label).strip()
    if not text:
        raise ValueError(f"Enter a {label.lower()}.")
    return text


def rows(data, key, maximum):
    values = data.get(key, [])
    if not isinstance(values, list) or len(values) > maximum:
        raise ValueError(f"Use a list of up to {maximum} {key}.")
    return values


def variables(db, data):
    result = {}
    for row in rows(data, "variables", 96):
        if not isinstance(row, dict):
            raise ValueError("Each shared variable needs a key, name, type, and value.")
        key, kind, value = (row.get(k) for k in ("key", "type", "value"))
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key) or key in result:
            raise ValueError("Give each shared variable a unique key.")
        if kind == "length":
            if type(value) not in (int, float) or not 0 < value <= 150 or not math.isfinite(value):
                raise ValueError("Choose a shared length above zero and up to 150 mm.")
        elif kind == "filament":
            if type(value) is not int or not 0 <= value < 10**18 or (value and not db.execute(
                "SELECT 1 FROM records WHERE kind='filaments' AND id=?", (value,)
            ).fetchone()):
                raise ValueError("Choose an owned filament or Unassigned.")
        elif kind == "surface":
            if value != "":
                if not isinstance(value, str) or not re.fullmatch(r"[1-9]\d{0,8}@[1-9]\d{0,8}", value):
                    raise ValueError("Choose a saved surface revision or Smooth.")
                profile = db.execute("SELECT body FROM surface_revisions WHERE profile_id=? AND revision=?",
                                     tuple(map(int, value.split("@")))).fetchone()
                if not profile or json.loads(profile[0])["kind"] == "layered_check":
                    raise ValueError("Choose an available relief surface revision.")
        else:
            raise ValueError("Choose a length, filament, or surface variable.")
        result[key] = dict(key=key, name=named(row.get("name"), "Variable name"), type=kind, value=value)
    return result


def decode_bindings(db, data, members, values, item):
    result, targets = [], set()
    for row in rows(data, "bindings", 512):
        if not isinstance(row, dict):
            raise ValueError("Each binding needs a member, variable and target.")
        member, key, target, index = (row.get(k) for k in ("design_id", "variable", "target", "index"))
        if type(member) is not int or member not in members:
            raise ValueError("Bind parameters to a saved member of this collection.")
        if (not isinstance(key, str) or key not in values or not isinstance(target, str)
                or TARGETS.get(target) != values[key]["type"]):
            raise ValueError("Choose a shared variable of the same type as the target.")
        if type(index) is not int or not 0 <= index < 96:
            raise ValueError("Choose an existing band boundary or region.")
        slot = member, target, index
        if slot in targets:
            raise ValueError("Each target can use only one shared variable.")
        other = db.execute("""SELECT c.name FROM design_collection_bindings b JOIN design_collections c
            ON c.id=b.collection_id WHERE b.design_id=? AND b.target=? AND b.idx=? AND c.id<>?""",
                           (*slot, item or 0)).fetchone()
        if other:
            raise Conflict(f'That target is already linked to “{other[0]}”. Unlink it there first.')
        targets.add(slot)
        result.append(dict(design_id=member, target=target, index=index, variable=key))
    return result


def set_value(doc, binding, value):
    i, target = binding["index"], binding["target"]
    if target == "cut":
        if i >= len(doc.get("cuts", [])):
            raise ValueError("The linked height boundary is missing.")
        doc["cuts"][i] = value
        return
    if i >= len(doc.get("regions", [])):
        raise ValueError("The linked region is missing.")
    region = doc["regions"][i]
    if target == "region_filament":
        if region.get("pattern") or region.get("surface_inks"):
            raise ValueError("Choose Solid filament and turn off surface filaments for the linked region.")
        counts = doc.get("band_sectors", [doc.get("sectors", 1)] * (len(doc.get("cuts", [])) + 1))
        repeats, offset = doc.get("band_repeats", []), 0
        for band, n in enumerate(counts):
            offset += n
            if i < offset:
                if band < len(repeats) and repeats[band]:
                    raise ValueError("Turn off repeating colors on the linked region’s band.")
                break
        region["filament"] = value
    elif region.get("surface", "") != value:
        region["surface"] = value
        region.pop("surface_settings", None)
        if not value:
            region["surface_inks"] = False


def field(doc, binding):
    i = binding["index"]
    if binding["target"] == "cut":
        return doc["cuts"][i]
    key = binding["target"].removeprefix("region_")
    return doc["regions"][i].get(key, 0 if key == "filament" else "")


def resolved_member(db, data, *, check=False):
    """Render stale local drafts with current links. Reject overwriting a link on a direct save."""
    item = data.get("id")
    if type(item) is not int or not 0 < item < 10**18:
        return data
    links = list(db.execute("""SELECT b.target,b.idx AS 'index',v.value AS definition,c.name FROM
        design_collection_bindings b JOIN design_collections c ON c.id=b.collection_id
        JOIN json_each(c.variables) v ON json_extract(v.value,'$.key')=b.variable
        WHERE b.design_id=? ORDER BY b.position""", (item,)))
    if not links:
        return data
    result = copy.deepcopy(data)
    for row in links:
        var = json.loads(row["definition"])
        try:
            set_value(result, row, var["value"])
            if check and field(data, row) != var["value"]:
                raise ValueError("Edit the shared value or unlink this target first.")
        except (ValueError, IndexError, KeyError, TypeError) as exc:
            raise Conflict(f'{row["name"]} / {var["name"]}: {exc}') from exc
    return result


def save(store, data, item=None):
    from . import object_design

    name = named(data.get("name"), "Collection name")
    members = rows(data, "members", 96)
    if any(type(i) is not int or not 0 < i < 10**18 for i in members) or len(set(members)) != len(members):
        raise ValueError("Choose each saved design once.")
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        if item is not None:
            old = read(db, item)
            if type(data.get("revision")) is not int or old["revision"] != data["revision"]:
                raise Conflict("This collection changed. Reopen it before editing.")
        values = variables(db, data)
        bindings = decode_bindings(db, data, members, values, item)
        for design_id in members:
            try:
                source = object_design.document(db, design_id)
            except Missing:
                raise ValueError("One of the selected designs no longer exists.") from None
            links = [b for b in bindings if b["design_id"] == design_id]
            if not links:
                continue
            candidate = copy.deepcopy(source)
            try:
                for b in links:
                    set_value(candidate, b, values[b["variable"]]["value"])
                if candidate == source:
                    continue
                normalized, *_ = object_design.validated(store, candidate)
                for b in links:
                    if field(normalized, b) != values[b["variable"]]["value"]:
                        raise ValueError(f'{values[b["variable"]]["name"]} must fall on a printable layer boundary.')
            except (ValueError, Conflict, Missing) as exc:
                raise ValueError(f'{source["name"]}: {exc or "A linked resource is unavailable."}') from exc
            previous = {k: v for k, v in source.items() if k not in ("id", "revision")}
            if normalized != previous:
                db.execute("UPDATE object_designs SET body=?,revision=revision+1 WHERE id=?",
                           (json.dumps(normalized), design_id))
        payload = json.dumps(list(values.values()))
        if item is None:
            item = db.execute("INSERT INTO design_collections(revision,name,variables) VALUES(1,?,?)",
                              (name, payload)).lastrowid
        else:
            db.execute("UPDATE design_collections SET name=?,variables=?,revision=revision+1 WHERE id=?",
                       (name, payload, item))
            db.execute("DELETE FROM design_collection_members WHERE collection_id=?", (item,))
        db.executemany("INSERT INTO design_collection_members VALUES(?,?,?)",
                       [(item, member, i) for i, member in enumerate(members)])
        db.executemany("INSERT INTO design_collection_bindings VALUES(?,?,?,?,?,?)", [
            (item, b["design_id"], b["target"], b["index"], b["variable"], i) for i, b in enumerate(bindings)])
        return read(db, item)


def route(handler, parts, method):
    store = handler.server.store
    if not parts:
        if method == "GET":
            with store.transaction(begin="BEGIN") as db:
                result = all_collections(db)
            return handler.reply(200, {"collections": result})
        if method == "POST":
            return handler.reply(201, save(store, handler.body()))
    if len(parts) == 1 and re.fullmatch(r"[1-9]\d{0,17}", parts[0]):
        item = int(parts[0])
        if method == "GET":
            with store.transaction(begin="BEGIN") as db:
                result = read(db, item)
            return handler.reply(200, result)
        if method == "PUT":
            return handler.reply(200, save(store, handler.body(), item))
    raise Missing()
