"""Offline assistance gateway. All units are simulated credits in this Studio's SQLite file."""

import json
import re
import uuid
from datetime import datetime, timezone

from . import assistance_devices as devices
from .store import Conflict, Missing


MODE = "local_stub"
POLICY = "stub-2026-12-v1"
# Unit prices bound an entire batch; a choice does not cause one request per candidate.
# The stub always returns server-owned usage below the quoted maximum.
TIERS = {"economy": (1, "dummy-economy-v1"), "studio": (3, "dummy-studio-v1")}
PURPOSES = ("diagnostics", "research", "training")
MAX_PENDING = 4
PACK_CREDITS = 100


def initialize(db):
    # execute individually to preserve the outer transaction in Store initialization.
    for statement in (
        """CREATE TABLE IF NOT EXISTS assistance_account (
           slot INTEGER PRIMARY KEY CHECK(slot=1), account_id TEXT NOT NULL UNIQUE,
           device_authorized INTEGER NOT NULL CHECK(device_authorized IN (0,1)))""",
        """CREATE TABLE IF NOT EXISTS assistance_jobs (
           request_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES assistance_account(account_id)
           ON DELETE CASCADE, tier TEXT NOT NULL, count INTEGER NOT NULL, budget INTEGER NOT NULL,
           estimated_credits INTEGER NOT NULL, actual_credits INTEGER NOT NULL,
           model TEXT NOT NULL, policy TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS assistance_ledger (
           seq INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES assistance_account(account_id)
           ON DELETE CASCADE, event TEXT NOT NULL, reference TEXT NOT NULL,
           available_delta INTEGER NOT NULL, held_delta INTEGER NOT NULL, created TEXT NOT NULL,
           UNIQUE(account_id,event,reference))""",
        """CREATE TABLE IF NOT EXISTS assistance_feedback (
           id TEXT PRIMARY KEY, body TEXT NOT NULL, created TEXT NOT NULL)""",
    ):
        db.execute(statement)
    devices.initialize(db)
    cols = {r[1] for r in db.execute("PRAGMA table_info(assistance_jobs)")}
    for name, kind in (("input_tokens", "INTEGER"), ("output_tokens", "INTEGER"), ("device_id", "TEXT")):
        if name not in cols:
            db.execute(f"ALTER TABLE assistance_jobs ADD COLUMN {name} {kind}")


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9._:-]{1,128}", value):
        raise ValueError("A request identifier is required (up to 128 letters, numbers or separators).")
    return value


