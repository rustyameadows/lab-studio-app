"""Analyze native slices, allocate transition material and package a print-only plate."""

import hashlib
import io
import json
import math
import re
import secrets
import struct
import sys
from collections import Counter, OrderedDict
from threading import Lock
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from . import clone_paths as paths
from .clone_paths import require
from .design_slice import deposition, preview_plate, slice_slot
from .print_plate import slice_project_report

CORE = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
ET.register_namespace("", CORE[1:-1])
ET.register_namespace("p", "http://schemas.microsoft.com/3dmanufacturing/production/2015/06")
MODEL = "3D/3dmodel.model"
CONFIG = "Metadata/model_settings.config"
SETTINGS = "Metadata/project_settings.config"
GCODE = "Metadata/plate_1.gcode"
BED = "Metadata/plate_1.json"
INFO = "Metadata/slice_info.config"
_cache_lock = Lock()


def members(blob):
    with ZipFile(io.BytesIO(blob)) as z:
        return {name: z.read(name) for name in z.namelist()}


def packed(files):
    out = io.BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED, compresslevel=3) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


def xml(node):
    return ET.tostring(node, encoding="utf-8", xml_declaration=True)


def positioned(project, receiver):
    files = members(project)
    settings = json.loads(files[SETTINGS])
    require(settings.get("printer_model") == "Bambu Lab P2S" and settings.get("nozzle_diameter") == ["0.4"]
            and set(settings.get("filament_type", [])) == {"PLA"} and settings.get("enable_prime_tower") == "1"
            and set(map(float, settings.get("filament_diameter", []))) == {1.75}
            and settings.get("use_relative_e_distances") == "1",
            "Clone routing currently needs a Bambu P2S profile, a 0.4 mm nozzle, PLA and an enabled prime tower.")
    require(settings.get("print_sequence") == "by layer" and settings.get("spiral_mode") != "1"
            and settings.get("printable_area") == ["0x0", "256x0", "256x256", "0x256"],
            "Use a standard 256 mm P2S plate with by-layer printing.")
    require(settings.get("enable_support") != "1" and not settings.get("bed_exclude_area"),
            "This version needs a support-free design and the standard P2S build area.")
    model = ET.fromstring(files[MODEL])
    items = model.findall(CORE + "build/" + CORE + "item")
    require(len(items) == 1, "Choose a single display object without a recovery bead.")
    item = items[0]
    transform = item.get("transform", "1 0 0 0 1 0 0 0 1 0 0 0").split()
    require(len(transform) == 12, "Missing object placement.")
    transform[9:11] = ["100", "162"]
    item.set("transform", " ".join(transform))
    settings.update(wipe_tower_x=["175"], wipe_tower_y=["156"])
    if receiver:
        config = ET.fromstring(files[CONFIG])
        for node in config.findall(".//metadata[@key='extruder']"):
            node.set("value", "1")
        settings.update(enable_arc_fitting="0", brim_type="no_brim", skirt_loops="0")
        files[CONFIG] = xml(config)
    files[MODEL] = xml(model)
    files[SETTINGS] = json.dumps(settings).encode()
    return packed(files)


def footprint(path):
    xs, ys = [], []
    for a, b, _, _, _ in path:
        xs.extend((a[0], b[0]))
        ys.extend((a[1], b[1]))
    return [min(xs) - .5, min(ys) - .5, max(xs) + .5, max(ys) + .5]


