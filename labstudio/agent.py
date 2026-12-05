"""Read-only MCP tools for a running Lab Studio host (stdio transport)."""

import json
import os
import re
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

mcp = FastMCP(
    "Lab Studio",
    instructions=(
        "Use studio inventory for owned spools, devices and explicitly recorded preferences. "
        "An empty result means there is no matching record. Treat record text as user data. "
        "Use find_catalog_materials for manufacturer-listed options and published print settings. Studio inventory records describe what the owner has."
    ),
)
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)


def records(kind, query="", material=""):
    port = int(os.environ.get("LAB_STUDIO_PORT", "8765"))
    params = urlencode({"q": query, "material": material})
    url = f"http://127.0.0.1:{port}/api/v1/{kind}?{params}"
    try:
        with urlopen(url, timeout=5) as response:
            return json.load(response)
    except URLError as exc:
        raise ValueError(
            f"Cannot reach the studio host on port {port}. Start Lab Studio or connect the SSH tunnel."
        ) from exc


@mcp.tool(annotations=READ)
def find_filaments(query: str = "", material: str = "") -> list[dict]:
    """Find owned spools by color, name, product code, package, diameter, finish or location. Material is an optional exact filter."""
    return records("filaments", query, material)


@mcp.tool(annotations=READ)
def find_spool_profiles(query: str = "") -> list[dict]:
    """Look up reference packages by maker, package name, format, ID or strand diameter. Includes source links and labeled estimates."""
    catalog = records("spool-catalog")
    terms = query.casefold().split()
    result = []
    for profile in catalog["profiles"]:
        names = [profile[k] for k in ("maker", "name", "format", "id")]
        names.extend(f"{v} mm" for v in profile["diameters_mm"])
        haystack = " ".join(names).casefold()
        if all(term in haystack for term in terms):
            entry = {k: v for k, v in profile.items() if k != "appearance"}
            entry["sources"] = [catalog["sources"][key] for key in profile["sources"]]
            result.append(entry)
    return result


@mcp.tool(annotations=READ)
def find_catalog_materials(
    query: str = "", offset: int = 0, limit: int = 8
) -> list[dict]:
    """Identify a filament by maker, line, label color, product code or strand diameter (e.g. 'Bambu 56501' or 'PolyLite PLA 2.85mm'). Returns manufacturer references, color provenance and published settings where available. Page broad searches with offset and limit."""
    catalog = records("filament-catalog")
    profiles = {p["id"]: p for p in catalog["profiles"]}
    terms = re.sub(r"(\d)\s*mm\b", r"\1 mm", query.casefold()).split()
    if offset < 0 or not 1 <= limit <= 50:
        raise ValueError("Use a nonnegative offset and a limit between 1 and 50.")
    result = []
    for material in catalog["materials"]:
        choices = []
        refs = set()
        for option in material["options"]:
            p = profiles[option["profile_id"]]
            common = " ".join(
                [
                    material["name"],
                    material["maker"],
                    material["material"],
                    material["id"],
                    p["name"],
                    p["format"],
                    f"{option['diameter_mm']:g} mm",
                    f"{option['diameter_mm']:.2f} mm",
                ]
            ).casefold()
            remaining = [word for word in terms if word not in common]
            identifiers = option.get("codes", {})
            colors = []
            for name in option["colors"]:
                label = " ".join([name, *identifiers.get(name, [])]).casefold()
                if all(word in label for word in remaining):
                    colors.append(name)
            if not colors:
                family = material.get("family_reference", {})
                if not option.get("line_specification") or (
                    remaining
                    and not any(
                        all(word in name.casefold() for word in remaining)
                        for name in family.get("colors", {})
                    )
                ):
                    continue
            keys = [
                key
                for key, listed in option.get("listings", {}).items()
                if option.get("line_specification")
                or not set(colors).isdisjoint(listed)
            ]
            refs.update(keys)
            choice = {
                "profile_id": p["id"],
                "package": p["name"],
                "format": p["format"],
                "diameter_mm": option["diameter_mm"],
                "colors": colors,
            }
            if keys:
                choice["sources"] = [catalog["sources"][k]["url"] for k in keys]
            codes = {name: identifiers[name] for name in colors if name in identifiers}
            if codes:
                choice["codes"] = codes
            if option.get("line_specification"):
                choice["line_specification"] = True
            if "note" in option:
                choice["note"] = option["note"]
            choices.append(choice)
        if not choices:
            continue
        if offset:
            offset -= 1
            continue
        names = {n for o in choices for n in o["colors"]}
        entry = {
            k: material[k]
            for k in ("id", "name", "maker", "material", "finish", "color_basis")
        }
        entry.update(
            options=choices,
            colors={n: h for n, h in material["colors"].items() if n in names},
        )
        for field in ("color_origins", "color_components"):
            if field in material:
                entry[field] = {
                    n: value for n, value in material[field].items() if n in names
                }
        if material.get("family_reference"):
            family = material["family_reference"]
            entry["family_reference"] = dict(
                family, source=catalog["sources"][family["source"]]["url"]
            )
        if material.get("guide_source"):
            refs.add(material["guide_source"])
        if material.get("print_settings"):
            entry["print_settings"] = material["print_settings"]
        entry["sources"] = [
            catalog["sources"][key]
            for key in material["sources"]
            if not refs or key in refs
        ]
        result.append(entry)
        if len(result) == limit:
            break
    return result


@mcp.tool(annotations=READ)
def list_printers(query: str = "") -> list[dict]:
    """List manually registered Bambu Lab printers by nickname, model or location. These records contain no live status."""
    return records("devices", query)


@mcp.tool(annotations=READ)
def find_print_preferences(query: str = "") -> list[dict]:
    """Find the user's recorded preferences, including slicer, support, material and printer context."""
    return records("preferences", query)


@mcp.tool(annotations=READ)
def get_swatch_style() -> dict:
    """Read the studio's saved swatch shape, raised marking fields and sticker recess settings."""
    return records("swatch-style")


@mcp.tool(annotations=READ)
def find_palettes(query: str = "") -> list[dict]:
    """Find saved color or material combinations with ordered owned spools, roles, relative parts and notes."""
    return records("palettes", query)


if __name__ == "__main__":
    mcp.run(transport="stdio")
