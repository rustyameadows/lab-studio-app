"""Persistent local design exploration, preview branches and reversible accepted copies."""

import hashlib
import json
import logging
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlsplit

from . import exploration_provider, object_design, patterns
from .exploration_recipes import MODES, candidates, encoded, native_context
from .store import Conflict, Missing

VERSION = 1
MAX_ACTIVE = 4
JOB_TIMEOUT_SECONDS = 90
_POOL = ThreadPoolExecutor(2, thread_name_prefix="lab-explore")
_LOCK = threading.Lock()
_RUNNING = set()


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS exploration_sessions(
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, status TEXT NOT NULL,
        request TEXT NOT NULL, warnings TEXT NOT NULL DEFAULT '[]',
        error TEXT NOT NULL DEFAULT '', error_code TEXT NOT NULL DEFAULT '',
        created REAL NOT NULL)""")
    db.execute(
        """CREATE INDEX IF NOT EXISTS exploration_active_deadline ON exploration_sessions(status,created)"""
    )
    db.execute("""CREATE TABLE IF NOT EXISTS exploration_candidates(
        session TEXT NOT NULL REFERENCES exploration_sessions(id), ordinal INTEGER NOT NULL,
        proposal TEXT NOT NULL, accepted_document INTEGER, accepted_hash TEXT,
        PRIMARY KEY(session,ordinal))""")
    db.execute("""CREATE TABLE IF NOT EXISTS exploration_shortlist(
        session TEXT NOT NULL, ordinal INTEGER NOT NULL, PRIMARY KEY(session,ordinal),
        FOREIGN KEY(session,ordinal) REFERENCES exploration_candidates(session,ordinal))""")
    db.execute("""CREATE TABLE IF NOT EXISTS exploration_receipts(
        request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, session TEXT NOT NULL
        REFERENCES exploration_sessions(id))""")
    db.execute("""CREATE TABLE IF NOT EXISTS exploration_events(
        session TEXT NOT NULL REFERENCES exploration_sessions(id), seq INTEGER NOT NULL,
        event TEXT NOT NULL, PRIMARY KEY(session,seq))""")

    db.execute("""CREATE TABLE IF NOT EXISTS exploration_plans(
        session TEXT PRIMARY KEY REFERENCES exploration_sessions(id), started REAL NOT NULL,
        model TEXT NOT NULL, policy TEXT NOT NULL, plan TEXT)""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS exploration_unlink_deleted_design AFTER DELETE ON object_designs
                  BEGIN UPDATE exploration_candidates SET accepted_document=NULL,accepted_hash=NULL
                  WHERE accepted_document=OLD.id; END""")
    _expire(db)


def capabilities():
    operations = [
        ("design.inspect", "read", "GET", "design/documents/{id}"),
        ("forms.list", "read", "GET", "design"),
        ("filaments.owned", "read", "GET", "filaments"),
        ("palettes.list", "read", "GET", "palettes"),
        ("surfaces.list", "read", "GET", "surfaces/profiles"),
        ("patterns.list", "read", "GET", "surfaces/patterns"),
        ("design.preview", "job", "POST", "design/preview"),
        ("design.export", "job", "POST", "design/export"),
        ("masks.topology", "read", "GET", "design/objects/{form}/mask-topology"),
        ("masks.suggest", "job", "POST", "design/objects/{form}/mask-suggestions"),
        ("design.slice", "job", "POST", "design/slice-report"),
        ("exploration.start", "draft", "POST", "explore/sessions"),
        ("exploration.observe", "read", "GET", "explore/sessions/{id}"),
        ("design.provenance", "read", "GET", "explore/provenance/{id}"),
    ]
    operations.extend(
        (
            f"exploration.{op}",
            "reversible" if op in ("undo", "accept") else "draft",
            "POST",
            "explore/sessions/{id}/" + op,
        )
        for op in ("accept", "undo", "discard", "cancel", "shortlist")
    )
    inputs = {
        "exploration.start": {
            "request_id": "string, required",
            "design": "native draft with id/revision if saved",
            "form": "library form key when creating",
            "parent_candidate": "use a stored proposal as the source: {session_id,candidate_id}; replaces design/form",
            "mode": list(MODES),
            "count": "integer 1–20",
            "seed": "integer 0–2147483647",
            "palette": "array of owned filament IDs",
            "max_slots": "integer 1–8",
            "targets": "array of zero-based assignment indices",
            "pinned": "array of protected indices",
            "pin_base": "boolean",
            "prompt": "up to 2000 characters",
            "assistance": "optional local tier and explicitly approved test-credit budget",
        },
        "exploration.observe": {"after": "optional last seen integer event sequence"},
        "design.inspect": {"id": "saved design ID"},
        "design.preview": {"body": "native design; dimensions in mm"},
        "design.export": {"body": "native design and optional printer profile"},
        "design.slice": {"body": "native design and supported printer profile"},
        "masks.topology": {"form": "library mesh key"},
        "masks.suggest": {"form": "library mesh key", "method": "local geometry suggestion method"},
    }
    for action in ("accept", "undo", "discard", "cancel"):
        inputs["exploration." + action] = {
            "request_id": "string, required",
            "expected_revision": "optional session revision",
        }
    inputs["exploration.shortlist"] = {"request_id":"stable string", "candidate_id":"candidate in this session", "selected":"boolean"}
    inputs["exploration.accept"]["candidate_id"] = "string, candidate in reviewed session"
    return dict(
        version=VERSION,
        provider="local-stub",
        modes=list(MODES),
        units="mm",
        max_candidates=20,
        max_generation_attempts=160,
        max_interpreter_calls=1,
        max_slots=8,
        max_active=MAX_ACTIVE,
        max_tool_seconds=JOB_TIMEOUT_SECONDS,
        actions=[
            dict(id=k, scope=s, method=m, path="/api/v1/" + p, input=inputs.get(k, {}))
            for k, s, m, p in operations
        ],
        source_revision="design.revision",
        request_id="required for writes",
        errors=[
            "invalid_request",
            "stale_revision",
            "usage_limit",
            "not_found",
            "timeout",
            "validation",
            "unavailable",
        ],
        physical_actions=[],
    )


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,120}", value):
        raise ValueError("Supply a stable request_id up to 120 characters.")
    return value


def _digest(value):
    return hashlib.sha256(encoded(value).encode()).hexdigest()


def _prior(db, key, fingerprint):
    row = db.execute("SELECT * FROM exploration_receipts WHERE request_id=?", (key,)).fetchone()
    if row and row["fingerprint"] != fingerprint:
        raise Conflict("This request ID was already used for different input.")
    return row["session"] if row else None


def _receipt(db, key, fingerprint, sid):
    db.execute("INSERT INTO exploration_receipts VALUES (?,?,?)", (key, fingerprint, sid))


def _row(db, sid):
    row = db.execute("SELECT * FROM exploration_sessions WHERE id=?", (sid,)).fetchone()
    if row is None:
        raise Missing()
    return row


def _event(db, sid, typ, **fields):
    cursor = db.execute(
        "SELECT COALESCE(MAX(seq),0)+1 FROM exploration_events WHERE session=?", (sid,)
    ).fetchone()[0]
    db.execute(
        "INSERT INTO exploration_events VALUES(?,?,?)", (sid, cursor, encoded(dict(type=typ, **fields)))
    )
    db.execute("UPDATE exploration_sessions SET revision=revision+1 WHERE id=?", (sid,))


def _source_revision(db, data):
    draft = data.get("design", {})
    if not isinstance(draft, dict):
        raise ValueError("Supply a design document.")
    if draft.get("id") is None:
        return
    if type(draft["id"]) is not int or type(draft.get("revision")) is not int:
        raise ValueError("Supply the saved design ID and its revision.")
    source = object_design.document(db, draft["id"])
    if source["revision"] != draft["revision"] or (
        data.get("_source_digest") and data["_source_digest"] != _digest(source)
    ):
        raise Conflict(
            "The source design has changed. Open its current revision and start a new exploration."
        )
    return source


class UsageLimit(ValueError):
    """The user-specified assistance budget or test account cannot authorize this request."""


def _usage(db, spec, op):
    if spec.get("assistance") is None:
        return None
    from . import assistance

    options = spec["assistance"]
    if op == "reserve":
        if not isinstance(options, dict) or set(options) != {"tier", "budget"}:
            raise ValueError("Choose a simulation tier and approve a credit cap.")
        count = spec.get("count", 1 if spec.get("mode") == "prompt" else 4)
        try:
            return assistance.reserve(db, spec["request_id"], options["tier"], count, options["budget"])
        except ValueError as exc:
            raise UsageLimit(str(exc)) from exc
    try:
        return getattr(assistance, op)(db, spec["request_id"])
    except Missing:
        if op in ("fail", "cancel"):
            return None  # Account deletion has removed the receipt and released the hold.
        raise


def _expire(db):
    """Repair interrupted jobs and release their holds in the same write transaction."""
    expired = db.execute(
        """SELECT id,request FROM exploration_sessions WHERE status='generating'
                            AND created <= ?""",
        (time.time() - JOB_TIMEOUT_SECONDS,),
    ).fetchall()
    for row in expired:
        _usage(db, json.loads(row["request"]), "fail")
        db.execute(
            """UPDATE exploration_sessions SET status='failed',error_code='timeout',
                      error='The exploration deadline expired. Start a new exploration.' WHERE id=?""",
            (row["id"],),
        )
        _event(db, row["id"], "failed", code="timeout")


def _repair_on_read(store):
    with store.transaction() as db:
        expired = db.execute(
            """SELECT 1 FROM exploration_sessions WHERE status='generating'
                                AND created <= ? LIMIT 1""",
            (time.time() - JOB_TIMEOUT_SECONDS,),
        ).fetchone()
    if expired:
        with store.transaction(begin="BEGIN IMMEDIATE") as db:
            _expire(db)


def _data(db, sid, after=0):
    row = _row(db, sid)
    spec = json.loads(row["request"])
    events = [
        dict(json.loads(r["event"]), seq=r["seq"])
        for r in db.execute(
            "SELECT seq,event FROM exploration_events WHERE session=? AND seq>? ORDER BY seq LIMIT 100",
            (sid, after),
        )
    ]
    options, accepted = [], []
    for r in db.execute(
        "SELECT proposal,accepted_document FROM exploration_candidates WHERE session=? ORDER BY ordinal",
        (sid,),
    ):
        entry = json.loads(r["proposal"])
        if r["accepted_document"] is not None:
            try:
                doc = object_design.document(db, r["accepted_document"])
            except Missing:
                doc = None
            if doc is not None:
                entry["accepted_id"] = doc["id"]
                accepted.append(doc)
        options.append(entry)
    # Preserve acceptance order for a user saving several candidates.
    order = [
        json.loads(r[0]).get("document_id")
        for r in db.execute(
            "SELECT event FROM exploration_events WHERE session=? AND json_extract(event,'$.type')='accepted' ORDER BY seq",
            (sid,),
        )
    ]
    accepted.sort(key=lambda d: max((i for i, x in enumerate(order) if x == d["id"]), default=-1))
    return dict(
        id=sid,
        version=VERSION,
        revision=row["revision"],
        status=row["status"],
        events=events,
        warnings=json.loads(row["warnings"]),
        error=row["error"],
        error_code=row["error_code"],
        candidates=options,
        shortlist=[str(r[0]) for r in db.execute("SELECT ordinal FROM exploration_shortlist WHERE session=? ORDER BY ordinal", (sid,))],
        parent_candidate=spec.get("parent_candidate"),
        source_design=spec.get("design"),
        source_form=spec.get("form"),
        max_slots=spec.get("max_slots",4),
        accepted_designs=accepted,
        accepted_design=accepted[-1] if accepted else None,
        mode=spec.get("mode", "mixed"),
        prompt=spec.get("prompt", ""),
        source_id=spec.get("design", {}).get("id"),
        source_revision=spec.get("design", {}).get("revision"),
        seed=spec.get("seed", 1),
        count=spec.get("count", 1 if spec.get("mode") == "prompt" else 4),
        pinned=spec.get("pinned", []),
        pin_base=spec.get("pin_base", False),
        palette=spec.get("palette", []),
        targets=spec.get("targets"),
        assistance=spec.get("assistance"),
    )


def _authorize_session(db, spec, token):
    if token is None or spec.get("assistance") is None:
        return
    from .assistance_devices import Unauthorized, identify

    device = identify(db, token)
    row = db.execute("SELECT account_id FROM assistance_jobs WHERE request_id=?", (spec["request_id"],)).fetchone()
    if row is None or row[0] != device["account_id"]:
        raise Unauthorized("This exploration belongs to a previous local account.")


def recent(store, token=None):
    _repair_on_read(store)
    with store.transaction(begin="BEGIN") as db:
        owner = None
        if token:
            from .assistance_devices import identify
            owner = identify(db, token)["account_id"]
        rows = db.execute("""SELECT id,status,revision,created,
                      COALESCE(json_extract(request,'$.design.name'),json_extract(request,'$.form'),'Reference form') AS name,
                      json_extract(request,'$.mode') AS mode
                      FROM exploration_sessions WHERE ? OR json_extract(request,'$.assistance') IS NULL
                      OR EXISTS(SELECT 1 FROM assistance_jobs j WHERE j.account_id=?
                        AND j.request_id=json_extract(exploration_sessions.request,'$.request_id'))
                      ORDER BY created DESC LIMIT 50""", (token is None, owner))
        return {"sessions": [dict(r) for r in rows]}


def get(store, sid, after=0, *, token=None):
    _repair_on_read(store)
    with store.transaction(begin="BEGIN") as db:
        _authorize_session(db, json.loads(_row(db,sid)["request"]), token)
        result = _data(db, sid, after)
    if result["status"] == "generating":
        _schedule(store, sid)
    return result


def _schedule(store, sid):
    key = (str(store.path.resolve()), sid)
    with _LOCK:
        if key in _RUNNING:
            return
        _RUNNING.add(key)
        future = _POOL.submit(_run, store, sid)

    def finished(future):
        with _LOCK:
            _RUNNING.discard(key)
        if future.exception():
            logging.error("Exploration worker failed", exc_info=future.exception())

    future.add_done_callback(finished)


def _candidate(db, sid, candidate_id):
    if type(candidate_id) not in (str, int) or not re.fullmatch(r"[1-9]\d?", str(candidate_id)):
        raise ValueError("Choose a candidate ID from this session.")
    row = db.execute("SELECT * FROM exploration_candidates WHERE session=? AND ordinal=?", (sid,int(candidate_id))).fetchone()
    if row is None:
        raise Missing()
    return row


def _remix_source(db, data, token):
    parent = data["parent_candidate"]
    if ("design" in data or "form" in data or not isinstance(parent, dict)
            or set(parent) != {"session_id", "candidate_id"} or not isinstance(parent["session_id"], str)):
        raise ValueError("Choose one parent candidate as the starting design.")
    row = _row(db,parent["session_id"])
    _authorize_session(db,json.loads(row["request"]),token)
    if row["status"] not in ("ready", "accepted"):
        raise Conflict("Choose a variation from a completed, active exploration.")
    item = _candidate(db,row["id"],parent["candidate_id"])
    proposal = json.loads(item["proposal"])
    return dict(data, design=proposal["design"], parent_candidate={
        "session_id":row["id"], "candidate_id":str(item["ordinal"]), "name":proposal["name"]})


def start(store, data, *, background=True, token=None, provider: exploration_provider.IntentProvider | None = None):
    if provider is not None and background:
        raise ValueError("Injected providers run in synchronous local tests.")
    if not isinstance(data, dict):
        raise ValueError("Supply an exploration request.")
    key = _key(data.get("request_id"))
    if type(data.get("version", VERSION)) is not int or data.get("version", VERSION) != VERSION:
        raise ValueError("Unsupported exploration contract version.")
    permitted = {
        "request_id",
        "version",
        "mode",
        "count",
        "seed",
        "palette",
        "max_slots",
        "pinned",
        "targets",
        "pin_base",
        "design",
        "form",
        "parent_candidate",
        "prompt",
        "assistance",
    }
    if set(data) - permitted:
        raise ValueError("Unsupported exploration options: " + ", ".join(sorted(set(data) - permitted)))
    mode = data.get("mode", "mixed")
    if mode not in MODES:
        raise ValueError("Choose a supported exploration mode.")
    count = patterns.integer(data.get("count", 1 if mode == "prompt" else 4), 1, 20, "Variant count")
    if mode == "prompt" and count != 1:
        raise ValueError("A prompt stages one native edit at a time.")
    fingerprint = _digest(["start", data])
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        _expire(db)
        device = None
        if token is not None and data.get("assistance") is not None:
            from .assistance_devices import identify
            device = identify(db, token)
        sid = _prior(db, key, fingerprint)
        if sid:
            _authorize_session(db, data, token)
        else:
            if "parent_candidate" in data:
                data = _remix_source(db, data, token)
            source = _source_revision(db, data)
            if source:
                data = dict(data, _source_digest=_digest(source))
                inherited = {key: source[key] for key in ("surface_masks", "part_masks", "stamps", "surface_strokes", "slice_paint")
                             if key in source and key not in data["design"]}
                if inherited:
                    data["design"] = {**data["design"], **inherited}
            if (
                db.execute(
                    "SELECT count(*) FROM exploration_sessions WHERE status='generating'"
                ).fetchone()[0]
                >= MAX_ACTIVE
            ):
                raise Conflict(
                    "Four explorations are active. Resume or cancel one before starting another."
                )
            sid = uuid.uuid4().hex
            db.execute(
                "INSERT INTO exploration_sessions(id,revision,status,request,created) VALUES(?,0,'generating',?,?)",
                (sid, encoded(data), time.time()),
            )
            _receipt(db, key, fingerprint, sid)
            usage = _usage(db, data, "reserve")
            if device:
                db.execute("UPDATE assistance_jobs SET device_id=? WHERE request_id=?", (device["id"], key))
            _event(db, sid, "started", provider="local-stub", **({"usage": usage} if usage else {}))
            _event(
                db,
                sid,
                "plan",
                mode=mode,
                steps=["resolve inputs", "stage native edits", "validate candidates", "review"],
                selection=data.get("targets"),
                source_revision=data.get("design", {}).get("revision"),
            )
    if background:
        return get(store, sid, token=token)
    _run(store, sid, provider=provider)
    return get(store, sid, token=token)


def _provider_plan(store, sid, spec, provider):
    from .assistance import job, token_units

    context = native_context(store, spec)
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        if _row(db, sid)["status"] != "generating":
            return None
        receipt = job(db, spec["request_id"])
        if receipt["status"] != "reserved":
            raise ValueError("The local assistance grant is no longer active.")
        request = exploration_provider.envelope(context, spec, receipt["model"])
        existing = db.execute(
            "SELECT started,plan FROM exploration_plans WHERE session=?", (sid,)
        ).fetchone()
        if existing:
            if existing["plan"]:
                return exploration_provider.validate(json.loads(existing["plan"]), request)
            # A live peer already owns this request. On interrupted delivery, fail
            # closed after the deadline instead of issuing a second inference call.
            if time.time() - existing["started"] > JOB_TIMEOUT_SECONDS:
                raise TimeoutError("The local planning request was interrupted. Start a new exploration.")
            return None
        db.execute("UPDATE assistance_jobs SET input_tokens=? WHERE request_id=?",
                   (token_units(request), spec["request_id"]))
        db.execute(
            "INSERT INTO exploration_plans VALUES(?,?,?,?,NULL)",
            (sid, time.time(), receipt["model"], exploration_provider.POLICY),
        )
    adapter = provider if provider is not None else exploration_provider.LocalIntentProvider()
    # The adapter receives ordinary JSON. Validate its output against the host's
    # original grant even if an adapter changes its own input object.
    result = exploration_provider.validate(adapter.propose(json.loads(encoded(request))), request)
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        if _row(db, sid)["status"] != "generating":
            return None
        db.execute("UPDATE assistance_jobs SET output_tokens=? WHERE request_id=?",
                   (token_units(result), spec["request_id"]))
        db.execute("UPDATE exploration_plans SET plan=? WHERE session=?", (encoded(result), sid))
        _event(
            db,
            sid,
            "provider_plan",
            model=request["model"],
            policy=request["policy"],
            operation=result["operation"],
            calls=1,
        )
    return result


def _run(store, sid, *, provider=None):
    with store.transaction(begin="BEGIN") as db:
        row = _row(db, sid)
        if row["status"] != "generating":
            return
        spec = json.loads(row["request"])
    started = time.monotonic()
    try:
        if spec.get("assistance") is not None:
            plan = _provider_plan(store, sid, spec, provider)
            if plan is None:
                return
            spec = dict(spec, _native_plan=plan)
        for entry in candidates(store, spec):
            if time.monotonic() - started > JOB_TIMEOUT_SECONDS:
                raise TimeoutError(
                    "The local design operation timed out. Reduce the selection and try again."
                )
            with store.transaction(begin="BEGIN IMMEDIATE") as db:
                if _row(db, sid)["status"] != "generating":
                    return
                if "warnings" in entry:
                    count = db.execute(
                        "SELECT COUNT(*) FROM exploration_candidates WHERE session=?", (sid,)
                    ).fetchone()[0]
                    usage = _usage(db, spec, "settle" if count else "fail")
                    if count and usage and usage["status"] != "settled":
                        raise ValueError("The simulated assistance authorization was revoked.")
                    db.execute(
                        "UPDATE exploration_sessions SET status='ready',warnings=? WHERE id=?",
                        (encoded(entry["warnings"]), sid),
                    )
                    _event(db, sid, "ready", **({"usage": usage} if usage else {}))
                else:
                    index = int(entry["id"])
                    inserted = db.execute(
                        "INSERT OR IGNORE INTO exploration_candidates(session,ordinal,proposal) VALUES(?,?,?)",
                        (sid, index, encoded(entry)),
                    ).rowcount
                    if inserted:
                        _event(db, sid, "candidate", candidate_id=entry["id"])
    except Exception as exc:
        expected = isinstance(exc, (ValueError, Conflict, Missing, TimeoutError))
        if not expected:
            logging.exception("Local exploration failed")
        code = "timeout" if isinstance(exc, TimeoutError) else ("validation" if expected else "unavailable")
        msg = str(exc) if expected and str(exc) else "The studio could not validate this draft."
        with store.transaction(begin="BEGIN IMMEDIATE") as db:
            if _row(db, sid)["status"] == "generating":
                _usage(db, spec, "fail")
                db.execute(
                    "UPDATE exploration_sessions SET status='failed',error=?,error_code=? WHERE id=?",
                    (msg, code, sid),
                )
                _event(db, sid, "failed", code=code)


def cancel_metered_sessions(db, request_ids):
    """Stop pending draft work atomically when its local assistance grant is revoked."""
    for key in request_ids:
        row = db.execute(
            """SELECT s.id FROM exploration_sessions s
                            JOIN exploration_receipts r ON r.session=s.id
                            WHERE r.request_id=? AND s.status='generating'
                            AND json_extract(s.request,'$.request_id')=?
                            AND json_type(s.request,'$.assistance')='object'""",
            (key, key),
        ).fetchone()
        if row:
            db.execute("UPDATE exploration_sessions SET status='cancelled' WHERE id=?", (row["id"],))
            _event(db, row["id"], "cancelled", reason="assistance_revoked")


def _accept(db, store, sid, spec, candidate_id):
    r = _candidate(db, sid, candidate_id)
    if r["accepted_document"] is not None:
        return
    _source_revision(db, spec)
    entry = json.loads(r["proposal"])
    doc = object_design.validated(store, entry["design"])[0]
    item = db.execute("INSERT INTO object_designs(revision,body) VALUES(1,?)", (encoded(doc),)).lastrowid
    db.execute(
        "UPDATE exploration_candidates SET accepted_document=?,accepted_hash=? WHERE session=? AND ordinal=?",
        (item, _digest(doc), sid, r["ordinal"]),
    )
    db.execute("UPDATE exploration_sessions SET status='accepted' WHERE id=?", (sid,))
    _event(db, sid, "accepted", candidate_id=str(r["ordinal"]), document_id=item)


def _undo(db, sid):
    r = db.execute(
        """SELECT c.accepted_document,c.accepted_hash,c.ordinal FROM exploration_candidates c
             JOIN exploration_events e ON e.session=c.session AND json_extract(e.event,'$.type')='accepted'
             AND json_extract(e.event,'$.document_id')=c.accepted_document
             WHERE c.session=? AND c.accepted_document IS NOT NULL ORDER BY e.seq DESC LIMIT 1""",
        (sid,),
    ).fetchone()
    if not r:
        raise Conflict("There is no accepted design to undo.")
    row = db.execute(
        "SELECT body,revision FROM object_designs WHERE id=?", (r["accepted_document"],)
    ).fetchone()
    if not row or row["revision"] != 1 or _digest(json.loads(row["body"])) != r["accepted_hash"]:
        raise Conflict("The accepted design changed. Keep its newer edits.")
    db.execute("DELETE FROM object_designs WHERE id=?", (r["accepted_document"],))
    db.execute(
        "UPDATE exploration_candidates SET accepted_document=NULL,accepted_hash=NULL WHERE session=? AND ordinal=?",
        (sid, r["ordinal"]),
    )
    any_left = db.execute(
        "SELECT 1 FROM exploration_candidates WHERE session=? AND accepted_document IS NOT NULL", (sid,)
    ).fetchone()
    db.execute(
        "UPDATE exploration_sessions SET status=? WHERE id=?", ("accepted" if any_left else "ready", sid)
    )
    _event(db, sid, "undone", candidate_id=str(r["ordinal"]), document_id=r["accepted_document"])


def set_shortlisted(store, sid, data, *, token=None):
    if not isinstance(data,dict) or type(data.get("selected")) is not bool:
        raise ValueError("Choose whether to keep this candidate in the shortlist.")
    key = _key(data.get("request_id"))
    fingerprint = _digest([sid, "shortlist", data])
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        row = _row(db, sid)
        _authorize_session(db, json.loads(row["request"]), token)
        ordinal = _candidate(db, sid, data.get("candidate_id"))["ordinal"]
        if not _prior(db, key, fingerprint):
            if data["selected"]:
                db.execute("INSERT OR IGNORE INTO exploration_shortlist VALUES(?,?)", (sid,ordinal))
            else:
                db.execute("DELETE FROM exploration_shortlist WHERE session=? AND ordinal=?", (sid,ordinal))
            _receipt(db, key, fingerprint, sid)
        # Shortlisting is an independent preference and never invalidates a reviewed proposal.
        selected = bool(db.execute("SELECT 1 FROM exploration_shortlist WHERE session=? AND ordinal=?", (sid,ordinal)).fetchone())
        return {"session_id":sid, "candidate_id":str(ordinal), "selected":selected}


def act(store, sid, action, data, *, token=None):
    if not isinstance(data, dict) or action not in ("cancel", "discard", "accept", "undo"):
        raise ValueError("Choose an available exploration action.")
    key = _key(data.get("request_id"))
    fingerprint = _digest([sid, action, data])
    with store.transaction(begin="BEGIN IMMEDIATE") as db:
        row = _row(db, sid)
        _authorize_session(db, json.loads(row["request"]), token)
        if _prior(db, key, fingerprint):
            return _data(db, sid)
        if "expected_revision" in data and data["expected_revision"] != row["revision"]:
            raise Conflict("The session changed. Review the current version.")
        state = row["status"]
        spec = json.loads(row["request"])
        if action == "accept" and state in ("ready", "accepted"):
            _accept(db, store, sid, spec, data.get("candidate_id"))
        elif action == "undo" and state == "accepted":
            _undo(db, sid)
        elif action in ("cancel", "discard") and state in ("generating", "ready", "failed"):
            if state == "generating":
                _usage(db, spec, "cancel")
            new_state = "cancelled" if action == "cancel" else "discarded"
            db.execute("UPDATE exploration_sessions SET status=? WHERE id=?", (new_state, sid))
            _event(db, sid, new_state)
        else:
            raise Conflict(f"Cannot {action} a session that is {state}.")
        _receipt(db, key, fingerprint, sid)
        return _data(db, sid)


def route(handler, parts, method):
    from .assistance_devices import Unauthorized, access_token
    token = access_token(handler.headers)
    store = handler.server.store
    try:
        if len(parts) == 2 and parts[0] == "provenance" and parts[1].isdigit() and method == "GET":
            with store.transaction(begin="BEGIN") as db:
                source = db.execute(
                    """SELECT c.session,c.ordinal,s.request FROM exploration_candidates c
                                       JOIN exploration_sessions s ON s.id=c.session
                                       WHERE accepted_document=?""",
                    (int(parts[1]),),
                ).fetchone()
            if not source:
                raise Missing()
            spec = json.loads(source["request"])
            return handler.reply(
                200,
                {
                    "session_id": source["session"],
                    "candidate_id": str(source["ordinal"]),
                    "seed": spec.get("seed", 1),
                    "mode": spec.get("mode", "mixed"),
                    "source_id": spec.get("design", {}).get("id"),
                    "source_revision": spec.get("design", {}).get("revision"),
                    "parent_candidate": spec.get("parent_candidate"),
                },
            )
        if parts == ["capabilities"] and method == "GET":
            return handler.reply(200, capabilities())
        if parts == ["sessions"]:
            if method == "GET":
                return handler.reply(200, recent(store, token))
            if method == "POST":
                return handler.reply(202, start(store, handler.body(), token=token))
        if len(parts) in (2, 3) and parts[0] == "sessions" and re.fullmatch(r"[a-f0-9]{32}", parts[1]):
            sid = parts[1]
            if len(parts) == 2 and method == "GET":
                cursor = int(parse_qs(urlsplit(handler.path).query).get("after", ["0"])[0])
                if cursor < 0:
                    raise ValueError("The event cursor must be nonnegative.")
                return handler.reply(200, get(store, sid, cursor, token=token))
            if len(parts) == 3 and method == "POST":
                if parts[2] == "shortlist":
                    return handler.reply(200, set_shortlisted(store, sid, handler.body(), token=token))
                return handler.reply(200, act(store, sid, parts[2], handler.body(), token=token))
        raise Missing()
    except Unauthorized as exc:
        return handler.reply(401, dict(code="session_required", error=str(exc)))
    except Missing:
        return handler.reply(404, dict(code="not_found", error="The studio item was not found."))
    except Conflict as exc:
        return handler.reply(409, dict(code="stale_revision", error=str(exc)))
    except UsageLimit as exc:
        return handler.reply(400, dict(code="usage_limit", error=str(exc)))
    except ValueError as exc:
        return handler.reply(400, dict(code="invalid_request", error=str(exc)))