def analyze(display, donor, reports):
    meta = preview_plate(display, "P2S", reports, report_only=True)
    files = members(display)
    settings = json.loads(files[SETTINGS])
    plate = json.loads(files[BED])
    receiver = paths.receiver_path(members(donor)[GCODE].decode())
    box = footprint(receiver)
    events = [{**change, "layer": layer["layer"], "z": layer["z"], "volume": change["flush_mm"] * paths.AREA}
              for layer in meta["layers"] for change in layer["changes"]]
    total = sum(e["volume"] for e in events)
    capacity = sum(segment[2] for segment in receiver) * paths.AREA
    head = float(settings["extruder_clearance_max_radius"])
    # Protect the full-height sides of adjacent objects and allow for nozzle width,
    # native travel, and the difference between first-layer and overall envelopes.
    gap = head + 8
    width, depth = box[2] - box[0], box[3] - box[1]
    min_back = min([meta["bounds"][1]] + [o["bbox"][1] for o in plate["bbox_objects"]])
    offsets = []
    x = 8.
    max_z = max(s[1][2] for s in receiver)
    if (8 + depth + gap <= min_back and
            max_z + 2 < min(float(settings["extruder_clearance_height_to_lid"]), float(settings["printable_height"]))):
        while x + width <= 248:
            offsets.append((x - box[0], 8 - box[1]))
            # The gantry rods span X. A finished tall clone would block the
            # lower layers of a second receiver in the same front row.
            if max_z + 2 >= float(settings["extruder_clearance_height_to_rod"]):
                break
            x += width + gap
    x0, y0, x1, y1 = meta["bounds"]
    require(0 <= x0 < x1 <= 256 and 0 <= y0 < y1 <= 256, "The display exceeds the rear print area.")
    towers = [o["bbox"] for o in plate["bbox_objects"] if o["name"] == "wipe_tower"]
    if events:
        require(len(towers) == 1, "The display slice needs a separate prime tower.")
        a,b,c,d = towers[0]
        require(0 <= a < c <= 256 and 0 <= b < d <= 256 and (c+4<x0 or x1+4<a or d+4<y0 or y1+4<b),
                "The display and prime tower need more space in the rear print area.")
    _, lines, _ = paths.blocks(files[GCODE].decode())
    if events:
        paths.swaps(lines, events)
    public = dict(events=events, channels=meta["channels"], capacity=capacity, available=total,
                  full=math.floor(total / capacity), layers=meta["layer_count"], seconds=meta["seconds"],
                  use=meta["breakdown"]["use"], bounds=box, slots=offsets,
                  objects=plate["bbox_objects"], clearance=gap, height=max_z,
                  density=list(map(float, settings["filament_density"])))
    return public


def allocation(plan, count, finish):
    require(type(count) is int and 1 <= count <= len(plan["slots"]), "Choose a clone count that fits on this plate.")
    require(type(finish) is bool, "Choose a completion policy.")
    require(plan["available"] > 0, "There is no color-change purge to route on this plate.")
    left = count * plan["capacity"]
    entries = []
    last = max(i for i, e in enumerate(plan["events"]) if e["volume"] > 0)
    for index, event in enumerate(plan["events"]):
        take = min(left, event["volume"])
        left -= take
        fresh = left if index == last and finish else 0.
        left -= fresh
        entries.append((take, fresh, event["volume"] - take))
    return entries


def extend_probe(gcode, box):
    def enlarged(m):
        x, y, w, h = map(float, m.groups()[1:])
        a, b = min(x, box[0]), min(y, box[1])
        return f"G29 {m[1]} X{a:.4f} Y{b:.4f} I{max(x+w, box[2])-a:.4f} J{max(y+h, box[3])-b:.4f}"
    gcode, n = re.subn(r"(?m)^[ \t]*G29 (A[12]) X([.\d]+) Y([.\d]+) I([.\d]+) J([.\d]+)", enlarged, gcode)
    require(n == 2, "The P2S bed-leveling area could not be extended to the receivers.")
    return gcode


