"""Bounded local recipe generation. Every proposal passes the native editor validator."""

import copy
import hashlib
import json
import random
import re

from . import design_geometry, object_design, pattern_collection, patterns, surface_library, surface_masks

MODES = ("color", "texture", "pattern", "shape", "mixed", "prompt")


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def indices(data, key, size):
    value = data.get(key)
    if value is None:
        return list(range(size)) if key == "targets" else []
    if (
        not isinstance(value, list)
        or len(value) > 96
        or any(type(index) is not int or not 0 <= index < size for index in value)
    ):
        raise ValueError(f"Choose existing region indices for {key}.")
    return list(dict.fromkeys(value))


def named_form(text):
    words = text.casefold().replace("-", " ")
    aliases = {
        "pencil holder": "pencil-cup",
        "monster": "pocket-monster",
        "figurine": "pocket-monster",
        "cup": "pencil-cup",
    }
    for form in sorted(design_geometry.STOCK_KEYS, key=len, reverse=True):
        if re.search(r"\b" + re.escape(form.replace("-", " ")) + r"\b", words):
            return form
    return next((form for alias, form in aliases.items() if re.search(r"\b" + alias + r"\b", words)), None)


def starter(form, filament):
    assembly = design_geometry.stock_assembly(form)
    recipe = dict(form=form, name=form.replace("-", " ").capitalize())
    if assembly:
        return dict(recipe, layout="parts", regions=[dict(filament=filament) for _ in assembly.parts])
    return dict(recipe, regions=[dict(filament=filament)])


def selected_filaments(store, data):
    owned = {f["id"]: f for f in store.list("filaments")}
    limit = patterns.integer(data.get("max_slots", 4), 1, 8, "Maximum filament slots")
    palette = data.get("palette")
    if palette is None:
        palette = list(owned)
    if not isinstance(palette, list) or len(palette) > 200 or any(type(n) is not int for n in palette):
        raise ValueError("Choose a list of owned filament IDs.")
    warnings, available = [], []
    family = None
    for key in dict.fromkeys(palette):
        f = owned.get(key)
        if not f:
            warnings.append(f"Filament {key} is unavailable.")
            continue
        if family is None:
            family = f["material"].casefold()
        if f["material"].casefold() != family:
            warnings.append(f"{f['name']} was skipped because its material differs from {family.upper()}.")
        elif len(available) < limit:
            available.append(key)
        else:
            warnings.append(f"{f['name']} exceeds the selected slot limit.")
    return owned, available, warnings


def band_counts(doc):
    return doc.get("band_sectors", [doc["sectors"]] * (len(doc["cuts"]) + 1))


def assignments(doc):
    return doc["regions"] + surface_masks.mask_regions(doc)


def labels(doc):
    base = doc.get("part_names") or [f"Region {i + 1}" for i in range(len(doc["regions"]))]
    return base + [f"{base[owner]} · {r['name']}" if owner is not None else r["name"]
                   for owner, _, masks in surface_masks.mask_sets(doc) for r in masks["regions"]]


def subdivide(doc):
    """Give an unsegmented vessel printable, layer-aligned bands with identical assignments."""
    layers = round(doc["height"] / doc["layer"])
    doc["cuts"] = [
        round(max(1, round(layers * fraction)) * doc["layer"], 5) for fraction in (0.12, 0.40, 0.73)
    ]
    doc["regions"] = [copy.deepcopy(r) for _ in range(4) for r in doc["regions"]]
    if doc.get("band_repeats"):
        doc["band_repeats"] *= 4


