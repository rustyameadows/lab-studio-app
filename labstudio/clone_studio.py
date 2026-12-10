"""Analyze native slices, allocate transition material and package a print-only plate."""

import hashlib
import io
import json
import math
import re
import secrets
import struct
import sys
import tempfile
from collections import Counter, OrderedDict
from threading import Lock
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from . import clone_paths as paths
from . import clone_receivers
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


def packed(files, gcode_chunks=None):
    out = io.BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED, compresslevel=3) as z:
        for name, data in files.items():
            z.writestr(name, data)
        if gcode_chunks is not None:
            checksum = hashlib.md5()
            with z.open(GCODE, "w") as member:
                for chunk in gcode_chunks:
                    member.write(chunk)
                    checksum.update(chunk)
            z.writestr(GCODE+".md5", checksum.hexdigest().upper())
    return out.getvalue()


def xml(node):
    return ET.tostring(node, encoding="utf-8", xml_declaration=True)


def positioned(project, receiver, rear_shift=0):
    files = members(project)
    require(SETTINGS in files, "Choose a Bambu P2S print profile to calculate reclaim.")
    settings = json.loads(files[SETTINGS])
    require(settings.get("printer_model") == "Bambu Lab P2S" and settings.get("nozzle_diameter") == ["0.4"]
            and set(settings.get("filament_type", [])) == {"PLA"} and (receiver or settings.get("enable_prime_tower") == "1")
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
    transform[9:11] = ["100", str(162 + rear_shift)]
    item.set("transform", " ".join(transform))
    settings.update(wipe_tower_x=["175"], wipe_tower_y=[str(156 + rear_shift)])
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
    box = [math.inf, math.inf, -math.inf, -math.inf]
    for a, b, _, _, style in path:
        radius = max(.5, style[1] / 2)
        box = [min(box[0], a[0]-radius, b[0]-radius), min(box[1], a[1]-radius, b[1]-radius),
               max(box[2], a[0]+radius, b[0]+radius), max(box[3], a[1]+radius, b[1]+radius)]
    return box


BED_MARGIN = 8.
RECEIVER_GAP = 6.
REAR_LIMIT = 230.  # Leave the rear service area free when moving the display and tower.


def native_front(lines, move):
    """Frontmost explicit native XY travel after the first receiver excursion."""
    x, y = move.start[:2]
    front = y
    for raw in lines[move.line:]:
        words = raw.partition(";")[0].split()
        if not words or words[0] not in ("G0","G1","G2","G3"):
            continue
        values = {k:float(v) for k,v in paths.WORD.findall(" ".join(words[1:]))}
        nx, ny = values.get("X", x), values.get("Y", y)
        front = min(front, ny)
        if words[0] in ("G2","G3") and ("I" in values or "J" in values):
            cx, cy = x + values.get("I", 0), y + values.get("J", 0)
            a, b = math.atan2(y-cy, x-cx), math.atan2(ny-cy, nx-cx)
            direction = -1 if words[0] == "G2" else 1
            sweep = ((b-a)*direction) % math.tau or math.tau
            if ((-math.pi/2-a)*direction) % math.tau <= sweep:
                front = min(front, cy-math.hypot(x-cx,y-cy))
        x, y = nx, ny
    return front


def receiver_layout(box, height, front, settings, layer_step):
    gap = max(float(settings[k]) for k in ("extruder_clearance_max_radius", "extruder_clearance_dist_to_rod")) + BED_MARGIN
    limit = min(float(settings[k]) for k in ("extruder_clearance_height_to_lid","printable_height"))
    low_clearance = min(float(settings[k]) for k in ("extruder_clearance_height_to_rod","nozzle_height"))
    width, depth = box[2]-box[0], box[3]-box[1]
    usable_depth = max(0., min(256-BED_MARGIN, front-gap) - BED_MARGIN)
    columns = math.floor((256 - 2*BED_MARGIN + RECEIVER_GAP) / (width + RECEIVER_GAP))
    rows = math.floor((usable_depth + RECEIVER_GAP) / (depth + RECEIVER_GAP))
    layout_limit = None
    reason = ""
    if height + 2 >= limit:
        layout_limit = "height"
        reason = f"The {height:g} mm clone plus its 2 mm travel lift reaches the {limit:g} mm vertical clearance limit."
    elif layer_step + 2 >= low_clearance:
        layout_limit = "layer_step"
        reason = "This receiver has a layer step too high for the grouped travel clearance."
    elif not columns:
        layout_limit = "width"
        reason = f"The clone is {width:.1f} mm wide. The receiver area is {256-2*BED_MARGIN:g} mm wide."
    elif not rows:
        layout_limit = "depth"
        reason = f"The front area has {usable_depth:.1f} mm of usable depth. Each clone needs a {width:.1f} × {depth:.1f} mm footprint."
    slots = [] if reason else [
        (BED_MARGIN + col*(width+RECEIVER_GAP) - box[0], BED_MARGIN + row*(depth+RECEIVER_GAP) - box[1])
        for row in range(rows) for col in range(columns)]
    return dict(slots=slots, clearance=gap, receiverGap=RECEIVER_GAP, rows=rows if slots else 0,
                columns=columns if slots else 0, usableDepth=usable_depth, layoutLimit=layout_limit, layoutReason=reason)


def display_analysis(display, reports):
    meta = preview_plate(display, "P2S", reports, report_only=True)
    files = members(display)
    settings = json.loads(files[SETTINGS])
    plate = json.loads(files[BED])
    events = [{**change, "layer": layer["layer"], "z": layer["z"], "volume": change["flush_mm"] * paths.AREA}
              for layer in meta["layers"] for change in layer["changes"]]
    total = sum(e["volume"] for e in events)
    min_back = min([meta["bounds"][1]] + [o["bbox"][1] for o in plate["bbox_objects"]])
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
        swaps = paths.swaps(lines, events)
        elapsed = None
        previous = 0
        for event, (start, _, _, _) in zip(events, swaps, strict=True):
            for index in range(previous, start):
                line = lines[index]
                if line.startswith("M73 P") and (match := re.match(r"M73 P\d+ R(\d+)", line)):
                    elapsed = max(0, meta["seconds"] - 60*int(match[1]))
            event["stockElapsedSeconds"] = elapsed
            previous = start
        min_back = min(min_back, native_front(lines, swaps[0][2]))
    rear = max([y1] + [o["bbox"][3] for o in plate["bbox_objects"]])
    data = dict(events=events, channels=meta["channels"], available=total,
                layers=meta["layer_count"], stockHeight=meta["height_mm"], seconds=meta["seconds"], use=meta["breakdown"]["use"],
                objects=plate["bbox_objects"], rear=rear, travelCeiling=float(settings["printable_height"]), density=list(map(float, settings["filament_density"])))
    return data, min_back, settings


def check_support_free(reports, name):
    warning = reports.get(1, {}).get("warning_message") or ""
    if re.search(r"float|support", warning, re.I):
        raise ValueError(f"{name} needs a support-free toolpath. Bambu Studio reports: {warning}")


def check_receiver_report(reports, name):
    check_support_free(reports, name)
    require(reports.get(1, {}).get("filament_change_times", 0) == 0, f"{name} still requires a tool change after slicing.")


def donor_path(donor):
    with ZipFile(io.BytesIO(donor)) as z:
        return paths.receiver_path(z.read(GCODE).decode())


def analyze(display, donor, reports):
    data, front, settings = display_analysis(display, reports)
    shape = clone_receivers.measured(donor_path(donor))
    layout = receiver_layout(shape["bounds"], shape["height"], front, settings, shape["layerStep"])
    return dict(**data, **layout, bounds=shape["bounds"], height=shape["height"], capacity=shape["capacity"],
                full=math.floor(data["available"] / shape["capacity"]))


def mixed_analysis(display, reports, groups, mode, *, preset=False):
    data, front, settings = display_analysis(display, reports)
    tools = [int(channel["id"]) for channel in data["channels"]]
    require(bool(tools), "This plate has no printable filament channels.")
    pieces = []
    for group, (shape, count, preferred) in enumerate(groups):
        tool = preferred if preferred is not None else tools[group % len(tools)]
        if preset and preferred is not None:
            tool = tools[(preferred-1) % len(tools)]
        require(tool in tools, f"Preferred filament {tool} is missing from the display slice.")
        for i in range(count):
            name = shape["name"] + (f" {i+1}" if count > 1 else "")
            pieces.append({**shape, "name":name, "preferred_tool":tool, "group":group})
    layout = clone_receivers.layout(pieces, front, settings)
    for piece, offset in zip(pieces, layout["slots"]):
        piece["offset"] = offset
    ledger = clone_receivers.LayerLedger(pieces, mode)
    total = math.fsum(p["capacity"] for p in pieces)
    room = total
    assigned = [0.] * len(pieces)
    for event in data["events"]:
        take = min(room, event["volume"])
        shares = [0.] * len(pieces)
        z_range = []
        for i, z, volume in ledger.route(event, take):
            if not z_range:
                z_range = [z, z]
            z_range[1] = z
            shares[i] += volume
            assigned[i] += volume
        event["shares"] = shares
        event["receiverZRange"] = z_range
        room -= take
    return dict(**data, **layout, receivers=pieces, allocation=mode, totalCapacity=total,
                capacity=total/len(pieces), bounds=pieces[0]["bounds"], height=max(p["height"] for p in pieces),
                full=sum(abs(v-p["capacity"]) < .001 for v,p in zip(assigned,pieces)))


def allocation(plan, count, finish):
    require(type(count) is int and 1 <= count <= len(plan["slots"]), "Choose a clone count that fits on this plate.")
    require(type(finish) is bool, "Choose a completion policy.")
    require(plan["available"] > 0, "There is no color-change purge to route on this plate.")
    if "receivers" in plan:
        require(count == len(plan["receivers"]), "Verify the complete receiver set shown on the plate.")
    left = plan.get("totalCapacity", count * plan["capacity"])
    entries = []
    last = max(i for i, e in enumerate(plan["events"]) if e["volume"] > 0)
    for index, event in enumerate(plan["events"]):
        take = min(left, event["volume"])
        left -= take
        fresh = left if index == last and finish else 0.
        left -= fresh
        entries.append((take, fresh, event["volume"] - take))
    return entries


def comparison_options(plan):
    """At most two policies use the same native display and donor slices."""
    if not plan["slots"] or plan["available"] <= 0 or plan["capacity"] <= 0:
        return []
    if "receivers" in plan:
        count = len(plan["receivers"])
        options = [dict(count=count, finish=False)]
        if plan["available"] + .001 < plan["totalCapacity"]:
            options.append(dict(count=count, finish=True))
        return options
    count = min(len(plan["slots"]), math.ceil(plan["available"] / plan["capacity"]))
    options = [dict(count=1, finish=False)]
    if count > 1:
        options.append(dict(count=count, finish=False))
    elif plan["available"] + .001 < plan["capacity"]:
        options.append(dict(count=1, finish=True))
    return options


def compare_option(job, index):
    plan = job["plan"]
    choices = comparison_options(plan)
    require(type(index) is int and 0 <= index < len(choices), "Choose a strategy measured for this plate.")
    cached = job.setdefault("comparisons", {})
    if index in cached:
        return cached[index]
    require(slice_slot.acquire(blocking=False), "Another slice is running. Try again when it finishes.")
    try:
        choice = choices[index]
        # The same compiler checks clearance, deposition and packaging as the
        # download path. Discard its job bytes; choosing a plan is a separate action.
        _, metrics = compile_plate(job["display"], job["donor"], plan, **choice)
        cached[index] = dict(**choice, **metrics, changes=len(plan["events"]),
                             netGrams=metrics["grams"] - metrics["stockGrams"],
                             deltaSeconds=metrics["seconds"] - plan["seconds"])
        return cached[index]
    finally:
        slice_slot.release()


def extend_probe(gcode, box):
    def enlarged(m):
        x, y, w, h = map(float, m.groups()[1:])
        a, b = min(x, box[0]), min(y, box[1])
        return f"G29 {m[1]} X{a:.4f} Y{b:.4f} I{max(x+w, box[2])-a:.4f} J{max(y+h, box[3])-b:.4f}"
    gcode, n = re.subn(r"(?m)^[ \t]*G29 (A[12]) X([.\d]+) Y([.\d]+) I([.\d]+) J([.\d]+)", enlarged, gcode)
    require(n == 2, "The P2S bed-leveling area could not be extended to the receivers.")
    return gcode


def receiver_park(footer, donor, height, ceiling):
    """Use the receiver's native shutdown lifts while retaining display end code."""
    with ZipFile(io.BytesIO(donor)) as z:
        tail = z.read(GCODE).decode().partition("; MACHINE_END_GCODE_START")[2]

    # Match the P2S absolute-coordinate end sequence, including the relative
    # order of its opaque park operations. An unknown move can change what Z
    # means or park before lifting; only a recognized end sequence is replayed.
    signature = ["G92 E0", "G90", "G1 Z@ F900", "G150.3", "G90", "G1 Z@ F900",
                 "T65535", "G150.1 F8000", "G150.3", "G1 Z@ F600", "G1 Z@"]
    lift = re.compile(r"(?m)^([ \t]*G1 Z)([0-9.]+)(?=[ \t;]|$)")
    for source in (footer, tail):
        commands = [row.partition(";")[0].strip() for row in lift.sub(r"\g<1>@", source).splitlines()]
        require([cmd for cmd in commands if cmd.startswith(("G", "T"))] == signature,
                "A taller receiver needs the standard absolute P2S shutdown park sequence.")

    targets = [float(m[2]) for m in lift.finditer(tail)]
    require(all(height < z <= ceiling for z in targets),
            "The native receiver shutdown lifts cannot clear the finished plate within the printer's Z limit.")
    # A partially built receiver may park at its full native height. Preserve
    # the final pair of moves as emitted, including their deliberate lowering.
    values = iter(targets)
    return lift.sub(lambda m: f"{m[1]}{next(values):g}", footer)


def compile_plate(display, donor, plan, count, finish):
    # A tray of detailed clones can add millions of moves. Stage the routed
    # body on disk and compress it in chunks once its print time is known.
    with tempfile.TemporaryFile() as body:
        return write_plate(display, donor, plan, count, finish, body)


def write_plate(display, donor, plan, count, finish, body):
    schedule = allocation(plan, count, finish)
    files = members(display)
    original = files.pop(GCODE).decode()
    files.pop(GCODE+".md5", None)
    header, lines, footer = paths.blocks(original)
    offsets = plan["slots"][:count]
    pieces = plan.get("receivers")
    if pieces:
        cursor = paths.MixedCursor([donor_path(blob) for blob in donor], pieces, plan["allocation"])
    else:
        cursor = paths.Cursor(donor_path(donor), offsets)
    cursor.travel_ceiling = plan["travelCeiling"]
    amounts = [Counter() for _ in offsets]
    previous = 0
    emitted = virtual = 0.
    require(sum("; VFLUSH_START" in line for line in lines) == len(schedule),
            "This plate contains flush instructions outside its scheduled changes.")
    fresh_volume = Counter()
    seconds_removed = 0.
    for (start, end, resume, macro), event, (take, fresh, remaining) in zip(
            paths.swaps(lines, plan["events"]), plan["events"], schedule, strict=True):
        routed = take + fresh
        replacement = paths.remaining_flush(macro, remaining) if routed > .000001 else macro
        virtual += sum(float(n) * paths.AREA for block in paths.VIRTUAL.findall(replacement)
                       for n, _ in paths.VFEED.findall(block))
        if routed <= .000001:
            continue
        body.write("".join(lines[previous:start]).encode())
        body.write(replacement.encode())
        body.write("".join(lines[end:resume.line]).encode())
        per_receiver = Counter()
        sections = cursor.sections(event, take, fresh, resume) if pieces else cursor.sections(routed, resume)
        for slot, section in sections:
            body.write(section.encode())
            if slot:
                per_receiver[slot] += sum(float(n) * paths.AREA for n in
                                          re.findall(r"^G1 X[^\n]* E([.\d]+) F", section, re.M))
        for i, by_tool in enumerate(amounts):
            actual = per_receiver.get(i+1, 0.)
            if pieces:
                expected = pieces[i]["capacity"] - sum(by_tool.values()) if fresh else event["shares"][i]
            else:
                expected = routed / count
            require(abs(actual - expected) < .01, "A receiver differs from its scheduled transition allocation.")
            if actual:
                by_tool[event["to"]] += actual
        deposited = sum(per_receiver.values())
        require(abs(deposited - routed) < .01
                and all(abs(float(m[2]) * paths.AREA - remaining) < .005 for m in paths.LENGTH.findall(replacement)),
                "A generated tool change differs from its receiver or chute allocation.")
        emitted += deposited
        previous = resume.line
        fresh_volume[event["to"]] += fresh
        rate = float(re.search(r"^M620\.10 A1 F([.\d]+)", macro, re.M)[1])
        seconds_removed += take / paths.AREA / (rate / 60)
    total = sum(t + f for t, f, _ in schedule)
    require(abs(total - cursor.deposited) < .01, "Receiver deposition failed material verification.")
    body.write("".join(lines[previous:]).encode())
    scheduled = sum(r for _, _, r in schedule)
    require(abs(virtual - scheduled) < max(.03, len(schedule) * .002), "Chute volume failed verification.")
    require(abs(emitted - total) < .05, "Exported extrusion differs from the planned volume.")
    started_ids = [i+1 for i, by_tool in enumerate(amounts) if by_tool]
    bed = json.loads(files[BED])
    allbox = list(bed["bbox_all"])
    for n in started_ids:
        dx, dy = offsets[n-1]
        part = pieces[n-1] if pieces else plan
        b = [val + shift for val, shift in zip(part["bounds"], (dx, dy, dx, dy))]
        bed["bbox_objects"].append(dict(name=part.get("name", f"Transition clone {n}"), id=8000+n, bbox=b,
                                        area=(b[2]-b[0])*(b[3]-b[1]), layer_height=part.get("layerStep", plan["height"]/plan["layers"])))
        allbox = [min(b[0], allbox[0]), min(b[1], allbox[1]), max(b[2], allbox[2]), max(b[3], allbox[3])]
    bed["bbox_all"] = allbox
    header = extend_probe(header, allbox)
    if cursor.max_z > plan["stockHeight"] + .0001:
        if pieces:
            tallest = max(range(count), key=lambda i: cursor.cursors[i].max_z)
            park_source = donor[pieces[tallest]["group"]]
        else:
            park_source = donor
        footer = receiver_park(footer, park_source, cursor.max_z, plan["travelCeiling"])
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
    def gcode_chunks():
        def progress(chunk):
            return re.sub(rb"(?m)^M73 P(\d+) R(\d+)", lambda m: b"M73 P"+m[1]+b" R"+
                          str(round(int(m[2])*seconds/plan["seconds"])).encode(), chunk)
        yield progress(header.encode())
        body.seek(0)
        while lines := body.readlines(1024 * 1024):
            yield progress(b"".join(lines))
        yield progress(footer.encode())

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
    files.update({MODEL: xml(model), CONFIG: xml(config), INFO: xml(info), BED: json.dumps(bed).encode()})
    if pieces:
        results = [dict(id=i+1, name=piece["name"], capacity=piece["capacity"], byTool=dict(by_tool),
                        deposited=sum(by_tool.values()), lastZ=reader.max_z, complete=reader.index == len(reader.path))
                   for i, (piece, by_tool, reader) in enumerate(zip(pieces, amounts, cursor.cursors))]
        complete = sum(piece["complete"] for piece in results)
    else:
        results = []
        complete = count if cursor.index == len(cursor.path) else 0
    return packed(files, gcode_chunks()), dict(seconds=seconds, stockGrams=stock_g, grams=stock_g+extra_g, freshGrams=extra_g,
                               recovered=sum(t for t, _, _ in schedule), remaining=scheduled, deposited=emitted,
                               completed=complete, started=len(started_ids), receiverIds=started_ids, pieces=results)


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
            check_support_free(reports, data.get("name") or "Display")
            mixed = "receiver_set" in data or "receiver_preset" in data
            if mixed:
                mode = data.get("allocation", "balanced")
                require(mode in ("balanced", "complementary"), "Choose a receiver allocation strategy.")
                donor, groups = [], []
                distinct_segments = 0
                for doc, count, preferred in clone_receivers.recipes(server.store, data):
                    source, label = server.build_design(doc, preview=False, reclaim_receiver=True)
                    _, sliced, receiver_reports = slice_project_report(positioned(source, True), label)
                    check_receiver_report(receiver_reports, doc["name"])
                    measure = clone_receivers.measured(donor_path(sliced))
                    distinct_segments += measure["segmentCount"]
                    require(distinct_segments <= 640000, "The combined receiver geometry exceeds the native path limit.")
                    groups.append(({**measure, "name":doc["name"], "form":doc["form"]}, count, preferred))
                    donor.append(sliced)
                def measure_display(blob, stats):
                    return mixed_analysis(blob, stats, groups, mode, preset="receiver_preset" in data)
            else:
                _, donor, receiver_reports = slice_project_report(positioned(project, True), name)
                check_receiver_report(receiver_reports, "Matching receiver")
                def measure_display(blob, stats):
                    return analyze(blob, donor, stats)
            plan = measure_display(display, reports)
            # Make a second native slice only when relocating the display could
            # gain another row (copies) or fit a rejected mixed set.
            shift = math.floor(REAR_LIMIT - plan["rear"])
            depth = plan["bounds"][3] - plan["bounds"][1]
            next_row = (plan["rows"] + 1)*depth + plan["rows"]*RECEIVER_GAP
            try_rear = plan["layoutLimit"] == "depth" if mixed else (
                plan["layoutLimit"] in (None, "depth") and plan["usableDepth"]+shift >= next_row)
            if plan["available"] > 0 and shift > 0 and try_rear:
                try:
                    _, placed, report = slice_project_report(positioned(project, False, shift), name)
                    check_support_free(report, data.get("name") or "Display")
                    candidate = measure_display(placed, report)
                except ValueError:
                    candidate = None
                if candidate and len(candidate["slots"]) > len(plan["slots"]):
                    plan, display = candidate, placed
        finally:
            slice_slot.release()
        key = secrets.token_urlsafe(16)
        with _cache_lock:
            jobs[key] = dict(plan=plan, display=display, donor=donor, name=name[:-4])
            while len(jobs) > 2:
                jobs.popitem(last=False)
        public = {**plan, "id":key, "comparison_options":comparison_options(plan)}
        if mixed:
            public["receivers"] = [{k:v for k,v in p.items() if k != "layerVolumes"} for p in plan["receivers"]]
        return handler.reply(200, public)
    require(job is not None, "This slice has expired. Run the analysis again.")
    if step == "compare":
        return handler.reply(200, compare_option(job, data.get("option")))
    if step == "verify":
        require(slice_slot.acquire(blocking=False), "Another slice is running. Try again when it finishes.")
        try:
            artifact, result = compile_plate(job["display"], job["donor"], job["plan"], data.get("count"), data.get("finish"))
        finally:
            slice_slot.release()
        ticket = secrets.token_urlsafe(16)
        with _cache_lock:
            job["export"] = (ticket, artifact, result["receiverIds"])
        return handler.reply(200, {**result, "ticket": ticket})
    require(step in ("view", "download"), "Unknown clone operation.")
    with _cache_lock:
        export = job.get("export")
    require(export and export[0] == data.get("ticket"), "Verify this selection again before exporting.")
    if step == "view":
        index = data.get("receiver")
        require(type(index) is int and index in export[2], "Choose a receiver on this plate.")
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
