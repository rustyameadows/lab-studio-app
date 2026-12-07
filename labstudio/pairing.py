"""Private device grants for a single Studio identity, separate from its library."""

import base64
import hashlib
import json
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

SESSION_COOKIE = "__Host-labstudio-session"
SESSION_SECONDS = 3600
INVITE_SECONDS = 600


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def encode(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def device_name(name):
    if (
        not isinstance(name, str)
        or not 0 < len(name.strip()) <= 100
        or not name.isprintable()
    ):
        raise ValueError("Enter a device name of up to 100 characters.")
    return name.strip()


class Grants:
    def __init__(self, folder):
        self.folder = folder
        self.path = folder / "grants.sqlite3"

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, timeout=5)
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db
        finally:
            db.close()

    def prepare(self):
        self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.transaction() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY CHECK(id=1), pin TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, expires INTEGER);
                CREATE TABLE IF NOT EXISTS devices (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT UNIQUE NOT NULL);
                CREATE TABLE IF NOT EXISTS sessions (
                    hash TEXT PRIMARY KEY, device TEXT REFERENCES devices(id) ON DELETE CASCADE, expires INTEGER);
            """)

    def bind_key(self, pin):
        with self.transaction() as db:
            db.execute("BEGIN IMMEDIATE")
            stored = db.execute("SELECT pin FROM identity WHERE id=1").fetchone()
            if stored != (pin,):
                db.execute("DELETE FROM invites")
                db.execute("DELETE FROM devices")
                db.execute("INSERT OR REPLACE INTO identity VALUES (1,?)", (pin,))

    def invite(self, studio_id, name, origin, pin):
        token = secrets.token_urlsafe(32)
        expires = int(time.time()) + INVITE_SECONDS
        stamp = (
            datetime.fromtimestamp(expires, timezone.utc)
            .isoformat()
            .replace("+00:00", "Z")
        )
        payload = {
            "v": 1,
            "studio_id": studio_id,
            "studio_name": name,
            "origin": origin,
            "tls_spki_sha256": pin,
            "invite_token": token,
            "expires_at": stamp,
        }
        with self.transaction() as db:
            db.execute("DELETE FROM invites WHERE expires<=?", (time.time(),))
            db.execute("INSERT INTO invites VALUES (?,?)", (digest(token), expires))
        return (
            "labstudio://pair#"
            + encode(json.dumps(payload, separators=(",", ":")).encode()),
            stamp,
            digest(token),
        )

    def pending(self, reference):
        if not self.path.exists():
            return False
        with self.transaction() as db:
            return bool(
                db.execute(
                    "SELECT 1 FROM invites WHERE hash=? AND expires>?",
                    (reference, time.time()),
                ).fetchone()
            )

    def redeem(self, token, name):
        name = device_name(name)
        if not isinstance(token, str) or not 1 <= len(token) <= 128:
            return None
        access = secrets.token_urlsafe(32)
        with self.transaction() as db:
            used = db.execute(
                "DELETE FROM invites WHERE hash=? AND expires>?",
                (digest(token), time.time()),
            )
            if used.rowcount != 1:
                return None
            device = self._insert_device(db, name, digest(access))
        return {"device_id": device, "access_token": access}

    @staticmethod
    def _insert_device(db, name, token_hash):
        device = str(uuid4())
        db.execute("INSERT INTO devices VALUES (?,?,?)", (device, name, token_hash))
        return device

    def register(self, name, token_hash):
        with self.transaction() as db:
            try:
                return self._insert_device(db, name, token_hash)
            except sqlite3.IntegrityError:
                raise ValueError("Start a new pairing attempt.") from None

    def authenticate(self, token, *, session=False):
        if not token or len(token) > 128:
            return None
        with self.transaction() as db:
            if session:
                row = db.execute(
                    "SELECT device FROM sessions WHERE hash=? AND expires>?",
                    (digest(token), time.time()),
                ).fetchone()
            else:
                row = db.execute(
                    "SELECT id FROM devices WHERE hash=?", (digest(token),)
                ).fetchone()
            return row[0] if row else None

    def session(self, device):
        token = secrets.token_urlsafe(32)
        with self.transaction() as db:
            now = time.time()
            db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
            inserted = db.execute(
                "INSERT INTO sessions SELECT ?, id, ? FROM devices WHERE id=?",
                (digest(token), now + SESSION_SECONDS, device),
            )
            return token if inserted.rowcount else None

    def devices(self):
        if not self.path.exists():
            return []
        with self.transaction() as db:
            return [
                {"id": i, "name": n}
                for i, n in db.execute("SELECT id,name FROM devices ORDER BY name,id")
            ]

    def revoke(self, device):
        with self.transaction() as db:
            db.execute("DELETE FROM devices WHERE id=?", (device,))

    def clear_temporary(self):
        if self.path.exists():
            with self.transaction() as db:
                db.execute("DELETE FROM invites")
                db.execute("DELETE FROM sessions")


def qr_image(uri):
    """Encode locally using libqrencode. The invite never leaves this machine."""
    import ctypes as c
    from ctypes.util import find_library

    class Code(c.Structure):
        _fields_ = [
            ("version", c.c_int),
            ("width", c.c_int),
            ("data", c.POINTER(c.c_ubyte)),
        ]

    path = find_library("qrencode")
    if not path:
        raise ValueError("Install libqrencode to display the pairing QR code.")
    lib = c.CDLL(path)
    lib.QRcode_encodeString8bit.argtypes = (c.c_char_p, c.c_int, c.c_int)
    lib.QRcode_encodeString8bit.restype = c.POINTER(Code)
    lib.QRcode_free.argtypes = (c.POINTER(Code),)
    qr = lib.QRcode_encodeString8bit(uri.encode("ascii"), 0, 1)
    if not qr:
        raise ValueError("Could not encode this invite.")
    try:
        size = qr.contents.width
        dots = "".join(
            f"M{i % size + 4} {i // size + 4}h1v1h-1z"
            for i in range(size * size)
            if qr.contents.data[i] & 1
        )
    finally:
        lib.QRcode_free(qr)
    edge = size + 8
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {edge} {edge}" shape-rendering="crispEdges">'
        f'<rect width="100%" height="100%" fill="white"/><path d="{dots}"/></svg>'
    )
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()
