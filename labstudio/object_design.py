"""Object library, versioned design recipes and printable design endpoints."""

import base64
import hashlib
import io
import json
import re
from contextlib import closing
from dataclasses import replace
from functools import lru_cache
from urllib.parse import parse_qs, urlsplit
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from . import design_collections
from . import design_geometry as geometry
from .design_assembly import Assembly
from . import face_inlays, monster_forms, object_sources, patterns, surface_library, surface_masks
from .store import Conflict, Missing

MAX_STL = 8 * 1024 * 1024
# Full recipes can carry both refined face ranges and 8,192 six-number brush samples.
MAX_RECIPE = 4 * 1024 * 1024
NEUTRAL = {"name": "Unassigned PLA", "color": "#C4C0B8", "material": "PLA"}


def initialize(db):
    db.execute(
        "CREATE TABLE IF NOT EXISTS object_designs(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL)"
    )
    db.execute(
        "CREATE TABLE IF NOT EXISTS design_imports(key TEXT PRIMARY KEY, name TEXT NOT NULL, width REAL, height REAL, mesh BLOB NOT NULL)"
    )
    db.execute("CREATE TABLE IF NOT EXISTS design_part_catalog(model TEXT PRIMARY KEY REFERENCES design_imports(key), parts TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS design_stamp_shapes(id TEXT PRIMARY KEY, body TEXT NOT NULL)")
    design_collections.initialize(db)
    object_sources.initialize(db)


def library(store):
    objects = []
    for group, keys in geometry.STOCK_GROUPS.items():
        for key in keys:
            assembly = geometry.stock_assembly(key)
            width, height = geometry.size(assembly or geometry.stock(key))
            objects.append(
                {
                    "key": key,
                    "name": key.replace("-", " ").capitalize(),
                    "group": group,
                    "width": width,
                    "height": height,
                    **({"parts": assembly.metadata()} if assembly else {}),
                }
            )
    with store.transaction(begin="BEGIN") as db:
        models = {o["key"]: o for o in objects}
        part_lists = {r[0]: json.loads(r[1]) for r in db.execute("SELECT model,parts FROM design_part_catalog")}
        for row in db.execute("""SELECT d.key,d.name,d.width,d.height,p.model IS NOT NULL AS portrait
                FROM design_imports d LEFT JOIN object_portraits p ON d.key=p.model ORDER BY d.name,d.key"""):
            obj = dict(row, group="Imported")
            if obj["key"] in part_lists:
                obj["parts"] = part_lists[obj["key"]]
            models[obj["key"]] = obj
            if obj["key"].startswith("import-"):
                objects.append(obj)
        subscriptions = object_sources.sources(db)
        active = set()
        for row in db.execute(
            "SELECT source_id,path,model FROM source_objects ORDER BY source_id,path COLLATE NOCASE"
        ):
            path = row["path"]
            obj = models[row["model"]]
            active.add(obj["key"])
            group = path.rpartition("/")[0].replace("/", " / ") or "Objects"
            objects.append(
                dict(
                    obj,
                    source=row["source_id"],
                    group=group,
                    name=object_sources.label(path),
                )
            )
        archived = [
            o for k, o in models.items() if k.startswith("repo-") and k not in active
        ]
        designs = [
            dict(r)
            for r in db.execute("""
            SELECT id, revision, json_extract(body,'$.name') AS name,
                   json_extract(body,'$.form') AS form FROM object_designs ORDER BY id DESC
        """)
        ]
    return {
        "objects": objects,
        "designs": designs,
        "sources": subscriptions,
        "archived_objects": archived,
    }


