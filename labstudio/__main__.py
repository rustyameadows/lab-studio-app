import argparse
import json
import threading
import webbrowser
from urllib.request import urlopen

from .server import make_server
from .store import default_database


def desktop(url):
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, WebKit2
        if not Gtk.init_check()[0]:
            raise RuntimeError("No graphical display")
    except (ImportError, ValueError, RuntimeError):
        return False
    window = Gtk.Window(title="Lab Studio")
    window.set_default_size(1280, 830)
    view = WebKit2.WebView()
    def download_started(_context, download):
        from gi.repository import Gio
        def choose(_download, suggested):
            dialog = Gtk.FileChooserNative.new("Save studio file", window, Gtk.FileChooserAction.SAVE, "Save", "Cancel")
            dialog.set_current_name(suggested)
            dialog.set_do_overwrite_confirmation(True)
            if dialog.run() == Gtk.ResponseType.ACCEPT:
                download.set_allow_overwrite(True)
                download.set_destination(Gio.File.new_for_path(dialog.get_filename()).get_uri())
            else:
                download.cancel()
            dialog.destroy()
            return True
        download.connect("decide-destination", choose)
    view.get_context().connect("download-started", download_started)
    window.add(view)
    window.connect("destroy", Gtk.main_quit)
    view.load_uri(url)
    window.show_all()
    Gtk.main()
    return True


def main():
    parser = argparse.ArgumentParser(description="Run the local Lab Studio workspace.")
    parser.add_argument("mode", nargs="?", choices=["desktop", "serve", "browser"], default="desktop")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--database", default=str(default_database()))
    args = parser.parse_args()
    url = f"http://127.0.0.1:{args.port}"
    try:
        server = make_server(args.database, args.port)
    except OSError as exc:
        if args.mode == "serve":
            parser.exit(1, f"Could not start Lab Studio: {exc}\n")
        try:
            with urlopen(url + "/api/v1/health", timeout=1) as reply:
                if json.load(reply).get("service") != "lab-studio":
                    raise ValueError
        except (OSError, ValueError):
            parser.exit(1, f"Choose another --port. {url} is in use.\n")
        server = None
    print("Lab Studio at", url, flush=True)
    if server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        if args.mode == "desktop" and desktop(url):
            return
        if args.mode != "serve":
            webbrowser.open(url)
        if server:
            threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