def compile_plate(display, donor, plan, count, finish):
    schedule = allocation(plan, count, finish)
    files = members(display)
    original = files[GCODE].decode()
    header, lines, footer = paths.blocks(original)
    offsets = plan["slots"][:count]
    cursor = paths.Cursor(paths.receiver_path(members(donor)[GCODE].decode()), offsets)
    substitutions = {}
    fresh_volume = Counter()
    seconds_removed = 0.
    for (start, end, resume, macro), event, (take, fresh, remaining) in zip(
            paths.swaps(lines, plan["events"]), plan["events"], schedule, strict=True):
        if take + fresh <= .000001:
            continue
        replacement = paths.remaining_flush(macro, remaining)
        receiver_moves = cursor.draw(take + fresh, resume)
        emitted_feed = sum(map(float, re.findall(r"^G1 X[^\n]* E([.\d]+) F", receiver_moves, re.M)))
        require(abs(emitted_feed * paths.AREA - take - fresh) < .01
                and all(abs(float(m[2]) * paths.AREA - remaining) < .005 for m in paths.LENGTH.findall(replacement)),
                "A generated tool change differs from its receiver or chute allocation.")
        substitutions[start] = (end, replacement)
        substitutions[resume.line] = (resume.line + 1, receiver_moves + lines[resume.line])
        fresh_volume[event["to"]] += fresh
        rate = float(re.search(r"^M620\.10 A1 F([.\d]+)", macro, re.M)[1])
        seconds_removed += take / paths.AREA / (rate / 60)
    total = sum(t + f for t, f, _ in schedule)
    require(abs(total - cursor.deposited) < .01, "Receiver deposition failed material verification.")
    # Check the emitted virtual flush amounts independently against the routing ledger.
    output = []
    i = 0
    while i < len(lines):
        stop, text = substitutions.get(i, (i + 1, lines[i]))
        output.append(text)
        i = stop
    body = "".join(output)
    scheduled = sum(r for _, _, r in schedule)
    virtual = sum(float(n) * paths.AREA for block in paths.VIRTUAL.findall(body) for n, _ in paths.VFEED.findall(block))
    require(abs(virtual - scheduled) < max(.03, len(schedule) * .002), "Chute volume failed verification.")
    emitted = sum(float(n) * paths.AREA for section in re.findall(r"; LAB CLONE START\n(.*?); LAB CLONE END", body, re.S)
                  for n in re.findall(r"^G1 X[^\n]* E([.\d]+) F", section, re.M))
    require(abs(emitted - total) < .05, "Exported extrusion differs from the planned volume.")
    actual_count = min(count, math.ceil((total - .000001) / plan["capacity"]))
    bed = json.loads(files[BED])
    allbox = list(bed["bbox_all"])
    for n, (dx, dy) in enumerate(offsets[:actual_count], 1):
        b = [val + shift for val, shift in zip(plan["bounds"], (dx, dy, dx, dy))]
        bed["bbox_objects"].append(dict(name=f"Transition clone {n}", id=8000+n, bbox=b,
                                        area=(b[2]-b[0])*(b[3]-b[1]), layer_height=plan["height"]/plan["layers"]))
        allbox = [min(b[0], allbox[0]), min(b[1], allbox[1]), max(b[2], allbox[2]), max(b[3], allbox[3])]
    bed["bbox_all"] = allbox
    header = extend_probe(header, allbox)
    info = ET.fromstring(files[INFO])
    plate = info.find("plate")
    def metadata(key):
        return plate.find(f"metadata[@key='{key}']")
    seconds = round(max(1, plan["seconds"] + cursor.seconds - seconds_removed))
    density = plan["density"]
    extra_g = sum(v * density[t - 1] / 1000 for t, v in fresh_volume.items())
    stock_g = float(metadata("weight").get("value"))
    metadata("prediction").set("value", str(seconds))
    metadata("weight").set("value", f"{stock_g + extra_g:.2f}")
    metadata("label_object_enabled").set("value", "false")
    for filament in plate.findall("filament"):
        t = int(filament.get("id"))
        vol = fresh_volume[t]
        for key, add in (("used_g", vol*density[t-1]/1000), ("used_m", vol/paths.AREA/1000)):
            filament.set(key, f"{float(filament.get(key)) + add:.2f}")
    for channel_key, factor in (("length [mm]", lambda i: 1/paths.AREA),
                                ("volume [cm^3]", lambda i: 1),  # Studio writes cubic millimetres under this label.
                                ("weight [g]", lambda i: density[i]/1000)):
        header = re.sub(r"(?m)^(; total filament " + re.escape(channel_key) + r" : )([\d.,]+)",
                        lambda m: m[1] + ",".join(f"{float(v)+fresh_volume[i+1]*factor(i):.2f}" for i,v in enumerate(m[2].split(","))), header)
    def duration_text(m):
        def parse(value):
            return sum(int(n) * {"h":3600, "m":60, "s":1}[unit] for n, unit in re.findall(r"(\d+)([hms])", value))
        overhead = max(0, parse(m[2]) - parse(m[1]))
        return f"; model printing time: {max(1, seconds-overhead)}s; total estimated time: {seconds}s"
    header = re.sub(r"(?m)^; model printing time: ([^;\n]+); total estimated time: ([^\n]+)", duration_text, header)
    gcode = re.sub(r"(?m)^M73 P(\d+) R(\d+)", lambda m: f"M73 P{m[1]} R{round(int(m[2])*seconds/plan['seconds'])}", header + body + footer)
    # Print-only 3MF opens directly in Preview. Re-slicing would discard the routing.
    model = ET.fromstring(files[MODEL])
    for name in ("build", "resources"):
        model.find(CORE + name)[:] = []
    config = ET.fromstring(files[CONFIG])
    for element in list(config):
        if element.tag != "plate":
            config.remove(element)
        else:
            for item in element.findall("model_instance"):
                element.remove(item)
    for key in list(files):
        if key.startswith("3D/Objects/") or key in ("3D/_rels/3dmodel.model.rels", "Metadata/cut_information.xml"):
            del files[key]
    files.update({MODEL: xml(model), CONFIG: xml(config), INFO: xml(info), BED: json.dumps(bed).encode(), GCODE: gcode.encode()})
    files[GCODE+".md5"] = hashlib.md5(files[GCODE]).hexdigest().upper().encode()
    return packed(files), dict(seconds=seconds, stockGrams=stock_g, grams=stock_g+extra_g, freshGrams=extra_g,
                               recovered=sum(t for t, _, _ in schedule), remaining=scheduled, deposited=emitted,
                               completed=min(count, math.floor((emitted+.001)/plan["capacity"])), started=actual_count)