def native_context(store, data):
    mode = data.get("mode", "mixed")
    if mode not in MODES:
        raise ValueError("Choose a supported exploration mode.")
    owned, palette, warnings = selected_filaments(store, data)
    prompt = data.get("prompt", "")
    if not isinstance(prompt, str) or len(prompt) > 2000:
        raise ValueError("Use a prompt of at most 2,000 characters.")
    if mode == "prompt" and not prompt.strip():
        raise ValueError("Describe a dimension, filament, pattern or surface change.")
    raw = data.get("design")
    if raw is None:
        form = data.get("form") or named_form(prompt)
        if not isinstance(form, str) or form not in design_geometry.STOCK_KEYS:
            raise ValueError("Choose a supported native reference form.")
        raw = starter(form, palette[0] if palette else 0)
    if not isinstance(raw, dict):
        raise ValueError("Supply a native design document.")
    doc, _, original_profiles, _, _ = object_design.validated(store, raw)
    original = copy.deepcopy(doc)
    size = len(assignments(doc))
    pinned = indices(data, "pinned", size)
    targets = indices(data, "targets", size)
    if size > len(doc["regions"]) and data.get("targets") is None and mode in ("texture", "mixed"):
        targets = list(range(len(doc["regions"]), size))
    pin_base = data.get("pin_base", False)
    if type(pin_base) is not bool:
        raise ValueError("Pin base must be a boolean.")
    if mode == "prompt" and re.search(r"\b(solid|pin|keep|preserve)(?: the)? base\b", prompt, re.I):
        pin_base = True
    if (
        doc["form"] in design_geometry.design_starters.VESSEL_SIDES
        and not doc["cuts"]
        and not doc.get("surface_masks")
        and doc["sectors"] == 1
        and not pinned
        and data.get("targets") is None
        and (pin_base or mode in ("color", "mixed"))
    ):
        subdivide(doc)
        targets = list(range(len(doc["regions"])))
    if pin_base and doc.get("layout") != "parts":
        if palette:
            for region in doc["regions"][: band_counts(doc)[0]]:
                if not region["filament"] and not region["pattern"] and not region["surface_inks"]:
                    region["filament"] = palette[0]
                    warnings.append(
                        "The base was unassigned. It uses the first selected spool in these drafts."
                    )
        pinned.extend(range(band_counts(doc)[0]))
    if pin_base and doc.get("layout") == "parts":
        raise ValueError("Pin named parts on an assembly, or select a banded design to pin its base.")
    active = [n for n in targets if n not in pinned]
    profiles = [p for p in surface_library.profiles(store) if p["kind"] not in ("smooth", "layered_check")]
    if not active:
        warnings.append("Every selected region is pinned. Choose an editable region.")
    return dict(
        base=doc,
        original=original,
        original_profiles=original_profiles,
        mode=mode,
        prompt=prompt,
        owned=owned,
        palette=palette,
        warnings=warnings,
        active=active,
        pinned=pinned,
        profiles=profiles,
    )


def select_pattern(doc, region, study, colors):
    # Different local palettes can reference the same study in different parts.
    suffix = hashlib.sha256(encoded([study["slug"], colors]).encode()).hexdigest()[:10]
    key = f"study-{study['slug']}-{suffix}"
    doc["pattern_specs"][key] = dict(study, palette=colors)
    region.update(pattern=key, surface_inks=False)


def assign_color(doc, region, palette, rng, profiles):
    if region.get("pattern"):
        old = doc["pattern_specs"][region["pattern"]]
        count = len(old["palette"])
        if count > len(palette):
            return
        select_pattern(doc, region, dict(old, slug="colorway"), rng.sample(palette, count))
    elif region.get("surface_inks"):
        bindings = region.setdefault("surface_settings", {}).setdefault("bindings", {})
        weave = any(
            f"{p['id']}@{p['revision']}" == region["surface"] and p["kind"] == "weave" for p in profiles
        )
        for role in ("ground", "warp", "weft") if weave else ("ground", "relief", "crest"):
            bindings[role] = rng.choice(palette)
    else:
        region["filament"] = rng.choice(palette)


def assign_surface(region, profile, factor):
    region.update(surface=f"{profile['id']}@{profile['revision']}", surface_inks=False)
    region["surface_settings"] = {"pitch": round(max(0.4, min(12, profile["pitch"] * factor)), 2)}


def break_repeats(doc, targets):
    if "band_repeats" in doc:
        start = 0
        for band, count in enumerate(band_counts(doc)):
            if any(start <= i < start + count for i in targets):
                doc["band_repeats"][band] = []
            start += count


def resized(doc, width=None, height=None):
    if width is not None:
        doc["width"] = width
    if height is not None:
        doc["cuts"] = [
            round(round(cut * height / doc["height"] / doc["layer"]) * doc["layer"], 5)
            for cut in doc["cuts"]
        ]
        doc["height"] = height


