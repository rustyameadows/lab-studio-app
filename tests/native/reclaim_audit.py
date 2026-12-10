"""Independent checks for the stock and routed files in a native P2S field test."""

import json
import math
import re
import struct
from array import array
from collections import Counter
from contextlib import contextmanager
from hashlib import md5, sha256
from io import BytesIO
from zipfile import ZipFile

AREA = math.pi * (1.75 / 2) ** 2
GCODE = "Metadata/plate_1.gcode"
MOTION = {b"G0", b"G1", b"G2", b"G3"}
PARAMS = re.compile(rb"([AXYZEIJL])(-?(?:\d+(?:\.\d*)?|\.\d+))")


def near(actual, expected, description, tolerance=0.03):
    if abs(actual - expected) > tolerance:
        raise AssertionError(
            f"{description}: measured {actual:g}, expected {expected:g}"
        )


@contextmanager
def archive(blob):
    with ZipFile(BytesIO(blob) if isinstance(blob, bytes) else blob) as z:
        yield z


class NativeRoads:
    """Follow a native receiver through translated and split G1 extrusion moves."""

    def __init__(self, roads, offset):
        self.roads = roads
        self.dx, self.dy = offset
        self.index = 0
        self.used = 0.0
        self.moves = 0

    def check(self, start, stop, length):
        self.moves += 1
        assert self.index < len(self.roads), (
            "extra extrusion after the native receiver ended"
        )
        x, y, z, u, v, capacity = self.roads[self.index : self.index + 6]
        end = self.used + length
        assert end <= capacity + 2e-8, "receiver crossed a native road boundary"
        for point, extrusion in ((start, self.used), (stop, end)):
            fraction = extrusion / capacity
            for actual, expected in zip(
                point,
                (x + self.dx + (u - x) * fraction, y + self.dy + (v - y) * fraction, z),
            ):
                near(actual, expected, "receiver deviated from its native road", 0.0001)
        if end >= capacity - 2e-8:
            self.index += 6
            self.used = 0.0
        else:
            self.used = end


