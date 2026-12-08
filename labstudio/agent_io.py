"""Loopback HTTP client for the stdio bridge. The host owns validation and storage."""

import json
import os
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


@contextmanager
def response(path, method="GET", data=None, **params):
    port = int(os.environ.get("LAB_STUDIO_PORT", "8765"))
    url = f"http://127.0.0.1:{port}/api/v1/{path}"
    if params:
        url += "?" + urlencode(params)
    req = Request(url, method=method)
    if isinstance(data,bytes):
        req.data=data
        req.add_header("Content-Type","application/octet-stream")
    elif data is not None:
        req.data = json.dumps(data, allow_nan=False).encode()
        req.add_header("Content-Type", "application/json")
    try:
        # These requests may combine a geometry build, profile resolution and a full slice.
        timeout = 360 if (path.endswith("/queue/spool") or path in ("design/slice-report", "design/export")) else 120
        with urlopen(req, timeout=timeout) as result:
            yield result
    except HTTPError as error:
        with error:
            try:
                message = json.load(error)["error"]
            except (ValueError, KeyError, TypeError):
                message = error.reason
        raise ValueError(f"Lab Studio {error.code}: {message}") from None
    except (URLError, TimeoutError) as error:
        raise ValueError(
            f"Cannot reach Lab Studio on port {port}. Start the host or connect the SSH tunnel."
        ) from error


def request(path, method="GET", data=None, **params):
    with response(path, method, data, **params) as result:
        return None if result.status == 204 else json.load(result)


def records(kind, query="", material=""):
    return request(kind, q=query, material=material)


def current(kind, item, version):
    row = next((row for row in records(kind) if row["id"] == item), None)
    if row is None:
        raise ValueError(f"No such {kind} record: {item}.")
    if row["version"] != version:
        raise ValueError(
            "This record changed. Read its current version before applying your changes."
        )
    return row


def download(path, method="GET", data=None, default_name="catalog.json"):
    with response(path, method, data) as result:
        name = Path(result.headers.get_filename() or default_name).name
        with tempfile.NamedTemporaryFile(
            prefix="lab-studio-", suffix="-" + name, delete=False
        ) as dest:
            try:
                shutil.copyfileobj(result, dest)
            except BaseException:
                Path(dest.name).unlink(missing_ok=True)
                raise
        return {
            "path": dest.name,
            "filename": name,
            "content_type": result.headers.get_content_type(),
        }
