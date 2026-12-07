#!/usr/bin/env python3
"""Compile the actual iPhone transport and exercise an isolated TLS + SQLite studio."""

import base64
import json
import os
from pathlib import Path
import select
import signal
import socket
import subprocess
import sys
from contextlib import ExitStack
from io import BytesIO
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import sleep
from urllib.parse import urlsplit
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from labstudio.demo import seed
from labstudio.phone_gateway import Gateway, PAIR_PREFIX, create_identity
from labstudio.server import Handler, make_server
from labstudio.slicer import single_swatch
from labstudio.sync import snapshot
from labstudio.store import KINDS


def line(process, timeout=40):
    if not select.select([process.stdout], [], [], timeout)[0]:
        raise RuntimeError("The local phone test did not respond in time.")
    value = process.stdout.readline()
    if not value:
        raise RuntimeError("The local phone test stopped unexpectedly.")
    return value.strip()


def envelope(fields):
    encoded = base64.urlsafe_b64encode(json.dumps(fields).encode()).decode().rstrip("=")
    return PAIR_PREFIX + encoded


def stop(process):
    if process.poll() is None:
        process.send_signal(signal.SIGINT)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def run(folder):
    folder = Path(folder)
    executable = folder / "phone-pairing-smoke"
    sources = ["macOS/Sources/LabStudio/StudioAPI.swift", "iOS/LabStudio/StudioEndpoint.swift",
               "iOS/LabStudio/StudioNearbyPairing.swift",
               "iOS/LabStudio/PhonePhotoCache.swift", "iOS/LabStudio/PhonePreviewCache.swift", "iOS/LabStudio/PhoneStudio.swift",
               "iOS/Shared/StudioWidgetSnapshot.swift", "iOS/LabStudio/StudioPrinterRefresh.swift",
               "tests/native/phone-pairing-smoke.swift"]
    subprocess.run(["swiftc", "-swift-version", "6", "-default-isolation", "MainActor", "-D", "LAB_STUDIO_NEARBY_PHONE_TEST",
                    "-module-cache-path", folder / "modules",
                    *sources, "-o", executable], cwd=ROOT, check=True)
    unavailable = Event()
    legacy = Event()
    hold_next_snapshot = Event()
    snapshot_held = Event()
    release_snapshot = Event()
    address_move = Event()
    address_posts = []
    lost_replies = set()
    observations_rolled_back = Event()
    rollback_refusals = []
    legacy_observations_during_rollback = []
    swatch_handoffs = []
    swatch_project_models = []

    class Interruptible(Handler):
        def reply(self, status, *args, **kwargs):
            path = self.path.partition("?")[0]
            resource = path.rsplit("/", 1)[-1]
            if path.startswith("/api/v1/sync/observations/filament-print/"):
                resource = "prints"
            if path.startswith("/api/v1/sync/observations/surface-result/"):
                resource = "results"
            if status == 201 and resource in lost_replies:
                lost_replies.remove(resource)
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            return super().reply(status, *args, **kwargs)

        def route(self):
            resource = self.path.partition("?")[0]
            if observations_rolled_back.is_set():
                if resource == "/api/v1/health":
                    return self.reply(200, {"service": "lab-studio", "api": 1, "demo": False})
                if self.command == "POST" and resource.startswith("/api/v1/sync/observations/"):
                    rollback_refusals.append(resource)
                    return self.reply(404, {"error": "Studio item not found."})
                if self.command == "POST" and resource.endswith(("/prints", "/results")):
                    legacy_observations_during_rollback.append(resource)
            if address_move.is_set() and resource == "/api/v1/sync/mutations" and self.command == "POST":
                address_posts.append(resource)
            if unavailable.is_set():
                return self.reply(503, {"error": "Fixture temporarily offline."})
            if legacy.is_set() and resource.startswith("/api/v1/sync/"):
                return self.reply(404, {"error": "Route not found."})
            if resource == "/api/v1/sync/snapshot" and hold_next_snapshot.is_set():
                hold_next_snapshot.clear()
                previous = snapshot(self.server.store, KINDS)
                snapshot_held.set()
                if not release_snapshot.wait(timeout=8):
                    return self.reply(503, {"error": "The snapshot fixture timed out."})
                return self.reply(200, previous)
            if resource == "/api/v1/fixture/snapshot-held":
                if not snapshot_held.wait(timeout=4):
                    return self.reply(503, {"error": "The snapshot did not start."})
                return self.reply(200, {})
            if resource == "/api/v1/fixture/snapshot-release":
                release_snapshot.set()
                return self.reply(200, {})
            if resource == "/api/v1/fixture/slow-export":
                sleep(10.5)
                return self.reply(200, b"completed export", "model/stl")
            if resource == "/api/v1/slicer":
                if self.command == "GET":
                    return self.reply(200, {"name": "Fixture slicer"})
                if self.command == "POST":
                    artifact, filename = single_swatch(self.server.store, self.body())
                    swatch_handoffs.append(filename)
                    if filename.endswith(".3mf"):
                        with ZipFile(BytesIO(artifact)) as project:
                            swatch_project_models.append(project.read("3D/3dmodel.model"))
                    return self.reply(200, {"name": f"Fixture slicer: {filename}"})
            if resource == "/api/v1/fixture/address-operation":
                with self.server.store.transaction() as database:
                    receipt = database.execute("SELECT operation_id FROM sync_receipts ORDER BY rowid DESC LIMIT 1").fetchone()
                return self.reply(200, {"operation_id": receipt[0]})
            return super().route()

    def upgrade_host():
        legacy.clear()
        unavailable.clear()

    with ExitStack() as stack:
        upstream = stack.enter_context(make_server(folder / "test.sqlite3", 0))
        other = stack.enter_context(make_server(folder / "foreign.sqlite3", 0))
        replacement = stack.enter_context(make_server(folder / "replacement.sqlite3", 0))
        seed(upstream.store)
        seed(other.store)
        seed(replacement.store)
        original_foreign = snapshot(other.store, KINDS)
        original_replacement = snapshot(replacement.store, KINDS)
        identity = snapshot(upstream.store, KINDS)["studio_id"]
        upstream.RequestHandlerClass = Interruptible
        second_identity = create_identity("127.0.0.1")
        foreign_identity = create_identity("127.0.0.1")
        second = stack.enter_context(Gateway("127.0.0.1", 0, upstream.server_port, second_identity))
        foreign = stack.enter_context(Gateway("127.0.0.1", 0, other.server_port, foreign_identity))
        for server in (upstream, other, replacement, second, foreign):
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            stack.callback(worker.join)
            stack.callback(server.shutdown)
        state = folder / "first-gateway-state"
        unused = stack.enter_context(socket.socket())
        unused.bind(("127.0.0.1", 0))

        def target_second(port):
            second.upstream_port = port

        def gateway_process(port):
            process = stack.enter_context(subprocess.Popen([
                sys.executable, "-B", "-m", "labstudio.phone_gateway", "--port", str(port),
                "--upstream-port", str(upstream.server_port), "--state", str(state),
            ], cwd=ROOT, stdout=subprocess.PIPE, text=True, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}))
            stack.callback(stop, process)
            return process

        gateway = gateway_process(0)
        code = line(gateway)
        assert code.startswith(PAIR_PREFIX), "The gateway did not emit a pairing envelope."
        encoded = code.removeprefix(PAIR_PREFIX)
        payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        assert payload["origin"].startswith("https://127.0.0.1:"), "Expected a loopback gateway."
        first_port = urlsplit(payload["origin"]).port
        wrong_pin = ("1" if payload["fingerprint"][0] == "0" else "0") + payload["fingerprint"][1:]
        wrong_token = ("B" if payload["token"][0] == "A" else "A") + payload["token"][1:]
        descriptor = {"origin": payload["origin"], "pairing": code, "studioID": identity,
                      "wrongFingerprint": envelope({**payload, "fingerprint": wrong_pin}),
                      "wrongToken": envelope({**payload, "token": wrong_token}),
                      "secondaryPairing": second_identity.pairing_code(second.authority),
                      "foreignPairing": foreign_identity.pairing_code(foreign.authority)}

        def stop_first():
            address_move.set()
            stop(gateway)

        def restart_first():
            assert line(gateway_process(first_port)) == code, "Restarted gateway changed its pairing."

        phone = stack.enter_context(subprocess.Popen([executable], cwd=ROOT, stdin=subprocess.PIPE,
                                                      stdout=subprocess.PIPE, text=True))
        stack.callback(stop, phone)
        phone.stdin.write(json.dumps(descriptor) + "\n")
        phone.stdin.flush()
        checkpoints = (
            ("DISCONNECT", unavailable.set), ("RECONNECT", unavailable.clear),
            ("DISCONNECT", unavailable.set), ("RECONNECT", unavailable.clear),
            ("LOSE_OBSERVATION_REPLIES", lambda: lost_replies.update(("prints", "results"))),
            ("ROLL_BACK_OBSERVATION_ENDPOINTS", observations_rolled_back.set),
            ("RESTORE_OBSERVATION_ENDPOINTS", observations_rolled_back.clear),
            ("LEGACY_HOST", legacy.set), ("LOSE_LEGACY_OBSERVATION_REPLY", lambda: lost_replies.add("prints")),
            ("DISCONNECT", unavailable.set),
            ("UPGRADED_HOST", upgrade_host), ("HOLD_SNAPSHOT", hold_next_snapshot.set),
            ("REPLACEMENT_OFFLINE", lambda: target_second(unused.getsockname()[1])),
            ("REPLACEMENT_AVAILABLE", lambda: target_second(other.server_port)),
            ("REPLACEMENT_CHANGED", lambda: target_second(replacement.server_port)),
            ("GATEWAY_ORIGINAL", lambda: target_second(upstream.server_port)),
            ("OLD_ADDRESS_OFFLINE", stop_first), ("OLD_ADDRESS_ONLINE", restart_first),
        )
        for expected, transition in checkpoints:
            assert line(phone) == expected, f"The phone missed the {expected} checkpoint."
            transition()
            phone.stdin.write("OK\n")
            phone.stdin.flush()
        output = line(phone)
        assert phone.wait(timeout=10) == 0, "The Swift phone smoke failed."
        assert len(rollback_refusals) == 2, "Both retries should reach the old host's missing protected route."
        assert not legacy_observations_during_rollback, "Protected retries must never fall back to a legacy insert."
        assert len(address_posts) == 1, "A moved draft should make exactly one replay request."
        assert len(set(swatch_handoffs)) == len(swatch_handoffs) == 3, "Only the three ready swatches should reach the fixture slicer."
        assert len(swatch_project_models) == 1, "Neither stale revision should generate a slicer project."
        assert b"#262AD7" in swatch_project_models[0] and b"#5FBB45" in swatch_project_models[0], "The ready slicer project must use both reviewed colors."
        assert snapshot(other.store, KINDS) == original_foreign, "The foreign Studio must remain untouched."
        assert snapshot(replacement.store, KINDS) == original_replacement, "The replacement must never receive the original draft."
        print(output)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="lab-studio-phone-test-") as directory:
        run(directory)
