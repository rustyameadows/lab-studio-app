"""Run a disposable Lab Studio for local iPhone testing."""

import argparse
import os
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from tempfile import TemporaryDirectory

from .demo import seed
from .server import _bind_server

DEFAULT_ADDRESS = "127.0.0.1"
DEFAULT_PORT = 18777
PRIVATE_NETWORKS = tuple(IPv4Network(block) for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def listen_address(value):
    try:
        address = IPv4Address(value)
    except ValueError:
        raise argparse.ArgumentTypeError("Use 127.0.0.1 or a private IPv4 address assigned to this Mac.") from None
    if str(address) == DEFAULT_ADDRESS or any(address in block for block in PRIVATE_NETWORKS):
        return str(address)
    raise argparse.ArgumentTypeError("Use 127.0.0.1 or a private IPv4 address assigned to this Mac.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT,
                        help=f"HTTP port, or 0 to choose a free port (default: {DEFAULT_PORT})")
    parser.add_argument("--listen", type=listen_address, default=DEFAULT_ADDRESS,
                        help="This computer's private Wi-Fi IPv4 address, or keep the default for local testing")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("Choose a port from 0 to 65535.")
    try:
        with TemporaryDirectory(prefix="lab-studio-iphone-") as folder:
            # The preview process uses system slicer presets and leaves personal profiles private.
            os.environ["XDG_CONFIG_HOME"] = folder
            database = Path(folder) / "demo.sqlite3"
            with _bind_server(database, (args.listen, args.port), demo=True) as server:
                seed(server.store)
                if args.listen != DEFAULT_ADDRESS:
                    print("Anyone on this Wi-Fi who can reach this address can use the disposable demo.", flush=True)
                print(f"Lab Studio iPhone demo at http://{args.listen}:{server.server_port}/ (restart to reset)", flush=True)
                server.serve_forever()
    except OSError as error:
        parser.exit(1, f"Could not start the iPhone demo: {error}\n")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
