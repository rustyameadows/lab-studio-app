"""Sync inbox and change notifications for one authoritative studio database."""

import hashlib
import json
from uuid import UUID, uuid4

CHANGE_LIMIT = 4096


def initialize_sync(db):
    db.execute("""CREATE TABLE IF NOT EXISTS sync_studio (
        id INTEGER PRIMARY KEY CHECK(id=1), studio_id TEXT NOT NULL)""")
    db.execute("INSERT OR IGNORE INTO sync_studio VALUES (1, ?)", (str(uuid4()),))
    db.execute("""CREATE TABLE IF NOT EXISTS sync_changes (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, collection TEXT NOT NULL,
        record_id TEXT NOT NULL, action TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS sync_receipts (
        operation_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, record TEXT NOT NULL)""")
    db.execute(f"""CREATE TRIGGER IF NOT EXISTS sync_prune_changes
        AFTER INSERT ON sync_changes BEGIN
            DELETE FROM sync_changes WHERE sequence <= NEW.sequence - {CHANGE_LIMIT};
        END""")

    # These triggers cover legacy HTTP/MCP writes, sync replay and FK cascades.
    # Related records may change their projection without a revision bump.
    for event, row in (("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")):
        action = "delete" if event == "DELETE" else "upsert"
        db.execute(f"""CREATE TRIGGER IF NOT EXISTS sync_records_{event}
            AFTER {event} ON records BEGIN
                INSERT INTO sync_changes (collection, record_id, action)
                VALUES ({row}.kind, {row}.id, '{action}');
            END""")
        for table, column, collection, change in (
            ("object_designs", "id", "design-documents", action),
            ("pattern_designs", "id", "pattern-designs", action),
            ("object_sources", "id", "object-libraries", action),
            ("design_imports", "key", "design-objects", action),
            ("custom_swatches", "id", "custom-swatches", action),
            ("filament_prints", "filament_id", "filament-prints", "invalidate"),
            ("stand_style", "id", "stand-style", action),
            ("swatch_style", "id", "swatch-style", action),
        ):
            db.execute(f"""CREATE TRIGGER IF NOT EXISTS sync_{table}_{event}
                AFTER {event} ON {table} BEGIN
                    INSERT INTO sync_changes (collection, record_id, action)
                    VALUES ('{collection}', {row}.{column}, '{change}');
                END""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS sync_filament_palettes
        AFTER UPDATE OF body ON records WHEN NEW.kind = 'filaments' AND NEW.body != OLD.body BEGIN
            INSERT INTO sync_changes (collection, record_id, action)
            SELECT 'palettes', palette_id, 'invalidate' FROM palette_members WHERE spool_id = NEW.id;
        END""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS sync_surface_profiles
        AFTER INSERT ON surface_revisions BEGIN
            INSERT INTO sync_changes (collection, record_id, action)
            VALUES ('surface-profiles', NEW.profile_id, 'upsert');
        END""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS sync_surface_tiles
        AFTER INSERT ON surface_tiles BEGIN
            INSERT INTO sync_changes (collection, record_id, action)
            VALUES ('surface-samples', json_extract(NEW.snapshot, '$.profile.id'), 'invalidate');
        END""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS sync_surface_results
        AFTER INSERT ON surface_results BEGIN
            INSERT INTO sync_changes (collection, record_id, action)
            SELECT 'surface-samples', json_extract(snapshot, '$.profile.id'), 'invalidate'
            FROM surface_tiles WHERE code = NEW.code;
        END""")


def studio_identity(db):
    return db.execute("SELECT studio_id FROM sync_studio WHERE id=1").fetchone()[0]


def studio_info(db):
    studio_id = studio_identity(db)
    first, last = db.execute("SELECT MIN(sequence), MAX(sequence) FROM sync_changes").fetchone()
    return studio_id, first or 1, last or 0


def snapshot(store, kinds):
    from .object_sources import sources
    from .surface_library import profiles

    with store.transaction(begin="BEGIN") as db:
        studio_id, _, cursor = studio_info(db)
        collections = {kind: store.list(kind, connection=db) for kind in kinds}
        collections["custom-swatches"] = store.custom_swatches(connection=db)
        collections["surface-profiles"] = profiles(store, connection=db)
        for collection, table in (("design-documents", "object_designs"), ("pattern-designs", "pattern_designs")):
            collections[collection] = [
                dict(json.loads(row["body"]), id=row["id"], revision=row["revision"])
                for row in db.execute(f"SELECT id,revision,body FROM {table} ORDER BY id")
            ]
        libraries = {s["id"]: dict(s, objects=[]) for s in sources(db)}
        for row in db.execute("SELECT source_id,path,model FROM source_objects ORDER BY source_id,path"):
            libraries[row["source_id"]]["objects"].append({"path": row["path"], "form": row["model"]})
        collections["object-libraries"] = list(libraries.values())
        collections["design-objects"] = [dict(row) for row in db.execute(
            "SELECT key AS id,name,width,height FROM design_imports ORDER BY key")]
        part_lists = dict(db.execute("SELECT model,parts FROM design_part_catalog"))
        for obj in collections["design-objects"]:
            if obj["id"] in part_lists:
                obj["parts"] = json.loads(part_lists[obj["id"]])
        print_history = {}
        for row in db.execute("""SELECT filament_id, id, name, printed_on, photo IS NOT NULL AS has_photo
            FROM filament_prints ORDER BY filament_id, printed_on DESC, id DESC"""):
            record = dict(row)
            filament_id = record.pop("filament_id")
            record["has_photo"] = bool(record["has_photo"])
            print_history.setdefault(str(filament_id), []).append(record)
        return {
            "studio_id": studio_id,
            "cursor": cursor,
            "collections": collections,
            "swatch_style": store.swatch_style(connection=db),
            "stand_style": store.stand_style(connection=db),
            "print_history": print_history,
        }


