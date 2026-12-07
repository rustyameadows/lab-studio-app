"""Read-only public GitHub libraries. Designs pin geometry independently of a source."""

import hashlib
import io
import json
import re
from functools import lru_cache
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from . import design_geometry as geometry
from .design_assembly import Assembly
from .plate_preview import portrait
from .store import Conflict, Missing

CORE = "rustyameadows/lab-studio-object-library"
MAX_FILE = 8 * 1024**2
MAX_TOTAL = 64 * 1024**2
MAX_OBJECTS = 128


def initialize(db):
    new = not db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='object_sources'"
    ).fetchone()
    db.execute("""CREATE TABLE IF NOT EXISTS object_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL UNIQUE, revision TEXT NOT NULL DEFAULT '')""")
    db.execute("""CREATE TABLE IF NOT EXISTS source_objects (
        source_id INTEGER NOT NULL REFERENCES object_sources ON DELETE CASCADE,
        path TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(source_id,path))""")
    db.execute("""CREATE TABLE IF NOT EXISTS object_portraits (
        model TEXT PRIMARY KEY REFERENCES design_imports(key), png BLOB NOT NULL)""")
    if new:
        db.execute("INSERT INTO object_sources(repo) VALUES (?)", (CORE,))


def repository(value):
    if isinstance(value, str):
        slug = (
            value.strip()
            .removeprefix("https://github.com/")
            .rstrip("/")
            .removesuffix(".git")
        )
        if re.fullmatch(
            r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}", slug
        ) and slug.split("/")[1] not in (".", ".."):
            return slug.lower()
    raise ValueError(
        "Enter a public GitHub repository as owner/repo or its HTTPS address."
    )


def sources(db):
    return [
        dict(row)
        for row in db.execute("""SELECT s.id,s.repo,s.revision,count(o.path) AS count
        FROM object_sources s LEFT JOIN source_objects o ON o.source_id=s.id GROUP BY s.id ORDER BY s.repo""")
    ]


def fetch(url, limit):
    try:
        with urlopen(
            Request(url, headers={"User-Agent": "Lab-Studio-object-library"}),
            timeout=15,
        ) as response:
            body = response.read(limit + 1)
    except HTTPError as exc:
        if exc.code in (403, 429):
            raise ValueError(
                "GitHub limited this request. Try refreshing later."
            ) from None
        if exc.code == 404:
            raise ValueError(
                "GitHub could not find that public repository or file."
            ) from None
        raise ValueError(
            f"GitHub returned HTTP {exc.code}. Check the repository and try again."
        ) from None
    except (URLError, OSError) as exc:
        raise ValueError(
            "Could not reach GitHub. Check your connection and try again."
        ) from exc
    if len(body) > limit:
        raise ValueError("The repository response exceeds the library size limit.")
    return body


def head(repo):
    rows = json.loads(
        fetch(f"https://api.github.com/repos/{repo}/commits?per_page=1", 1024**2)
    )
    if not rows:
        raise ValueError("Publish an STL on the repository’s default branch first.")
    return rows[0]["sha"], rows[0]["commit"]["tree"]["sha"]


def files(repo, tree):
    result = json.loads(
        fetch(
            f"https://api.github.com/repos/{repo}/git/trees/{tree}?recursive=1",
            8 * 1024**2,
        )
    )
    entries = [
        r
        for r in result["tree"]
        if r["type"] == "blob"
        and r["mode"] in ("100644", "100755")
        and r["path"].lower().endswith((".stl", ".3mf"))
    ]
    if (
        result.get("truncated")
        or len(entries) > MAX_OBJECTS
        or sum(r["size"] for r in entries) > MAX_TOTAL
    ):
        raise ValueError(
            "Use a model repository with up to 128 model files totaling up to 64 MiB."
        )
    for entry in entries:
        if entry["size"] > MAX_FILE:
            raise ValueError(f"{entry['path']} exceeds 8 MiB.")
    return entries


@lru_cache(maxsize=1)
def stock_blobs():
    return json.loads(Path(__file__).with_name("stock-object-blobs.json").read_text())


def label(path):
    name = (
        PurePosixPath(path).stem.replace("-", " ").replace("_", " ").strip()[:80]
        or "Object"
    )
    return name[:1].upper() + name[1:]


