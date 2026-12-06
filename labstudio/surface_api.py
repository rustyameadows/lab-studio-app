"""Shared HTTP surface workflows for the desktop, web and MCP clients."""

import re

from . import surface_library as library
from . import surface_mesh as geometry
from .sample_size import size_options, fit_parts
from .surface_forms import SHAPES, template_bytes, shape_name, solid_sample
from .custom_swatches import import_stl


def route(handler, parts, method, params):
    store, reply = handler.server.store, handler.reply
    if parts[:1] == ["patterns"]:
        from . import patterns
        if parts[1:2] == ["collection"] and method == "GET":
            from .pattern_collection import STUDIES, get_study
            if len(parts) == 2:
                return reply(200, STUDIES)
            if len(parts) == 3:
                return reply(200, get_study(parts[2]))
        if parts == ["patterns"] and method == "GET":
            return reply(200, patterns.list_designs(store))
        if parts == ["patterns"] and method == "POST":
            return reply(201, patterns.save(store, handler.body()))
        if len(parts) == 2 and parts[1].isdigit():
            if method == "GET":
                return reply(200, patterns.read(store, int(parts[1])))
            if method == "PUT":
                return reply(200, patterns.save(store, handler.body(), int(parts[1])))
        if parts == ["patterns", "form"] and method == "POST":
            data = handler.body()
            return reply(200, patterns.template(data.get("shape"), data.get("columns"), data.get("repeats"), data.get("sample_height_mm"),
                                                 data.get("sample_width_mm"), data.get("sample_depth_mm"), data.get("sample_diameter_mm")))
        if parts == ["patterns", "export"] and method == "POST":
            data = handler.body()
            tile = patterns.tile_for(store, data)
            if data.get("standard_machine") or data.get("print_profile_id"):
                from .print_profiles import project_file
                blob, _, _ = project_file("surface", data, store, surface_tiles=[tile])
            else:
                blob = geometry.plate([tile])
            return reply(200, blob, "model/3mf", f"pattern-{tile['code']}.3mf")
    if len(parts) == 2 and parts[0] == "forms" and parts[1] in SHAPES[1:] and method == "GET":
        sizes = [float(params[k][0]) if k in params else None for k in ("height","width","depth","diameter")]
        return reply(200, template_bytes(parts[1], *sizes), "application/octet-stream")
    if parts == ["stipple-noise"] and method == "GET":
        seed = params.get("seed", [""])[0]
        if not re.fullmatch(r"[0-9]{1,5}", seed) or int(seed) > 65535:
            raise ValueError("Choose a pattern seed from 0 to 65535.")
        table = geometry.stipple_noise(int(seed)).astype("<f4")
        return reply(200, table.tobytes(), "application/octet-stream")
    if parts == ["profiles"]:
        if method == "GET":
            return reply(200, library.profiles(store))
        if method == "POST":
            return reply(201, library.save(store, handler.body()))
    if (
        len(parts) >= 2
        and parts[0] == "profiles"
        and re.fullmatch(r"[1-9]\d{0,9}", parts[1])
    ):
        item = int(parts[1])
        if len(parts) == 2:
            if method == "GET":
                revision = int(params["revision"][0]) if "revision" in params else None
                return reply(200, library.read(store, item, revision))
            if method == "PUT":
                return reply(200, library.save(store, handler.body(), item))
        if parts[2:] == ["samples"] and method == "GET":
            return reply(200, library.samples(store, item))
    if parts == ["preview"] and method == "POST":
        data = handler.body()
        spec = library.validated(data)
        shape = shape_name(data.get("shape", "tile"))
        spec.update(size_options(data, shape, spec["layer"], minimum_height=.05))
        if spec.get("sample_layers"):
            spec["sample_height_mm"] = round(spec["sample_layers"]*spec["layer"],6)
        if spec["kind"] == "layered_check":
            from .layered_check import body
            solid = body(shape, spec)
        elif shape != "tile" or any(key.startswith("sample_") for key in spec):
            solid = geometry.sample_solid(shape, spec)
        else:
            solid = None
        if solid is not None:
            return reply(200, geometry.stl(fit_parts([("", None, solid)], spec)[0][2]), "model/stl")
        body = geometry.preview(
            *(spec[k] for k in ("kind", "height", "pitch", "angle", "seed")), spec.get("band_width", 60)
        )
        return reply(200, body, "model/stl")
    if parts in (["plate"], ["plan"], ["tile-preview"]) and method == "POST":
        data = handler.body()
        tiles = library.plan(store, data)
        if parts == ["plate"] and "expected_codes" in data:
            if data["expected_codes"] != [t["code"] for t in tiles]:
                from .store import Conflict

                raise Conflict(
                    "A selected filament changed. Refresh the preview before exporting."
                )
        if parts == ["tile-preview"]:
            tile = next((t for t in tiles if t["code"] == data.get("code")), None)
            if not tile:
                raise ValueError("The filament changed. Refresh the plate.")
            return reply(200, geometry.tile_preview(tile), "model/stl")
        if parts == ["plan"]:
            return reply(200, tiles)
        if data.get("standard_machine") or data.get("print_profile_id"):
            from .print_profiles import project_file

            body, _, name = project_file("surface", data, store, surface_tiles=tiles)
        else:
            body, name = geometry.plate(tiles), f"surface-{tiles[0]['code']}.3mf"
        library.register(store, tiles)
        return reply(200, body, "model/3mf", name)
    if (
        len(parts) == 3
        and parts[0] == "tiles"
        and parts[2] == "results"
        and method == "POST"
    ):
        return reply(201, library.observe(store, parts[1], handler.body()))
    if (
        len(parts) == 3
        and parts[0] == "results"
        and parts[2] == "photo"
        and parts[1].isdigit()
        and method == "GET"
    ):
        return reply(200, library.photo(store, int(parts[1])), "image/jpeg")
    if parts == ["apply"] and method == "POST":
        data = handler.body(limit=2_900_000)
        if type(data.get("id")) is not int or type(data.get("revision")) is not int:
            raise ValueError("Choose a saved surface revision.")
        spec = library.read(store, data["id"], data["revision"])
        values = [library.number(data.get(k), 2, 80, k) for k in ("width", "height")]
        offsets = [
            library.number(data.get(k, 0), -1000, 1000, k)
            for k in ("offset_u", "offset_v")
        ]
        mesh = import_stl(
            {"name": "surface", "stl_base64": data.get("stl_base64")},
            preserve_position=True,
        )[-1]
        if data.get("format") == "3mf":
            if spec["kind"] not in library.RELIEF_TYPES:
                raise ValueError("Choose a raised surface profile for a colored part.")
            tile, = library.plan(store, {"id": spec["id"], "revision": spec["revision"],
                                         "filaments": [data.get("filament_id")]})
            blob = geometry.apply_face(mesh, spec, data.get("face"), *values, *offsets, tile=tile)
            if data.get("standard_machine") or data.get("print_profile_id"):
                from .print_profiles import project_file
                blob, _, name = project_file("surface", data, store, surface_tiles=[tile], surface_part=blob)
            else:
                name = "surfaced-part.3mf"
            return reply(200, blob, "model/3mf", name)
        return reply(
            200,
            geometry.apply_face(mesh, spec, data.get("face"), *values, *offsets),
            "model/stl",
            "surfaced-part.stl",
        )
    return reply(404, {"error": "Unknown surface operation."})
