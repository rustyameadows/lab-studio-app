#!/bin/bash
# Run under dbus-run-session and xvfb-run on a disposable packaged installation.
set -euo pipefail
scratch=$(mktemp -d)
export XDG_DATA_HOME="$scratch/data" XDG_STATE_HOME="$scratch/state" XDG_RUNTIME_DIR="$scratch/runtime"
mkdir -m 700 "$XDG_RUNTIME_DIR"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
app="io.github.rustyameadows.LabStudio.port$port"
export LIBGL_ALWAYS_SOFTWARE=1
/usr/bin/lab-studio desktop --port "$port" >"$scratch/desktop.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true; rm -rf "$scratch"' EXIT
for _ in {1..40}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
            --method org.freedesktop.DBus.NameHasOwner "$app" | grep -q true; then
        gapplication action "$app" capture-window >/dev/null 2>&1 || true
        image="$XDG_RUNTIME_DIR/$app.png"
        if [[ -s "$image" ]] && [[ $(wc -c < "$image") -gt 14000 ]]; then
            echo "Packaged WebKit window rendered successfully"
            exit 0
        fi
    fi
    sleep 1
done
cat "$scratch/desktop.log" >&2
exit 1
