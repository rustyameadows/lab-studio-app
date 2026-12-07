"""Identify the running build independently of the wire protocol."""
import json
from pathlib import Path

_root = Path(__file__).resolve().parent.parent
_info = _root / "release.json"
if _info.is_file():
    BUILD = json.loads(_info.read_text())
else:
    _version = _root / "VERSION"
    BUILD = {"version": _version.read_text().strip() if _version.exists() else "development",
             "channel": "source"}