def propose(ctx, rng):
    doc, mode = copy.deepcopy(ctx["base"]), ctx["mode"]
    active, palette = ctx["active"], ctx["palette"]
    if not active or (mode in ("color", "pattern") and not palette):
        return None
    if mode == "shape":
        if ctx["pinned"] or len(active) != len(assignments(doc)):
            return None
        width = round(max(5, min(150, doc["width"] * rng.uniform(0.80, 1.20))), 2)
        height = round(max(5, min(150, doc["height"] * rng.uniform(0.85, 1.15))), 2)
        resized(doc, width, height)
        return doc
    if mode in ("color", "pattern", "mixed"):
        break_repeats(doc, active)
    studies = [p for p in pattern_collection.STUDIES if len(p["inks"]) <= len(palette)]
    if mode == "pattern" and not studies:
        return None
    for i in active:
        region = assignments(doc)[i]
        if mode in ("color", "mixed") and palette:
            assign_color(doc, region, palette, rng, ctx["profiles"])
        if mode in ("texture", "mixed") and ctx["profiles"]:
            assign_surface(region, rng.choice(ctx["profiles"]), rng.choice((0.8, 1.0, 1.25)))
        if (mode == "pattern" or (mode == "mixed" and rng.randrange(3) == 0)) and studies:
            study = rng.choice(studies)
            select_pattern(doc, region, study, rng.sample(palette, len(study["inks"])))
    return doc


def prompt_dimensions(text):
    if re.search(r"\d\s*(?:cm|inches|inch|feet|ft|in)\b", text):
        raise ValueError("Specify dimensions in millimeters.")
    dims = {}
    for m in re.finditer(
        r"(?P<value>-?\d+(?:\.\d+)?)\s*mm\b(?:\s*(?P<axis>wide|width|diameter|tall|height|high)\b)?", text
    ):
        before = text[max(0, m.start() - 16) : m.start()]
        prefix = re.search(r"(width|diameter|height)\s*(?:to|of|=)?\s*$", before)
        axis = m.group("axis") or (prefix.group(1) if prefix else "height")
        key = "width" if axis in ("width", "diameter", "wide") else "height"
        value = float(m.group("value"))
        if key in dims and dims[key] != value:
            raise ValueError(f"The prompt specifies conflicting {key} values.")
        dims[key] = value
    return dims


def part_named(name, phrase):
    words = re.findall(r"[a-z]+", name.lower())
    if "left" in words and re.search(r"\bright\b", phrase):
        return False
    if "right" in words and re.search(r"\bleft\b", phrase):
        return False
    synonyms = {"head": ("face",), "pupils": ("eye",), "shirt": ("clothing",)}
    terms = [
        t
        for w in words
        if w not in ("left", "right", "region")
        for t in (w.rstrip("s"), *synonyms.get(w, ()))
    ]
    return any(re.search(r"\b" + re.escape(w) + r"s?\b", phrase) for w in terms)


def prompt_scope(text, ctx):
    doc = ctx["base"]
    active = list(ctx["active"])
    names = labels(doc) if doc.get("part_names") or doc.get("surface_masks") else []
    protected = re.findall(
        r"\b(?:keep|preserve|preserving|keeping|leave|pin|without (?:changing|touching)|except)\s+(?:the\s+)?([^,.;&]+?)(?=\s+(?:and\s+)?(?:make|change|set|give|apply)|[,.;]|$)",
        text,
    )
    positive = text
    for phrase in protected:
        positive = positive.replace(phrase, "")
        active = [i for i in active if not names or not part_named(names[i], phrase)]
    named = [i for i, name in enumerate(names) if part_named(name, positive)]
    if named:
        scoped = [i for i in active if i in named]
        if not scoped:
            raise ValueError("The named part is pinned or outside this selection.")
        return scoped
    return active


COLOR_WORDS = set(
    "red orange yellow green blue purple violet apricot cream coral white pink black gold silver teal lavender turquoise burgundy magenta cyan maroon brown grey gray mint ivory natural".split()
)


def spool_names(text, palette, owned):
    """An exact spool name wins; a short color name must identify one selected spool."""
    found = []
    occupied = set()
    for key in sorted(palette, key=lambda n: len(owned[n]["name"]), reverse=True):
        name = owned[key]["name"].casefold()
        for m in re.finditer(r"\b" + re.escape(name) + r"\b", text):
            span = set(range(m.start(), m.end()))
            if not occupied.intersection(span):
                found.append((m.start(), key))
                occupied.update(span)
    for m in re.finditer(r"\b[a-z]+\b", text):
        word = m.group()
        if word not in COLOR_WORDS or m.start() in occupied:
            continue
        matches = [key for key in palette if word in re.findall(r"[a-z]+", owned[key]["name"].casefold())]
        if not matches:
            raise ValueError("A requested color is missing from the selected, compatible owned filaments.")
        if len(matches) > 1:
            raise ValueError(f"Several selected spools match {word}. Use the full spool name.")
        found.append((m.start(), matches[0]))
    return list(dict.fromkeys(key for _, key in sorted(found)))