def scan(blob, receivers=(), donor=False, replays=()):
    """Read commands in file order; no scheduler, compiler or Studio parser calls."""
    native, tower_hash = sha256(), sha256()
    events, probes, park_targets = [], [], []
    visits = native_moves = tower_moves = 0
    layers = [Counter() for _ in receivers]
    native_layers = Counter()
    native_roads = array("d")
    last_z = max_native_z = 0.0
    with archive(blob) as z:
        bed = json.loads(z.read("Metadata/plate_1.json"))
        settings = json.loads(z.read("Metadata/project_settings.config"))
        active = bed["first_extruder"] + 1
        position = (0.0, 0.0, 0.0)
        feed = 0.0
        saved = None
        slot = None
        body = tower = macro = virtual = ending = False
        feature = b""
        retraction = 0.0
        checksum = md5()
        with z.open(GCODE) as stream:
            for raw in stream:
                checksum.update(raw)
                line = raw.strip()
                if line.startswith(b"; Z_HEIGHT:"):
                    max_native_z = max(max_native_z, float(line.split(b":", 1)[1]))
                if line == b"; MACHINE_START_GCODE_END":
                    body = True
                elif line.startswith(b"; MACHINE_END_GCODE_START"):
                    body = False
                    ending = True
                if not body:
                    if ending and line.startswith(b"G1 Z"):
                        park_targets.append(float(line.split()[1][1:]))
                    if line.startswith((b"G29 A1 ", b"G29 A2 ")):
                        p = {k: float(v) for k, v in PARAMS.findall(line)}
                        probes.append(
                            [p[b"X"], p[b"Y"], p[b"X"] + p[b"I"], p[b"Y"] + p[b"J"]]
                        )
                    continue
                if line.startswith(b";======== P2S filament_change gcode"):
                    assert not macro and saved is None
                    macro = True
                    events.append(
                        {
                            "outgoing": active,
                            "incoming": None,
                            "virtual": 0.0,
                            "lengths": {},
                            "allocations": Counter(),
                            "z": [],
                        }
                    )
                elif line == b"; FilamentChangeGCodeEnd":
                    assert macro and not virtual
                    macro = False
                elif line == b"; VFLUSH_START":
                    assert macro and not virtual
                    virtual = True
                elif line == b"; VFLUSH_END":
                    assert virtual
                    virtual = False
                elif virtual and line.startswith(b";VG1 E"):
                    events[-1]["virtual"] += float(line.split()[1][1:]) * AREA
                elif line == b"; WIPE_TOWER_START":
                    tower = True
                elif line == b"; WIPE_TOWER_END":
                    tower = False
                elif line.startswith(b"; FEATURE:"):
                    feature = line.partition(b":")[2].strip()
                elif line == b"; LAB CLONE START":
                    assert events and not macro and saved is None
                    saved = position, feed
                    retraction = 0.0
                elif line.startswith(b"; LAB RECEIVER "):
                    assert saved is not None
                    slot = int(line.split()[-1]) - 1
                    assert 0 <= slot < len(receivers)
                    visits += 1
                elif line == b"; LAB CLONE END":
                    assert saved is not None
                    for actual, expected in zip(
                        (*position, feed), (*saved[0], saved[1])
                    ):
                        near(actual, expected, "native resume state", tolerance=0.0001)
                    near(retraction, 0.0, "excursion retraction", tolerance=0.00001)
                    slot = saved = None
                elif macro and line.startswith(b"M620.10 A"):
                    p = dict(PARAMS.findall(line))
                    side = int(p[b"A"])
                    assert side not in events[-1]["lengths"]
                    events[-1]["lengths"][side] = float(p[b"L"]) * AREA
                elif re.fullmatch(rb"T\d+", line):
                    active = int(line[1:]) + 1
                    if macro:
                        assert events[-1]["incoming"] is None
                        events[-1]["incoming"] = active
                cmd = line.partition(b";")[0].split()
                if not cmd or cmd[0] not in MOTION:
                    continue
                if saved is None:
                    native.update(raw)
                    native_moves += 1
                    if tower:
                        tower_hash.update(raw)
                        tower_moves += 1
                if not (receivers or donor):
                    continue
                # G90/M83 apply throughout the supported print body.
                p = {
                    w[:1]: float(w[1:])
                    for w in cmd[1:]
                    if w[:1] in (b"X", b"Y", b"Z", b"E", b"F")
                }
                end = tuple(p.get(k, v) for k, v in zip((b"X", b"Y", b"Z"), position))
                moving_xy = end[:2] != position[:2] or cmd[0] in (b"G2", b"G3")
                e = p.get(b"E", 0.0)
                if saved is not None:
                    assert -1e-5 <= end[2] <= float(settings["printable_height"]) + 1e-5
                    if e > 0 and (b"X" in p or b"Y" in p):
                        assert slot is not None and not tower and not macro
                        if replays:
                            replays[slot].check(position, end, e)
                        a, b, c, d = receivers[slot]
                        for x, y, _ in (position, end):
                            assert (
                                a - 0.001 <= x <= c + 0.001
                                and b - 0.001 <= y <= d + 0.001
                            ), "receiver path outside its footprint"
                        near(position[2], end[2], "sloped receiver extrusion", 0.0001)
                        assert end[2] >= last_z - 0.0001, (
                            "receiver group moved to a lower layer"
                        )
                        last_z = round(end[2], 5)
                        layers[slot][last_z] += e * AREA
                        events[-1]["allocations"][slot] += e * AREA
                        if not events[-1]["z"]:
                            events[-1]["z"] = [last_z, last_z]
                        events[-1]["z"][-1] = last_z
                    else:
                        retraction += e
                elif (
                    donor
                    and not macro
                    and not tower
                    and moving_xy
                    and e > 0
                    and feature not in (b"", b"Custom", b"Prime tower", b"Wipe tower")
                ):
                    assert cmd[0] in (b"G0", b"G1"), (
                        "expected the linear native receiver profile"
                    )
                    native_roads.extend((*position, *end[:2], e))
                    native_layers[round(end[2], 5)] += e * AREA
                position, feed = end, p.get(b"F", feed)
        assert not macro and not virtual and saved is None
        assert (
            checksum.hexdigest().lower()
            == z.read(GCODE + ".md5").decode().strip().lower()
        )
    return {
        "bed": bed,
        "park": park_targets,
        "maxNativeZ": max_native_z,
        "ceiling": float(settings["printable_height"]),
        "events": events,
        "visits": visits,
        "layers": layers,
        "probes": probes,
        "nativeLayers": native_layers,
        "nativeRoads": native_roads,
        "native": (native.hexdigest(), native_moves),
        "tower": (tower_hash.hexdigest(), tower_moves),
        "density": list(map(float, settings["filament_density"])),
    }


