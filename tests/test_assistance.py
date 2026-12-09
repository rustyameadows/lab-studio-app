from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from labstudio import assistance as ai
from labstudio import exploration
from labstudio.store import Conflict, Store


class LocalAssistanceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "studio.db")
        self.run_tx(ai.initialize)

    def run_tx(self, function, *args):
        with self.store.transaction(begin="BEGIN IMMEDIATE") as db:
            return function(db, *args)

    def enable(self):
        self.run_tx(ai.sign_in)
        self.run_tx(ai.grant, "pack")

    def test_ordinary_studio_needs_no_account_and_no_inference(self):
        state = self.run_tx(ai.status)
        self.assertIsNone(state["account"])
        self.assertEqual((state["available_credits"], state["receipts"]), (0, []))
        self.store.save("filaments", {"name": "Apricot", "material": "PLA", "color": "#ffa673"})
        self.assertEqual(len(self.store.list("filaments")), 1)
        with self.assertRaisesRegex(ValueError, "test account"):
            self.run_tx(ai.reserve, "draft", "economy", 2, 20)

    def test_failed_payment_and_duplicate_pack(self):
        self.run_tx(ai.sign_in)
        self.assertEqual(self.run_tx(ai.grant, "failed", "failed")["available_credits"], 0)
        self.assertEqual(self.run_tx(ai.grant, "failed", "failed")["available_credits"], 0)
        with self.assertRaises(Conflict):
            self.run_tx(ai.grant, "failed", "success")
        self.assertEqual(self.run_tx(ai.grant, "good")["available_credits"], ai.PACK_CREDITS)
        self.assertEqual(self.run_tx(ai.grant, "good")["available_credits"], ai.PACK_CREDITS)

    def test_disconnect_and_concurrent_replay_settle_once(self):
        self.enable()
        max_cost = ai.quote("studio", 20)["estimate_credits"]
        self.run_tx(ai.reserve, "cup", "studio", 20, max_cost)
        reopened = Store(self.store.path)
        with reopened.transaction() as db:
            self.assertEqual(ai.job(db, "cup")["status"], "reserved")
            self.assertEqual(ai.status(db)["held_credits"], max_cost)
        with self.assertRaises(Conflict):
            self.run_tx(ai.reserve, "cup", "economy", 20, max_cost)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: self.run_tx(ai.settle, "cup"), range(8)))
        self.assertEqual({r["actual_credits"] for r in results}, {15})
        state = self.run_tx(ai.status)
        self.assertEqual((state["available_credits"], state["held_credits"]), (85, 0))
        self.assertEqual([r["event"] for r in state["ledger"]], ["debit", "release", "hold", "credit_pack"])
        self.assertEqual(state["receipts"][0], results[0])

    def test_invalid_parameters_and_insufficient_budget_leave_no_hold(self):
        self.run_tx(ai.sign_in)
        for args in [("economy", 0, 1), ("economy", True, 1), ("bad", 20, 10),
                     ("studio", 20, 17), ("studio", 20, 500)]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.run_tx(ai.reserve, "blocked", *args)
        self.assertEqual(self.run_tx(ai.status)["ledger"], [])

    def test_cancel_timeout_and_late_usage(self):
        self.enable()
        for fn, expected in ((ai.cancel, "cancelled"), (ai.fail, "failed")):
            self.run_tx(ai.reserve, expected, "economy", 10, 10)
            self.run_tx(fn, expected)
            self.assertEqual(self.run_tx(ai.settle, expected)["status"], expected)
            self.assertEqual(self.run_tx(ai.status)["available_credits"], 100)
            self.assertEqual(self.run_tx(ai.status)["held_credits"], 0)

    def test_revoke_and_refund_and_reauthorize(self):
        self.enable()
        self.run_tx(ai.reserve, "done", "economy", 1, 3)
        self.run_tx(ai.settle, "done")
        self.run_tx(ai.reserve, "open", "economy", 1, 3)
        self.run_tx(ai.revoke)
        self.assertEqual(self.run_tx(ai.settle, "open")["status"], "cancelled")
        with self.assertRaisesRegex(ValueError, "test account"):
            self.run_tx(ai.reserve, "new", "economy", 1, 3)
        owner = self.run_tx(ai.status)["account"]["id"]
        self.assertEqual(self.run_tx(ai.sign_in)["account"]["id"], owner)
        self.run_tx(ai.refund, "done")
        self.run_tx(ai.refund, "done")
        self.assertEqual(self.run_tx(ai.status)["available_credits"], 100)

    def test_transaction_failure_and_quota(self):
        self.enable()
        with self.assertRaises(RuntimeError), self.store.transaction(begin="BEGIN IMMEDIATE") as db:
            ai.reserve(db, "rolled-back", "economy", 5, 5)
            raise RuntimeError("engine failure")
        self.assertEqual(self.run_tx(ai.status)["receipts"], [])
        for n in range(ai.MAX_PENDING):
            self.run_tx(ai.reserve, f"r{n}", "economy", 20, 6)
        with self.assertRaisesRegex(ValueError, "Four simulations"):
            self.run_tx(ai.reserve, "overrun", "economy", 20, 6)

    def test_physical_observation_local_idempotent_and_exportable(self):
        report = {"id":"print-1","design":"Desk cup","outcome":"partial","weight_g":17,
                  "material":"PLA","notes":"A lifted corner","nozzle_mm":0.4}
        with patch("socket.socket", side_effect=AssertionError("network call")):
            self.run_tx(ai.record_feedback, report)
            self.run_tx(ai.record_feedback, report)
            rows = self.run_tx(ai.feedback, True)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["consent"], dict.fromkeys(ai.PURPOSES, False))
        self.assertIsNone(self.run_tx(ai.status)["account"])
        with self.assertRaises(Conflict):
            self.run_tx(ai.record_feedback, dict(report, weight_g=18))
        for bad in ({"consent":{"training":"true"}}, {"weight_g":float("inf")}, {"photo":"invalid"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.run_tx(ai.record_feedback, dict(report, **bad))
        self.run_tx(ai.record_feedback, dict(report, id="print-2", consent={"diagnostics":True}))
        self.assertEqual(self.run_tx(ai.feedback)[0]["consent"],
                         {"training":False,"research":False,"diagnostics":True})

    def test_authorization_change_stops_generating_session_before_another_candidate(self):
        class LocalHandler:
            server = type("Server", (), {"store":self.store})
            headers = {}
            def reply(local, *args):
                return args

        for operation in ("revoke", "delete"):
            with self.subTest(operation=operation):
                self.run_tx(ai.sign_in)
                self.run_tx(ai.grant, "pack-" + operation)
                underway, resume = threading.Event(), threading.Event()

                def delayed_candidates(store, spec):
                    underway.set()
                    if not resume.wait(5):
                        raise TimeoutError("worker did not resume")
                    yield {"id":"1", "design":{"name":"late result"}}
                    yield {"warnings":[]}

                request = dict(request_id="pending-"+operation, mode="color", form="cube",
                               count=2, assistance={"tier":"economy", "budget":4})
                with patch.object(exploration, "candidates", delayed_candidates), ThreadPoolExecutor(1) as pool:
                    future = pool.submit(exploration.start, self.store, request, background=False)
                    try:
                        self.assertTrue(underway.wait(4))
                        with self.store.transaction() as db:
                            self.assertEqual(ai.status(db)["held_credits"], 2)
                            sid = db.execute("SELECT session FROM exploration_receipts WHERE request_id=?",
                                             (request["request_id"],)).fetchone()[0]
                        if operation == "revoke":
                            self.run_tx(ai.revoke)
                        else:
                            h = LocalHandler()
                            session = self.run_tx(ai.provision, {"recovery_key":"r"*40})
                            h.headers = {"Authorization":"Bearer "+session["access_token"]}
                            self.assertEqual(ai.route(h, ["account"], "DELETE", {})[0], 200)
                        interrupted = exploration.get(self.store, sid)
                        self.assertEqual(interrupted["status"], "cancelled")
                        self.assertEqual(interrupted["events"][-1]["reason"], "assistance_revoked")
                        self.assertEqual(self.run_tx(ai.status)["held_credits"], 0)
                    finally:
                        resume.set()
                    late = future.result(timeout=6)
                    self.assertEqual((late["status"], late["candidates"]), ("cancelled", []))
                with self.assertRaises(Conflict):
                    exploration.act(self.store, sid, "accept", dict(request_id="late-"+operation, candidate_id="1"))

    def test_closed_loopback_routes_lifecycle(self):
        class Handler:
            server = type("Server", (), {"store":self.store})
            headers = {}
            data = {}
            def body(local, limit):
                return local.data
            def reply(local, *args):
                return args

        h = Handler()
        h.headers = {"X-Lab-Studio-ID":"test"}
        self.assertEqual(ai.route(h, ["account"], "POST", {})[0], 403)
        h.headers = {}
        h.data = {"name":"Studio", "recovery_key":"x"*40}
        _, session = ai.route(h, ["account"], "POST", {})
        h.headers = {"Authorization":"Bearer "+session["access_token"]}
        h.data = {"request_id":"pack"}
        ai.route(h, ["grant"], "POST", {})
        self.run_tx(ai.reserve, "x", "economy", 1, 2)
        self.run_tx(ai.settle, "x")
        h.data = {"id":"p","design":"Cup","outcome":"success"}
        ai.route(h, ["feedback"], "POST", {})
        _, deleted = ai.route(h, ["account"], "DELETE", {})
        self.assertEqual((deleted["account"], deleted["ledger"], deleted["receipts"]), (None, [], []))
        self.assertEqual(ai.route(h, ["export"], "GET", {})[1]["outcomes"][0]["design"], "Cup")
        self.assertEqual(ai.route(h, ["feedback","p"], "DELETE", {})[0], 204)
        self.assertEqual(ai.route(h, ["feedback"], "GET", {})[1]["outcomes"], [])

    def test_distinct_sessions_resume_one_result_and_one_debit(self):
        first = self.run_tx(ai.provision, {"name":"Desktop", "recovery_key":"s"*40})
        token = first["access_token"]
        self.run_tx(ai.grant, "test-pack")
        code = self.run_tx(ai.devices.invite, first["id"])["code"]
        second = self.run_tx(ai.devices.redeem, code, "Second viewer")
        with self.assertRaises(ai.devices.Unauthorized):
            self.run_tx(ai.devices.redeem, code, "Replay")
        request = {"request_id":"shared-one", "form":"pencil-cup", "mode":"prompt",
                   "prompt":"Make a 90 mm pencil cup", "assistance":{"tier":"economy","budget":8}}
        with self.assertRaises(ai.devices.Unauthorized):
            exploration.start(self.store, request, background=False, token="")
        result = exploration.start(self.store, request, background=False, token=token)
        self.assertEqual(result["status"], "ready")
        rotated = self.run_tx(ai.devices.refresh, second["refresh_token"])
        for fn, arg in ((ai.devices.refresh, second["refresh_token"]), (ai.devices.identify, second["access_token"])):
            with self.assertRaises(ai.devices.Unauthorized):
                self.run_tx(fn, arg)
        retry = exploration.start(self.store, request, background=False, token=rotated["access_token"])
        self.assertEqual((retry["id"], retry["candidates"]), (result["id"], result["candidates"]))
        self.assertEqual(exploration.get(self.store, result["id"], token=rotated["access_token"])["id"], result["id"])
        self.assertEqual(len(exploration.recent(self.store, token="")["sessions"]), 0)
        with self.assertRaises(ai.devices.Unauthorized):
            exploration.get(self.store, result["id"], token="")
        state = self.run_tx(ai.client_status, rotated["access_token"])
        self.assertEqual((state["available_credits"],state["spent_credits"],state["held_credits"]), (99,1,0))
        receipt, = state["receipts"]
        self.assertEqual((receipt["session_id"],receipt["device_id"],receipt["budget"],receipt["estimated_credits"]),
                         (result["id"],first["id"],8,2))
        self.assertGreater(receipt["input_tokens"], 0)
        self.assertGreater(receipt["output_tokens"], 0)
        self.assertEqual(sum(1 for r in state["ledger"] if r["event"]=="debit"), 1)
        self.run_tx(ai.disconnect, state["account"]["id"], first["id"])
        with self.assertRaises(ai.devices.Unauthorized):
            exploration.start(self.store, request, token=token, background=False)
        self.assertEqual(exploration.get(self.store, result["id"], token=rotated["access_token"])["status"], "ready")
        self.assertNotIn("receipts", self.run_tx(ai.client_status, ""))

    def test_device_revoke_releases_only_its_reservation(self):
        first = self.run_tx(ai.provision, {"name":"Desktop", "recovery_key":"u"*40})
        owner = self.run_tx(ai.status)["account"]["id"]
        second = self.run_tx(ai.devices.issue, owner, "Tester")
        self.run_tx(ai.grant, "device-pack")
        base = {"form":"cube", "mode":"color", "count":2, "assistance":{"tier":"economy","budget":5}}
        with patch.object(exploration, "_schedule"):
            left = exploration.start(self.store, dict(base, request_id="a"), token=first["access_token"])
            right = exploration.start(self.store, dict(base, request_id="b"), token=second["access_token"])
            self.run_tx(ai.disconnect, owner, first["id"])
            self.assertEqual(exploration.get(self.store, left["id"],token=second["access_token"])["status"], "cancelled")
            self.assertEqual(exploration.get(self.store, right["id"],token=second["access_token"])["status"], "generating")
            self.assertEqual(self.run_tx(ai.status)["held_credits"], 2)

    def test_existing_beta_receipts_migrate_without_fabricating_tokens(self):
        self.enable()
        self.run_tx(ai.reserve, "early-release", "studio", 3, 9)
        self.run_tx(ai.settle, "early-release")
        with self.store.transaction() as db:
            for field in ("input_tokens", "output_tokens", "device_id"):
                db.execute("ALTER TABLE assistance_jobs DROP COLUMN " + field)
            db.execute("ALTER TABLE assistance_account DROP COLUMN recovery_hash")
        reopened = Store(self.store.path)
        with reopened.transaction() as db:
            state = ai.status(db)
            self.assertEqual(state["spent_credits"], 3)
            self.assertIsNone(state["receipts"][0]["input_tokens"])
            self.assertIsNone(state["receipts"][0]["output_tokens"])
            self.assertTrue(ai.client_status(db,"")["needs_provision"])
            device = ai.provision(db, {"name":"Upgrade", "recovery_key":"u"*40})
            self.assertEqual(ai.client_status(db,device["access_token"])["available_credits"],97)
            with self.assertRaises(ai.devices.Unauthorized):
                ai.provision(db, {"name":"Uninvited", "recovery_key":"z"*40})


    def test_expiry_invitation_and_paged_history(self):
        with patch.object(ai.devices.time, "time", return_value=1000):
            client = self.run_tx(ai.provision, {"recovery_key":"j"*40})
            code = self.run_tx(ai.devices.invite, client["id"])["code"]
        with patch.object(ai.devices.time, "time", return_value=7000):
            with self.assertRaises(ai.devices.Unauthorized):
                self.run_tx(ai.devices.redeem, code, "Late")
            with self.assertRaises(ai.devices.Unauthorized):
                self.run_tx(ai.devices.identify, client["access_token"])
            current = self.run_tx(ai.devices.refresh, client["refresh_token"])
            self.run_tx(ai.grant, "large-pack")
            with self.store.transaction() as db:
                for i in range(42):
                    ref = f"run-{i}"
                    ai.reserve(db, ref, "economy", 1, 2)
                    ai.settle(db, ref)
                latest = ai.client_status(db, current["access_token"])
                self.assertEqual((latest["receipt_count"],len(latest["receipts"])), (42,40))
                from types import SimpleNamespace
                handler = SimpleNamespace(headers={"Authorization":"Bearer "+current["access_token"]})
                _, page = ai.handle(db, handler, ["receipts"], "GET",
                                    {"before":[str(latest["receipts"][-1]["cursor"])]})
                self.assertEqual([r["request_id"] for r in page["receipts"]], ["run-1","run-0"])
                self.assertFalse(page["more"])
