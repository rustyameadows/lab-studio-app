import argparse
import errno
import json
import threading
import webbrowser
from urllib.request import urlopen
from urllib.parse import urlsplit

from .server import make_server
from .store import default_database
from .version import BUILD


def desktop_context(webkit, glib, app_id):
    from pathlib import Path

    # The WebView is a local device session. Keep its credential across genuine app
    # restarts, with separate origins and directories for development and tester ports.
    data = Path(glib.get_user_data_dir()) / app_id / "webview"
    cache = Path(glib.get_user_cache_dir()) / app_id / "webview"
    for directory in (data, cache):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    manager = webkit.WebsiteDataManager(base_data_directory=str(data), base_cache_directory=str(cache))
    return webkit.WebContext.new_with_website_data_manager(manager)


def desktop(url):
    from .panel import APP_ID, ICONS, StudioPanel

    try:
        import gi

        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gio, GLib, Gtk, WebKit2

        if not Gtk.init_check()[0]:
            raise RuntimeError("No graphical display")
    except (ImportError, ValueError, RuntimeError):
        return False
    port = urlsplit(url).port
    development = BUILD["channel"] == "source"
    name = "Lab Studio (Development)" if development else "Lab Studio"
    base_id = APP_ID + ".Development" if development else APP_ID
    app_id = base_id if port == 8765 else f"{base_id}.port{port}"
    GLib.set_prgname(app_id)
    GLib.set_application_name(name)
    app = Gtk.Application(application_id=app_id)
    app.register(None)
    if app.get_is_remote():
        # Let GApplication deliver activation and flush its D-Bus connection on exit.
        app.run([app_id])
        return True
    window = Gtk.ApplicationWindow(application=app, title=name)
    window.set_icon_from_file(str(ICONS / "lab-studio.svg"))
    window.set_default_size(1280, 830)
    if BUILD["channel"] in ("beta", "stable"):
        from .ubuntu_updates import install_menu
        install_menu(window, Gtk, Gio)
    context = desktop_context(WebKit2, GLib, app_id)
    view = WebKit2.WebView.new_with_context(context)
    view.get_settings().set_enable_media_stream(True)

    # Desktop QA captures the live WebView, including its current draft and camera.
    # The action has no network route and can only write this instance's runtime PNG.
    def capture_window(_action, _parameter):
        from io import BytesIO
        from pathlib import Path

        try:
            gi.require_foreign("cairo")
        except ImportError:
            import logging
            logging.warning("Install python3-gi-cairo to capture the Studio window.")
            return

        def captured(webview, result):
            snapshot = webview.get_snapshot_finish(result)
            data = BytesIO()
            snapshot.write_to_png(data)
            path = Path(GLib.get_user_runtime_dir()) / (app_id + ".png")
            Gio.File.new_for_path(str(path)).replace_contents(
                data.getvalue(), None, False, Gio.FileCreateFlags.PRIVATE, None
            )

        if view.get_mapped():
            view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, captured)

    capture = Gio.SimpleAction.new("capture-window", None)
    capture.connect("activate", capture_window)
    app.add_action(capture)

    def open_reference(_view, decision, kind):
        if kind != WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
            return False
        action = decision.get_navigation_action()
        uri = action.get_request().get_uri()
        if action.is_user_gesture() and uri.startswith(("https://", "http://")):
            webbrowser.open(uri)
            decision.ignore()
            return True
        return False

    view.connect("decide-policy", open_reference)

    def camera_permission(webview, request):
        if not isinstance(request, WebKit2.UserMediaPermissionRequest):
            return False
        if webview.get_uri().split("#", 1)[0] != url + "/":
            request.deny()
            return True
        prompt = Gtk.MessageDialog(
            transient_for=window,
            modal=True,
            message_type=Gtk.MessageType.QUESTION,
            buttons=Gtk.ButtonsType.YES_NO,
            text="Use the camera for a spool label?",
        )
        answer = prompt.run()
        prompt.destroy()
        if answer == Gtk.ResponseType.YES:
            request.allow()
        else:
            request.deny()
        return True

    view.connect("permission-request", camera_permission)

    def download_started(_context, download):
        def choose(_download, suggested):
            dialog = Gtk.FileChooserNative.new(
                "Save studio file", window, Gtk.FileChooserAction.SAVE, "Save", "Cancel"
            )
            dialog.set_current_name(suggested)
            dialog.set_do_overwrite_confirmation(True)
            if dialog.run() == Gtk.ResponseType.ACCEPT:
                download.set_allow_overwrite(True)
                download.set_destination(
                    Gio.File.new_for_path(dialog.get_filename()).get_uri()
                )
            else:
                download.cancel()
            dialog.destroy()
            return True

        download.connect("decide-destination", choose)

    download_handler = context.connect("download-started", download_started)
    window.add(view)
    app.connect("activate", lambda *_: window.present())

    def navigate(route):
        window.present()
        view.load_uri(f"{url}/#{route}")

    try:
        gi.require_version("AyatanaAppIndicator3", "0.1")
        from gi.repository import AyatanaAppIndicator3
    except (ImportError, ValueError):
        pass  # The desktop window also runs on systems without a panel indicator.
    else:
        panel = StudioPanel(AyatanaAppIndicator3, url, app_id.replace(".", "-"), navigate, window)
        window.connect("delete-event", panel.close_window)
        window.connect("destroy", lambda *_: panel.stop())
    view.load_uri(url)
    window.show_all()
    app.run([app_id])
    context.disconnect(download_handler)
    return True


def main():
    parser = argparse.ArgumentParser(description="Run the local Lab Studio workspace.")
    parser.add_argument("--version", action="version", version=f'Lab Studio {BUILD["version"]} ({BUILD["channel"]})')
    parser.add_argument(
        "mode", nargs="?", choices=["desktop", "serve", "browser", "demo"], default="desktop"
    )
    parser.add_argument("--port", type=int)
    parser.add_argument("--database", help="Path to a separate studio database")
    args = parser.parse_args()
    if args.port is None:
        args.port = 8766 if args.mode == "demo" else 8765
    if not 1 <= args.port <= 65535:
        parser.error("Choose a port from 1 to 65535.")
    if args.mode == "demo":
        if args.database or args.port == 8765:
            parser.error("Demo uses its own temporary database and a separate port (default 8766).")
        from .demo import serve_demo
        try:
            serve_demo(args.port)
        except OSError as exc:
            parser.exit(1, f"Could not start the demo: {exc}\n")
        except KeyboardInterrupt:
            pass
        return
    url = f"http://127.0.0.1:{args.port}"
    try:
        server = make_server(args.database or default_database(), args.port)
    except OSError as exc:
        if args.mode == "serve" or args.database or exc.errno != errno.EADDRINUSE:
            parser.exit(1, f"Could not start Lab Studio: {exc}\n")
        try:
            with urlopen(url + "/api/v1/health", timeout=1) as reply:
                health = json.load(reply)
                if health.get("service") != "lab-studio" or health.get("demo"):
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
