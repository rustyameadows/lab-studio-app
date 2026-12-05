"""Build an unsliced Bambu Studio project using locally installed presets."""
import base64
import binascii
import json
import os
import shutil
import subprocess
import sys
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


def bambu_executable():
    executable = shutil.which("bambu-studio")
    if not executable and sys.platform == "darwin":
        from .slicer import BAMBU_STUDIO_BUNDLES, mac_application

        app = mac_application(BAMBU_STUDIO_BUNDLES)
        if app:
            binary = app / "Contents" / "MacOS" / "BambuStudio"
            if binary.is_file() and os.access(binary, os.X_OK):
                return str(binary)
    return executable


def directories():
    config_root = "Library/Application Support" if sys.platform == "darwin" else ".config"
    config = Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / config_root) / "BambuStudio"
    executable = bambu_executable()
    roots = []
    if executable:
        base = Path(executable).resolve().parent
        roots.extend([base / "resources/profiles/BBL", base / "../share/BambuStudio/resources/profiles/BBL"])
        if sys.platform == "darwin":
            roots.append(base.parent / "Resources" / "profiles" / "BBL")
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
    return {"machines": {key: sorted(names) for key, names in choices.items()}, "plates": PLATES}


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


def project_file(action, data, store, *, surface_tiles=None):
    from .swatches import export, filament_row, text_filament
    executable = bambu_executable()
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
    if action == "surface" and surface_tiles:
        # Channel order matches first appearance in the physical plate.
        rows = list({t["filament"]["id"]:t["filament"] for t in surface_tiles}.values())
    elif action == "palette":
        pal = next((p for p in store.list("palettes") if p["id"] == data.get("palette_id")), None)
        if not pal:
            raise ValueError("The palette is unavailable.")
        library = {r["id"]:r for r in store.list("filaments")}
        try:
            rows = [library[m["spool_id"]] for m in pal["members"]]
        except KeyError:
            raise Conflict("The palette changed. Reopen it to prepare the plate.") from None
    elif action == "model":
        row = filament_row(store, data.get("filament_id"))
        if not row:
            raise ValueError("Choose the model's filament.")
        rows = [row]
    elif action == "swatch":
        house = {**store.swatch_style(), **data}
        base = filament_row(store, data.get("filament_id", 0))
        if not base:
            raise ValueError("Select a filament to apply a print profile.")
        rows = [base]
        if house.get("fields") and house.get("text_filament") not in ("same", None):
            accent = text_filament(house["text_filament"], store)
            if not accent.get("id"):
                raise ValueError("Choose a library filament for the lettering before applying a print profile.")
            rows.append(accent)
    else:
        raise ValueError("Apply a print profile to a swatch or palette.")
    settings = dict(data)
    settings.pop("print_profile_id", None)
    settings.pop("standard_machine", None)
    if any(row.get("diameter_mm") not in (None, 1.75) for row in rows):
        raise ValueError("P1S and P2S projects require 1.75 mm filament.")
    if action == "model":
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
        blob, name = plate(surface_tiles), f"surface-{surface_tiles[0]['code']}.3mf"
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
        target = folder / "project.3mf"
        cmd = [executable, "--datadir", str(folder / "config"), "--load-settings", ";".join(presets),
               "--load-filaments", ";".join(channels), "--curr-bed-type", profile["plate"],
               "--export-3mf", str(target), str(source)]
        try:
            result = subprocess.run(cmd, cwd=folder, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError("Bambu Studio could not prepare this project.") from exc
        if result.returncode or not target.is_file():
            raise ValueError("Bambu Studio could not combine these settings. Check the process and filament presets.")
        return target.read_bytes(), "model/3mf", f"{source.stem}-{machine}.3mf"
