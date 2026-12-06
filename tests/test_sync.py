import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

from labstudio import surface_library
from labstudio.server import make_server
from labstudio.store import Conflict, KINDS, Missing, Store
from labstudio.sync import CHANGE_LIMIT, changes, mutate, snapshot


class SyncTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "studio.sqlite3"
        self.store = Store(self.database)

    def operation(self, method, collection, **fields):
        return {
            "studio_id": snapshot(self.store, KINDS)["studio_id"],
            "operation_id": str(uuid4()),
            "method": method,
            "collection": collection,
            **fields,
        }

    def test_legacy_writes_update_the_change_feed_and_derived_views(self):
        filament = self.store.save("filaments", {"name": "Pink", "material": "PLA", "color": "#ff00ff"})
        second = self.store.save("filaments", {"name": "Blue", "material": "PLA", "color": "#0000ff"})
        palette = self.store.save("palettes", {"name": "Pair", "focus": "Color", "members": [
            {"spool_id": filament["id"], "parts": 2}, {"spool_id": second["id"], "parts": 1},
        ]})
        before = snapshot(self.store, KINDS)
        self.store.save("filaments", {**filament, "name": "Magenta"}, filament["id"])
        printed = self.store.log_print(filament["id"], {"name": "A bracket", "printed_on": "2026-12-05"})
        reply = changes(self.store, before["studio_id"], before["cursor"])
        events = {(e["collection"], e["id"], e["action"]) for e in reply["changes"]}
        self.assertEqual(events, {
            ("filaments", str(filament["id"]), "upsert"),
            ("filament-prints", str(filament["id"]), "invalidate"),
            ("palettes", str(palette["id"]), "invalidate"),
        })
        self.assertFalse(reply["reset"])
        after = snapshot(self.store, KINDS)
        self.assertEqual(reply["cursor"], after["cursor"])
        self.assertEqual(after["collections"]["palettes"][0]["version"], palette["version"])
        self.assertEqual(after["collections"]["palettes"][0]["members"][0]["name"], "Magenta")
        self.assertEqual(after["print_history"][str(filament["id"])], [printed])

        self.store.remove("palettes", palette["id"], palette["version"])
        self.store.remove("filaments", filament["id"], filament["version"] + 1)
        reply = changes(self.store, before["studio_id"], after["cursor"])
        self.assertIn({"collection": "filaments", "id": str(filament["id"]), "action": "delete"}, reply["changes"])
        self.assertIn({"collection": "filament-prints", "id": str(filament["id"]), "action": "invalidate"}, reply["changes"])
        self.assertEqual(snapshot(self.store, KINDS)["print_history"], {})

    def test_snapshot_metadata_and_rows_share_one_read_transaction(self):
        before = snapshot(self.store, KINDS)
        original = self.store.list

        def write_during_snapshot(kind, *args, **kwargs):
            if kind == "filaments":
                self.store.save("filaments", {"name": "New spool", "material": "PLA", "color": "#112233"})
            return original(kind, *args, **kwargs)

        with patch.object(self.store, "list", side_effect=write_during_snapshot):
            current = snapshot(self.store, KINDS)
        self.assertEqual(current, before)
        self.assertGreater(snapshot(self.store, KINDS)["cursor"], before["cursor"])

    def test_mutation_receipts_survive_concurrency_and_restart(self):
        create = self.operation("POST", "parts", body={"name": "M3 nut", "quantity": 0})
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(lambda _: mutate(self.store, KINDS, create), range(5)))
        self.assertEqual(replies, [replies[0]] * len(replies))
        part = replies[0]["record"]
        self.store = Store(self.database)
        self.assertEqual(mutate(self.store, KINDS, create), replies[0])
        self.assertEqual(self.store.list("parts"), [part])
        self.assertEqual(snapshot(self.store, KINDS)["cursor"], 1)
        with self.assertRaises(Conflict):
            mutate(self.store, KINDS, {**create, "body": {"name": "Wrong edit"}})
        with self.assertRaises(Conflict):
            mutate(self.store, KINDS, {**create, "studio_id": str(uuid4())})

        update = self.operation("PUT", "parts", record_id=part["id"], base_version=part["version"],
                                body={"name": "M3 nut", "quantity": 1})
        updated = mutate(self.store, KINDS, update)
        self.assertEqual(updated["record"]["quantity"], 1)
        self.assertEqual(mutate(self.store, KINDS, update), updated)
        with self.assertRaises(Conflict):
            mutate(self.store, KINDS, {**update, "operation_id": str(uuid4())})
        delete = self.operation("DELETE", "parts", record_id=part["id"], base_version=part["version"] + 1)
        deleted = mutate(self.store, KINDS, delete)
        self.assertIsNone(deleted["record"])
        self.assertEqual(mutate(self.store, KINDS, delete), deleted)
        with self.assertRaises(Missing):
            mutate(self.store, KINDS, {**delete, "operation_id": str(uuid4())})
        self.assertEqual(snapshot(self.store, KINDS)["cursor"], 3)

    def test_concurrent_different_edits_accept_exactly_one_base_revision(self):
        part = self.store.save("parts", {"name": "M3 nut", "quantity": 2})
        initial = snapshot(self.store, KINDS)
        edits = [self.operation("PUT", "parts", record_id=part["id"], base_version=part["version"],
                                body={"name": part["name"], "quantity": quantity}) for quantity in (0, 3)]

        def write(edit):
            try:
                return mutate(self.store, KINDS, edit)
            except Conflict:
                return None

        with ThreadPoolExecutor(max_workers=2) as workers:
            applied = [reply for reply in workers.map(write, edits) if reply is not None]
        self.assertEqual(len(applied), 1)
        self.assertEqual(self.store.list("parts"), [applied[0]["record"]])
        self.assertEqual(changes(self.store, initial["studio_id"], initial["cursor"])["changes"], [
            {"collection": "parts", "id": str(part["id"]), "action": "upsert"}
        ])
        with self.store.transaction() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM sync_receipts").fetchone()[0], 1)

    def test_invalid_related_record_rolls_back_write_notification_and_receipt(self):
        op = self.operation("POST", "palettes", body={
            "name": "Broken", "focus": "Color", "members": [{"spool_id": 1}, {"spool_id": 2}],
        })
        before = snapshot(self.store, KINDS)
        with self.assertRaises(ValueError):
            mutate(self.store, KINDS, op)
        self.assertEqual(snapshot(self.store, KINDS), before)
        with self.store.transaction() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM sync_receipts").fetchone()[0], 0)

    def test_change_feed_resets_for_pruned_future_and_wrong_studio_cursors(self):
        before = snapshot(self.store, KINDS)
        with self.store.transaction() as db:
            db.executemany("INSERT INTO sync_changes (collection, record_id, action) VALUES ('parts', ?, 'upsert')",
                           ((str(i),) for i in range(CHANGE_LIMIT + 1)))
        for studio_id, after in ((before["studio_id"], 0), (before["studio_id"], CHANGE_LIMIT + 2), (str(uuid4()), 1)):
            with self.subTest(studio_id=studio_id, after=after):
                reset = changes(self.store, studio_id, after)
                self.assertTrue(reset["reset"])
                self.assertEqual(reset["changes"], [])
        self.assertEqual(len(changes(self.store, before["studio_id"], 1)["changes"]), CHANGE_LIMIT)

    def test_surface_revisions_and_physical_results_use_the_same_change_feed(self):
        before = snapshot(self.store, KINDS)
        initial = before["collections"]["surface-profiles"][0]
        saved = surface_library.save(self.store, {**initial, "name": "Smooth print"}, initial["id"])
        revise = self.operation("PUT", "surface-profiles", record_id=saved["id"], base_version=saved["revision"],
                                body={**saved, "name": "Smooth texture"})
        result = mutate(self.store, KINDS, revise)
        self.assertEqual(mutate(self.store, KINDS, revise), result)
        self.assertEqual(result["record"]["revision"], initial["revision"] + 2)
        with self.assertRaises(Conflict):
            mutate(self.store, KINDS, {**revise, "operation_id": str(uuid4())})
        with self.assertRaises(ValueError):
            mutate(self.store, KINDS, {**revise, "method": "DELETE", "body": None})
        code = "ABC1230987"
        surface_library.register(self.store, [{"code": code, "profile": result["record"]}])
        surface_library.observe(self.store, code, {"notes": "Successful test plate"})
        after = snapshot(self.store, KINDS)
        self.assertEqual(after["collections"]["surface-profiles"][0], result["record"])
        events = changes(self.store, before["studio_id"], before["cursor"])["changes"]
        self.assertEqual(events, [
            {"collection": "surface-profiles", "id": str(saved["id"]), "action": "upsert"},
            {"collection": "surface-profiles", "id": str(saved["id"]), "action": "upsert"},
            {"collection": "surface-samples", "id": str(saved["id"]), "action": "invalidate"},
            {"collection": "surface-samples", "id": str(saved["id"]), "action": "invalidate"},
        ])

    def test_http_observation_ids_bind_payload_and_studio_across_concurrent_retries(self):
        spool = self.store.save("filaments", {"name": "Blue", "material": "PLA", "color": "#123456"})
        initial = snapshot(self.store, KINDS)
        profile = initial["collections"]["surface-profiles"][0]
        tiles = surface_library.plan(self.store, {"id": profile["id"], "revision": profile["revision"],
                                                  "mode": "single", "filaments": [spool["id"]]})
        surface_library.register(self.store, tiles)
        print_route = f"/filaments/{spool['id']}/prints"
        tile_route = f"/surfaces/tiles/{tiles[0]['code']}/results"
        protected_print = f"/sync/observations/filament-print/{spool['id']}"
        protected_tile = f"/sync/observations/surface-result/{tiles[0]['code']}"
        with make_server(self.database, 0) as server:
            worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            worker.start()
            base = f"http://127.0.0.1:{server.server_port}/api/v1"

            def post(route, body):
                request = Request(base + route, method="POST", data=json.dumps(body).encode(),
                                  headers={"Content-Type": "application/json"})
                with urlopen(request, timeout=5) as response:
                    return json.load(response)

            try:
                prior = None
                for route, legacy_route, value in (
                    (protected_print, print_route, {"name": "Bracket", "printed_on": "2026-12-05"}),
                    (protected_tile, tile_route, {"notes": "First surface", "favorite": True}),
                ):
                    with self.subTest(route=route):
                        body = {"studio_id": initial["studio_id"], "operation_id": str(uuid4()), **value}
                        with ThreadPoolExecutor(max_workers=4) as pool:
                            accepted = list(pool.map(lambda _: post(route, body), range(4)))
                        self.assertEqual(accepted, [accepted[0]] * 4)
                        self.assertNotEqual(post(route, {**body, "operation_id": str(uuid4())})["id"], accepted[0]["id"])
                        with self.assertRaises(HTTPError) as missing_id:
                            post(route, value)
                        self.assertEqual(missing_id.exception.code, 400)
                        missing_id.exception.close()
                        self.assertNotEqual(post(legacy_route, value)["id"], accepted[0]["id"])
                        for rejected in ({**body, "studio_id": str(uuid4())}, {**body, "photo": None},
                                         *([{**body, "operation_id": prior}] if prior else [])):
                            with self.assertRaises(HTTPError) as caught:
                                post(route, rejected)
                            self.assertEqual(caught.exception.code, 409)
                            caught.exception.close()
                        prior = body["operation_id"]
                self.assertEqual(len(self.store.list_prints(spool["id"])), 3)
                self.assertEqual(len(surface_library.samples(self.store, profile["id"])[0]["results"]), 3)
            finally:
                server.shutdown()
                worker.join()

    def test_http_snapshot_changes_and_replay_are_available_on_loopback(self):
        with make_server(self.database, 0) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}/api/v1"

            def request(path, method="GET", data=None, headers=None):
                body = None if data is None else json.dumps(data).encode()
                req = Request(base + path, method=method, data=body,
                              headers={"Content-Type": "application/json", **(headers or {})})
                with urlopen(req, timeout=3) as response:
                    return json.load(response)

            try:
                initial = request("/sync/snapshot")
                request("/parts", "POST", {"name": "Washer"})
                path = f"/sync/changes?studio_id={initial['studio_id']}&after={initial['cursor']}"
                self.assertEqual(request(path)["changes"], [{"collection": "parts", "id": "1", "action": "upsert"}])
                create = self.operation("POST", "parts", body={"name": "Screw"})
                result = request("/sync/mutations", "POST", create)
                self.assertEqual(request("/sync/mutations", "POST", create), result)
                self.assertEqual([row["name"] for row in request("/parts")], ["Washer", "Screw"])
                with self.assertRaises(HTTPError) as rejected:
                    request("/sync/mutations", "POST", {**create, "collection": "job-control"})
                self.assertEqual(rejected.exception.code, 400)
                rejected.exception.close()
                revision = 2**80
                for path, method, data, headers, code in (
                    ("/parts/1", "PUT", {"name": "Washer", "version": revision}, {}, 400),
                    (f"/parts/1?version={revision}", "DELETE", None, {}, 400),
                    ("/sync/snapshot", "GET", None, {"Host": "foreign.example"}, 403),
                    ("/sync/mutations", "POST", create, {"Origin": "https://foreign.example"}, 403),
                ):
                    with self.subTest(path=path, headers=headers):
                        with self.assertRaises(HTTPError) as rejected:
                            request(path, method, data, headers)
                        self.assertEqual(rejected.exception.code, code)
                        rejected.exception.close()
                self.assertEqual([row["name"] for row in request("/parts")], ["Washer", "Screw"])
                before = request("/sync/snapshot")
                with self.assertRaises(HTTPError) as switched:
                    request("/parts/1", "PUT", {"name": "Overwrite", "version": 1},
                            {"X-Lab-Studio-ID": str(uuid4())})
                with switched.exception as response:
                    self.assertEqual(response.code, 409)
                    self.assertEqual(json.load(response)["code"], "studio_changed")
                self.assertEqual(request("/sync/snapshot"), before)
                row = request("/parts/1", "PUT", {"name": "Washer", "quantity": 0, "version": 1},
                              {"X-Lab-Studio-ID": initial["studio_id"]})
                self.assertEqual((row["version"], row["quantity"]), (2, 0))
            finally:
                server.shutdown()
                thread.join()
