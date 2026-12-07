"""Inspect the installed runtime across upgrades in a disposable studio."""
import base64
import json
import os
from pathlib import Path
import sys

app, action, scratch = Path(sys.argv[1]).resolve(), sys.argv[2], Path(sys.argv[3]).resolve()
assert Path(os.environ["XDG_DATA_HOME"]).resolve().is_relative_to(scratch)
assert Path(os.environ["XDG_STATE_HOME"]).resolve().is_relative_to(scratch)
sys.path.insert(0, str(app))

from labstudio import object_design
from labstudio.nearby_network import tls_identity
from labstudio.print_jobs import PrintJobs
from labstudio.printer_lan import mqtt_library
from labstudio.server import make_server
from labstudio.store import default_database
from labstudio.version import BUILD

assert mqtt_library().CallbackAPIVersion.VERSION2
with make_server(default_database(), 0) as engine:
    store, sharing = engine.store, engine.sharing
    sharing.grants.prepare()
    _, pin = tls_identity(sharing.folder, "test.local", "127.0.0.1")
    sharing.grants.bind_key(pin)
    credential = scratch / "test-peer"
    if action == "seed":
        # Reuse the queue suite's small printable plate with no real printer connection.
        sys.path.append(str(Path(__file__).resolve().parents[2]))
        from tests.test_print_queue import plate_file
        spool = store.save("filaments", {"name": "Apricot", "color": "#ffae76", "material": "PLA"})
        device = store.save("devices", {"name": "Test P2S", "model": "P2S", "loads": {"rear": spool["id"]}})
        PrintJobs(store).add(device, "upgrade.3mf", plate_file())
        object_design.save(store, {"name": "Saved upgrade study", "form": "cube", "regions": [{"filament": spool["id"]}]})
        uri, _, _ = sharing.grants.invite(sharing.studio_id, "Test", "https://test.local", pin)
        encoded = uri.split("#", 1)[1]
        token = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))["invite_token"]
        grant = sharing.grants.redeem(token, "Test Mac")
        credential.write_text(json.dumps([sharing.studio_id, pin, grant]))
        credential.chmod(0o600)
    studio, previous_pin, grant = json.loads(credential.read_text())
    assert (sharing.studio_id, pin) == (studio, previous_pin)
    assert sharing.grants.authenticate(grant["access_token"]) == grant["device_id"]
    assert [s["name"] for s in store.list("filaments")] == ["Apricot"]
    device, = store.list("devices")
    queued, = PrintJobs(store).view(device["id"])["queue"]
    assert queued["filename"] == "upgrade.3mf" and queued["has_file"]
    library = object_design.library(store)
    assert [d["name"] for d in library["designs"]] == ["Saved upgrade study"]
    assert len(next(o["parts"] for o in library["objects"] if o["key"] == "pocket-monster")) == 11
    print(BUILD["version"], "verified design, filament, printer, queue, geometry and pairing")