def parse_prompt(ctx):
    text = ctx["prompt"].lower()
    doc = copy.deepcopy(ctx["base"])
    active = prompt_scope(text, ctx)
    dims = prompt_dimensions(text)
    if dims and (ctx["pinned"] or len(ctx["active"]) != len(assignments(doc))):
        # A newly requested solid base may be proportionally positioned in a newly created form.
        if ctx["original"]["cuts"] or len(assignments(ctx["original"])) != 1:
            raise ValueError("A global resize would move pinned or unselected regions.")
    accepted = bool(dims)
    resized(doc, **dims)
    palette = ctx["palette"]
    named_spools = spool_names(text, palette, ctx["owned"])
    if (
        len(named_spools) > 1
        and len(doc["regions"]) == 1
        and ctx["active"] == [0]
        and not doc.get("surface_masks")
        and doc["form"] in design_geometry.design_starters.VESSEL_SIDES
    ):
        subdivide(doc)
        active = list(range(len(doc["regions"])))
    names = labels(doc) if doc.get("part_names") or doc.get("surface_masks") else []
    # Split only when a new named part begins an instruction. Leave phrases such
    # as "blue and orange stripes" together so both pattern inks survive.
    clauses = []
    if names:
        for chunk in re.split(r"[,;]|\band\b", text):
            if clauses and not any(part_named(name, chunk) for name in names):
                clauses[-1] += " and " + chunk
            else:
                clauses.append(chunk)
    else:
        clauses = [text]
    for clause in clauses:
        # A preservation clause can name a color ("keep the green eyes").
        if re.match(r"^\s*(?:keep|preserve|leave|without changing|while preserving)\b", clause):
            continue
        clause_targets = [i for i in active if names and part_named(names[i], clause)]
        names_mentioned = any(part_named(name, clause) for name in names)
        if not names_mentioned:
            clause_targets = active
        if apply_clause(ctx, doc, clause, clause_targets):
            accepted = True
    if not accepted and not (
        named_form(text)
        and re.search(r"\b(create|build|make|generate)\b", text)
        and named_form(text) == doc["form"]
    ):
        raise ValueError(
            "The local interpreter supports mm dimensions, owned colors, named parts, surfaces and print patterns."
        )
    # A valid dimension or stock-form name must not silently satisfy a request
    # containing a second, unsupported modeling operation (e.g. a screw thread).
    vocabulary = set("""
        a an the this that my its i want please me it in on of to at as for from by with without
        and or then but except while only all both make build create generate set change give
        apply add use using keep preserve preserving keeping pin leave alone unchanged changing
        touching existing original selected solid shape base filament filaments color colors
        colour colours material materials texture textured surface finish pattern print
        mm wide width diameter tall height high fine ribbed ribbing knurl stipple bumps stripes
        striped striping stripe basket weave pencil holder cup monster figurine face eyes eye
    """.split())
    vocabulary.update(COLOR_WORDS)
    phrases = [*design_geometry.STOCK_KEYS, *labels(doc)]
    phrases.extend(p["name"] for p in ctx["profiles"])
    phrases.extend(p["name"] for p in pattern_collection.STUDIES)
    phrases.extend(ctx["owned"][n]["name"] for n in palette)
    for phrase in phrases:
        vocabulary.update(re.findall(r"[a-z]+", phrase.casefold()))
    unknown = list(dict.fromkeys(w for w in re.findall(r"[a-z]+", text) if w not in vocabulary))
    if unknown:
        raise ValueError("The local interpreter cannot apply this part of the request: " + " ".join(unknown) + ".")
    return doc


