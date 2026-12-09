"""Build an unsliced Bambu Studio project using locally installed presets."""
import base64
import binascii
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from .store import Conflict

PLATES = ("Textured PEI Plate", "High Temp Plate", "Cool Plate", "Engineering Plate", "Cool Plate SuperTack")
MACHINES = ("P1S", "P2S")
MAX_MODEL = 16 * 1024 * 1024


def validate_profile(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {"machine", "preset", "plate", "layer_height", "supports"}:
        raise ValueError("Choose valid slicer profile settings.")
    machine, preset = value.get("machine"), value.get("preset")
    if machine not in MACHINES or not isinstance(preset, str) or not 1 <= len(preset) <= 120 or "/" in preset or "\\" in preset:
        raise ValueError("Choose a P1S or P2S process preset.")
    plate, height, supports = value.get("plate","Textured PEI Plate"), value.get("layer_height"), value.get("supports","preset")
    if plate not in PLATES or supports not in ("preset", "off", "normal", "tree"):
        raise ValueError("Choose a build plate and support setting.")
    if height is not None and (type(height) not in (int, float) or not 0.05 <= height <= 0.32):
        raise ValueError("Use a layer height between 0.05 and 0.32 mm for the 0.4 mm nozzle.")
    return dict(machine=machine, preset=preset, plate=plate, layer_height=height, supports=supports)


def directories():
    config = Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / "BambuStudio"
    executable = shutil.which("bambu-studio")
    roots = []
    if executable:
        base = Path(executable).resolve().parent
        roots.extend([base / "resources/profiles/BBL", base / "../share/BambuStudio/resources/profiles/BBL"])
    roots.extend([Path("/usr/share/bambu-studio/resources/profiles/BBL"), config / "system/BBL"])
    return [p for p in roots if p.is_dir()], sorted((config / "user").glob("*/process"))


def preset_files(kind):
    system, user = directories()
    dirs = [root / kind for root in system] + (user if kind == "process" else [])
    return {p.stem: p for folder in dirs for p in folder.glob("*.json")}


def resolved(name, files, parents=()):
    if name not in files or name in parents:
        raise ValueError(f"Required Bambu Studio preset is unavailable: {name}")
    raw = json.loads(files[name].read_text())
    result = {}
    parents = (*parents, name)
    if raw.get("inherits"):
        result.update(resolved(raw["inherits"], files, parents))
    for part in raw.get("include", []):
        result.update(resolved(part, files, parents))
    result.update(raw)
    for key in ("inherits", "include"):
        result.pop(key, None)
    return result


def preset_choices():
    choices = {key: [] for key in MACHINES}
    files = preset_files("process")
    for name, path in files.items():
        try:
            raw = json.loads(path.read_text())
            if raw.get("instantiation") == "false" or name.startswith("fdm_"):
                continue
            if not raw.get("compatible_printers") and raw.get("inherits"):
                raw = resolved(name, files)
            for key in MACHINES:
                if f"Bambu Lab {key} 0.4 nozzle" in raw.get("compatible_printers", []):
                    choices[key].append(name)
        except (OSError, ValueError, KeyError):
            continue
    from . import orca_slice
    return {"orca_preview": bool(orca_slice.executable()), "machines": {key: sorted(names) for key, names in choices.items()}, "plates": PLATES,
            "project_export": bool(shutil.which("bambu-studio"))}


def filament_preset(row, machine, files):
    family = row.get("material") or ""
    # Select the manufacturer's generic process for this material and machine.
    # A missing material preset requires an explicit choice in the slicer.
    for name in (f"Generic {family} @BBL {machine}", f"Generic {family}"):
        if name not in files:
            continue
        config = resolved(name, files)
        if f"Bambu Lab {machine} 0.4 nozzle" in config.get("compatible_printers", []):
            config["filament_colour"] = [row["color"]]
            config["filament_settings_id"] = [name]
            return config
    raise ValueError(f"No installed generic {family} preset for {machine}. Export without a profile to assign it in Bambu Studio.")


def project_file(action, data, store, *, surface_tiles=None, surface_part=None, design_project=None, bed_brush_width=None):
    from .swatches import export, filament_row, text_filament
    executable = shutil.which("bambu-studio")
    if not executable:
        raise ValueError("Install Bambu Studio on the host to prepare a project with this profile.")
    profile_id = data.get("print_profile_id")
    machine = data.get("standard_machine")
    if profile_id is not None:
        if type(profile_id) is not int or machine is not None:
            raise ValueError("Choose one print profile.")
        saved = next((p for p in store.list("preferences") if p["id"] == profile_id and p.get("print_profile")), None)
        if saved is None:
            raise ValueError("This print profile is unavailable.")
        if data.get("print_profile_version", saved["version"]) != saved["version"]:
            raise Conflict("The print profile changed. Reopen the project settings.")
        profile = saved["print_profile"]
    else:
        profile = validate_profile(dict(machine=machine, preset="0.20mm Standard @BBL " + ("X1C" if machine=="P1S" else "P2S")))
    if action == "design" and design_project:
        rows = design_project[2]
    elif action == "surface" and surface_tiles:
        # Channel order matches first appearance in the physical plate.
        from .surface_mesh import plate_materials
        rows = plate_materials(surface_tiles)
    elif action == "palette":
        pal = next((p for p in store.list("palettes") if p["id"] == data.get("palette_id")), None)
        if not pal:
            raise ValueError("The palette is unavailable.")
        library = {r["id"]:r for r in store.list("filaments")}
        try:
            rows = [library[m["spool_id"]] for m in pal["members"]]
        except KeyError:
            raise Conflict("The palette changed. Reopen it to prepare the plate.") from None
    elif action in ("model", "reusable-spool"):
        row = filament_row(store, data.get("filament_id", 0))
        if row is None and action == "reusable-spool":
            row = {"name": "Generic PLA", "material": "PLA", "color": "#717375"}
        if not row:
            raise ValueError("Choose the model's filament.")
        rows = [row]
    elif action in ("swatch", "comparison"):
        from .markings import marking_fields
        # A standalone style uses its own markings. Bench and comparison requests
        # inherit any fields they did not override from the saved style.
        settings = data
        if action == "comparison" or "style" not in data or "house_version" in data:
            settings = {**store.swatch_style(), **data}
        base = filament_row(store, data.get("filament_id", 0))
        base = base or {"name": "Sample filament", "material": "PLA", "color": "#ADADAD"}
        rows = [base]
        marks = data if "fields" in data or "label" in data else settings
        if marking_fields(marks):
            accent = text_filament(settings.get("text_filament", "same"), store)
            if accent:
                # An unchosen lettering filament still needs its own editable project slot.
                rows.append({"material": base["material"], **accent})
    else:
        raise ValueError("Apply a print profile to a swatch or palette.")
    settings = dict(data)
    settings.pop("print_profile_id", None)
    settings.pop("standard_machine", None)
    if any(row.get("diameter_mm") not in (None, 1.75) for row in rows):
        raise ValueError("P1S and P2S projects require 1.75 mm filament.")
    extra_models = []
    purge = None
    if action == "design":
        blob, name = design_project[:2]
        if "purge_plan" in data:
            from . import purge_studio
            if len(rows) < 2 or any(row.get("material") != "PLA" for row in rows):
                raise ValueError("Choose at least two PLA filaments for Purge Studio.")
            purge = purge_studio.plan(data["purge_plan"], len(rows), float(data["height"]))
            if purge["bead_height"] is not None:
                if purge["bead_height"] < design_project[3] - 1e-6:
                    raise ValueError("The bead must cover at least the first print layer.")
                extra_models.append((purge_studio.BEAD + ".stl", purge_studio.bead_stl(purge["bead_height"], purge["bead_diameter"])))
    elif action == "reusable-spool":
        from .reusable_spools import design, model_file, part_name, verify_plate_layout
        style = data.get("style")
        label = design(style)["name"]
        name, blob = part_name(style, "socket"), model_file(style, "socket")
        extra_models.append((part_name(style, "keyed"), model_file(style, "keyed")))
    elif action == "model":
        encoded = data.get("stl_base64")
        if not isinstance(encoded, str) or len(encoded) > 4*((MAX_MODEL+2)//3):
            raise ValueError("Choose an STL up to 16 MiB.")
        try:
            blob = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError("The STL could not be read.") from None
        binary = len(blob) >= 134 and len(blob) == 84 + 50*int.from_bytes(blob[80:84], "little")
        if len(blob) > MAX_MODEL or not (binary or blob.lstrip().lower().startswith(b"solid")):
            raise ValueError("Choose a valid binary or ASCII STL up to 16 MiB.")
        from .custom_swatches import filename_stem
        name = filename_stem({"name":str(data.get("name") or "model")[:100], "id":"model"}) + ".stl"
    elif action == "surface":
        from .surface_mesh import plate
        if surface_part is None:
            blob, name = plate(surface_tiles), f"surface-{surface_tiles[0]['code']}.3mf"
        else:
            blob, name = surface_part, "surfaced-part.3mf"
    else:
        blob, _, name = export(action, settings, store)
    machine = profile["machine"]
    machine_name = f"Bambu Lab {machine} 0.4 nozzle"
    machine_values = resolved(machine_name, preset_files("machine"))
    machine_values["printer_settings_id"] = machine_name
    process = resolved(profile["preset"], preset_files("process"))
    if machine_name not in process.get("compatible_printers", []):
        raise ValueError("Choose a process preset compatible with this printer.")
    process["print_settings_id"] = profile["preset"]
    if profile["layer_height"] is not None:
        process["layer_height"] = str(profile["layer_height"])
    if action == "reusable-spool":
        process["wall_loops"] = str(max(4, int(process.get("wall_loops", 0))))
    if action == "design":
        process["layer_height"] = process["initial_layer_print_height"] = str(design_project[3])
        if bed_brush_width is not None:
            # The stock 0.5 mm first road drops a 0.4 mm underside inlay.
            # Keep its actual drawn width without enlarging the printed footprint.
            first_width = str(process.get("initial_layer_line_width", "0"))
            preset_width = (float(first_width[:-1]) * .004 if first_width.endswith("%") else float(first_width))
            if bed_brush_width < (preset_width or .5):
                process["initial_layer_line_width"] = str(bed_brush_width)
        if len(rows) > 1:
            process["wipe_tower_x"], process["wipe_tower_y"] = ["35"], ["145"]
    if action == "surface":
        authored = [t["profile"] for t in surface_tiles if t.get("sample_layers") or t["profile"]["kind"] in ("layered_check", "pattern")]
        if len({p["layer"] for p in authored}) > 1:
            raise ValueError("These samples require different layer heights. Prepare separate plates.")
        check = next(iter(authored), None)
        if check:
            process["layer_height"] = process["initial_layer_print_height"] = str(check["layer"])
            if check["kind"] == "pattern" and len(surface_tiles) == 1 and len(rows) > 1:
                # Single samples sit at bed center. Leave room for the purge tower
                # to grow in depth on courses containing several material changes.
                process["wipe_tower_x"], process["wipe_tower_y"] = ["35"], ["145"]
    if profile["supports"] != "preset":
        process["enable_support"] = "0" if profile["supports"] == "off" else "1"
        if profile["supports"] != "off":
            process["support_type"] = profile["supports"] + "(auto)"
    files = preset_files("filament")
    with tempfile.TemporaryDirectory(prefix="lab-studio-project-") as tmp:
        folder = Path(tmp)
        def write(filename, config):
            path = folder / filename
            path.write_text(json.dumps(config))
            return str(path)
        presets = [write("machine.json", machine_values), write("process.json", process)]
        channels = [write(f"filament-{i}.json", filament_preset(r, machine, files)) for i, r in enumerate(rows)]
        source = folder / Path(name).name
        source.write_bytes(blob)
        inputs = [str(source)]
        for filename, model in extra_models:
            extra = folder / filename
            extra.write_bytes(model)
            inputs.append(str(extra))
        target = folder / "project.3mf"
        cmd = [executable, "--datadir", str(folder / "config"), "--load-settings", ";".join(presets),
               "--load-filaments", ";".join(channels), "--curr-bed-type", profile["plate"],
               *(["--arrange", "1"] if extra_models else []), "--export-3mf", str(target), *inputs]
        try:
            result = subprocess.run(cmd, cwd=folder, env={**os.environ, "TMPDIR": str(folder)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError("Bambu Studio could not prepare this project.") from exc
        if result.returncode or not target.is_file():
            raise ValueError("Bambu Studio could not combine these settings. Check the process and filament presets.")
        project = target.read_bytes()
        stem = source.stem
        if purge is not None:
            project = purge_studio.configure(project, purge, len(rows))
            stem += "-purge-study"
        if action == "reusable-spool":
            verify_plate_layout(project, style)
            stem = f"Lab-{label}-R2-spool"
        return project, "model/3mf", f"{stem}-{machine}.3mf"
