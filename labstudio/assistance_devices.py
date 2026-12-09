"""Credentials for independent clients of the loopback assistance simulator."""

import hashlib
import secrets
import time
import uuid


class Unauthorized(ValueError):
    pass


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS assistance_devices(
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES assistance_account(account_id)
        ON DELETE CASCADE, name TEXT NOT NULL, access_hash TEXT UNIQUE, refresh_hash TEXT UNIQUE,
        expires REAL NOT NULL DEFAULT 0, refresh_expires REAL NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS assistance_invitations(
        device_id TEXT PRIMARY KEY REFERENCES assistance_devices(id) ON DELETE CASCADE,
        code_hash TEXT UNIQUE NOT NULL, expires REAL NOT NULL)""")
    cols = {r[1] for r in db.execute("PRAGMA table_info(assistance_account)")}
    if "recovery_hash" not in cols:
        db.execute("ALTER TABLE assistance_account ADD COLUMN recovery_hash TEXT")


def digest(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 200:
        raise Unauthorized("Enter a valid local session credential.")
    return hashlib.sha256(value.encode()).hexdigest()


def access_token(headers):
    scheme, _, token = headers.get("Authorization", "").partition(" ")
    return token if scheme.lower() == "bearer" else ""


def identify(db, token):
    if not token:
        raise Unauthorized("Connect a local session in Account & usage.")
    row = db.execute("""SELECT d.id,d.account_id,d.name FROM assistance_devices d JOIN assistance_account a
                     USING(account_id) WHERE access_hash=? AND expires>? AND revoked=0 AND device_authorized=1""",
                     (digest(token), time.time())).fetchone()
    if not row:
        raise Unauthorized("This session expired or was revoked. Reconnect in Account & usage.")
    return dict(row)


def rotate(db, device_id):
    access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(40)
    expires = time.time() + 3600
    db.execute("""UPDATE assistance_devices SET access_hash=?,refresh_hash=?,expires=?,refresh_expires=?
                  WHERE id=? AND revoked=0""", (digest(access), digest(refresh), expires,
                                                 time.time() + 30 * 86400, device_id))
    return {"id": device_id, "access_token": access, "refresh_token": refresh, "expires": expires}


def refresh(db, token):
    row = db.execute("""SELECT d.id FROM assistance_devices d JOIN assistance_account USING(account_id)
                        WHERE refresh_hash=? AND refresh_expires>? AND revoked=0 AND device_authorized=1""",
                     (digest(token), time.time())).fetchone()
    if not row:
        raise Unauthorized("The local refresh credential expired or was revoked.")
    return rotate(db, row[0])


def label(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 64:
        raise ValueError("Enter a session name between 1 and 64 characters.")
    return value.strip()


def issue(db, owner, name):
    sid = uuid.uuid4().hex
    db.execute("INSERT INTO assistance_devices(id,account_id,name) VALUES(?,?,?)", (sid, owner, label(name)))
    return rotate(db, sid)


def invite(db, device_id):
    code = "".join(secrets.choice("23456789ABCDEFGHJKMNPQRSTUVWXYZ") for _ in range(10))
    db.execute("""INSERT INTO assistance_invitations VALUES(?,?,?) ON CONFLICT(device_id) DO UPDATE SET
                  code_hash=excluded.code_hash,expires=excluded.expires""", (device_id, digest(code), time.time()+600))
    return {"code": code[:5] + "-" + code[5:], "valid_minutes": 10}


def redeem(db, code, name):
    if not isinstance(code, str):
        raise ValueError("Enter the code from the connected session.")
    row = db.execute("""SELECT i.device_id,d.account_id FROM assistance_invitations i JOIN assistance_devices d
                        ON d.id=i.device_id JOIN assistance_account a ON a.account_id=d.account_id
                        WHERE i.code_hash=? AND i.expires>? AND d.revoked=0 AND a.device_authorized=1""",
                     (digest(code.strip().upper().replace("-", "")), time.time())).fetchone()
    if not row:
        raise Unauthorized("This connection code is invalid, expired or already used.")
    db.execute("DELETE FROM assistance_invitations WHERE device_id=?", (row[0],))
    return issue(db, row[1], name)