def register(store, data):
    name = surface_library.string(data.get("name"), 80, "Object name").strip()
    encoded = data.get("model_base64", data.get("stl_base64"))
    if (
        not name
        or not isinstance(encoded, str)
        or len(encoded) > 4 * ((MAX_STL + 2) // 3)
    ):
        raise ValueError("Name the object and choose an STL or 3MF up to 8 MiB.")
    raw = base64.b64decode(encoded, validate=True)
    if not 0 < len(raw) <= MAX_STL:
        raise ValueError("Choose an STL or 3MF up to 8 MiB.")
    dimensions, packed, parts = geometry.import_object(raw)
    fingerprint = hashlib.sha256(raw)
    if raw.startswith(b"PK"):
        with ZipFile(io.BytesIO(raw)) as archive:
            config = "Metadata/model_settings.config"
            if config in archive.namelist():
                with archive.open(config) as source:
                    if any(p.get("subtype") == "negative_part" for p in ET.parse(source).iter("part")):
                        # Earlier versions filled these holes. Keep their saved face
                        # assignments on the old mesh when the user reimports a file.
                        fingerprint.update(b"\0negative-parts-v1")
    key = "import-" + fingerprint.hexdigest()[:24]
    image = object_sources.thumbnail(packed) if parts else None
    with closing(store.connect()) as db, db:
        db.execute(
            "INSERT OR IGNORE INTO design_imports VALUES(?,?,?,?,?)",
            (key, name, *dimensions, packed),
        )
        if parts and not db.execute("SELECT 1 FROM design_part_catalog WHERE model=?", (key,)).fetchone():
            db.execute("UPDATE design_imports SET mesh=? WHERE key=?", (packed, key))
            db.execute("INSERT INTO design_part_catalog VALUES(?,?)", (key, json.dumps(parts)))
        if image:
            db.execute("INSERT OR IGNORE INTO object_portraits VALUES(?,?)", (key, image))
        r = db.execute(
            "SELECT key,name,width,height FROM design_imports WHERE key=?", (key,)
        ).fetchone()
    return dict(r, group="Imported", **({"parts": parts, "portrait": bool(image)} if parts else {}))


def object_model(store, key, *, parts=False):
    if isinstance(key, str) and re.fullmatch(
        r"(?:import-[a-f0-9]{24}|repo-[a-f0-9]{40})", key
    ):
        with closing(store.connect()) as db:
            row = db.execute(
                "SELECT mesh FROM design_imports WHERE key=?", (key,)
            ).fetchone()
        if not row:
            raise Missing()
        return geometry.unpack(io.BytesIO(row[0]), parts=parts)
    if not isinstance(key, str) or key not in geometry.STOCK_KEYS:
        raise ValueError("Choose a library object.")
    if parts and (assembly := geometry.stock_assembly(key)):
        return assembly
    return geometry.stock(key)


def validated(store, data):
    numeric = surface_library.number
    name = surface_library.string(data.get("name", ""), 80, "Design name").strip()
    if not name:
        raise ValueError("Name your design.")
    form = data.get("form")
    layout = data.get("layout", "regions")
    if layout not in ("parts", "regions"):
        raise ValueError("Choose a parts or regions layout.")
    part_mode = layout == "parts"
    shape = data.get("monster_shape")
    if shape is not None and (form != "fused-monster" or part_mode):
        raise ValueError("Monster shapes belong to the fused monster form.")
    if shape is not None:
        monster_forms.settings(shape)
    solid = monster_forms.solid(shape) if shape is not None else object_model(store, form, parts=part_mode)
    if part_mode and not isinstance(solid, Assembly):
        raise ValueError("This form has no separate parts.")
    default_width, default_height = geometry.size(solid)
    width = numeric(data.get("width", default_width), 5, 150, "Width")
    height = numeric(
        data.get("height", default_height), min(5, default_height), 150, "Height"
    )
    layer = numeric(data.get("layer", 0.2), 0.08, 0.32, "Layer height")
    waist = (
        numeric(data.get("waist", 100), 65, 140, "Waist")
        if form in geometry.CHESS
        else 100
    )
    rotation = numeric(data.get("rotation", 0), -180, 180, "Rotation")
    sectors = patterns.integer(data.get("sectors", 1), 1, 48, "Sectors")
    cuts = data.get("cuts", [])
    if not isinstance(cuts, list) or len(cuts) >= 96:
        raise ValueError("Use up to 96 regions.")
    bands = len(cuts) + 1
    counts = data.get("band_sectors", [sectors] * bands)
    if not isinstance(counts, list) or len(counts) != bands:
        raise ValueError("Supply one sector count per height band, from bottom to top.")
    counts = [patterns.integer(n, 1, 48, "Sectors per band") for n in counts]
    if sum(counts) > 96:
        raise ValueError("Use up to 96 regions.")
    cuts = [
        round(round(numeric(v, layer, height - layer, "Cut height") / layer) * layer, 5)
        for v in cuts
    ]
    if any(b - a < layer - 1e-6 for a, b in zip([0, *cuts], [*cuts, height])):
        raise ValueError(
            "Place band boundaries at least one layer apart, in ascending order."
        )
    regions = data.get("regions")
    if part_mode and (cuts or counts != [1] or sectors != 1):
        raise ValueError("Use one assignment per named part without band or sector divisions.")
    expected = len(solid.parts) if part_mode else sum(counts)
    if part_mode and (not isinstance(regions, list) or len(regions) != expected):
        raise ValueError("Supply one assignment per part, in object library order.")
    if not isinstance(regions, list) or len(regions) != expected:
        raise ValueError(
            "Supply one assignment per region, from bottom to top and counterclockwise."
        )
    filaments = {r["id"]: r for r in store.list("filaments")}
    repeats = data.get("band_repeats", [[] for _ in counts])
    if not isinstance(repeats, list) or len(repeats) != bands:
        raise ValueError(
            "Supply one filament sequence per band, or an empty sequence for manual colors."
        )
    if part_mode and any(repeats):
        raise ValueError("Assign colors to individual parts.")
    repeat_colors = []
    for count, sequence in zip(counts, repeats):
        if (
            not isinstance(sequence, list)
            or len(sequence) > 48
            or any(type(key) is not int or key not in filaments for key in sequence)
        ):
            raise ValueError("Choose up to 48 owned filaments per color sequence.")
        repeat_colors.extend(
            sequence[i % len(sequence)] if sequence else None for i in range(count)
        )
    filaments[0] = NEUTRAL
    surfaces, prints, assignments = {}, {}, []
    snapshots = data.get("pattern_specs", {})
    if not isinstance(snapshots, dict):
        raise ValueError("Invalid pattern collection.")
    selections = []
    if data.get("surface_masks") is not None:
        if part_mode:
            raise ValueError("Choose a named part for each painted selection on a multipart design.")
        selections.append((None, data["surface_masks"], solid))
    part_masks = data.get("part_masks")
    if part_masks is not None:
        if not isinstance(part_masks, dict) or (part_masks and not part_mode):
            raise ValueError("Part masks require a multipart layout and a map of part indices.")
        if part_masks.keys() - {str(i) for i in range(expected)}:
            raise ValueError("A painted part is missing from this assembly.")
        for key in sorted(part_masks, key=int):
            selections.append((int(key), part_masks[key], solid.parts[int(key)][2]))
    clean_masks, mask_regions = [], []
    for owner, masks, source in selections:
        clean = surface_masks.validate(masks, source)
        if clean["regions"]:
            clean_masks.append((owner, clean))
            mask_regions.extend(masks["regions"])
    if any(r.get("surface_inks") for r in mask_regions):
        raise ValueError("Choose a single filament or a print pattern for a painted surface.")
    sequence = ([None] * expected if part_mode else repeat_colors) + [None] * len(mask_regions)
    for r, repeat_color in zip(regions + mask_regions, sequence):
        if not isinstance(r, dict):
            raise ValueError("Invalid region settings.")
        filament, surface, pattern = (
            r.get("filament", 0),
            r.get("surface", ""),
            r.get("pattern", ""),
        )
        if type(filament) is not int or filament not in filaments:
            raise ValueError("Replace the missing region filament.")
        revision_ref = r"[1-9]\d{0,8}@[1-9]\d{0,8}"
        if not isinstance(surface, str) or (
            surface and not re.fullmatch(revision_ref, surface)
        ):
            raise ValueError("Choose a surface revision, such as 2@1.")
        if not isinstance(pattern, str) or (
            pattern
            and not re.fullmatch(revision_ref + r"|study-[a-z0-9-]{1,70}", pattern)
        ):
            raise ValueError("Choose a saved pattern revision or a bound study.")
        if surface and surface not in surfaces:
            surfaces[surface] = surface_library.read(
                store, *map(int, surface.split("@"))
            )
            if surfaces[surface]["kind"] == "layered_check":
                raise ValueError(
                    "Choose a relief surface or apply a saved print pattern."
                )
        if pattern and pattern not in prints:
            if pattern in snapshots:
                if not isinstance(snapshots[pattern], dict):
                    raise ValueError("Choose a valid print pattern.")
                prints[pattern] = patterns.validate(snapshots[pattern])
            elif pattern.startswith("study-"):
                raise ValueError("Bind the pattern inks to library filaments.")
            else:
                item, revision = map(int, pattern.split("@"))
                p = patterns.read(store, item)
                if p["revision"] != revision:
                    raise Conflict("The pattern changed. Select its current revision.")
                prints[pattern] = patterns.validate(p)
            if any(key not in filaments for key in prints[pattern]["palette"]):
                raise ValueError("A pattern filament is missing from the library.")
        profile = surfaces.get(surface)
        settings = surface_library.application_settings(
            profile, r.get("surface_settings", {}), filaments
        )
        inks = r.get("surface_inks", False)
        if type(inks) is not bool:
            raise ValueError("Choose whether to use the surface filaments.")
        if inks and (not surface or pattern):
            raise ValueError("Choose a surface with its own colors or a print pattern.")
        if inks and any(
            f and f not in filaments
            for f in surface_library.applied_profile(profile, settings)[
                "bindings"
            ].values()
        ):
            raise ValueError("A filament in the surface profile is missing.")
        assignments.append(
            {
                "filament": repeat_color
                if repeat_color and not (inks or pattern)
                else filament,
                "surface": surface,
                "pattern": pattern,
                "surface_inks": inks,
                **({"surface_settings": settings} if settings else {}),
            }
        )
    doc = {
        "name": name,
        "form": form,
        "width": width,
        "height": height,
        "layer": layer,
        "waist": waist,
        "sectors": counts[0],
        "rotation": rotation,
        "cuts": cuts,
        "regions": assignments[:expected],
        "pattern_specs": prints,
    }
    if shape is not None:
        doc["monster_shape"] = shape
    assigned_masks = iter(assignments[expected:])
    for owner, masks in clean_masks:
        for mask in masks["regions"]:
            mask.update(next(assigned_masks))
        underlying = doc["regions"] if owner is None else [doc["regions"][owner]]
        if any(surfaces[r["surface"]]["kind"] != "smooth" for r in underlying if r["surface"]):
            if owner is None:
                raise ValueError("Clear underlying region relief before painting. Apply your finish directly to a mask.")
            if any(r["ranges"] and surfaces[r["surface"]]["kind"] != "smooth"
                   for r in masks["regions"] if r["surface"]):
                raise ValueError("Choose a raised finish on the part or on its masks. Colors and patterns can cover either.")
        if owner is None:
            doc["surface_masks"] = masks
        else:
            doc.setdefault("part_masks", {})[str(owner)] = masks
    if part_mode:
        doc.update(layout="parts", part_names=[name for name, _, _ in solid.parts])
    if len(set(counts)) > 1:
        doc["band_sectors"] = counts
    if any(repeats):
        doc["band_repeats"] = repeats
    inlays = face_inlays.validated(
        data.get("face_inlays", {}), form, height, layer, filaments
    )
    if inlays:
        doc["face_inlays"] = inlays
    if data.get("stamps") is not None:
        from .design_stamps import validated as validated_stamps

        stamps = validated_stamps(data["stamps"], filaments)
        if stamps:
            doc["stamps"] = stamps
    if data.get("surface_strokes") is not None:
        from .surface_strokes import validated as validated_strokes

        strokes = validated_strokes(data["surface_strokes"], filaments, expected if part_mode else 0)
        if strokes:
            doc["surface_strokes"] = strokes
    if data.get("slice_paint") is not None:
        from .design_slice_paint import validated as validated_paint

        paint = validated_paint(data["slice_paint"], filaments)
        if paint:
            doc["slice_paint"] = paint
    return doc, solid, surfaces, prints, filaments


def save(store, data, item=None):
    features = ("monster_shape", "surface_masks", "part_masks", "stamps", "surface_strokes", "slice_paint")
    if item is not None and any(key not in data for key in features):
        with store.transaction() as db:
            previous = document(db, item)
        # Preserve newer features when an older editor updates this form.
        if data.get("form") == previous["form"]:
            if data.get("layout", "regions") != previous.get("layout", "regions"):
                features = tuple(key for key in features if key not in ("part_masks", "surface_masks", "surface_strokes"))
            inherited_masks = {k: previous[k] for k in ("part_masks", "surface_masks")
                               if k in features and k in previous and k not in data}
            if inherited_masks and isinstance(data.get("pattern_specs", {}), dict):
                saved_specs = previous.get("pattern_specs", {})
                preserved = {r["pattern"]: saved_specs[r["pattern"]]
                             for r in surface_masks.mask_regions(dict(regions=[], **inherited_masks))
                             if r.get("pattern") in saved_specs}
                data = dict(data, pattern_specs={**preserved, **data.get("pattern_specs", {})})
            data = {**{key: previous[key] for key in features if key in previous}, **data}
    doc, *_ = validated(store, data)
    body = json.dumps(doc)
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        if item is None:
            item = db.execute(
                "INSERT INTO object_designs(revision,body) VALUES(1,?)", (body,)
            ).lastrowid
        elif not db.execute(
            "UPDATE object_designs SET body=?,revision=revision+1 WHERE id=? AND revision=?",
            (body, item, data.get("revision")),
        ).rowcount:
            raise Conflict(
                "This design changed. Reopen its saved version before editing."
            )
        else:
            design_collections.resolved_member(db, dict(doc, id=item), check=True)
        return document(db, item)


def document(db, item):
    row = db.execute("SELECT * FROM object_designs WHERE id=?", (item,)).fetchone()
    if not row:
        raise Missing()
    return dict(json.loads(row["body"]), id=item, revision=row["revision"])


def save_stamp_shape(store, data):
    from .design_stamps import validated_contours

    name = surface_library.string(data.get("name"), 64, "Stamp name")
    source = surface_library.string(data.get("source"), 255, "Stamp source")
    if not name:
        raise ValueError("Name the stamp before saving it.")
    if source != "grid" and (
        not source.lower().endswith(".svg")
        or "/" in source or "\\" in source or not source.isprintable()
    ):
        raise ValueError("Choose a grid drawing or an SVG file for the stamp.")
    shape = dict(name=name, source=source, contours=validated_contours(data.get("contours")))
    body = json.dumps(shape, separators=(",", ":"), allow_nan=False)
    key = "stamp-" + hashlib.sha256(body.encode()).hexdigest()[:32]
    with store.transaction() as db:
        db.execute("INSERT INTO design_stamp_shapes(id,body) VALUES(?,?) ON CONFLICT(id) DO NOTHING", (key, body))
    return dict(shape, id=key)


def route(handler, parts, method):
    store, reply = handler.server.store, handler.reply
    if not parts and method == "GET":
        return reply(200, library(store))
    if parts[:1] == ["collections"]:
        return design_collections.route(handler, parts[1:], method)
    if parts == ["stamp-shapes"]:
        if method == "POST":
            return reply(200, save_stamp_shape(store, handler.body()))
        if method == "GET":
            with store.transaction() as db:
                rows = db.execute(
                    "SELECT id,body FROM design_stamp_shapes ORDER BY json_extract(body,'$.name') COLLATE NOCASE,id"
                )
                return reply(200, {"items": [dict(json.loads(row["body"]), id=row["id"]) for row in rows]})
    if parts == ["monster-shape"] and method == "POST":
        data = handler.body()
        shape = data.get("shape")
        masks = monster_forms.editable_features(shape, data.get("study"))
        return reply(200, dict(masks, dimensions=geometry.size(monster_forms.solid(shape))))
    if parts == ["sources"] and method == "POST":
        return reply(
            201, object_sources.refresh(store, slug=handler.body().get("repository"))
        )
    if len(parts) >= 2 and parts[0] == "sources" and parts[1].isdigit():
        if parts[2:] == ["refresh"] and method == "POST":
            return reply(200, object_sources.refresh(store, source_id=int(parts[1])))
        if len(parts) == 2 and method == "DELETE":
            return reply(200, object_sources.disconnect(store, int(parts[1])))
    if (
        len(parts) == 3
        and parts[0] == "objects"
        and parts[2] == "portrait"
        and method == "GET"
    ):
        with store.transaction() as db:
            row = db.execute(
                "SELECT png FROM object_portraits WHERE model=?", (parts[1],)
            ).fetchone()
            if not row:
                raise Missing()
            return reply(200, row[0], "image/png")
    if len(parts) == 3 and parts[0] == "objects":
        if (parts[2], method) in (("mask-topology", "GET"), ("mask-suggestions", "POST")):
            if method == "GET":
                query = parse_qs(urlsplit(handler.path).query)
                shape = query.get("shape", [""])[0]
                detail = int(query.get("detail", [0])[0])
                part = int(query["part"][0]) if "part" in query else None
                dimensions = {k: float(query[k][0]) for k in ("width", "height", "waist") if k in query}
            else:
                data = handler.body()
                shape, detail = data.get("shape"), data.get("detail", 0)
                part, dimensions = data.get("part"), data
            assembly = None
            if shape:
                if parts[1] != "fused-monster" or not isinstance(shape, str) or part is not None:
                    raise ValueError("Choose an existing monster shape.")
                model = monster_forms.solid(shape)
            elif part is not None:
                assembly = object_model(store, parts[1], parts=True)
                if not isinstance(assembly, Assembly) or type(part) is not int or not 0 <= part < len(assembly.parts):
                    raise ValueError("Choose a part from this assembly.")
                model = assembly.parts[part][2]
            else:
                model = object_model(store, parts[1])
            placement = scale = None
            if "width" in dimensions or "height" in dimensions or assembly is not None:
                width, height = geometry.size(assembly or model)
                placement = dict(form=parts[1],
                    width=surface_library.number(dimensions.get("width", width), 5, 150, "Width"),
                    height=surface_library.number(dimensions.get("height", height), min(5,height), 150, "Height"),
                    waist=surface_library.number(dimensions.get("waist", 100), 65, 140, "Waist"))
                if assembly:
                    scale = assembly.scale_for(placement)
            if method == "GET":
                return reply(200, surface_masks.source_response(model, detail, form=parts[1], shape=shape,
                                                               placement=placement, scale=scale))
            topo = surface_masks.topology(model, detail)
            if placement:
                from .mask_geometry import placed_points
                topo = replace(topo, points=placed_points(topo, placement, scale))
            return reply(200, surface_masks.suggest(
                topo, data.get("method", "creases"), data.get("count", 8),
                solid=model, form=parts[1], shape=shape))
    if parts == ["objects"] and method == "POST":
        return reply(
            201, register(store, handler.body(4 * ((MAX_STL + 2) // 3) + 2048))
        )
    if parts == ["documents"] and method == "POST":
        return reply(201, save(store, handler.body(MAX_RECIPE)))
    if len(parts) == 2 and parts[0] == "documents" and parts[1].isdigit():
        if method == "PUT":
            return reply(200, save(store, handler.body(MAX_RECIPE), int(parts[1])))
        if method == "GET":
            with closing(store.connect()) as db:
                return reply(200, document(db, int(parts[1])))
    if len(parts) == 2 and parts[0] == "clones" and method == "POST":
        from .clone_studio import route as clone_route

        return clone_route(handler, parts[1], handler.body())
    if parts in (["slice"], ["slice-report"]) and method == "POST":
        from .design_slice import design_slice

        if parts == ["slice-report"]:
            return reply(200, design_slice(handler.server, handler.body(MAX_RECIPE), report_only=True))
        return reply(
            200,
            design_slice(handler.server, handler.body(MAX_RECIPE)),
            "application/octet-stream",
        )
    if parts in (["preview"], ["export"], ["open"]) and method == "POST":
        data = handler.body(MAX_RECIPE)
        if parts == ["open"] and handler.server.demo:
            return reply(
                403, {"error": "Download the demo file to open it in a slicer."}
            )
        blob, name = handler.server.build_design(data, preview=parts == ["preview"])
        if parts == ["preview"]:
            return reply(200, blob, "application/octet-stream")
        if parts == ["open"]:
            from .slicer import open_generated

            return reply(200, open_generated(blob, name))
        return reply(200, blob, "model/3mf", name)
    raise Missing()


@lru_cache(maxsize=1)
def worker_store(database):
    from .store import Store

    return Store(database)


def build_design(database, data, preview, *, reclaim_receiver=False):
    """Runs in a geometry process so native kernels cannot hold the GUI's GIL."""
    from .design_preview import design_preview

    store = worker_store(database)
    if data.get("id") is not None:
        with store.transaction(begin="BEGIN") as db:
            data = design_collections.resolved_member(db, data)
    doc, solid, profiles, prints, filaments = validated(store, data)
    if preview:
        return design_preview(solid, doc, profiles, prints,
                              exterior_only=data.get("preview_exterior_only") is True), None
    volumes = geometry.make_parts(solid, doc, profiles, prints)
    if not volumes:
        raise ValueError("This object has no printable regions.")
    if reclaim_receiver:
        # All receiver extrusion uses the display's supported PLA process. Keep
        # the generated component meshes, including relief driven by the design.
        volumes = [(region, 0, mesh) for region, _, mesh in volumes]
    blob, rows = geometry.project(volumes, doc, filaments)
    from .custom_swatches import filename_stem

    name = filename_stem({"name": doc["name"], "id": "object-design"}) + ".3mf"
    if "purge_plan" in data and not (data.get("standard_machine") or data.get("print_profile_id")):
        raise ValueError("Choose a printer profile to export purge settings.")
    if data.get("standard_machine") or data.get("print_profile_id"):
        from .print_profiles import project_file
        from .surface_strokes import bed_stroke_width

        blob, _, name = project_file(
            "design", {**data, "height": doc["height"]}, store, design_project=(blob, name, rows, doc["layer"]),
            bed_brush_width=bed_stroke_width(doc, volumes)
        )
    if data.get("slice_engine") == "orca":
        from . import orca_slice
        if not (data.get("standard_machine") or data.get("print_profile_id")):
            raise ValueError("Choose a printer profile for an OrcaSlicer project.")
        blob = orca_slice.run(blob, sliced=False)
    return blob, name
