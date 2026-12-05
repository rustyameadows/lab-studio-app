"""Start the loopback workspace managed by the macOS app."""

import argparse
import json
import os
import signal
import sys
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory


# In a bundle the copy of labstudio sits beside this file. In the checkout it
# sits at the repository root, one directory above this development entrypoint.
engine_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(engine_dir if (engine_dir / "labstudio").is_dir() else engine_dir.parent))

from labstudio.demo import seed
from labstudio.server import make_server


def main():
    if sys.argv[1:2] == ["--backup-tool"]:
        from labstudio.backup import main as backup_main

        return backup_main(sys.argv[2:])
    parser = argparse.ArgumentParser(description=__doc__)
    workspace = parser.add_mutually_exclusive_group(required=True)
    workspace.add_argument("--database", type=Path)
    workspace.add_argument("--demo", action="store_true")
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    if args.parent_pid is not None and args.parent_pid <= 1:
        parser.error("--parent-pid must identify the launching application.")
    if not 0 <= args.port <= 65535:
        parser.error("--port must be between 0 and 65535.")

    stopping = False

    def request_stop(_signal, _frame):
        nonlocal stopping
        stopping = True

    def parent_alive():
        return args.parent_pid is None or os.getppid() == args.parent_pid

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    if not parent_alive():
        return

    directory = TemporaryDirectory(prefix="lab-studio-demo-") if args.demo else nullcontext()
    with directory as demo_dir:
        database = Path(demo_dir) / "demo.sqlite3" if args.demo else args.database.expanduser()
        with make_server(database, args.port, demo=args.demo) as server:
            if args.demo:
                seed(server.store)
            server.timeout = 0.25
            if not stopping and parent_alive():
                print(json.dumps({"port": server.server_port}), flush=True)
            while not stopping and parent_alive():
                server.handle_request()


if __name__ == "__main__":
    sys.exit(main())
