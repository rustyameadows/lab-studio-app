"""Offline assistance gateway. All units are simulated credits in this Studio's SQLite file."""

import json
import re
import uuid
from datetime import datetime, timezone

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
        raise ValueError("Enable the local test account in Test credits first.")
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


def job(db, ref):
    row = db.execute("""SELECT request_id,tier,count,estimated_credits,actual_credits,budget,
                         status,model,policy,created FROM assistance_jobs WHERE request_id=?""",
                     (key(ref),)).fetchone()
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
                  actual_credits,model,policy,status,created) VALUES(?,?,?,?,?,?,0,?,?,'reserved',?)""",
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
    db.execute("UPDATE assistance_account SET device_authorized=0")
    return status(db)


def status(db, full_history=False):
    owner = account(db)
    available, held = balances(db, owner["id"]) if owner else (0, 0)
    receipts = [dict(r) for r in db.execute("""SELECT request_id,tier,count,estimated_credits,actual_credits,budget,status,model,policy,created
        FROM assistance_jobs ORDER BY rowid DESC LIMIT ?""", (-1 if full_history else 40,))]
    ledger = [dict(r) for r in db.execute("""SELECT event,reference,available_delta,held_delta,created
                                             FROM assistance_ledger ORDER BY seq DESC LIMIT ?""", (-1 if full_history else 80,))]
    return {"mode": MODE, "account": owner, "available_credits": available,
            "held_credits": held, "pack_credits": PACK_CREDITS, "receipts": receipts, "ledger": ledger}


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


def route(handler, parts, method, params):
    """Host-only simulation; no transport for payment, inference, feedback or telemetry."""
    if handler.headers.get("X-Lab-Studio-ID") is not None:
        return handler.reply(403, {"error": "Manage test assistance on the local Linux Studio."})
    store = handler.server.store
    with store.transaction(begin="BEGIN" if method == "GET" else "BEGIN IMMEDIATE") as db:
        code = 200
        if method == "GET" and parts == ["status"]:
            result = status(db)
        elif method == "GET" and parts in (["feedback"], ["export"]):
            result = {"mode": MODE, "outcomes": feedback(db, export=parts == ["export"])}
            if parts == ["export"]:
                result["billing"] = status(db, full_history=True)
        elif method == "DELETE" and parts == ["account"]:
            # ON DELETE CASCADE erases local billing history. Designs and print reports live separately.
            revoke(db)
            db.execute("DELETE FROM assistance_account")
            result = status(db)
        elif method == "DELETE" and len(parts) == 2 and parts[0] == "feedback":
            if db.execute("DELETE FROM assistance_feedback WHERE id=?", (key(parts[1]),)).rowcount != 1:
                raise Missing()
            code, result = 204, None
        elif method == "POST":
            data = handler.body(limit=1_250_000 if parts == ["feedback"] else 4096)
            if parts == ["account"]:
                result = sign_in(db)
            elif parts == ["revoke"]:
                result = revoke(db)
            elif parts == ["grant"]:
                result = grant(db, data.get("request_id"), data.get("outcome", "success"))
            elif parts == ["estimate"]:
                result = quote(data.get("tier", "economy"), data.get("count", 1))
            elif parts == ["refund"]:
                result = refund(db, data.get("request_id"))
            elif parts == ["feedback"]:
                result = record_feedback(db, data)
            else:
                raise Missing()
        else:
            raise Missing()
    return handler.reply(code, result)
