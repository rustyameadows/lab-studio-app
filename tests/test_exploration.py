import concurrent.futures
import io
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from labstudio import assistance, exploration, object_design
from labstudio.store import Conflict, Store


class ExplorationTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "study.db"
        self.store = Store(self.path)
        self.spools = [
            self.store.save("filaments", dict(name=n, color=c, material="PLA"))["id"]
            for n, c in (
                ("Blue", "#255588"),
                ("Apricot", "#F2AB78"),
                ("Green", "#77CC66"),
                ("White", "#ECECEC"),
            )
        ]
        self.key = 0

    def run_study(self, form="pencil-cup", **options):
        self.key += 1
        return exploration.start(
            self.store,
            dict(request_id=f"test-{self.key}", form=form, palette=self.spools, **options),
            background=False,
        )

    def accept(self, session, key="accept", candidate=1):
        return exploration.act(
            self.store, session["id"], "accept", dict(request_id=key, candidate_id=str(candidate))
        )

    def saved(self, item):
        with self.store.transaction() as db:
            return object_design.document(db, item)

    def test_shortlist_reopens_and_remix_branches_from_immutable_native_proposal(self):
        parent=self.run_study(mode="color",count=4,pin_base=True)
        first=parent["candidates"][0]
        pick=dict(candidate_id=first["id"],selected=True,request_id="mark-first")
        exploration.set_shortlisted(self.store,parent["id"],pick)
        exploration.set_shortlisted(self.store,parent["id"],pick)
        reopened=exploration.get(Store(self.path),parent["id"])
        self.assertEqual(reopened["shortlist"],[first["id"]])
        self.assertEqual(reopened["revision"],parent["revision"])
        source=dict(session_id=parent["id"],candidate_id=first["id"])
        spec=dict(request_id="fork",parent_candidate=source,mode="prompt",prompt="make the cup 79 mm tall",palette=self.spools)
        child=exploration.start(self.store,spec,background=False)
        self.assertEqual(child["source_design"],first["design"])
        self.assertEqual(child["parent_candidate"],dict(source,name=first["name"]))
        self.assertEqual(child["candidates"][0]["design"]["height"],79)
        self.assertEqual(child["candidates"][0]["design"]["regions"],first["design"]["regions"])
        self.assertEqual(child["shortlist"],[])
        self.assertEqual(exploration.start(self.store,spec,background=False)["id"],child["id"])
        with self.store.transaction() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM object_designs").fetchone()[0],0)
            self.assertEqual(db.execute("SELECT count(*) FROM assistance_jobs").fetchone()[0],0)
        with self.assertRaises(ValueError):
            exploration.start(self.store,dict(spec,request_id="bad-parent",design=first["design"]),background=False)
        with self.assertRaises(exploration.UsageLimit):
            exploration.start(self.store,dict(spec,request_id="budget",assistance=dict(tier="studio",budget=1)),background=False)
        self.assertEqual(exploration.get(self.store,parent["id"])["candidates"],parent["candidates"])
        exploration.set_shortlisted(self.store,parent["id"],dict(pick,selected=False,request_id="unmark-first"))
        self.assertEqual(exploration.get(Store(self.path),parent["id"])["shortlist"],[])

    def test_cup_twenty_native_candidates_reopen_slice_inputs_and_export(self):
        source = object_design.save(
            self.store, dict(name="Morning cup", form="pencil-cup", regions=[dict(filament=self.spools[2])])
        )
        opts = dict(mode="color", count=20, pin_base=True, design=source, seed=13)
        first = self.run_study(**opts)
        second = self.run_study(**opts)
        self.assertEqual(first["candidates"], second["candidates"])
        self.assertEqual(len(first["candidates"]), 20)
        for candidate in first["candidates"]:
            recipe = candidate["design"]
            self.assertEqual(recipe["regions"][0]["filament"], self.spools[2])
            self.assertLessEqual(set(candidate["filament_ids"]), set(self.spools))
            self.assertEqual(len(recipe["cuts"]), 3)
        result = self.accept(first)
        doc = self.saved(result["accepted_design"]["id"])
        self.assertEqual(self.saved(source["id"]), source)
        self.assertEqual(doc["form"], "pencil-cup")
        blob, _ = object_design.build_design(self.path, doc, preview=False)
        with ZipFile(io.BytesIO(blob)) as archive:
            self.assertIn("3D/3dmodel.model", archive.namelist())
        mesh, _ = object_design.build_design(self.path, doc, preview=True)
        self.assertGreater(len(mesh), 500)
        resumes = exploration.get(Store(self.path), first["id"], after=first["events"][-1]["seq"])
        self.assertEqual([e["type"] for e in resumes["events"]], ["accepted"])
        self.assertEqual(resumes["accepted_design"], doc)

    def test_targeted_monster_changes_preserve_every_other_part(self):
        base = self.run_study(form="pocket-monster", mode="prompt", prompt="Make a pocket monster")[
            "candidates"
        ][0]["design"]
        indices = {name: i for i, name in enumerate(base["part_names"])}
        eyes = [i for name, i in indices.items() if "eye" in name or "Pupil" in name]
        edited = self.run_study(
            design=base,
            mode="prompt",
            pinned=eyes,
            prompt="Keep the shape and eyes, make the shirt striped.",
        )
        result = edited["candidates"][0]["design"]
        changed = [i for i, (a, b) in enumerate(zip(result["regions"], base["regions"])) if a != b]
        self.assertEqual(changed, [indices["Shirt"]])
        self.assertIn("stripes", result["regions"][indices["Shirt"]]["pattern"])
        both = self.run_study(
            design=base, mode="prompt", prompt="Make the shirt green and the face apricot"
        )
        new = both["candidates"][0]["design"]
        self.assertEqual(new["regions"][indices["Shirt"]]["filament"], self.spools[2])
        self.assertEqual(new["regions"][indices["Head"]]["filament"], self.spools[1])
        forbidden = self.run_study(
            design=base, mode="prompt", targets=[indices["Shirt"]], prompt="Make the head green"
        )
        self.assertEqual(forbidden["status"], "failed")

    def test_prompt_bounded_and_explicit_dimensions(self):
        ready = self.run_study(
            mode="prompt",
            prompt="Make a 90 mm tall pencil cup with green and apricot and a fine basket weave",
        )
        draft = ready["candidates"][0]["design"]
        self.assertEqual(draft["height"], 90)
        self.assertEqual({r["filament"] for r in draft["regions"]}, {self.spools[1], self.spools[2]})
        self.assertTrue(all(r["surface"] for r in draft["regions"]))
        for prompt in (
            "Make the cup 30 inches tall",
            "Make the cup 90 mm tall and 95 mm tall",
            "Make the cup 1000 mm tall",
            "Make the shirt magenta",
            "Print immediately",
            "Add an elephant trunk",
            "Make a 90 mm tall pencil cup with an internal screw thread",
            "Create a 90 mm cup and add a handle",
        ):
            with self.subTest(prompt=prompt):
                rejected = self.run_study(mode="prompt", prompt=prompt)
                self.assertEqual(rejected["status"], "failed")
                self.assertEqual(rejected["candidates"], [])

    def test_palette_and_mode_constraints(self):
        base = dict(name="Cup", form="pencil-cup", regions=[dict(filament=self.spools[0])])
        result = self.run_study(design=base, mode="texture", count=4)
        self.assertEqual(len(result["candidates"]), 4)
        for c in result["candidates"]:
            self.assertEqual(c["design"]["regions"][0]["filament"], self.spools[0])
            self.assertEqual(c["design"]["cuts"], [])
        shaped = self.run_study(design=base, mode="shape", count=4)
        for c in shaped["candidates"]:
            self.assertEqual(
                c["design"]["regions"], object_design.validated(self.store, base)[0]["regions"]
            )
        pinned = self.run_study(design=base, mode="shape", pinned=[0])
        self.assertEqual(pinned["candidates"], [])
        other = self.store.save("filaments", dict(name="Grey PETG", color="#666666", material="PETG"))["id"]
        bad = exploration.start(
            self.store,
            dict(
                request_id="bad-palette",
                form="pencil-cup",
                mode="color",
                palette=[self.spools[0], other, 99999],
            ),
            background=False,
        )
        self.assertTrue(any("PETG" in w for w in bad["warnings"]))
        self.assertTrue(any("unavailable" in w for w in bad["warnings"]))
        self.assertTrue(all(set(c["filament_ids"]) <= {self.spools[0]} for c in bad["candidates"]))
        empty = exploration.start(
            self.store,
            dict(request_id="empty", form="pencil-cup", mode="color", pin_base=True, palette=[99999]),
            background=False,
        )
        self.assertEqual(empty["candidates"], [])

    def test_concurrent_accept_retries_stale_source_and_undo(self):
        source = object_design.save(self.store, dict(name="Original", form="pencil-cup", regions=[{}]))
        study = self.run_study(design=source, mode="color", count=4)
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            ids = list(pool.map(lambda _: self.accept(study)["accepted_design"]["id"], range(2)))
        self.assertEqual(ids[0], ids[1])
        with self.assertRaises(Conflict):
            self.accept(study, candidate=2)
        second = self.accept(study, key="next", candidate=2)
        self.assertEqual(len(second["accepted_designs"]), 2)
        undone = exploration.act(
            self.store, study["id"], "undo", dict(request_id="undo", expected_revision=second["revision"])
        )
        self.assertEqual([d["id"] for d in undone["accepted_designs"]], [ids[0]])
        other = object_design.save(self.store, dict(undone["accepted_design"], name="Edited copy"), ids[0])
        with self.assertRaises(Conflict):
            exploration.act(self.store, study["id"], "undo", dict(request_id="remove"))
        self.assertEqual(self.saved(ids[0]), other)
        object_design.save(self.store, dict(source, name="Edited original"), source["id"])
        with self.assertRaises(Conflict):
            self.accept(study, key="stale", candidate=3)
        with self.assertRaises(Conflict):
            self.run_study(design=source, mode="texture")
        self.assertEqual(self.saved(source["id"])["name"], "Edited original")

    def test_cancel_during_generation_releases_hold_before_late_results(self):
        with self.store.transaction() as db:
            assistance.sign_in(db)
            assistance.grant(db, "pack")
        entered, proceed = threading.Event(), threading.Event()
        actual = exploration.candidates

        def delayed(store, data):
            entered.set()
            proceed.wait(4)
            yield from actual(store, data)

        req = dict(
            request_id="simulate",
            form="pencil-cup",
            mode="color",
            count=4,
            palette=self.spools,
            assistance={"tier": "economy", "budget": 10},
        )
        with patch.object(exploration, "candidates", delayed):
            try:
                result = exploration.start(self.store, req)
                self.assertTrue(entered.wait(4))
                self.assertEqual(result["id"], exploration.start(self.store, req)["id"])
                stopped = exploration.act(self.store, result["id"], "cancel", dict(request_id="cancel"))
                self.assertEqual(stopped["status"], "cancelled")
            finally:
                proceed.set()
        for _ in range(150):
            with exploration._LOCK:
                if (str(self.store.path.resolve()), result["id"]) not in exploration._RUNNING:
                    break
            time.sleep(0.01)
        settled = exploration.get(self.store, result["id"])
        self.assertEqual(settled["candidates"], [])
        with self.store.transaction() as db:
            self.assertEqual(assistance.balances(db, assistance.account(db)["id"]), (100, 0))

    def test_scoped_stub_plan_single_call_and_atomic_failure(self):
        from unittest.mock import Mock
        from labstudio.exploration_provider import LocalIntentProvider

        with self.store.transaction() as db:
            assistance.sign_in(db)
            assistance.grant(db, "pack")
        source = object_design.save(
            self.store, dict(name="Private project name", form="pencil-cup", regions=[{}])
        )
        terms = {"tier": "economy", "budget": 12}
        req = dict(
            request_id="one-plan",
            mode="color",
            count=20,
            pin_base=True,
            palette=self.spools[:3],
            design=source,
            assistance=terms,
        )
        adapter = Mock(wraps=LocalIntentProvider())
        study = exploration.start(self.store, req, background=False, provider=adapter)
        self.assertEqual(study["status"], "ready")
        self.assertEqual(len(study["candidates"]), 20)
        req_body = adapter.propose.call_args.args[0]
        self.assertEqual(
            set(req_body),
            {"version", "model", "policy", "intent", "form", "dimensions", "selection", "spools"},
        )
        self.assertEqual([f["id"] for f in req_body["spools"]], self.spools[:3])
        self.assertNotIn("Private project name", str(req_body))
        self.assertNotIn(0, [region["index"] for region in req_body["selection"]])
        self.assertEqual(
            [e["model"] for e in study["events"] if e["type"] == "provider_plan"], ["dummy-economy-v1"]
        )
        self.assertEqual(
            exploration.start(self.store, req, background=False, provider=adapter)["id"], study["id"]
        )
        exploration.start(
            self.store, dict(req, request_id="free", assistance=None), background=False, provider=adapter
        )
        self.assertEqual(adapter.propose.call_count, 1)

        def exceed(grant):
            # An adapter cannot widen the frozen grant by modifying its own request.
            grant["intent"]["count"] = 21
            return LocalIntentProvider().propose(grant)

        for n, output in enumerate(
            (lambda _: {"version": 1, "operation": "send_to_printer", "arguments": {}}, exceed)
        ):
            bad = Mock()
            bad.propose.side_effect = output
            ref = f"abort-{n}"
            rejected = exploration.start(
                self.store, dict(req, request_id=ref), background=False, provider=bad
            )
            self.assertEqual(rejected["status"], "failed")
            self.assertEqual(rejected["candidates"], [])
            self.assertEqual(bad.propose.call_count, 1)
            with self.store.transaction() as db:
                self.assertEqual(assistance.job(db, ref)["actual_credits"], 0)
                self.assertEqual(assistance.job(db, ref)["status"], "failed")
        self.assertEqual(self.saved(source["id"]), source)

    def test_four_interrupted_claims_release_holds_and_restore_slots(self):
        class Restart(BaseException):
            pass

        class Interrupted:
            def propose(self, request):
                raise Restart()

        with self.store.transaction() as db:
            assistance.sign_in(db)
            assistance.grant(db, "fund")
        requests = []
        for n in range(exploration.MAX_ACTIVE):
            req = {
                "request_id": f"interrupted-{n}",
                "mode": "color",
                "form": "pencil-cup",
                "count": 4,
                "palette": self.spools,
                "assistance": {"tier": "economy", "budget": 10},
            }
            requests.append(req)
            with self.assertRaises(Restart):
                exploration.start(self.store, req, provider=Interrupted(), background=False)
        with self.store.transaction() as db:
            self.assertEqual(
                db.execute("SELECT COUNT(*) FROM exploration_plans WHERE plan IS NULL").fetchone()[0], 4
            )
            self.assertGreater(assistance.status(db)["held_credits"], 0)
        with self.assertRaises(Conflict):
            self.run_study(mode="color")
        # Simulate a later restart with persisted session timestamps, without sleeps or a network call.
        with self.store.transaction() as db:
            db.execute(
                "UPDATE exploration_sessions SET created=created-?", (exploration.JOB_TIMEOUT_SECONDS + 5,)
            )
        resumed = self.run_study(mode="color")
        self.assertEqual(resumed["status"], "ready")
        retried = exploration.start(Store(self.path), requests[0], background=False, provider=Interrupted())
        self.assertEqual(retried["error_code"], "timeout")
        with self.store.transaction() as db:
            self.assertEqual(assistance.balances(db, assistance.account(db)["id"]), (100, 0))
            self.assertEqual(
                db.execute("SELECT COUNT(*) FROM exploration_sessions WHERE status='failed'").fetchone()[0],
                4,
            )
            self.assertEqual(db.execute("SELECT COUNT(*) FROM exploration_plans").fetchone()[0], 4)

    def test_surface_mask_is_preserved_and_targetable(self):
        from labstudio import surface_masks

        solid = object_design.object_model(self.store, "cube")
        topo = surface_masks.topology(solid)
        design = object_design.save(
            self.store,
            dict(
                name="Painted cube",
                form="cube",
                regions=[dict(filament=self.spools[0])],
                surface_masks=dict(
                    version=1,
                    topology=topo.digest,
                    regions=[dict(id="face", name="Shirt", ranges=[[0, 1]], filament=self.spools[1])],
                ),
            ),
        )
        # Old callers that send this saved design without the optional field keep its paint.
        old = dict(design)
        del old["surface_masks"]
        study = self.run_study(design=old, mode="prompt", prompt="Make the shirt green", targets=[1])
        draft = study["candidates"][0]["design"]
        painted = draft["surface_masks"]["regions"][0]
        self.assertEqual(painted["filament"], self.spools[2])
        self.assertEqual(painted["ranges"], [[0, 1]])
        self.assertEqual(draft["regions"], design["regions"])
        self.assertEqual(draft["surface_masks"]["topology"], topo.digest)

    def test_protocol_errors_and_declared_units(self):
        from types import SimpleNamespace

        request = dict(
            request_id="unfunded",
            form="pencil-cup",
            mode="prompt",
            prompt="Make a 90 mm pencil cup",
            assistance={"tier": "economy", "budget": 1},
        )
        handler = SimpleNamespace(
            server=SimpleNamespace(store=self.store),
            headers={},
            path="/api/v1/explore/sessions",
            body=lambda: request,
            reply=lambda status, result: (status, result),
        )
        status, result = exploration.route(handler, ["sessions"], "POST")
        self.assertEqual((status, result["code"]), (401, "session_required"))
        with self.store.transaction() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM exploration_sessions").fetchone()[0], 0)
        source = object_design.save(self.store, dict(name="Source", form="pawn", regions=[{}]))
        object_design.save(self.store, dict(source, name="Updated"), source["id"])
        request = dict(request_id="obsolete", design=source, mode="shape")
        status, result = exploration.route(handler, ["sessions"], "POST")
        self.assertEqual((status, result["code"]), (409, "stale_revision"))
        status, result = exploration.route(handler, ["capabilities"], "GET")
        self.assertEqual(status, 200)
        self.assertEqual(result["units"], "mm")
        self.assertEqual(result["physical_actions"], [])
        operations = {action["id"]: action for action in result["actions"]}
        self.assertEqual(operations["patterns.list"]["path"], "/api/v1/surfaces/patterns")
        self.assertIn("expected_revision", operations["exploration.accept"]["input"])

    def test_deadline_and_idempotent_request(self):
        with patch.object(exploration, "JOB_TIMEOUT_SECONDS", -1):
            timed = self.run_study(mode="color", count=2)
        self.assertEqual(timed["status"], "failed")
        self.assertEqual(timed["error_code"], "timeout")
        with self.assertRaises(Conflict):
            exploration.start(self.store, dict(request_id="test-1", form="vase"), background=False)
        with self.assertRaises(ValueError):
            self.run_study(mode="shape", count=500)