def changes(store, expected_studio, after):
    with store.transaction(begin="BEGIN") as db:
        studio_id, first, cursor = studio_info(db)
        reset = expected_studio != studio_id or after < first - 1 or after > cursor
        events = [] if reset else [dict(row) for row in db.execute("""
            SELECT collection, record_id AS id, action FROM sync_changes
            WHERE sequence > ? ORDER BY sequence""", (after,))]
        return {"studio_id": studio_id, "cursor": cursor, "reset": reset, "changes": events}


def canonical_operation_id(operation_id):
    try:
        canonical_id = str(UUID(operation_id))
        if operation_id.lower() != canonical_id:
            raise ValueError
    except (AttributeError, TypeError, ValueError):
        raise ValueError("Use a UUID for the sync operation ID.") from None
    return canonical_id


def append_observation(store, resource, item, data, save):
    """Insert one print or sample per operation, retaining the receipt in the same transaction."""
    from .store import Conflict

    operation = canonical_operation_id(data.get("operation_id"))
    payload = {key: value for key, value in data.items() if key not in ("operation_id", "studio_id")}
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        studio_id = studio_identity(db)
        if data.get("studio_id") != studio_id:
            raise Conflict("This recorded result belongs to a different studio.")
        fingerprint = hashlib.sha256(json.dumps(
            [resource, item, studio_id, payload], sort_keys=True, allow_nan=False,
        ).encode()).hexdigest()
        receipt = db.execute("SELECT fingerprint, record FROM sync_receipts WHERE operation_id=?",
                             (operation,)).fetchone()
        if receipt is not None:
            if receipt["fingerprint"] != fingerprint:
                raise Conflict("This operation ID was already used for another recorded result.")
            return json.loads(receipt["record"])
        recorded = save(payload, connection=db)
        db.execute("INSERT INTO sync_receipts VALUES (?, ?, ?)",
                   (operation, fingerprint, json.dumps(recorded, allow_nan=False)))
        return recorded


def mutate(store, kinds, data):
    from .store import Conflict, StudioChanged, valid_revision
    from .surface_library import save as save_surface

    operation_id = data.get("operation_id")
    canonical_id = canonical_operation_id(operation_id)
    collection = data.get("collection")
    method = data.get("method")
    surface = collection == "surface-profiles"
    methods = ("POST", "PUT") if surface else ("POST", "PUT", "DELETE")
    if (collection not in kinds and not surface) or method not in methods:
        raise ValueError("This collection or operation is unavailable for sync replay.")
    record_id = data.get("record_id")
    version = data.get("base_version")
    body = data.get("body")
    if method == "POST":
        if record_id is not None or version is not None:
            raise ValueError("A new record cannot have an ID or a base revision.")
    elif (type(record_id) is not int or not 0 < record_id < 10**18 or
          not valid_revision(version) or version == 0):
        raise ValueError("A record ID and base revision are required.")
    if method == "DELETE":
        if body is not None:
            raise ValueError("A deletion cannot have a record body.")
    elif not isinstance(body, dict):
        raise ValueError("A record body is required.")
    revision_key = "revision" if surface else "version"
    if method == "PUT" and revision_key in body and (
        not valid_revision(body[revision_key]) or body[revision_key] != version
    ):
        raise ValueError("The record revision does not match the sync base revision.")

    fingerprint = hashlib.sha256(json.dumps(
        [method, collection, record_id, version, body], sort_keys=True, allow_nan=False,
    ).encode()).hexdigest()
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        studio_id = studio_identity(db)
        if data.get("studio_id") != studio_id:
            raise StudioChanged("This sync operation belongs to a different studio.")
        receipt = db.execute("SELECT fingerprint, record FROM sync_receipts WHERE operation_id=?",
                             (canonical_id,)).fetchone()
        if receipt is not None:
            if receipt["fingerprint"] != fingerprint:
                raise Conflict("This sync operation ID was already used for a different edit.")
            record = json.loads(receipt["record"])
        else:
            record = None
            if method == "DELETE":
                store.remove(collection, record_id, version, connection=db)
            else:
                if method == "PUT":
                    body = {**body, revision_key: version}
                if surface:
                    record = save_surface(store, body, record_id, connection=db)
                else:
                    record = store.save(collection, body, record_id, connection=db)
            db.execute("INSERT INTO sync_receipts VALUES (?, ?, ?)",
                       (canonical_id, fingerprint, json.dumps(record, allow_nan=False)))
    return {"studio_id": studio_id, "operation_id": operation_id, "record": record}
