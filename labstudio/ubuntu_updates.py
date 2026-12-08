"""Native, package-specific Ubuntu update controls."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from . import ubuntu_feed as feed
from .version import BUILD


def check_updates(window, Gtk):
    from gi.repository import GLib

    dialog = Gtk.MessageDialog(transient_for=window, modal=True, destroy_with_parent=True,
        buttons=Gtk.ButtonsType.CLOSE, text="Checking for Lab Studio updates…")
    dialog.format_secondary_text(f'Running {BUILD["version"]} · {BUILD["channel"].capitalize()} channel')
    install = dialog.add_button("Install update", Gtk.ResponseType.APPLY)
    install.set_no_show_all(True)
    install.hide()
    alive = True
    candidate = None
    scratch = TemporaryDirectory(prefix="lab-studio-update-")
    directory = Path(scratch.name)

    def status(title, detail):
        dialog.set_property("text", title)
        dialog.format_secondary_text(detail)

    def background(job, success, failure_title):
        # Holding scratch here also keeps the verified index alive if the dialog closes mid-request.
        def worker(keep=scratch):
            try:
                value = job()
            except Exception as error:
                GLib.idle_add(complete, lambda message=str(error): status(failure_title, message))
            else:
                GLib.idle_add(complete, lambda: success(value))
        def complete(callback):
            if alive:
                try:
                    callback()
                except Exception as error:
                    status(failure_title, str(error))
            return GLib.SOURCE_REMOVE
        Thread(target=worker, daemon=True).start()

    def checked(result):
        nonlocal candidate
        candidate, installed = result
        if feed.newer(candidate, installed):
            status("Lab Studio update available", f"Installed {feed.display(installed)}  →  Available {feed.display(candidate)}")
            install.show()
        elif feed.newer(installed, BUILD["version"].replace("-beta.", "~beta.")):
            status("Lab Studio has been updated", f"Version {feed.display(installed)} is installed. Save your work, then quit and reopen Lab Studio to use it.")
        else:
            status("Lab Studio is up to date", f'{BUILD["version"]} · {BUILD["channel"].capitalize()} channel')

    def begin_install(result):
        package, installed = result
        if package is None:
            checked((candidate, installed))
            return
        from aptdaemon.client import AptClient
        from aptdaemon.enums import EXIT_CANCELLED, EXIT_SUCCESS
        from aptdaemon.gtk3widgets import AptProgressDialog

        def failed(error):
            status("Couldn’t install the Lab Studio update", str(error))
        def ready(transaction):
            if not alive:
                return
            progress = AptProgressDialog(transaction, parent=dialog, terminal=False)
            progress.set_modal(True)
            def finished(widget):
                widget.destroy()
                if transaction.exit == EXIT_SUCCESS:
                    status("Lab Studio has been updated", f"Version {feed.display(candidate)} is installed. Save your work, then quit and reopen Lab Studio to use it.")
                elif transaction.exit == EXIT_CANCELLED:
                    status("Update canceled", "You can check again whenever you’re ready.")
                else:
                    failed(transaction.error)
            progress.connect("finished", finished)
            def start_failed(error):
                progress.destroy()
                failed(error)
            progress.run(show_error=False, error_handler=start_failed)
        status("Installing Lab Studio…", f"Version {feed.display(candidate)}")
        AptClient().install_file(str(package), reply_handler=ready, error_handler=failed)

    def respond(widget, response):
        if response == Gtk.ResponseType.APPLY and candidate and install.get_visible():
            install.hide()
            status("Downloading Lab Studio…", f"Version {feed.display(candidate)}")
            def prepare():
                package = feed.download(directory, candidate)
                installed = feed.installed_version()
                return (package if feed.newer(candidate, installed) else None), installed
            background(prepare, begin_install, "Couldn’t prepare the Lab Studio update")
        else:
            widget.destroy()

    def closed(*_):
        nonlocal alive
        alive = False
    dialog.connect("response", respond)
    dialog.connect("destroy", closed)
    dialog.show_all()
    background(lambda: (feed.refresh(directory), feed.installed_version()), checked,
               "Couldn’t check for Lab Studio updates")


def install_menu(window, Gtk, Gio):
    def about(*_):
        dialog = Gtk.AboutDialog(transient_for=window, modal=True,
            program_name="Lab Studio", version=BUILD["version"],
            comments=f'Ubuntu {BUILD["channel"]} · {BUILD["revision"][:8]}')
        dialog.connect("response", lambda widget, _: widget.destroy())
        dialog.show()

    menu = Gtk.Menu()
    for title, action in (("Check for Updates…", lambda *_: check_updates(window, Gtk)), ("About Lab Studio", about)):
        item = Gtk.MenuItem.new_with_label(title)
        item.connect("activate", action)
        menu.append(item)
    menu.show_all()
    button = Gtk.MenuButton()
    button.set_image(Gtk.Image.new_from_icon_name("open-menu-symbolic", Gtk.IconSize.BUTTON))
    button.set_tooltip_text("Lab Studio menu")
    button.get_accessible().set_name("Lab Studio menu")
    button.set_popup(menu)
    bar = Gtk.HeaderBar(title="Lab Studio", show_close_button=True)
    bar.pack_end(button)
    window.set_titlebar(bar)
