import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

from labstudio import object_design as design
from labstudio import object_sources as sources, sync
from labstudio.design_geometry import stock
from labstudio.store import Conflict, Missing, Store
from labstudio.swatches import binary_stl


def sample(height):
    mesh = stock("cube").scale((1, 1, height / 30)).to_mesh()
    pts = mesh.vert_properties.tolist()
    return binary_stl((pts[a], pts[b], pts[c]) for a, b, c in mesh.tri_verts)


class PublicLibraries(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = Store(Path(directory.name) / "studio.db")
        self.repos = {}
        self.requests = []
        self.api = patch.object(sources, "fetch", self.fetch)
        self.api.start()
        self.addCleanup(self.api.stop)

    def fetch(self, url, limit):
        self.requests.append(url)
        uri = urlsplit(url)
        parts = unquote(uri.path).strip("/").split("/")
        if uri.hostname == "api.github.com":
            self.assertEqual(parts[0], "repos")
            rev, models = self.repos["/".join(parts[1:3])]
            if parts[3:] == ["commits"]:
                self.assertEqual(uri.query, "per_page=1")
                return json.dumps(
                    [{"sha": rev, "commit": {"tree": {"sha": "tree" + rev}}}]
                ).encode()
            self.assertEqual(parts[3:], ["git", "trees", "tree" + rev])
            return json.dumps(
                {
                    "tree": [
                        {
                            "type": "blob",
                            "mode": "100644",
                            "path": path,
                            "size": len(data),
                            "sha": hashlib.sha1(
                                f"blob {len(data)}\0".encode() + data
                            ).hexdigest(),
                        }
                        for path, data in models.items()
                    ]
                }
            ).encode()
        self.assertEqual(uri.hostname, "raw.githubusercontent.com")
        rev, models = self.repos["/".join(parts[:2])]
        self.assertEqual(rev, parts[2])
        return models["/".join(parts[3:])]

    def test_independent_refresh_offline_revision_and_disconnect(self):
        raw = sample(21)
        self.repos = {
            "team/first": ("r1", {"Desk/Fit #1.STL": raw}),
            "team/second": ("r2", {"Piece.stl": raw}),
        }
        first = sources.refresh(self.store, slug="https://github.com/Team/First.git")[
            "id"
        ]
        second = sources.refresh(self.store, slug="team/second")["id"]
        listing = design.library(self.store)
        obj = next(o for o in listing["objects"] if o.get("source") == first)
        self.assertEqual(
            (obj["name"], obj["group"], obj["height"]), ("Fit #1", "Desk", 21)
        )
        self.assertTrue(obj["portrait"])
        self.assertEqual(sum("raw.github" in url for url in self.requests), 1)
        recipe = design.save(
            self.store, {"name": "Saved fit", "form": obj["key"], "regions": [{}]}
        )
        self.repos["team/first"] = ("r3", {"Desk/Fit #1.STL": sample(27)})
        sources.refresh(self.store, source_id=first)
        updated = design.library(self.store)
        self.assertCountEqual(
            [(o["source"], o["height"]) for o in updated["objects"] if o.get("source")],
            [(first, 27), (second, 21)],
        )
        self.assertTrue(any(o["key"] == "poker-chip" for o in updated["objects"]))
        self.requests.clear()
        self.assertFalse(sources.refresh(self.store, source_id=first)["changed"])
        self.assertFalse(any("raw.githubusercontent.com" in url for url in self.requests))
        self.repos["team/first"] = ("r4", {"bad.stl": b"broken mesh"})
        with self.assertRaisesRegex(ValueError, "bad.stl"):
            sources.refresh(self.store, source_id=first)
        self.assertEqual(design.library(self.store), updated)
        self.repos["team/first"] = ("r5", {})
        sources.refresh(self.store, source_id=first)
        sources.disconnect(self.store, second)
        with self.assertRaises(Missing):
            sources.refresh(self.store, source_id=second)
        self.repos.clear()
        reopened = Store(self.store.path)
        catalog = design.library(reopened)
        self.assertFalse(any(o.get("source") for o in catalog["objects"]))
        self.assertTrue(
            any(o["key"] == recipe["form"] for o in catalog["archived_objects"])
        )
        blob, name = design.build_design(reopened.path, recipe, False)
        self.assertTrue(blob.startswith(b"PK"))
        self.assertTrue(name.endswith(".3mf"))

    def test_refresh_repairs_older_importer_listing_at_same_commit_and_notifies_peers(self):
        path = "Figurines/Pocket monster.3mf"
        model = Path(sources.__file__).with_name("design_objects") / "pocket-monster.3mf"
        self.repos[sources.CORE] = ("r1", {path: model.read_bytes()})
        source_id = design.library(self.store)["sources"][0]["id"]
        with self.store.transaction() as db:
            db.execute("UPDATE object_sources SET revision='r1' WHERE id=?", (source_id,))
            studio_id, _, before = sync.studio_info(db)

        self.assertTrue(sources.refresh(self.store, source_id=source_id)["changed"])
        snapshot = sync.snapshot(self.store, ())
        library = snapshot["collections"]["object-libraries"][0]
        self.assertEqual(library["objects"], [{"path": path, "form": "pocket-monster"}])
        self.assertEqual(library["revision"], "r1")
        self.assertEqual(sync.changes(self.store, studio_id, before)["changes"], [
            {"collection": "object-libraries", "id": str(source_id), "action": "upsert"}
        ])
        self.assertFalse(sources.refresh(self.store, source_id=source_id)["changed"])
        self.assertEqual(sync.changes(self.store, studio_id, snapshot["cursor"])["changes"], [])

    def test_invalid_and_duplicate_sources_do_not_fetch(self):
        for value in [
            "https://elsewhere.invalid/team/repo",
            "owner/..",
            "org/repo/tree/main",
            "org:token@git/repo",
        ]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                sources.refresh(self.store, slug=value)
        with self.assertRaises(Conflict):
            sources.refresh(self.store, slug=sources.CORE.upper())
        self.assertEqual(self.requests, [])
        self.repos["team/empty"] = ("r1", {"README.md": b"text"})
        with self.assertRaisesRegex(ValueError, "No STL"):
            sources.refresh(self.store, slug="team/empty")
        self.assertEqual(len(design.library(self.store)["sources"]), 1)
