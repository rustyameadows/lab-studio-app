"""Schedule an independently sliced receiver between stock P2S tool changes."""

import math
import re
from dataclasses import dataclass

from .plate_preview import arc_points

AREA = math.pi * (1.75 / 2) ** 2
NUMBER = r"-?(?:\d+(?:\.\d*)?|\.\d+)"
WORD = re.compile(r"([XYZFEIJ])(" + NUMBER + ")")
LENGTH = re.compile(r"^(M620\.10 A([01]) [^\n]*? L)(" + NUMBER + r") ", re.M)
VIRTUAL = re.compile(r"; VFLUSH_START\n(.*?); VFLUSH_END", re.S)
VFEED = re.compile(r"^;VG1 E(" + NUMBER + r") F(" + NUMBER + r")\s*$", re.M)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def blocks(gcode):
    start = "; MACHINE_START_GCODE_END\n"
    end = "; MACHINE_END_GCODE_START"
    require(gcode.count(start) == gcode.count(end) == 1, "Unrecognized P2S start or end sequence.")
    header, body = gcode.split(start)
    body, footer = body.split(end)
    require(not re.search(r"^(?:G91\b|M82\b|G92\s+[^;\n]*[XYZ])", body, re.M),
            "This plate uses a coordinate mode that clone routing cannot replay.")
    return header + start, body.splitlines(True), end + footer


@dataclass(slots=True)
class Move:
    line: int
    start: tuple
    stop: tuple
    length: float
    feed: float
    previous_feed: float
    style: tuple
    z: float
    arc: tuple | None


def motions(lines):
    position = (0., 0., 0.)
    feed = layer = 0.
    width, thick, fan, accel = .42, .2, 0, 1000
    feature = ""
    tower = change = False
    for i, line in enumerate(lines):
        line = line.strip()
        if line.startswith("; Z_HEIGHT:"):
            layer = float(line.split(":")[1])
        elif line.startswith("; FEATURE:"):
            feature = line.split(":", 1)[1].strip()
        elif line.startswith("; LINE_WIDTH:"):
            width = float(line.split(":")[1])
        elif line.startswith("; LAYER_HEIGHT:"):
            thick = float(line.split(":")[1])
        elif line == "; WIPE_TOWER_START":
            tower = True
        elif line == "; WIPE_TOWER_END":
            tower = False
        elif line.startswith(";======== P2S filament_change gcode"):
            change = True
        elif line == "; FilamentChangeGCodeEnd":
            change = False
        cmd = line.partition(";")[0].strip()
        if match := re.fullmatch(r"M106 (?:P1 )?S([.\d]+)", cmd):
            fan = float(match[1])
        elif match := re.fullmatch(r"M204 S([.\d]+)", cmd):
            accel = float(match[1])
        elif cmd.split(" ", 1)[0] in ("G0", "G1", "G2", "G3"):
            words = {key: float(value) for key, value in WORD.findall(cmd)}
            stop = tuple(words.get(key, last) for key, last in zip("XYZ", position))
            rate = words.get("F", feed)
            arc = (words.get("I", 0), words.get("J", 0), cmd.startswith("G2")) if cmd[:2] in ("G2", "G3") else None
            if (layer and not change and not tower and feature not in ("", "Custom", "Prime tower", "Wipe tower")
                    and words.get("E", 0) > 0 and (stop[:2] != position[:2] or arc)):
                yield Move(i, position, stop, words["E"], rate, feed,
                           (feature, width, thick, fan, accel), layer, arc)
            position, feed = stop, rate


def receiver_path(gcode):
    _, lines, _ = blocks(gcode)
    path = []
    last_z = 0
    for move in motions(lines):
        require(abs(move.start[2] - move.z) < .001 and abs(move.stop[2] - move.z) < .001
                and move.z >= last_z - .0001 and move.feed > 0,
                "This receiver needs planar, sequential extrusion layers.")
        last_z = move.z
        if move.arc:
            points = arc_points(*move.start[:2], *move.stop[:2], *move.arc)
            points = [move.start] + [(*xy, move.z) for xy in points]
            lengths = [math.dist(a, b) for a, b in zip(points, points[1:])]
            total = sum(lengths)
            for a, b, length in zip(points, points[1:], lengths):
                if length:
                    path.append((a, b, move.length * length / total, move.feed, move.style))
        else:
            path.append((move.start, move.stop, move.length, move.feed, move.style))
        require(len(path) <= 320000, "This receiver exceeds the current clone path limit.")
    require(path, "The receiver slice has no printable paths.")
    return path


def swaps(lines, changes):
    starts = [i for i, line in enumerate(lines) if line.startswith(";======== P2S filament_change gcode")]
    ends = [i for i, line in enumerate(lines) if line.strip() == "; FilamentChangeGCodeEnd"]
    require(len(starts) == len(ends) == len(changes), "The tool-change markers disagree with the slice report.")
    moves = iter(motions(lines))
    move = next(moves, None)
    result = []
    for index, (start, end, event) in enumerate(zip(starts, ends, changes)):
        while move and move.line <= end:
            move = next(moves, None)
        require(move and start < end < move.line < (starts[index + 1] if index + 1 < len(starts) else len(lines))
                and abs(move.start[2] - move.z) < .001 and move.previous_feed > 0
                and any("; WIPE_TOWER_END" in l for l in lines[end:move.line]),
                "A tool change has no independent display path after its prime tower.")
        macro = "".join(lines[start:end])
        lengths = LENGTH.findall(macro)
        tool = re.findall(r"^T(\d+)\s*$", macro, re.M)
        require(len(lengths) == 2 and {m[1] for m in lengths} == {"0", "1"}
                and all(abs(float(m[2]) - event["volume"] / AREA) < .02 for m in lengths)
                and tool == [str(event["to"] - 1)], "The P2S change macro differs from its reported flush.")
        result.append((start, end, move, macro))
    return result