def quote(tier="economy", count=1):
    if not isinstance(tier, str) or tier not in TIERS:
        raise ValueError("Choose the Economy or Studio simulator.")
    if type(count) is not int or not 1 <= count <= 20:
        raise ValueError("Choose between 1 and 20 candidates.")
    rate, model = TIERS[tier]
    return {"mode": MODE, "tier": tier, "count": count, "model": model, "policy": POLICY,
            "estimate_credits": rate * (1 + (count + 3) // 4), "unit": "test credits"}


def account(db):
    row = db.execute("SELECT account_id,device_authorized FROM assistance_account WHERE slot=1").fetchone()
    return {"id": row[0], "device_authorized": bool(row[1])} if row else None


def active(db):
    owner = account(db)
    if not owner or not owner["device_authorized"]:
        raise ValueError("Enable the local test account in Account & usage first.")
    return owner["id"]


def sign_in(db):
    db.execute("""INSERT INTO assistance_account(slot,account_id,device_authorized) VALUES(1,?,1)
                  ON CONFLICT(slot) DO UPDATE SET device_authorized=1""", (str(uuid.uuid4()),))
    return status(db)


def balances(db, owner):
    return tuple(db.execute("""SELECT COALESCE(sum(available_delta),0),COALESCE(sum(held_delta),0)
                               FROM assistance_ledger WHERE account_id=?""", (owner,)).fetchone())


def entry(db, owner, event, ref, available=0, held=0):
    db.execute("""INSERT INTO assistance_ledger(account_id,event,reference,available_delta,held_delta,created)
                  VALUES(?,?,?,?,?,?)""", (owner, event, ref, available, held, now()))


def grant(db, request_id, outcome="success"):
    """Local payment event simulator. The pack value comes exclusively from the stub."""
    owner, ref = active(db), key(request_id)
    if outcome not in ("success", "failed"):
        raise ValueError("Choose a supported test payment result.")
    event = "credit_pack" if outcome == "success" else "payment_failed"
    previous = db.execute("""SELECT event FROM assistance_ledger WHERE account_id=? AND reference=?
                             AND event IN ('credit_pack','payment_failed')""", (owner, ref)).fetchone()
    if previous and previous[0] != event:
        raise Conflict("That payment reference already has a different result.")
    if not previous:
        entry(db, owner, event, ref, PACK_CREDITS if outcome == "success" else 0)
    return status(db)


RECEIPT = """SELECT j.rowid AS cursor,j.request_id,j.tier,j.count,j.estimated_credits,j.actual_credits,j.budget,
       j.status,j.model,j.policy,j.created,j.input_tokens,j.output_tokens,j.device_id,
       e.session AS session_id FROM assistance_jobs j LEFT JOIN exploration_receipts e USING(request_id)"""


def token_units(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return (len(data) + 3) // 4


def job(db, ref):
    row = db.execute(RECEIPT + " WHERE j.request_id=?", (key(ref),)).fetchone()
    if row is None:
        raise Missing()
    return dict(row)


def reserve(db, request_id, tier, count, budget):
    """Call inside the same BEGIN IMMEDIATE transaction as the new draft/session."""
    terms, owner, ref = quote(tier, count), active(db), key(request_id)
    maximum = terms["estimate_credits"]
    if type(budget) is not int or not 0 < budget <= 10_000:
        raise ValueError("Choose a maximum from 1 to 10,000 test credits.")
    existing = db.execute("SELECT 1 FROM assistance_jobs WHERE request_id=?", (ref,)).fetchone()
    if existing:
        old = job(db, ref)
        if (old["tier"], old["count"], old["budget"]) != (tier, count, budget):
            raise Conflict("That request ID was used with different simulation terms.")
        return old
    if budget < maximum:
        raise ValueError(f"This request requires a cap of at least {maximum} test credits.")
    if balances(db, owner)[0] < maximum:
        raise ValueError("Insufficient test credits. Add a test pack or choose a smaller request.")
    pending = db.execute("SELECT count(*) FROM assistance_jobs WHERE status='reserved' AND account_id=?",
                         (owner,)).fetchone()[0]
    if pending >= MAX_PENDING:
        raise ValueError("Four simulations already hold credits. Finish or cancel one first.")
    db.execute("""INSERT INTO assistance_jobs(request_id,account_id,tier,count,budget,estimated_credits,
                  actual_credits,model,policy,status,created,input_tokens,output_tokens) VALUES(?,?,?,?,?,?,0,?,?,'reserved',?,0,0)""",
               (ref, owner, tier, count, budget, maximum, terms["model"], POLICY, now()))
    entry(db, owner, "hold", ref, -maximum, maximum)
    return job(db, ref)


def finish(db, request_id, outcome):
    terms = job(db, request_id)
    if terms["status"] != "reserved":
        return terms  # A delayed callback cannot debit a released hold.
    owner, held = account(db)["id"], terms["estimated_credits"]
    # Usage is produced by our pinned stub. Never accept cost or tokens from a client.
    actual = held - TIERS[terms["tier"]][0] if outcome == "settled" else 0
    entry(db, owner, "release", request_id, held, -held)
    if actual:
        entry(db, owner, "debit", request_id, -actual)
    db.execute("UPDATE assistance_jobs SET status=?,actual_credits=? WHERE request_id=?",
               (outcome, actual, request_id))
    return job(db, request_id)


def settle(db, request_id):
    return finish(db, request_id, "settled")


def cancel(db, request_id):
    return finish(db, request_id, "cancelled")


def fail(db, request_id):
    return finish(db, request_id, "failed")


def refund(db, request_id):
    owner, terms = active(db), job(db, request_id)
    if terms["status"] == "refunded":
        return terms
    if terms["status"] != "settled":
        raise ValueError("Only completed test usage can be refunded.")
    entry(db, owner, "refund", request_id, terms["actual_credits"])
    db.execute("UPDATE assistance_jobs SET status='refunded' WHERE request_id=?", (request_id,))
    return job(db, request_id)


def revoke(db):
    # Release all current holds atomically; a late completion cannot resurrect them.
    from .exploration import cancel_metered_sessions

    pending = [row[0] for row in db.execute("SELECT request_id FROM assistance_jobs WHERE status='reserved'")]
    cancel_metered_sessions(db, pending)
    for ref in pending:
        cancel(db, ref)
    db.execute("DELETE FROM assistance_invitations")
    db.execute("UPDATE assistance_devices SET access_hash=NULL,refresh_hash=NULL,revoked=1,expires=0,refresh_expires=0")
    db.execute("UPDATE assistance_account SET device_authorized=0")
    return status(db)


def status(db, full_history=False):
    owner = account(db)
    available, held = balances(db, owner["id"]) if owner else (0, 0)
    receipts = [dict(r) for r in db.execute(RECEIPT + " ORDER BY j.rowid DESC LIMIT ?", (-1 if full_history else 40,))]
    spent = db.execute("""SELECT COALESCE(-SUM(available_delta),0) FROM assistance_ledger
                          WHERE event IN ('debit','refund')""").fetchone()[0]
    ledger = [dict(r) for r in db.execute("""SELECT event,reference,available_delta,held_delta,created
                                             FROM assistance_ledger ORDER BY seq DESC LIMIT ?""", (-1 if full_history else 80,))]
    return {"mode": MODE, "account": owner, "available_credits": available,
            "held_credits": held, "spent_credits": spent, "pack_credits": PACK_CREDITS, "receipts": receipts, "ledger": ledger}


def record_feedback(db, data):
    """A physical observation is independent of both inference and an account."""
    from math import isfinite
    from .store import decode_photo

    item = key(data.get("id"))
    outcome = data.get("outcome")
    if outcome not in ("success", "partial", "failed"):
        raise ValueError("Choose a physical print outcome.")
    body = {"outcome": outcome}
    for field in ("design", "printer", "material", "profile", "notes"):
        value = data.get(field, "")
        if not isinstance(value, str) or len(value) > (2000 if field == "notes" else 160):
            raise ValueError(f"Shorten the {field} field.")
        body[field] = value.strip()
    if not body["design"]:
        raise ValueError("Name the design you printed.")
    for field, maximum in (("weight_g", 100_000), ("minutes", 1_000_000), ("nozzle_mm", 10)):
        value = data.get(field)
        if value is not None:
            if type(value) not in (float, int) or not isfinite(value) or not 0 < value <= maximum:
                raise ValueError(f"Enter a positive measured {field}.")
            body[field] = value
    rating = data.get("rating")
    if rating is not None:
        if type(rating) is not int or not 1 <= rating <= 5:
            raise ValueError("Choose a rating from 1 to 5.")
        body["rating"] = rating
    consent = data.get("consent", {})
    if not isinstance(consent, dict) or any(p not in PURPOSES or type(v) is not bool for p, v in consent.items()):
        raise ValueError("Choose a separate permission for each use.")
    body["consent"] = {p: consent.get(p, False) for p in PURPOSES}
    if data.get("photo") is not None:
        decode_photo(data["photo"])
        body["photo"] = data["photo"]
    encoded = json.dumps(body, sort_keys=True)
    existing = db.execute("SELECT body FROM assistance_feedback WHERE id=?", (item,)).fetchone()
    if existing and existing[0] != encoded:
        raise Conflict("This print report was already recorded with different fields.")
    if not existing:
        db.execute("INSERT INTO assistance_feedback VALUES(?,?,?)", (item, encoded, now()))
    return {"id": item, "outcome": outcome, "consent": body["consent"]}


def feedback(db, export=False):
    rows = []
    for row in db.execute("SELECT id,body,created FROM assistance_feedback ORDER BY rowid DESC"):
        item = json.loads(row["body"])
        if not export:
            item["has_photo"] = "photo" in item
            item.pop("photo", None)
        rows.append(dict(item, id=row["id"], created=row["created"]))
    return rows


def provision(db, data):
    name = devices.label(data.get("name", "Linux Studio"))
    credential = data.get("recovery_key", "")
    if not isinstance(credential, str) or not 32 <= len(credential) <= 128:
        raise ValueError("A local recovery key of at least 32 characters is required.")
    recovery = devices.digest(credential)
    previous = db.execute("SELECT recovery_hash FROM assistance_account WHERE slot=1").fetchone()
    if previous and previous[0] is not None and previous[0] != recovery:
        raise devices.Unauthorized("Use a connection code from an authorized session or the account recovery key.")
    sign_in(db)
    owner = active(db)
    db.execute("UPDATE assistance_account SET recovery_hash=? WHERE slot=1", (recovery,))
    return devices.issue(db, owner, name)


def disconnect(db, owner, sid):
    from .exploration import cancel_metered_sessions

    row = db.execute("SELECT id FROM assistance_devices WHERE account_id=? AND id=?", (owner, sid)).fetchone()
    if not row:
        raise Missing()
    pending = [r[0] for r in db.execute("SELECT request_id FROM assistance_jobs WHERE device_id=? AND status='reserved'", (sid,))]
    cancel_metered_sessions(db, pending)
    for ref in pending:
        cancel(db, ref)
    db.execute("""UPDATE assistance_devices SET revoked=1,access_hash=NULL,refresh_hash=NULL,
               expires=0,refresh_expires=0 WHERE id=?""", (sid,))
    db.execute("DELETE FROM assistance_invitations WHERE device_id=?", (sid,))


def client_status(db, token):
    row = db.execute("SELECT recovery_hash FROM assistance_account WHERE slot=1").fetchone()
    if not token:
        return {"mode":MODE, "connected":False, "account_exists":bool(row),
                "needs_provision":row is None or row[0] is None}
    session = devices.identify(db, token)
    result = status(db)
    result["receipt_count"] = db.execute("SELECT COUNT(*) FROM assistance_jobs WHERE account_id=?", (session["account_id"],)).fetchone()[0]
    result.update(connected=True, current_session=session["id"], account_exists=True, needs_provision=False,
                  sessions=[dict(r) for r in db.execute("""SELECT id,name,revoked,expires
                   FROM assistance_devices WHERE account_id=? ORDER BY rowid""", (session["account_id"],))])
    return result


def route(handler, parts, method, params):
    """Host-only local simulation. No external payment, inference or telemetry transport."""
    if handler.headers.get("X-Lab-Studio-ID") is not None:
        return handler.reply(403, {"error": "Manage test assistance on the local Linux Studio."})
    try:
        with handler.server.store.transaction(begin="BEGIN" if method == "GET" else "BEGIN IMMEDIATE") as db:
            code, result = handle(db, handler, parts, method, params)
    except devices.Unauthorized as exc:
        return handler.reply(401, {"code":"session_required", "error":str(exc)})
    return handler.reply(code, b"" if code == 204 else result)


def handle(db, handler, parts, method, params):
    token = devices.access_token(handler.headers)
    data = handler.body(limit=1_250_000 if parts == ["feedback"] else 4096) if method == "POST" else {}
    if not isinstance(data, dict):
        raise ValueError("Supply a JSON object.")
    if method == "GET" and parts == ["status"]:
        return 200, client_status(db, token)
    if method == "GET" and parts == ["feedback"]:
        return 200, {"mode": MODE, "outcomes": feedback(db)}
    if method == "POST":
        if parts == ["account"]:
            return 201, provision(db, data)
        if parts == ["sessions","join"]:
            return 201, devices.redeem(db, data.get("code"), data.get("name"))
        if parts == ["sessions","refresh"]:
            return 200, devices.refresh(db, data.get("refresh_token"))
        if parts == ["estimate"]:
            return 200, quote(data.get("tier", "economy"), data.get("count", 1))
        if parts == ["feedback"]:
            return 200, record_feedback(db, data)
    if method == "DELETE" and len(parts) == 2 and parts[0] == "feedback":
        if db.execute("DELETE FROM assistance_feedback WHERE id=?", (key(parts[1]),)).rowcount != 1:
            raise Missing()
        return 204, None
    if method == "GET" and parts == ["export"] and not account(db):
        return 200, {"mode":MODE, "outcomes":feedback(db, export=True), "billing":status(db, full_history=True)}
    device = devices.identify(db, token)
    if method == "GET" and parts == ["receipts"]:
        try:
            before = int(params["before"][0])
            if not 1 <= before <= 2**63-1:
                raise ValueError
        except (TypeError, ValueError, KeyError, IndexError) as exc:
            raise ValueError("Supply the cursor of the oldest visible receipt.") from exc
        rows = db.execute(RECEIPT + " WHERE j.account_id=? AND j.rowid<? ORDER BY j.rowid DESC LIMIT 41",
                          (device["account_id"], before)).fetchall()
        return 200, {"receipts":[dict(row) for row in rows[:40]], "more":len(rows)>40}
    if method == "GET" and parts == ["export"]:
        return 200, {"mode":MODE, "outcomes":feedback(db, export=True), "billing":status(db, full_history=True)}
    if method == "DELETE" and parts == ["account"]:
        revoke(db)
        db.execute("DELETE FROM assistance_account")
        return 200, status(db)
    if method == "POST" and parts == ["sessions","invite"]:
        return 200, devices.invite(db, device["id"])
    if method == "DELETE" and len(parts) == 2 and parts[0] == "sessions":
        disconnect(db, device["account_id"], key(parts[1]))
        return 204, None
    if method == "POST" and parts == ["grant"]:
        return 200, grant(db, data.get("request_id"), data.get("outcome", "success"))
    if method == "POST" and parts == ["refund"]:
        return 200, refund(db, data.get("request_id"))
    if method == "POST" and parts == ["revoke"]:
        disconnect(db, device["account_id"], device["id"])
        return 204, None
    raise Missing()
