"""Reconcile a fresh feeder observation with the studio's owned spools."""
import colorsys
import hashlib
import json
import re


def color_distance(a, b):
    if not all(isinstance(c, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", c) for c in (a, b)):
        return None
    rgb = [tuple(int(c[i:i+2], 16) / 255 for i in (1, 3, 5)) for c in (a, b)]
    (h1, s1, _), (h2, s2, _) = [colorsys.rgb_to_hsv(*c) for c in rgb]
    if min(s1, s2) > 0.18 and min(abs(h1-h2), 1-abs(h1-h2)) > 0.10:
        return float("inf")
    return 255 * sum((x-y)**2 for x, y in zip(*rgb)) ** 0.5


def matches(device, status, filaments, confirmations):
    if device.get("accessory") != "ams-2-pro" or status["connection"] not in ("live", "demo"):
        return {}
    if status.get("report", {}).get("first_ams_present") is False:
        return {f"ams{i}": dict(state="unavailable", observation=None, recorded_id=device["loads"].get(f"ams{i}"),
                                effective_id=None, candidates=[]) for i in range(1,5)}
    result = {}
    for key, tray in status.get("report", {}).get("ams_slots", {}).items():
        if key not in ("0:0", "0:1", "0:2", "0:3"):
            continue
        slot = f"ams{int(key[-1])+1}"
        recorded = device["loads"].get(slot)
        signature = hashlib.sha256(json.dumps(tray, sort_keys=True).encode()).hexdigest()[:24]
        ranked = []
        if tray:
            material = (tray.get("material") or "").strip().upper()
            for row in filaments:
                if material and material != row["material"].upper():
                    continue
                distance = color_distance(tray.get("color"), row["color"])
                if distance is None and not material:
                    continue
                if distance is None or distance <= 70:
                    ranked.append((distance or 0, row["id"]))
        candidates = [i for _, i in sorted(ranked)]
        if tray is None:
            state = "empty"
        elif recorded and confirmations.get(slot) == (recorded, signature):
            state = "confirmed"
        elif recorded and candidates == [recorded] and tray.get("material") and tray.get("color"):
            state = "consistent"
        else:
            state = "unresolved"
        result[slot] = dict(state=state, observation=signature, recorded_id=recorded,
                            effective_id=recorded if state in ("confirmed","consistent") else None,
                            candidates=candidates)
    return result
