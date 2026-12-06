#!/usr/bin/env python3
"""Compile the actual iPhone transport and exercise an isolated TLS + SQLite studio."""

import base64
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import sleep

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from labstudio.demo import seed
from labstudio.phone_gateway import PAIR_PREFIX
from labstudio.server import Handler, make_server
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
               "iOS/LabStudio/PhonePhotoCache.swift", "iOS/LabStudio/PhoneStudio.swift",
               "tests/native/phone-pairing-smoke.swift"]
    subprocess.run(["swiftc", "-swift-version", "6", "-default-isolation", "MainActor",
                    "-module-cache-path", folder / "modules",
                    *sources, "-o", executable], cwd=ROOT, check=True)
    unavailable = Event()
    legacy = Event()
    hold_next_snapshot = Event()
    snapshot_held = Event()
    release_snapshot = Event()

    class Interruptible(Handler):
        def route(self):
            resource = self.path.partition("?")[0]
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
            return super().route()

    def upgrade_host():
        legacy.clear()
        unavailable.clear()

    with make_server(folder / "test.sqlite3", 0) as upstream:
        seed(upstream.store)
        identity = snapshot(upstream.store, KINDS)["studio_id"]
        upstream.RequestHandlerClass = Interruptible
        worker = Thread(target=upstream.serve_forever, daemon=True)
        worker.start()
        try:
            with subprocess.Popen([sys.executable, "-B", "-m", "labstudio.phone_gateway", "--port", "0",
                                   "--upstream-port", str(upstream.server_port)], cwd=ROOT, stdout=subprocess.PIPE,
                                  text=True, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}) as gateway:
                try:
                    code = line(gateway)
                    assert code.startswith(PAIR_PREFIX), "The gateway did not emit a pairing envelope."
                    encoded = code.removeprefix(PAIR_PREFIX)
                    payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
                    assert payload["origin"].startswith("https://127.0.0.1:"), "Expected a loopback gateway."
                    wrong_pin = ("1" if payload["fingerprint"][0] == "0" else "0") + payload["fingerprint"][1:]
                    wrong_token = ("B" if payload["token"][0] == "A" else "A") + payload["token"][1:]
                    descriptor = {"origin": payload["origin"], "pairing": code, "studioID": identity,
                                  "wrongFingerprint": envelope({**payload, "fingerprint": wrong_pin}),
                                  "wrongToken": envelope({**payload, "token": wrong_token})}
                    with subprocess.Popen([executable], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                          text=True) as phone:
                        try:
                            phone.stdin.write(json.dumps(descriptor) + "\n")
                            phone.stdin.flush()
                            checkpoints = (
                                ("DISCONNECT", unavailable.set), ("RECONNECT", unavailable.clear),
                                ("DISCONNECT", unavailable.set), ("RECONNECT", unavailable.clear),
                                ("LEGACY_HOST", legacy.set), ("DISCONNECT", unavailable.set),
                                ("UPGRADED_HOST", upgrade_host), ("HOLD_SNAPSHOT", hold_next_snapshot.set),
                            )
                            for expected, transition in checkpoints:
                                assert line(phone) == expected, f"The phone missed the {expected} checkpoint."
                                transition()
                                phone.stdin.write("OK\n")
                                phone.stdin.flush()
                            output = line(phone)
                            assert phone.wait(timeout=10) == 0, "The Swift phone smoke failed."
                            print(output)
                        finally:
                            stop(phone)
                finally:
                    stop(gateway)
        finally:
            upstream.shutdown()
            worker.join()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="lab-studio-phone-test-") as directory:
        run(directory)