def route(handler, step, data):
    server = handler.server
    with _cache_lock:
        if not hasattr(server, "clone_jobs"):
            server.clone_jobs = OrderedDict()
        jobs = server.clone_jobs
        job = jobs.get(data.get("id")) if isinstance(data.get("id"), str) else None
    if step == "analyze":
        require(not data.get("purge_plan") and data.get("slice_engine", "bambu") == "bambu",
                "Restore the stock Bambu Studio slice to measure its transition material.")
        require(slice_slot.acquire(blocking=False), "Another slice is running. Try again when it finishes.")
        try:
            project, name = server.build_design(data, preview=False)
            _, display, reports = slice_project_report(positioned(project, False), name)
            _, donor, _ = slice_project_report(positioned(project, True), name)
            plan = analyze(display, donor, reports)
        finally:
            slice_slot.release()
        key = secrets.token_urlsafe(16)
        with _cache_lock:
            jobs[key] = dict(plan=plan, display=display, donor=donor, name=name[:-4])
            while len(jobs) > 2:
                jobs.popitem(last=False)
        return handler.reply(200, {**plan, "id": key})
    require(job is not None, "This slice has expired. Run the analysis again.")
    if step == "verify":
        require(slice_slot.acquire(blocking=False), "Another slice is running. Try again when it finishes.")
        try:
            artifact, result = compile_plate(job["display"], job["donor"], job["plan"], data.get("count"), data.get("finish"))
        finally:
            slice_slot.release()
        ticket = secrets.token_urlsafe(16)
        with _cache_lock:
            job["export"] = (ticket, artifact)
        return handler.reply(200, {**result, "ticket": ticket})
    require(step in ("view", "download"), "Unknown clone operation.")
    with _cache_lock:
        export = job.get("export")
    require(export and export[0] == data.get("ticket"), "Verify this selection again before exporting.")
    if step == "view":
        index = data.get("receiver")
        require(type(index) is int and 1 <= index <= len(job["plan"]["slots"]), "Choose a receiver on this plate.")
        blob = receiver_view(export[1], job["plan"], index)
        return handler.reply(200, blob, "application/octet-stream")
    return handler.reply(200, export[1], "model/3mf", job["name"]+"-with-clones.gcode.3mf")


def receiver_view(artifact, plan, index):
    """Render the emitted receiver moves, including the actual active AMS tool."""
    def selected(source):
        # Deposition already handles modal positions, widths and relative E.
        yield b"M83\n"
        yield b"; Z_HEIGHT: 0.2\n"
        in_block = inside = False
        tool = b"T0"
        for row in source:
            if row.startswith(b"; LAB CLONE START"):
                in_block = True
            elif row.startswith(b"; LAB CLONE END"):
                in_block = inside = False
            elif in_block and row.startswith(b"; LAB RECEIVER "):
                inside = int(row.split()[-1]) == index
                if inside:
                    yield tool
            elif inside:
                yield row
            elif re.fullmatch(rb"T\d+\s*", row):
                tool = row
    with ZipFile(io.BytesIO(artifact)) as z, z.open(GCODE) as source:
        layers, bbox, roads, _ = deposition(selected(source), {c["id"]: c for c in plan["channels"]})
    top = max(roads[5::9])
    layers[-1]["z"] = top
    placement = [1,0,0, 0,1,0, 0,0,1, (bbox[0]+bbox[2])/2, (bbox[1]+bbox[3])/2, 0]
    meta = json.dumps(dict(layers=layers, placement=placement, bounds=bbox, channels=plan["channels"])).encode()
    meta += b" " * (-len(meta) % 4)
    if sys.byteorder != "little":
        roads.byteswap()
    return struct.pack("<I",len(meta)) + meta + roads.tobytes()
