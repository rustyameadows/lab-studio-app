"""Native controls for Ubuntu packages. Software Updater owns the APT transaction."""
from .version import BUILD


def install_menu(window, Gtk, Gio):
    def check_updates(*_):
        from gi.repository import GLib
        try:
            Gio.Subprocess.new(["/usr/bin/update-manager"], Gio.SubprocessFlags.NONE)
        except GLib.Error as exc:
            dialog = Gtk.MessageDialog(transient_for=window, modal=True,
                message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                text="Couldn’t open Software Updater")
            dialog.format_secondary_text(exc.message)
            dialog.connect("response", lambda widget, _: widget.destroy())
            dialog.show()

    def about(*_):
        dialog = Gtk.AboutDialog(transient_for=window, modal=True,
            program_name="Lab Studio", version=BUILD["version"],
            comments=f'Ubuntu {BUILD["channel"]} · {BUILD["revision"][:8]}')
        dialog.connect("response", lambda widget, _: widget.destroy())
        dialog.show()

    menu = Gtk.Menu()
    for title, action in (("Check for Updates…", check_updates), ("About Lab Studio", about)):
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