def thumbnail(packed):
    model = geometry.unpack(io.BytesIO(packed), parts=True)
    parts = model.parts if isinstance(model, Assembly) else [("", None, model)]
    faces = []
    for _, color, body in parts:
        mesh = body.simplify(0.08).to_mesh()
        points = mesh.vert_properties[:, :3].tolist()
        faces.extend((points[a], points[b], points[c], color or "#bebcb4") for a, b, c in mesh.tri_verts)
    try:
        return portrait(faces)
    except ValueError:
        return None  # Complex meshes can exceed the portrait renderer's raster budget.


def refresh(store, *, slug=None, source_id=None):
    with store.transaction(begin="BEGIN") as db:
        if source_id is None:
            repo = repository(slug)
            if db.execute(
                "SELECT 1 FROM object_sources WHERE repo=?", (repo,)
            ).fetchone():
                raise Conflict(
                    "This library is already connected. Choose Refresh to update it."
                )
            previous = None
        else:
            row = db.execute(
                "SELECT repo,revision FROM object_sources WHERE id=?", (source_id,)
            ).fetchone()
            if not row:
                raise Missing()
            repo, previous = row
        cached = {
            r[0]
            for r in db.execute(
                "SELECT key FROM design_imports WHERE key GLOB 'repo-*'"
            )
        }

    revision, tree = head(repo)
    entries = files(repo, tree)
    if not entries and not previous:
        raise ValueError("No STL or 3MF files found on this repository’s default branch.")
    membership, meshes, portraits, part_lists = [], [], [], []
    for row in entries:
        path, blob = row["path"], row["sha"]
        key = stock_blobs().get(blob, "repo-" + blob)
        membership.append((path, key))
        if key in geometry.STOCK_KEYS or key in cached:
            continue
        raw = fetch(
            f"https://raw.githubusercontent.com/{repo}/{revision}/{quote(path)}",
            MAX_FILE,
        )
        if hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest() != blob:
            raise ValueError(f"Could not verify {path}. Refresh again.")
        try:
            dimensions, packed, parts = geometry.import_object(raw)
            if parts:
                part_lists.append((key, json.dumps(parts)))
        except ValueError as exc:
            raise ValueError(f"{path}: {exc}") from exc
        meshes.append((key, label(path), *dimensions, packed))
        image = thumbnail(packed)
        if image:
            portraits.append((key, image))
        cached.add(key)

    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        if source_id is not None and revision == previous:
            # An older importer can record the same commit while skipping newer file types.
            current = db.execute("SELECT revision FROM object_sources WHERE id=?", (source_id,)).fetchone()
            if current and current["revision"] == revision:
                listed = db.execute("SELECT path,model FROM source_objects WHERE source_id=?", (source_id,))
                if dict(listed) == dict(membership):
                    return {"id": source_id, "changed": False}
        if source_id is None:
            if db.execute(
                "SELECT 1 FROM object_sources WHERE repo=?", (repo,)
            ).fetchone():
                raise Conflict("This library was just connected. Reopen the library.")
            source_id = db.execute(
                "INSERT INTO object_sources(repo,revision) VALUES (?,?)",
                (repo, revision),
            ).lastrowid
        elif not db.execute(
            "UPDATE object_sources SET revision=? WHERE id=? AND revision=?",
            (revision, source_id, previous),
        ).rowcount:
            raise Conflict("This library changed during refresh. Reopen the library.")
        db.executemany("INSERT OR IGNORE INTO design_imports VALUES(?,?,?,?,?)", meshes)
        db.executemany("INSERT OR IGNORE INTO design_part_catalog VALUES(?,?)", part_lists)
        db.executemany("INSERT OR IGNORE INTO object_portraits VALUES(?,?)", portraits)
        db.execute("DELETE FROM source_objects WHERE source_id=?", (source_id,))
        db.executemany(
            "INSERT INTO source_objects VALUES(?,?,?)",
            [(source_id, *entry) for entry in membership],
        )
    return {"id": source_id, "changed": True}


def disconnect(store, source_id):
    with store.transaction() as db:
        if not db.execute(
            "DELETE FROM object_sources WHERE id=?", (source_id,)
        ).rowcount:
            raise Missing()
    return {"removed": True}