def apply_clause(ctx, doc, clause, active):
    palette = ctx["palette"]
    colors = spool_names(clause, palette, ctx["owned"])
    profiles = ctx["profiles"]
    surface = next((p for p in profiles if p["name"].lower() in clause), None)
    if not surface:
        kinds = {
            "ribbed": "ribs",
            "ribbing": "ribs",
            "knurl": "knurl",
            "stipple": "stipple",
            "basket weave": "weave",
            "bumps": "bumps",
        }
        kind = next((v for k, v in kinds.items() if k in clause), "")
        surface = next((p for p in profiles if kind and p["kind"] == kind), None)
    study = next((p for p in pattern_collection.STUDIES if p["name"].lower() in clause), None)
    if "strip" in clause and study is None:
        study = dict(
            slug="stripes",
            name="Stripes",
            shape="cylinder",
            repeats=4,
            stretch=3,
            phase=0,
            layer=0.2,
            rows=[[0], [1]],
            inks=[0, 1],
        )
    if not (surface or study or colors):
        return False
    if not active:
        raise ValueError("The prompt targets only pinned or unselected regions.")
    if study:
        inks = (colors + [n for n in palette if n not in colors])[: len(study["inks"])]
        if len(inks) < len(study["inks"]):
            raise ValueError(f"{study['name']} needs {len(study['inks'])} compatible filaments.")
    if colors or study:
        break_repeats(doc, active)
    for index, i in enumerate(active):
        region = assignments(doc)[i]
        if surface:
            assign_surface(region, surface, 0.8 if "fine" in clause else 1.0)
        if colors:
            region.update(filament=colors[index % len(colors)], surface_inks=False, pattern="")
        if study:
            select_pattern(doc, region, study, inks)
    return True


def differences(base, doc, ctx):
    changes = []

    def add(field, before, after):
        if before != after:
            changes.append(dict(field=field, before=before, after=after))

    for key, label in [("width", "Width (mm)"), ("height", "Height (mm)")]:
        add(label, base[key], doc[key])
    add("Height bands", len(base["cuts"]) + 1, len(doc["cuts"]) + 1)
    names = labels(doc)
    old_regions = assignments(base)
    for i, region in enumerate(assignments(doc)):
        old = old_regions[min(i, len(old_regions) - 1)]
        label = names[i]

        def filament(key):
            return ctx["owned"].get(key, {}).get("name", "Unassigned")

        add(label + " · filament", filament(old["filament"]), filament(region["filament"]))

        def surface(ref):
            return next(
                (p["name"] for p in ctx["profiles"] if f"{p['id']}@{p['revision']}" == ref), ref or "Smooth"
            )

        add(label + " · surface", surface(old["surface"]), surface(region["surface"]))
        for key in ("height", "pitch", "angle"):
            add(
                label + " · " + key,
                old.get("surface_settings", {}).get(key),
                region.get("surface_settings", {}).get(key),
            )

        def pattern(d, r):
            spec = d["pattern_specs"].get(r["pattern"])
            return (
                f"{spec['name']} ({', '.join(filament(n) for n in spec['palette'])})" if spec else "Solid"
            )

        add(label + " · pattern", pattern(base, old), pattern(doc, region))
        if old.get("surface_settings", {}).get("bindings") != region.get("surface_settings", {}).get(
            "bindings"
        ):
            add(label + " · inks", "Original", "Reassigned")
    return changes


def appearance(doc, refs, owned):
    """Compare visible material, cross section, and treatment independently of display names and spool IDs."""

    def color(key):
        record = owned.get(key, object_design.NEUTRAL)
        return (record["color"].casefold(), record["material"].casefold())

    def look(region):
        surface = refs.get(region["surface"], {})
        treatment = (
            surface_library.applied_profile(surface, region.get("surface_settings", {})) if surface else {}
        )
        visible = {
            k: treatment[k]
            for k in ("kind", "height", "pitch", "angle", "seed", "band_width", "color_stops")
            if k in treatment
        }
        inks = None
        if region["surface_inks"]:
            inks = {
                role: color(key or region["filament"])
                for role, key in treatment.get("bindings", {}).items()
            }
        pattern = doc["pattern_specs"].get(region["pattern"])
        if pattern:
            pattern = {k: pattern[k] for k in ("palette", "rows", "layer", "repeats", "stretch", "phase")}
            pattern["palette"] = [color(key) for key in pattern["palette"]]
        return encoded([color(region["filament"]) if not pattern else None, visible, inks, pattern])

    rows, index = [], 0
    if doc.get("layout") == "parts":
        rows = [look(region) for region in doc["regions"]]
    else:
        for count, z in zip(band_counts(doc), [*doc["cuts"], doc["height"]]):
            row = [look(region) for region in doc["regions"][index : index + count]]
            index += count
            if all(cell == row[0] for cell in row):
                row = row[:1]
            if rows and rows[-1][0] == row:
                rows[-1][1] = z
            else:
                rows.append([row, z])
    masks = [look(r) for r in surface_masks.mask_regions(doc)]
    return encoded([doc["width"], doc["height"], doc["waist"], rows, masks])