def audit_plate(stock, exported, plan, result, *, finish=False, donors=None):
    """Audit mixed receivers; pass the single-tool slices to also verify the Z prefix."""
    pieces = plan["receivers"]
    boxes = [
        [v + p["offset"][i % 2] for i, v in enumerate(p["bounds"])] for p in pieces
    ]
    native = [scan(blob, donor=True) for blob in donors] if donors is not None else None
    replays = (
        [NativeRoads(native[p["group"]]["nativeRoads"], p["offset"]) for p in pieces]
        if native is not None
        else []
    )
    original, routed = scan(stock), scan(exported, boxes, replays=replays)
    assert original["native"] == routed["native"], "stock movement commands changed"
    assert original["tower"] == routed["tower"], "prime tower movement changed"
    assert (
        original["bed"]["bbox_objects"]
        == routed["bed"]["bbox_objects"][: len(original["bed"]["bbox_objects"])]
    )
    events = plan["events"]
    assert len(original["events"]) == len(routed["events"]) == len(events)
    last_swap = max(i for i, e in enumerate(events) if e["volume"] > 0)
    assigned = [0.0] * len(pieces)
    tool_volumes = [Counter() for _ in pieces]
    recovered = remaining = fresh_grams = 0.0
    for i, (before, after, event) in enumerate(
        zip(original["events"], routed["events"], events, strict=True)
    ):
        expected_tools = (event["from"], event["to"])
        for swap in (before, after):
            assert (swap["outgoing"], swap["incoming"]) == expected_tools
            assert set(swap["lengths"]) == {0, 1}
            for value in swap["lengths"].values():
                near(
                    value,
                    swap["virtual"],
                    f"physical versus simulated purge at change {i + 1}",
                    0.05,
                )
        near(
            before["virtual"], event["volume"], f"stock budget at change {i + 1}", 0.05
        )
        recovered += before["virtual"] - after["virtual"]
        remaining += after["virtual"]
        spent = sum(after["allocations"].values())
        fresh = spent - (before["lengths"][1] - after["lengths"][1])
        assert abs(fresh) < 0.06 or (finish and i == last_swap and fresh > 0), (
            f"unscheduled top-up at change {i + 1}"
        )
        fresh_grams += fresh * routed["density"][event["to"] - 1] / 1000
        for j, (piece, share) in enumerate(zip(pieces, event["shares"], strict=True)):
            amount = after["allocations"][j]
            expected = (
                piece["capacity"] - assigned[j] if finish and i == last_swap else share
            )
            near(amount, expected, f"receiver {j + 1}, change {i + 1}")
            if amount:
                tool_volumes[j][event["to"]] += amount
            assigned[j] += amount
    near(recovered, result["recovered"], "total reclaimed", 0.05 + len(events) * 0.002)
    near(remaining, result["remaining"], "total chute", 0.05 + len(events) * 0.002)
    near(fresh_grams, result["freshGrams"], "fresh filament grams", 0.01)
    near(sum(assigned), result["deposited"], "total deposited")
    for i, (piece, actual, heights) in enumerate(
        zip(pieces, result["pieces"], routed["layers"], strict=True)
    ):
        near(assigned[i], actual["deposited"], f"total on receiver {i + 1}")
        expected_tools = {int(k): v for k, v in actual["byTool"].items()}
        assert set(tool_volumes[i]) == set(expected_tools)
        for tool, amount in tool_volumes[i].items():
            near(amount, expected_tools[tool], f"tool {tool} on receiver {i + 1}")
        near(max(heights, default=0), actual["lastZ"], f"height of receiver {i + 1}")
        if native is not None:
            donor_layers = native[piece["group"]]["nativeLayers"]
            near(
                sum(donor_layers.values()),
                piece["capacity"],
                "native receiver capacity",
            )
            assert list(heights) == sorted(donor_layers)[: len(heights)], (
                "reclaim skipped native layers"
            )
            for z, vol in heights.items():
                if actual["complete"] or z < max(heights):
                    near(vol, donor_layers[z], f"receiver {i + 1} layer {z:g}")
                else:
                    assert vol <= donor_layers[z] + 0.03
            if actual["complete"]:
                assert set(heights) == set(donor_layers)
                assert replays[i].index == len(replays[i].roads)
    assert result["completed"] == sum(bool(p["complete"]) for p in result["pieces"])
    highest = max(max(h, default=0.0) for h in routed["layers"])
    assert routed["park"], "missing native parking lifts"
    near(original["maxNativeZ"], plan["stockHeight"], "stock height", 0.0001)
    if highest <= original["maxNativeZ"]:
        assert routed["park"] == original["park"], (
            "native display parking sequence changed"
        )
    assert all(
        max(highest, original["maxNativeZ"]) < z <= routed["ceiling"]
        for z in routed["park"]
    ), "shutdown parking height misses a receiver"
    assert len(routed["probes"]) == 2
    for i, box in enumerate(boxes):
        a, b, c, d = box
        assert 8 - 0.001 <= a < c <= 248 + 0.001 and 8 - 0.001 <= b < d <= 248 + 0.001
        for x, y, u, v in boxes[:i]:
            assert max(a - u, x - c, b - v, y - d) >= 6 - 0.001, (
                "overlapping receiver clearance"
            )
        if assigned[i]:
            assert all(
                x <= a + 0.001 and y <= b + 0.001 and u >= c - 0.001 and v >= d - 0.001
                for x, y, u, v in routed["probes"]
            )
    return {
        "changes": len(events),
        "stockMoves": routed["native"][1],
        "primeTowerMoves": routed["tower"][1],
        "receiverVisits": routed["visits"],
        "parkHeights": routed["park"],
        "recoveredMm3": round(recovered, 3),
        "remainingMm3": round(remaining, 3),
        "receiverMm3": round(sum(assigned), 3),
        "freshGrams": round(fresh_grams, 4),
        "receiverLayerPrefixesChecked": len(pieces) if native is not None else 0,
        "receiverMovesMatched": sum(r.moves for r in replays),
    }


def audit_receiver_view(blob, piece, plan):
    """Check that the previewed paths actually belong to the selected finished or partial piece."""
    (size,) = struct.unpack_from("<I", blob)
    meta = json.loads(blob[4 : 4 + size])
    roads = list(struct.iter_unpack("<9f", blob[4 + size :]))
    z = max(row[5] for row in roads)
    near(z, piece["lastZ"], "previewed receiver height", 0.0001)
    near(meta["layers"][-1]["z"], z, "preview height label", 0.0001)
    assert {int(row[8]) for row in roads} == {int(t) for t in piece["byTool"]}
    box = [v + plan["offset"][i % 2] for i, v in enumerate(plan["bounds"])]
    for row in roads:
        for x, y in (row[:2], row[3:5]):
            assert box[0] <= x <= box[2] and box[1] <= y <= box[3], (
                "another receiver leaked into the preview"
            )
    return len(roads)
