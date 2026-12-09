import asyncio
import json
import os
import shutil
import struct
import sys
import tempfile
import threading
import unittest
from contextlib import asynccontextmanager
from importlib.util import find_spec
from pathlib import Path

from labstudio.server import make_server


@unittest.skipUnless(
    find_spec("mcp"), "Install requirements-mcp.txt to run the stdio integration test"
)
class AgentTest(unittest.TestCase):
    @asynccontextmanager
    async def studio(self):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client

        with (
            tempfile.TemporaryDirectory() as tmp,
            make_server(Path(tmp) / "studio.db", 0, demo=True) as host,
        ):
            threading.Thread(target=host.serve_forever, daemon=True).start()
            config = StdioServerParameters(
                command=sys.executable,
                args=["-m", "labstudio.agent"],
                env={**os.environ, "LAB_STUDIO_PORT": str(host.server_port)},
            )
            try:
                async with (
                    stdio_client(config) as streams,
                    ClientSession(*streams) as client,
                ):
                    await client.initialize()
                    yield host, client
            finally:
                host.shutdown()

    def test_review_a_local_exploration_over_stdio(self):
        asyncio.run(self.review_exploration())

    async def review_exploration(self):
        from labstudio.demo import seed

        async with self.studio() as (host, client):
            seed(host.store)

            async def call(tool, **args):
                response = await client.call_tool(tool, args)
                self.assertFalse(response.isError, str(response.content))
                return response.structuredContent

            self.assertEqual((await call("get_design_capabilities"))["version"], 1)
            started = await call("explore_object_design", request_id="agent-create", form="pencil-cup",
                                 mode="prompt", prompt="Make the cup 90 mm tall")
            session_id = started["id"]
            async with asyncio.timeout(20):
                while True:
                    snapshot = await call("get_design_exploration", session_id=session_id)
                    if snapshot["status"] != "generating":
                        break
                    await asyncio.sleep(.05)
            self.assertEqual(snapshot["status"], "ready", snapshot["error"])
            cid = str(snapshot["candidates"][0]["id"])
            mark = await call("review_design_exploration", session_id=session_id, action="shortlist", selected=True,
                              request_id="agent-shortlist", revision=snapshot["revision"], candidate_id=cid)
            self.assertTrue(mark["selected"])
            child = await call("explore_object_design", request_id="agent-refine", parent_session_id=session_id,
                               parent_candidate_id=cid, mode="prompt", prompt="Make the cup 77 mm tall")
            self.assertEqual(child["parent_candidate"]["candidate_id"], cid)
            self.assertEqual(child["source_design"], snapshot["candidates"][0]["design"])

            action = dict(session_id=session_id, action="accept", request_id="agent-accept",
                          revision=snapshot["revision"], candidate_id=str(snapshot["candidates"][0]["id"]))
            accepted = (await call("review_design_exploration", **action))["accepted_design"]
            replay = (await call("review_design_exploration", **action))["accepted_design"]
            self.assertEqual(replay["id"], accepted["id"])
            native = await call("get_object_library", design_id=accepted["id"])
            self.assertEqual(native["height"], 90)
            self.assertEqual(native["form"], "pencil-cup")

    def test_surface_recipes_and_print_results(self):
        asyncio.run(self.surface_samples())

    async def surface_samples(self):
        from labstudio.demo import seed
        async with self.studio() as (host, client):
            seed(host.store)
            async def call(tool, **args):
                result = await client.call_tool(tool, args)
                self.assertFalse(result.isError, str(result.content))
                return result.structuredContent
            row, = (await call("find_surface_profiles", query="Ribbed Grip"))["result"]
            filament = host.store.list("filaments")[0]["id"]
            prepared = await call("prepare_surface_plate",profile_id=row["id"],revision=row["revision"],
                                  filaments=[filament],mode="relief")
            path = Path(prepared["path"])
            self.addCleanup(path.unlink, missing_ok=True)
            self.assertTrue(path.read_bytes().startswith(b"PK"))
            code = prepared["tiles"][0]["code"]
            await call("record_surface_result",tile_code=code,notes="Demo observation")
            tiles = (await call("get_surface_samples",profile_id=row["id"]))["result"]
            tile, = [t for t in tiles if t["code"] == code]
            self.assertEqual(tile["results"][0]["notes"], "Demo observation")

            second, third = [f["id"] for f in host.store.list("filaments")[1:3]]
            woven = await call("save_surface_profile", name="Basket test", kind="weave",
                               height=1.2, pitch=6, band_width=60,
                               bindings={"ground":filament,"warp":second,"weft":third})
            plate = await call("prepare_surface_plate", profile_id=woven["id"],revision=woven["revision"],
                               filaments=[filament],weft_id=filament)
            self.addCleanup(Path(plate["path"]).unlink, missing_ok=True)
            yarns = plate["tiles"][0]["yarns"]
            self.assertEqual([yarns[k]["id"] for k in ("warp","weft")],[second,filament])

    def test_agent_can_stage_and_start_a_simulated_plate(self):
        asyncio.run(self.queue_sample())

    async def queue_sample(self):
        from labstudio.demo import seed
        from tests.test_print_queue import plate_file

        async with self.studio() as (host, client):
            seed(host.store)
            printer = next(d for d in host.store.list("devices") if d["model"] == "P1S")

            async def call(tool, **args):
                response = await client.call_tool(
                    tool, {"printer_id": printer["id"], **args}
                )
                self.assertFalse(response.isError, str(response.content))
                return response.structuredContent

            view = await call("get_print_queue")
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "Sample.gcode.3mf"
                path.write_bytes(
                    plate_file("P1S", material=view["loads"]["rear"]["material"])
                )
                (job,) = (await call("queue_sliced_plate", file_path=str(path)))["jobs"]
            view = await call("get_print_queue")
            queued = next(j for j in view["queue"] if j["id"] == job)
            view = await call(
                "edit_waiting_plate",
                job_id=job,
                version=queued["version"],
                action="next",
            )
            head = view["queue"][0]
            run = await call(
                "start_queued_plate",
                job_id=head["id"],
                version=head["version"],
                token=view["start_token"],
                mapping={"1": "rear"},
                bed_clear=True,
            )
            self.assertEqual(run["current"][0]["id"], head["id"])
            self.assertEqual(run["current"][0]["phase"], "printing")
            all_jobs = await client.call_tool("get_studio_print_queue", {})
            self.assertFalse(all_jobs.isError)
            self.assertEqual({j["printer_name"] for j in all_jobs.structuredContent["current"]}, {"P1S", "P2S"})


    def test_stdio_client_queries_host_data(self):
        asyncio.run(self.query_host())

    async def query_host(self):
        async with self.studio() as (host, client):
            olive = host.store.save(
                "filaments", {"name": "Olive", "material": "PETG", "color": "#508144"}
            )
            oat = host.store.save("filaments", {"name": "Oat", "material": "PLA"})
            host.store.save(
                "palettes",
                {
                    "name": "Olive and oat",
                    "focus": "Color & material",
                    "members": [
                        {"spool_id": olive["id"], "role": "shell"},
                        {"spool_id": oat["id"], "role": "accent"},
                    ],
                },
            )
            host.store.save("devices", {"name": "Bench", "model": "A1"})
            host.store.save(
                "preferences",
                {
                    "name": "PETG supports",
                    "category": "Supports",
                    "notes": "Use a dedicated interface.",
                },
            )
            tools = (await client.list_tools()).tools
            annotations = {tool.name: tool.annotations for tool in tools}
            for name in (
                "get_print_context",
                "find_filaments",
                "list_printers",
                "find_print_preferences",
            ):
                self.assertTrue(annotations[name].readOnlyHint)
            for name in (
                "create_studio_record",
                "set_filament_load",
                "delete_studio_record",
            ):
                self.assertFalse(annotations[name].readOnlyHint)
            self.assertTrue(annotations["delete_studio_record"].destructiveHint)
            for name, args, expected in [
                (
                    "find_filaments",
                    {"query": "green", "material": "PETG"},
                    "Olive",
                ),
                ("list_printers", {}, "Bench"),
                ("get_swatch_style", {}, "medallion"),
                ("get_pattern_collection", {}, "optical-fade"),
                ("get_pattern_collection", {"slug": "shot-silk"}, "rows"),
                (
                    "find_catalog_materials",
                    {"query": "Panchroma Matte refill"},
                    "Matte Arctic Teal",
                ),
                (
                    "find_spool_profiles",
                    {"query": "polymaker 2.85"},
                    "published_mm",
                ),
                (
                    "find_catalog_materials",
                    {"query": "Bambu 56501 2.85mm"},
                    "Grass Green",
                ),
                (
                    "find_catalog_materials",
                    {"query": "HATCHBOX 3.00mm black"},
                    "3.0",
                ),
                (
                    "find_catalog_materials",
                    {"query": "SUNLU PLA 3.00mm olive green"},
                    "line_specification",
                ),
                ("find_palettes", {"query": "green shell"}, "Olive and oat"),
                (
                    "find_print_preferences",
                    {"query": "supports"},
                    "dedicated interface",
                ),
            ]:
                result = await client.call_tool(name, args)
                self.assertFalse(result.isError)
                self.assertIn(expected, str(result.content))

    def test_parts_inventory_for_a_build(self):
        asyncio.run(self.parts_inventory())

    async def parts_inventory(self):
        from labstudio.demo import seed_parts
        async with self.studio() as (host, client):
            seed_parts(host.store)

            async def call(name, **args):
                result = await client.call_tool(name, args)
                self.assertFalse(result.isError, str(result.content))
                return result.structuredContent

            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertTrue(tools["find_parts"].annotations.readOnlyHint)
            screw, = (await call("find_parts", query="M3x8 screw", min_quantity=4))["result"]
            self.assertEqual((screw["quantity"], screw["kit"]), (24, "Metric fastener kit"))
            self.assertEqual((await call("find_parts", query="M4 nuts", min_quantity=1))["result"], [])
            self.assertEqual((await call("find_parts", query="washers", min_quantity=1))["result"], [])
            washer, = (await call("find_parts", query="washer"))["result"]
            self.assertIsNone(washer["quantity"])
            part = await call("create_studio_record", record=dict(kind="parts", name="Socket head screw",
                              category="Screws & bolts", specification="M30 × 8 mm", kit="Large metric kit"))
            self.assertIsNone(part["quantity"])
            self.assertEqual(len((await call("find_parts", query="M3 × 8mm"))["result"]), 1)
            updated = await call("update_studio_record", record_id=part["id"], version=part["version"],
                                 changes=dict(kind="parts", quantity=3))
            self.assertEqual((updated["quantity"], updated["specification"]), (3, "M30 × 8 mm"))
            stale = await client.call_tool("update_studio_record", {"record_id": part["id"],
                            "version": part["version"], "changes": {"kind":"parts", "quantity":2}})
            self.assertTrue(stale.isError)
            invalid = await client.call_tool("update_studio_record", {"record_id": part["id"],
                            "version": updated["version"], "changes": {"kind":"parts", "quantity":-2}})
            self.assertTrue(invalid.isError)
            await call("delete_studio_record", kind="parts", record_id=part["id"], version=updated["version"])
            self.assertEqual((await call("find_parts", query="M30"))["result"], [])

    def test_agent_prepares_palettes_profiles_and_matches_a_bay(self):
        asyncio.run(self.prepare_projects())

    async def prepare_projects(self):
        from labstudio.demo import seed
        import zipfile
        async with self.studio() as (host, client):
            seed(host.store)

            async def call(name, **args):
                result = await client.call_tool(name, args)
                self.assertFalse(result.isError, str(result.content))
                return result.structuredContent

            palette = host.store.list("palettes")[0]
            file = await call("prepare_palette_swatch", palette_id=palette["id"], version=palette["version"], layout="pieces")
            path = Path(file["path"])
            self.addCleanup(path.unlink, missing_ok=True)
            with zipfile.ZipFile(path) as z:
                from xml.etree import ElementTree as ET
                self.assertEqual(len(ET.fromstring(z.read("3D/3dmodel.model")).findall(".//{*}build/{*}item")),3)
            printer = host.store.list("devices")[-1]
            report = await call("get_printer_status", printer_id=printer["id"])
            seen = report["ams_matches"]["ams1"]
            await call("match_ams_slot", printer_id=printer["id"], version=report["device_version"],
                       slot="ams1", observation=seen["observation"], filament_id=seen["recorded_id"])
            ctx = await call("get_print_context", query="Ice Blue", printer_id=printer["id"])
            self.assertEqual(ctx["filaments"][0]["loaded_on"][0]["source"],"confirmed")
            presets = await call("list_process_presets")
            self.assertIn("P2S",presets["machines"])
            pref = await call("create_studio_record",record={"kind":"preferences","name":"Studio matte","printer":"P2S",
                             "print_profile":{"machine":"P2S","preset":"0.20mm Standard @BBL P2S","layer_height":0.16}})
            self.assertEqual(pref["print_profile"]["supports"],"preset")
            if shutil.which("bambu-studio") and pref["print_profile"]["preset"] in presets["machines"]["P2S"]:
                project = await call("prepare_model_project", stl_path=str(Path(__file__).resolve().parents[1]/"examples/switchback/Switchback.stl"),
                                     filament_id=seen["recorded_id"], print_profile_id=pref["id"])
                path = Path(project["path"])
                self.addCleanup(path.unlink, missing_ok=True)
                with zipfile.ZipFile(path) as z:
                    config=json.loads(z.read("Metadata/project_settings.config"))
                    self.assertEqual(config["layer_height"], "0.16")

    def test_agent_plans_and_manages_a_print(self):
        asyncio.run(self.plan_and_manage())

    async def plan_and_manage(self):
        async with self.studio() as (host, client):
            olive = host.store.save(
                "filaments", {"name": "Olive", "material": "PETG", "color": "#508144"}
            )

            async def call(tool, **args):
                result = await client.call_tool(tool, args)
                self.assertFalse(result.isError, str(result.content))
                return result.structuredContent

            async def fails(tool, fragment, **args):
                result = await client.call_tool(tool, args)
                self.assertTrue(result.isError, str(result.content))
                self.assertIn(fragment, str(result.content))

            pink = await call(
                "create_studio_record",
                record={
                    "kind": "filaments",
                    "name": "sakura pink",
                    "material_id": "ele-pla-matte",
                    "profile_id": "elegoo-card",
                    "location": "Dry box",
                },
            )
            self.assertEqual(
                (
                    pink["name"],
                    pink["brand"],
                    pink["material"],
                    pink["diameter_mm"],
                ),
                ("Sakura Pink", "ELEGOO", "PLA", 1.75),
            )
            other_pink = await call(
                "create_studio_record",
                record={
                    "kind": "filaments",
                    "name": "Petal",
                    "material": "PLA",
                    "color": "#efafce",
                },
            )
            printer = await call(
                "create_studio_record",
                record={
                    "kind": "devices",
                    "name": "Color bench",
                    "model": "P2S",
                    "accessory": "ams-2-pro",
                    "loads": {"rear": olive["id"], "ams1": other_pink["id"]},
                },
            )
            rule = await call(
                "create_studio_record",
                record={
                    "kind": "preferences",
                    "name": "Pink samples",
                    "notes": "Use two walls.",
                    "category": "Slicer",
                    "material": "PLA",
                    "printer": "Color bench",
                },
            )
            context = await call(
                "get_print_context", query="pink", printer_id=printer["id"]
            )
            live = await call("get_printer_status", printer_id=printer["id"])
            self.assertEqual(live["connection"], "demo")
            self.assertEqual(live["action"], "pause")
            paused = await call(
                "control_printer_job",
                printer_id=printer["id"],
                action="pause",
                token=live["token"],
            )
            self.assertEqual(paused["report"]["state"], "PAUSE")
            await fails(
                "control_printer_job",
                "409",
                printer_id=printer["id"],
                action="pause",
                token=live["token"],
            )
            self.assertEqual(context["studio_mode"], "demo")
            # The manual pink assignment conflicts with the blue telemetry.
            self.assertTrue(all(not f["loaded_on"] for f in context["filaments"]))
            self.assertIsNone(context["printers"][0]["slots"]["ams1"])
            self.assertEqual(live["ams_matches"]["ams1"]["recorded_id"], other_pink["id"])
            self.assertIsNone(context["printers"][0]["slots"]["ams2"])
            self.assertIn(rule["id"], [p["id"] for p in context["preferences"]])
            self.assertEqual(
                context["manufacturer_settings"]["ele-pla-matte"]["settings"][
                    "nozzle_c"
                ],
                [190, 230],
            )
            await fails(
                "set_filament_load",
                "existing library filament",
                printer_id=printer["id"],
                version=printer["version"],
                slot="ams2",
                filament_id=99999,
            )
            loaded = await call(
                "set_filament_load",
                printer_id=printer["id"],
                version=printer["version"],
                slot="ams2",
                filament_id=pink["id"],
            )
            self.assertEqual(loaded["loads"], {**printer["loads"], "ams2": pink["id"]})
            # The UI/API races the agent. A stale second write cannot undo either edit.
            host.store.save(
                "devices", {**loaded, "notes": "from the desktop"}, loaded["id"]
            )
            await fails(
                "set_filament_load",
                "changed",
                printer_id=loaded["id"],
                version=loaded["version"],
                slot="ams2",
                filament_id=None,
            )
            ctx = await call(
                "get_print_context", query="Sakura", printer_id=printer["id"]
            )
            self.assertEqual(ctx["filaments"][0]["loaded_on"], [])
            self.assertEqual(ctx["printers"][0]["live_status"]["ams_matches"]["ams2"]["state"], "empty")
            updated = await call(
                "update_studio_record",
                record_id=pink["id"],
                version=pink["version"],
                changes={"kind": "filaments", "swatched": True},
            )
            self.assertTrue(updated["swatched"])
            self.assertEqual(updated["location"], "Dry box")
            await fails(
                "update_studio_record",
                "changed",
                record_id=pink["id"],
                version=pink["version"],
                changes={"kind": "filaments", "name": "old"},
            )
            await fails(
                "delete_studio_record",
                "Unload",
                kind="filaments",
                record_id=pink["id"],
                version=updated["version"],
            )
            palette = await call(
                "create_studio_record",
                record={
                    "kind": "palettes",
                    "name": "Petals",
                    "members": [
                        {"spool_id": pink["id"], "role": "Body", "parts": 3},
                        {"spool_id": other_pink["id"]},
                    ],
                },
            )
            await call(
                "update_studio_record",
                record_id=palette["id"],
                version=palette["version"],
                changes={"kind": "palettes", "notes": "Keep the order"},
            )
            self.assertEqual(
                [m["spool_id"] for m in host.store.list("palettes")[-1]["members"]],
                [pink["id"], other_pink["id"]],
            )
            await call(
                "update_studio_record",
                record_id=rule["id"],
                version=rule["version"],
                changes={"kind": "preferences", "notes": "Use three walls."},
            )
            history = await call(
                "log_filament_print",
                filament_id=pink["id"],
                name="Desk tray",
                printed_on="2026-10-15",
                photo="data:image/jpeg;base64,/9j/2Q==",
            )
            result = await client.call_tool(
                "view_filament_photo",
                {"filament_id": pink["id"], "print_id": history["id"]},
            )
            self.assertEqual(result.content[0].type, "image")
            log = await call("list_filament_prints", filament_id=pink["id"])
            self.assertEqual(log["result"][0]["name"], "Desk tray")
            await call(
                "remove_filament_print",
                filament_id=pink["id"],
                print_id=history["id"],
            )
            style = await call("get_swatch_style")
            await call(
                "set_swatch_style",
                version=style["version"],
                style="tile",
                fields=["brand", "color"],
                sticker=True,
            )
            style = await call("get_swatch_style")
            self.assertEqual(style["fields"], ["brand", "color"])
            proof = await call(
                "preview_swatch_markings",
                filament_id=pink["id"],
                fields=["brand", "color"],
                sticker=True,
            )
            self.assertTrue(proof["tile"]["lines"])
            self.assertIsNone((await call("get_slicer"))["name"])
            await fails(
                "open_swatch_in_slicer",
                "403",
                version=style["version"],
                filament_id=pink["id"],
            )
            stand = await call("get_stand_style")
            stand = await call("set_stand_style", version=stand["version"],
                               stand={"layout": "stacked", "count": 6, "stacks": 3})
            self.assertEqual(stand["capacity"], 18)
            stand = await call("set_stand_style", version=stand["version"],
                               stand={"layout": "stacked", "capacity": 48})
            self.assertEqual((stand["count"], stand["stacks"], stand["capacity"]), (12, 4, 48))
            self.assertEqual((await call("get_stand_style"))["capacity"], 48)
            await fails("open_stand_in_slicer", "403", version=style["version"])
            catalog_file = Path((await call("export_filament_catalog"))["path"])
            try:
                self.assertTrue(json.loads(catalog_file.read_bytes())["materials"])
            finally:
                catalog_file.unlink()
            for kind in ("swatch", "comparison", "library", "stand"):
                args = {"shapes": ["tile", "capsule"]} if kind == "comparison" else {}
                file = await call(
                    "export_swatches",
                    kind=kind,
                    filament_id=pink["id"],
                    version=style["version"],
                    **args,
                )
                target = Path(file["path"])
                try:
                    self.assertGreater(target.stat().st_size, 84)
                    if kind in ("library", "comparison"):
                        self.assertTrue(target.read_bytes().startswith(b"PK"))
                finally:
                    target.unlink()
            from labstudio.swatches import stl

            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / "Sample.stl"
                source.write_bytes(stl([(0, 0, 42, 42, 2)]))
                areas = {"back": [4, 8, 32, 24]}
                source.with_suffix(".swatch.json").write_text(json.dumps({"version":1, "mark_areas":areas}))
                registered = await call("register_custom_swatch", stl_path=str(source))
                self.assertEqual(registered["mark_areas"], areas)
                self.assertEqual(registered["name"], "Sample")
                result = await client.call_tool("list_custom_swatches", {})
                self.assertIn(registered["id"], str(result.content))
                version = style["version"]
                for relief in ("recessed", "channel"):
                    selection = dict(mark_face="back", mark_relief=relief, fields=["brand","color","id"], sticker=False)
                    saved = await call("set_swatch_style", style=registered["id"], version=version, **selection)
                    proof = await call("preview_swatch_markings", shapes=[registered["id"]], filament_id=pink["id"], **selection)
                    self.assertIn("SAKURA PINK", proof[registered["id"]]["lines"])
                    result = await call("export_swatches", kind="swatch", filament_id=pink["id"], version=saved["version"])
                    exported = Path(result["path"])
                    try:
                        self.assertEqual(exported.suffix, ".stl")
                        from labstudio.custom_swatches import mesh_faces
                        self.assertEqual({0, 0.6, 2.0}, {round(v[2],1) for f in mesh_faces(exported.read_bytes()) for v in f})
                    finally:
                        exported.unlink()
                    version = saved["version"]
            if shutil.which("node"):
                glb = await call("export_printer_model", printer_id=printer["id"])
                target = Path(glb["path"])
                try:
                    raw = target.read_bytes()
                    self.assertEqual(raw[:4], b"glTF")
                    scene = json.loads(
                        raw[20 : 20 + struct.unpack_from("<I", raw, 12)[0]]
                    )
                    self.assertEqual(
                        {n["name"] for n in scene["nodes"]},
                        {"Printer", "rear", "AMS 2 Pro", "ams1", "ams2"},
                    )
                    self.assertIn(
                        "Filament " + pink["color"].upper(),
                        [m["name"] for m in scene["materials"]],
                    )
                finally:
                    target.unlink()
            removed = await call(
                "update_studio_record",
                record_id=printer["id"],
                version=ctx["printers"][0]["version"],
                changes={"kind": "devices", "accessory": ""},
            )
            self.assertEqual(removed["loads"], {"rear": olive["id"]})
            await call(
                "set_filament_load",
                printer_id=printer["id"],
                version=removed["version"],
                slot="rear",
                filament_id=None,
            )
            await call(
                "delete_studio_record",
                kind="preferences",
                record_id=rule["id"],
                version=rule["version"] + 1,
            )
