"""Install a per-user application launcher for this checkout."""

import os
from pathlib import Path


root = Path(__file__).resolve().parents[1]
applications = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "applications"
applications.mkdir(parents=True, exist_ok=True)


def desktop_string(value):
    return str(value).replace("\\", "\\\\").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")


# Exec has a shell-like quoting pass after the desktop entry's string escaping.
command = str(root / "lab-studio").replace("%", "%%")
for special in ('\\', '"', '`', '$'):
    command = command.replace(special, "\\" + special)
entry = applications / "io.github.rustyameadows.LabStudio.Development.desktop"
entry.write_text(
    "[Desktop Entry]\nType=Application\nName=Lab Studio (Development)\n"
    f'Exec="{desktop_string(command)}" desktop\n'
    f"Icon={desktop_string(root / 'labstudio/icons/lab-studio.svg')}\n"
    "Categories=Graphics;\nTerminal=false\nStartupNotify=true\n",
    encoding="utf-8",
)
print(entry)
