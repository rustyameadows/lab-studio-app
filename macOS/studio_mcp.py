"""Run the opt-in stdio adapter for a Lab Studio loopback port."""

import argparse
import os
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, help="Loopback port used by the studio or its SSH tunnel")
    args = parser.parse_args()
    try:
        port = args.port if args.port is not None else int(os.environ.get("LAB_STUDIO_PORT", "8765"))
    except ValueError:
        parser.error("LAB_STUDIO_PORT must be a port number.")
    if not 1 <= port <= 65535:
        parser.error("Choose a port from 1 to 65535.")
    os.environ["LAB_STUDIO_PORT"] = str(port)
    sys.path.insert(0, str(Path(__file__).resolve().parent))

    from labstudio.agent import mcp

    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
