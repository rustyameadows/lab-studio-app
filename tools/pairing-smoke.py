"""Run a disposable, populated Linux studio for a Mac or iPhone pairing trial."""

import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from labstudio.demo import seed
from labstudio.server import make_server


def main():
    with TemporaryDirectory(prefix="studio-pairing-") as folder:
        os.environ["XDG_STATE_HOME"] = folder
        with make_server(Path(folder) / "fixture.sqlite3", 18765) as engine:
            seed(engine.store)
            engine.sharing.name = "Lab Studio pairing test"
            engine.sharing.port = 18767
            print(
                "Disposable studio at http://127.0.0.1:18765 — use Host connected → Share Studio.",
                flush=True,
            )
            try:
                engine.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
