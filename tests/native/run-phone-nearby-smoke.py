#!/usr/bin/env python3
"""Run the iPhone client against a disposable Linux Nearby protocol server."""

import argparse
import json
import os
import socket
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

PHONE_ROOT = Path(__file__).resolve().parents[2]
SOURCES = (
    "macOS/Sources/LabStudio/StudioAPI.swift",
    "iOS/LabStudio/StudioEndpoint.swift",
    "iOS/LabStudio/PhonePhotoCache.swift",
    "iOS/LabStudio/PhonePreviewCache.swift",
    "iOS/LabStudio/PhoneStudio.swift",
    "iOS/Shared/StudioWidgetSnapshot.swift",
    "iOS/LabStudio/StudioPrinterRefresh.swift",
    "tests/native/phone-nearby-smoke.swift",
)


def compile_phone_client(folder):
    # Production discovery rejects loopback. Widen just this predicate in a
    # temporary copy so the real transport can run without opening LAN service.
    nearby = PHONE_ROOT / "iOS/LabStudio/StudioNearbyPairing.swift"
    source = nearby.read_text()
    marker = "    static func isLocalName(_ host: String) -> Bool {\n"
    if source.count(marker) != 1:
        raise RuntimeError("Could not locate the Nearby endpoint validation for the loopback fixture.")
    copy = folder / nearby.name
    copy.write_text(source.replace(marker, marker + '        if host == "127.0.0.1" { return true }\n'))
    client = folder / "phone-nearby-smoke"
    subprocess.run(
        ["swiftc", "-swift-version", "6", "-default-isolation", "MainActor", "-D", "LAB_STUDIO_NEARBY_PHONE_TEST", "-module-cache-path", folder / "modules",
         *SOURCES, copy, "-o", client],
        cwd=PHONE_ROOT, check=True,
    )
    return client


def run(host, folder):
    sys.path.insert(0, str(host))
    from labstudio.server import make_server

    client = compile_phone_client(folder)
    with patch.dict(os.environ, XDG_STATE_HOME=str(folder / "state")), \
            patch("labstudio.sharing.ethernet_lans", return_value={"fixture": "127.0.0.1"}), \
            patch("labstudio.sharing.Advertisement", side_effect=OSError("Multicast disabled in the fixture")), \
            make_server(folder / "fixture.sqlite3", 0) as studio:
        studio.store.save("filaments", {"name": "Existing fixture filament", "material": "PLA", "color": "#487994"})
        with socket.socket() as port:
            port.bind(("127.0.0.1", 0))
            studio.sharing.port = port.getsockname()[1]
        studio.sharing.configure(True, "fixture")
        if not studio.sharing.gateway or studio.sharing.address != "127.0.0.1":
            raise RuntimeError("The disposable HTTPS listener did not start on loopback.")
        thread = Thread(target=studio.serve_forever, kwargs={"poll_interval": 0.05})
        thread.start()
        try:
            fixture = {"owner": f"http://127.0.0.1:{studio.server_port}", "nearby": studio.sharing.origin,
                       "studioID": studio.sharing.studio_id, "pin": studio.sharing.pin,
                       "cache": (folder / "cache").as_uri()}
            subprocess.run([client], input=json.dumps(fixture) + "\n", text=True, check=True, timeout=30)
        finally:
            studio.shutdown()
            thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host-root", type=Path, default=PHONE_ROOT,
                        help="Checkout with Linux Nearby sharing and the TLS server-auth certificate extension")
    host = parser.parse_args().host_root.resolve()
    if not (host / "labstudio/sharing.py").is_file():
        parser.error("Select a Lab Studio host checkout with Nearby sharing using --host-root.")
    with TemporaryDirectory(prefix="lab-studio-phone-nearby-") as folder:
        run(host, Path(folder))


if __name__ == "__main__":
    main()
