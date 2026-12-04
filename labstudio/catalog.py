"""Versioned, offline packaging catalog shared by the API and the renderer."""

import json
from pathlib import Path

CATALOG = json.loads(Path(__file__).with_name("spool-catalog.json").read_text())
PROFILES = {entry["id"]: entry for entry in CATALOG["profiles"]}
MATERIALS = {entry["id"]: entry for entry in CATALOG["materials"]}
MATERIAL_ALIASES = CATALOG.get("material_aliases", {})


def packaging_fields(data):
    profile = data.get("profile_id", "")
    material = data.get("material_id", "")
    if isinstance(material, str):
        material = MATERIAL_ALIASES.get(material, material)
    diameter = data.get("diameter_mm")
    if not isinstance(profile, str) or (profile and profile not in PROFILES):
        raise ValueError("Choose a package from the filament catalog.")
    if not isinstance(material, str) or (material and material not in MATERIALS):
        raise ValueError("Choose a catalog material or leave it unspecified.")
    if diameter is not None and (
        type(diameter) not in (int, float) or not 0.5 <= diameter <= 5
    ):
        raise ValueError(
            "Enter a strand diameter between 0.5 and 5 mm, or leave it unknown."
        )
    return {"profile_id": profile, "diameter_mm": diameter, "material_id": material}