def remaining_flush(macro, remaining):
    length = remaining / AREA
    virtual = VIRTUAL.search(macro)
    require(virtual and len(VIRTUAL.findall(macro)) == 1, "Unrecognized virtual flush sequence.")
    native = VFEED.findall(virtual[1])
    planned = sum(float(n) for n, _ in native)
    require(native and length <= planned + .02, "Native flush instructions cannot cover this change.")
    left = length
    rows = []
    for amount, rate in native:
        take = min(left, float(amount))
        if take > 0:
            rows.append(f";VG1 E{take:.6f} F{rate}")
            left -= take
    sync = re.findall(r"^SYNC T([.\d]+)\s*$", virtual[1], re.M)
    require(len(sync) == 1, "Unrecognized P2S flush timing.")
    sync_time = math.ceil(float(sync[0]) * length / planned) if planned else 0
    rows = rows or [f";VG1 E0 F{native[0][1]}"]
    macro = VIRTUAL.sub("; VFLUSH_START\n" + "\n".join(rows) + f"\nSYNC T{sync_time}\n; VFLUSH_END", macro)
    macro = LENGTH.sub(lambda m: f"{m[1]}{length:.6f} ", macro)
    if length < .000001:
        macro, count = re.subn(r"M628 S0\n;VM109 S(\d+)\n\s*M629", r"M109 S\1", macro)
        require(count == 1, "Could not preserve the incoming PLA temperature.")
    return macro


def style_lines(style):
    feature, width, height, fan, accel = style
    return [f"; FEATURE: {feature}", f"; LINE_WIDTH: {width}", f"; LAYER_HEIGHT: {height}",
            f"M106 P1 S{fan:g}", f"M204 S{accel:g}"]


class Cursor:
    def __init__(self, path, offsets):
        self.path, self.offsets = path, offsets
        self.slot = self.index = 0
        self.used = self.max_z = self.seconds = self.deposited = 0.

    def draw(self, volume, resume):
        remaining = volume / AREA
        rows = ["; LAB CLONE START"]
        previous = resume.start
        old_style = slot = None
        first = True
        while remaining > 1e-7:
            require(self.slot < len(self.offsets), "The route exceeds the sliced receiver capacity.")
            a, b, capacity, rate, style = self.path[self.index]
            dx, dy = self.offsets[self.slot]
            if slot != self.slot:
                slot = self.slot
                rows.append(f"; LAB RECEIVER {slot + 1}")
                old_style = None
            take = min(capacity - self.used, remaining)

            def point(fraction):
                return tuple(u + (v - u) * fraction + offset for u, v, offset in zip(a, b, (dx, dy, 0)))

            start = point(self.used / capacity)
            stop = point((self.used + take) / capacity)
            if first or math.dist(previous, start) > .00001:
                gap = math.dist(previous[:2], start[:2])
                if first or gap > 1.5 or abs(start[2] - previous[2]) > .00001:
                    high = max(previous[2], start[2], self.max_z) + (2 if first or gap > 40 else .4)
                    rows.extend(["G1 E-0.8 F1800", f"G1 Z{high:.5f} F900",
                                 f"G1 X{start[0]:.5f} Y{start[1]:.5f} F9000",
                                 f"G1 Z{start[2]:.5f} F900", "G1 E0.8 F1800"])
                    self.seconds += gap / 150 + (2 * high - start[2] - previous[2]) / 15 + .1
                else:
                    rows.append(f"G1 X{start[0]:.5f} Y{start[1]:.5f} F3600")
                    self.seconds += gap / 60
            if old_style != style:
                rows.extend(style_lines(style))
            speed = min(rate, 1200 if self.index == 0 or start[2] <= self.path[0][0][2] else 3000)
            rows.append(f"G1 X{stop[0]:.5f} Y{stop[1]:.5f} E{take:.8f} F{speed:.2f}")
            self.seconds += math.dist(start, stop) / (speed / 60)
            self.deposited += take * AREA
            self.max_z = max(self.max_z, stop[2])
            previous, old_style, first = stop, style, False
            remaining -= take
            self.used += take
            if capacity - self.used < 1e-9:
                self.used = 0
                self.index += 1
                if self.index == len(self.path):
                    self.index = 0
                    self.slot += 1
        x, y, z = resume.start
        high = max(self.max_z, z) + 2
        rows.extend(["G1 E-0.8 F1800", f"G1 Z{high:.5f} F900", f"G1 X{x:.5f} Y{y:.5f} F9000",
                     f"G1 Z{z:.5f} F900", "G1 E0.8 F1800", *style_lines(resume.style),
                     f"G1 F{resume.previous_feed:.4f}", "; LAB CLONE END"])
        self.seconds += math.dist(previous[:2], (x, y)) / 150 + (2 * high - previous[2] - z) / 15 + .1
        return "\n".join(rows) + "\n"
