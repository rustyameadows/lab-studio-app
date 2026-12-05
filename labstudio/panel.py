"""The Linux panel reads the same loopback reports as the Devices screen."""

import json
import threading
from pathlib import Path
from urllib.request import urlopen


APP_ID = "io.github.rustyameadows.LabStudio"
ICONS = Path(__file__).with_name("icons")
STATES = {
    "IDLE": "Idle", "RUNNING": "Printing", "PAUSE": "Paused", "PAUSED": "Paused",
    "FINISH": "Finished", "FAILED": "Failed", "PREPARE": "Preparing",
    "SLICING": "Slicing", "INIT": "Initializing",
}


def printer_label(device, status):
    connection = status.get("connection")
    if connection in ("live", "demo"):
        report = status.get("report") or {}
        state = report.get("state")
        label = STATES.get(state, state or "Connected")
        if state in ("RUNNING", "PAUSE", "PAUSED") and report.get("progress") is not None:
            label += f" {report['progress']}%"
        if connection == "demo":
            label = "Demo · " + label
    else:
        label = {
            "unpaired": "Not paired", "connecting": "Connecting…",
            "offline": "Offline", "stale": "Status is stale",
        }.get(connection, "Status unavailable")
    return f"{device['name']}  ·  {label}"


def printer_rows(url):
    def read(resource):
        with urlopen(f"{url}/api/v1/{resource}", timeout=2) as response:
            return json.load(response)

    devices = read("devices")
    statuses = read("printer-status")
    return [
        (f"devices/{device['id']}", printer_label(device, statuses.get(str(device["id"]), {})))
        for device in devices
    ] or [("devices", "No printers · Open Devices")]


class StudioPanel:
    def __init__(self, api, url, indicator_id, navigate, window):
        from gi.repository import GLib, Gtk

        self.url = url
        self.navigate = navigate
        self.menu = Gtk.Menu()
        self.device_items = {}
        self.indicator = api.Indicator.new_with_path(
            indicator_id, "lab-studio-symbolic",
            api.IndicatorCategory.APPLICATION_STATUS, str(ICONS)
        )
        self.indicator.set_title("Lab Studio")
        self.indicator.set_icon_full("lab-studio-symbolic", "Lab Studio")
        self.indicator.set_menu(self.menu)
        self.set_rows([(None, "Reading printer status…")])
        self.menu.append(Gtk.SeparatorMenuItem())
        for label, route in (("Filament library", "library"), ("Swatch bench", "bench")):
            self.menu.append(self.item(label, route))
        self.menu.append(Gtk.SeparatorMenuItem())
        quit_item = Gtk.MenuItem.new_with_label("Quit Lab Studio")
        quit_item.connect("activate", lambda *_: window.destroy())
        self.menu.append(quit_item)
        self.menu.show_all()
        self.indicator.set_status(api.IndicatorStatus.ACTIVE)
        # Keep a hidden window reachable if the shell drops its indicator host.
        def connection_changed(_, connected):
            if not connected and self.timer and not window.get_visible():
                window.present()

        self.fetching = False
        self.timer = GLib.timeout_add_seconds(5, self.refresh)
        self.indicator.connect("connection-changed", connection_changed)
        self.refresh()

    def item(self, label, route):
        from gi.repository import Gtk

        item = Gtk.MenuItem.new_with_label(label)
        if route:
            item.connect("activate", lambda *_: self.navigate(route))
        else:
            item.set_sensitive(False)
        return item

    def set_rows(self, rows):
        if list(self.device_items) != [route for route, _ in rows]:
            for item in self.device_items.values():
                item.destroy()
            self.device_items.clear()
            for i, (route, label) in enumerate(rows):
                item = self.item(label, route)
                self.menu.insert(item, i)
                self.device_items[route] = item
                item.show()
        else:
            for route, label in rows:
                item = self.device_items[route]
                if item.get_label() != label:
                    item.set_label(label)

    def refresh(self):
        from gi.repository import GLib

        def fetch():
            try:
                rows = printer_rows(self.url)
            except (OSError, ValueError):
                rows = [(None, "Studio unavailable")]
            GLib.idle_add(apply, rows)

        def apply(rows):
            self.fetching = False
            if self.timer:
                self.set_rows(rows)
            return False

        if not self.fetching:
            self.fetching = True
            threading.Thread(target=fetch, daemon=True).start()
        return True

    def close_window(self, window, _event):
        if self.indicator.get_property("connected"):
            window.hide()
            return True
        return False

    def stop(self):
        from gi.repository import AyatanaAppIndicator3 as Indicator, GLib

        GLib.source_remove(self.timer)
        self.timer = 0
        self.indicator.set_status(Indicator.IndicatorStatus.PASSIVE)
