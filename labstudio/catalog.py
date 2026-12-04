"""Versioned, offline packaging catalog shared by the API and the renderer."""

import json
from pathlib import Path

CATALOG = json.loads(Path(__file__).with_name("spool-catalog.json").read_text())
PROFILES = {entry["id"]: entry for entry in CATALOG["profiles"]}
MATERIALS = {entry["id"]: entry for entry in CATALOG["materials"]}
MATERIAL_ALIASES = CATALOG.get("material_aliases", {})


def resolve_legacy_carrier(fields):
    """A former placeholder can be resolved from the owner's product and shade."""
    old = PROFILES.get(fields.get("profile_id"), {})
    if not old.get("legacy"):
        return fields
    line = MATERIALS.get(fields.get("material_id"), {})
    candidates = [
        option
        for option in line.get("options", [])
        if option["diameter_mm"] == fields.get("diameter_mm")
        and PROFILES[option["profile_id"]]["net_g"] == old["net_g"]
        and PROFILES[option["profile_id"]]["format"] == old["format"]
    ]
    code = (fields.get("code") or "").strip().casefold()
    matches = {
        o["profile_id"]
        for o in candidates
        if code
        and any(
            code == sku.casefold()
            for codes in o.get("codes", {}).values()
            for sku in codes
        )
    }
    if not matches:
        matches = {
            o["profile_id"] for o in candidates if fields.get("name") in o["colors"]
        }
    if len(matches) == 1:
        fields["profile_id"] = matches.pop()
    return fields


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