def candidates(store, data):
    ctx = native_context(store, data)
    mode = ctx["mode"]
    count = patterns.integer(data.get("count", 1 if mode == "prompt" else 4), 1, 20, "Variant count")
    plan = data.get("_native_plan")
    if plan is not None:
        from .exploration_provider import envelope, validate

        args = validate(plan, envelope(ctx, data, ""))["arguments"]
        count = args["count"]
        ctx["active"] = args["target_indices"]
        ctx["palette"] = args["palette_ids"]
    seed = patterns.integer(data.get("seed", 1), 0, 2**31 - 1, "Seed")
    attempts = 1 if mode == "prompt" else min(160, count * 8)
    seen, produced = set(), 0
    if data.get("design") is not None or mode != "prompt":
        seen.add(appearance(ctx["original"], ctx["original_profiles"], ctx["owned"]))
    rng = random.Random(seed)
    warnings = list(ctx["warnings"])
    if mode == "shape" and (ctx["pinned"] or len(ctx["active"]) != len(assignments(ctx["base"]))):
        warnings.append("Global dimensions would move pinned or unselected regions.")
    if mode in ("color", "pattern") and not ctx["palette"]:
        warnings.append("Select compatible owned filaments for color exploration.")
    # Bindings on immutable parts/face masks can require spools outside the requested set.
    palette_usage = set(ctx["palette"])
    for _ in range(attempts):
        recipe = parse_prompt(ctx) if mode == "prompt" else propose(ctx, rng)
        if recipe is None:
            break
        # Persist canonical native schemas, including normalised pattern snapshots.
        recipe, _, refs, _, _ = object_design.validated(store, recipe)
        used = used_filaments(recipe, refs)
        if mode in ("color", "mixed", "pattern") and not used.issubset(palette_usage):
            if "A pinned or existing assignment requires a filament outside this palette." not in warnings:
                warnings.append("A pinned or existing assignment requires a filament outside this palette.")
            continue
        changes = differences(ctx["original"], recipe, ctx)
        fingerprint = appearance(recipe, refs, ctx["owned"])
        if fingerprint in seen or (not changes and (mode != "prompt" or data.get("design") is not None)):
            continue
        seen.add(fingerprint)
        produced += 1
        name = f"{recipe['name'][:65]} · {produced:02d}"
        recipe["name"] = name
        yield dict(
            id=str(produced),
            name=name,
            design=recipe,
            changes=changes,
            seed=seed,
            filament_ids=sorted(used),
            rationale=f"{len(changes)} native design changes",
        )
        if produced >= count:
            break
    if produced < count and mode != "prompt":
        warnings.append(f"{produced} distinct options satisfy this selection (requested {count}).")
    if mode == "prompt" and not produced:
        warnings.append("The requested edit matches the current design.")
    yield {"warnings": warnings}


def used_filaments(doc, profiles):
    used = set()
    for r in assignments(doc):
        if r["pattern"]:
            used.update(doc["pattern_specs"][r["pattern"]]["palette"])
        elif r["surface_inks"]:
            profile = profiles[r["surface"]]
            bindings = {**profile.get("bindings", {}), **r.get("surface_settings", {}).get("bindings", {})}
            used.update(n for n in bindings.values() if n)
            if not bindings.get("ground") and r["filament"]:
                used.add(r["filament"])
        elif r["filament"]:
            used.add(r["filament"])
    used.update(
        face["filament"]
        for face in doc.get("face_inlays", {}).values()
        if isinstance(face, dict) and face.get("filament")
    )
    used.update(stroke["filament"] for stroke in doc.get("slice_paint", []))
    used.update(stroke["filament"] for stroke in doc.get("surface_strokes", []) if stroke["filament"])
    used.update(stamp["filament"] for stamp in doc.get("stamps", []) if stamp.get("filament"))
    return used
