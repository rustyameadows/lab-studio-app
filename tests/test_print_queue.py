import concurrent.futures
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch

from labstudio.queue_service import slot_mapping
from labstudio.print_jobs import PrintJobs
from labstudio.print_plate import read_plates
from labstudio.printer_lan import LiveSession, credentials
from labstudio.printer_links import PrinterLinks
from labstudio.store import Conflict, Store


def plate_file(model="P2S", count=1, material="PLA"):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(
            "Metadata/project_settings.config",
            json.dumps({"printer_model": "Bambu Lab " + model}),
        )
        spec = []
        for i in range(1, count + 1):
            z.writestr(
                f"Metadata/plate_{i}.gcode",
                "; printer_model = Bambu Lab " + model + "\n; test fixture",
            )
            spec.append(
                f'<plate><metadata key="index" value="{i}"/><metadata key="prediction" value="3600"/>'
                f'<object name="Case"/><filament id="1" type="{material}" color="#884466" used_g="12.5"/></plate>'
            )
        z.writestr(
            "Metadata/slice_info.config", "<config>" + "".join(spec) + "</config>"
        )
    return out.getvalue()


class QueueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "queue.db")
        spool = self.store.save(
            "filaments", dict(name="Plum", material="PLA", color="#884466")
        )
        self.device = self.store.save(
            "devices", dict(name="Bench", model="P2S", loads={"rear": spool["id"]})
        )
        self.id = self.device["id"]
        self.links = PrinterLinks(self.store)
        self.service = self.links.queue
        self.jobs = self.service.jobs
        cfg = dict(
            address="192.168.1.101",
            serial="TESTSERIAL",
            access_code="Test1234",
            controls=False,
            dispatch=True,
        )
        self.session = LiveSession(cfg)
        self.links.sessions[self.id] = self.session
        self.service.attach(self.id, self.session)
        self.session.client = Mock()
        self.session.client.publish.return_value.rc = 0
        self.addCleanup(self.links.close)
        self.report("IDLE")

    def report(self, state, **kw):
        self.session.receive(dict(gcode_state=state, **kw))

    def queue(self, count=1):
        return self.jobs.add(self.device, "Case.gcode.3mf", plate_file(count=count))

    def data(self):
        view = self.service.view(self.id)
        return dict(
            version=view["queue"][0]["version"],
            token=view["start_token"],
            bed_clear=True,
            mapping={"1": "rear"},
        )

    def test_external_observed_without_a_client_and_retained_on_restart(self):
        self.report("RUNNING", subtask_name="Phone print", subtask_id="7", mc_percent=0)
        self.report("PAUSE")
        self.report("RUNNING")
        self.report("FINISH", mc_percent=100)
        self.report("FINISH")
        (item,) = PrintJobs(Store(self.store.path)).view(self.id)["history"]
        self.assertEqual(
            [e["state"] for e in item["events"]],
            ["printing", "paused", "printing", "completed"],
        )
        self.assertEqual(
            (item["source"], item["name"], item["partial"]),
            ("External", "Phone print", False),
        )
        self.assertEqual(item["loads"]["rear"]["name"], "Plum")
        self.assertNotIn("channels", item)
        self.assertEqual(item["progress"], 100)
        self.assertEqual(self.store.list("filaments")[0]["name"], "Plum")

    def test_claim_reorder_upload_ack_and_elapsed(self):
        first, second = self.queue(2)
        self.jobs.edit(self.id, second, 1, "next")
        payload = self.data()
        with self.assertRaises(Conflict):
            self.service.start(self.id, first, payload)
        with patch("labstudio.queue_service.send_file") as upload:
            self.service.start(self.id, second, payload)
            self.assertEqual(upload.call_count, 1)
            with self.assertRaises(Conflict):
                self.service.start(self.id, second, payload)
        packet = json.loads(self.session.client.publish.call_args.args[1])["print"]
        self.assertEqual(packet["param"], "Metadata/plate_2.gcode")
        self.assertEqual(
            packet["url"], "ftp:///" + packet["subtask_name"] + ".gcode.3mf"
        )
        self.assertFalse(packet["use_ams"])
        self.report("RUNNING", subtask_name=packet["subtask_name"])
        self.report("FINISH")
        (record,) = self.jobs.view(self.id)["history"]
        self.assertEqual(
            (record["id"], record["phase"], record["source"]),
            (second, "completed", "Lab Studio"),
        )
        self.assertEqual(record["channels"][0]["grams"], 12.5)
        self.assertEqual(record["mapping"], {"1": "rear"})

    def test_external_start_during_upload_and_permission_checks(self):
        (job,) = self.queue()
        data = self.data()
        for change in (
            dict(bed_clear=False),
            dict(token="old"),
            dict(mapping={"1": "ams2"}),
        ):
            with self.assertRaises((Conflict, ValueError)):
                self.service.start(self.id, job, {**data, **change})
        self.session.config["dispatch"] = False
        with self.assertRaises(Conflict):
            self.service.start(self.id, job, data)
        self.assertFalse(
            credentials({**self.session.config, "controls": True})["dispatch"]
        )
        self.session.config["dispatch"] = True
        with (
            patch(
                "labstudio.queue_service.send_file",
                side_effect=lambda *a: self.report("RUNNING", subtask_name="Card job"),
            ),
            self.assertRaises(Conflict),
        ):
            self.service.start(self.id, job, data)
        self.session.client.publish.assert_not_called()
        view = self.jobs.view(self.id)
        self.assertEqual(view["queue"][0]["id"], job)
        self.assertEqual(view["current"][0]["source"], "External")

    def test_unconfirmed_dispatch_does_not_adopt_an_external_job(self):
        (job,) = self.queue()
        with patch("labstudio.queue_service.send_file"):
            self.service.start(self.id, job, self.data())
        self.report("RUNNING", subtask_name="Different project", subtask_id="55")
        self.report("FAILED")
        view = self.jobs.view(self.id)
        self.assertEqual(view["current"][0]["phase"], "sent")
        self.assertEqual(view["history"][0]["source"], "External")
        self.session.receive(
            {
                "command": "project_file",
                "sequence_id": self.session.sent_job[0],
                "result": "FAIL",
            }
        )
        self.assertEqual(len(self.jobs.view(self.id)["current"]), 0)
        self.assertIn(
            "rejected", [r["phase"] for r in self.jobs.view(self.id)["history"]]
        )

    def test_two_dispatchers_may_only_claim_the_head_once(self):
        (job,) = self.queue()

        def claim():
            try:
                self.jobs.reserve(self.id, job, 1, {}, {}, "test")
                return True
            except Conflict:
                return False

        with concurrent.futures.ThreadPoolExecutor(2) as workers:
            self.assertEqual(
                sorted(workers.map(lambda _: claim(), range(2))), [False, True]
            )

    def test_different_display_name_for_one_reported_job(self):
        self.report("PREPARE", subtask_name="Preparing", subtask_id="815")
        self.report("RUNNING", subtask_name="Bench handle", subtask_id="815")
        self.report("FINISH")
        (item,) = self.jobs.view(self.id)["history"]
        self.assertEqual(item["name"], "Bench handle")
        self.assertEqual(item["phase"], "completed")

    def test_running_report_before_job_title_is_a_single_print(self):
        (job,) = self.queue()
        with patch("labstudio.queue_service.send_file"):
            self.service.start(self.id, job, self.data())
        packet = json.loads(self.session.client.publish.call_args.args[1])["print"]
        self.report("RUNNING")
        self.report("RUNNING", subtask_name=packet["subtask_name"])
        self.report("FINISH")
        (record,) = self.jobs.view(self.id)["history"]
        self.assertEqual((record["id"], record["source"]), (job, "Lab Studio"))
        self.assertEqual([e["state"] for e in record["events"]].count("printing"), 1)

    def test_sparse_ams_mapping_and_duplicate_bay(self):
        channels = [{"id": 2, "material": "PLA"}, {"id": 4, "material": "PLA"}]
        loads = {
            s: {"material": "PLA", "evidence": "recorded"} for s in ("ams1", "ams3")
        }
        self.assertEqual(
            slot_mapping(channels, {"2": "ams3", "4": "ams1"}, loads), [-1, 2, -1, 0]
        )
        with self.assertRaises(ValueError):
            slot_mapping(channels, {"2": "ams1", "4": "ams1"}, loads)

    def test_plate_validation_and_multi_plate_storage(self):
        for blob in (b"not a plate", plate_file("P1S")):
            with self.assertRaises(ValueError):
                read_plates(blob, "P2S")
        plain = io.BytesIO()
        with zipfile.ZipFile(plain, "w") as z:
            z.writestr("3D/3dmodel.model", "<model/>")
        with self.assertRaisesRegex(ValueError, "Slice the plate first"):
            self.jobs.add(self.device, "unsliced.3mf", plain.getvalue())
        one, two = self.queue(2)
        self.assertEqual(
            self.service.artifact(self.id, one), self.service.artifact(self.id, two)
        )
        self.jobs.edit(self.id, one, 1, "remove")
        self.assertEqual(self.jobs.view(self.id)["queue"][0]["id"], two)
        with self.assertRaises(Conflict):
            self.jobs.edit(self.id, two, 0, "remove")
