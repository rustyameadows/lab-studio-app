"""Measure, place and schedule individually sliced reclaim objects on the P2S."""
import math
from collections import Counter
from itertools import chain, groupby
from operator import itemgetter

from .clone_paths import AREA, require


def recipes(store, request):
    from .design_geometry import STOCK_KEYS
    from .object_design import document
    from .store import Missing

    groups = request.get("receiver_set")
    if "receiver_preset" in request:
        require(request["receiver_preset"] == "court" and groups is None,
                "Choose a receiver set or the chess court preset.")
        from .reclaim_chess import court_receivers
        groups = court_receivers()
    require(isinstance(groups, list) and 1 <= len(groups) <= 12,
            "Choose between one and twelve receiver groups.")
    profile = {k: request[k] for k in ("print_profile_id", "print_profile_version", "standard_machine") if k in request}
    total = 0
    result = []
    for item in groups:
        require(isinstance(item, dict), "Choose a library form or saved design for each group.")
        count = item.get("count", 1)
        require(type(count) is int and 1 <= count <= 32 and total + count <= 32,
                "Choose up to 32 receiver pieces per plate.")
        total += count
        preferred = item.get("preferred_tool")
        require(preferred is None or type(preferred) is int and 1 <= preferred <= 64,
                "Choose an incoming filament from the display plate.")
        require(("design_id" in item) != ("form" in item), "Choose one form or saved design per receiver group.")
        if "design_id" in item:
            require(type(item["design_id"]) is int and item["design_id"] > 0, "Choose a saved receiver design.")
            with store.transaction(begin="BEGIN") as db:
                try:
                    doc = document(db, item["design_id"])
                except Missing as error:
                    raise ValueError("This saved receiver design is missing. Choose another design.") from error
            require(not {"width", "height"}.intersection(item), "Use the saved receiver's own dimensions.")
        else:
            form = item["form"]
            require(isinstance(form, str) and 0 < len(form) <= 128, "Choose a library receiver form.")
            if form in STOCK_KEYS:
                name = form.replace("-", " ").capitalize()
            else:
                with store.transaction(begin="BEGIN") as db:
                    row = db.execute("SELECT name FROM design_imports WHERE key=?", (form,)).fetchone()
                require(row is not None, "This receiver form is missing from the object library. Choose another form.")
                name = row[0]
            doc = dict(form=form, name=name, regions=[{}])
            doc.update({k: item[k] for k in ("width", "height") if k in item})
        result.append(({**doc, **profile, "layer":request.get("layer", .2)}, count, preferred))
    return result


def measured(path):
    from .clone_studio import footprint

    by_layer = Counter()
    for a, _, length, _, _ in path:
        by_layer[round(a[2], 6)] += length * AREA
    levels = sorted(by_layer)
    return dict(capacity=math.fsum(by_layer.values()), bounds=footprint(path), height=levels[-1], segmentCount=len(path),
                layerVolumes=[[z, by_layer[z]] for z in levels],
                layerStep=max(b-a for a, b in zip([0, *levels], levels)))


def layout(pieces, front, settings):
    from .clone_studio import BED_MARGIN, RECEIVER_GAP, receiver_layout

    offsets = [None] * len(pieces)
    # Shelf-pack by descending depth, keeping the same 6 mm part-to-part gap
    # and native head/rod clearance that the matched-clone planner validates.
    order = sorted(range(len(pieces)), key=lambda i: pieces[i]["bounds"][1]-pieces[i]["bounds"][3])
    x = y = BED_MARGIN
    used_height = 0.
    for index in order:
        piece = pieces[index]
        box = piece["bounds"]
        area = receiver_layout(box, piece["height"], front, settings, piece["layerStep"])
        if area["layoutReason"]:
            return {**area, "slots":[], "layoutReason":f'{piece["name"]}: {area["layoutReason"]}'}
        w, h = box[2] - box[0], box[3] - box[1]
        if x + w > 256 - BED_MARGIN + 1e-7:
            x, y, used_height = BED_MARGIN, y + used_height + RECEIVER_GAP, 0.
        if y + h > BED_MARGIN + area["usableDepth"] + 1e-7:
            return {**area, "slots":[], "layoutLimit":"depth",
                    "layoutReason":f'The selected pieces need at least {y+h-BED_MARGIN:.1f} mm of front depth with this layout; {area["usableDepth"]:.1f} mm is clear.'}
        offsets[index] = [x - box[0], y - box[1]]
        x += w + RECEIVER_GAP
        used_height = max(used_height, h)
    return {**area, "slots":offsets, "rows":0, "columns":0}


class LayerLedger:
    """Spend only on the lowest unfinished receiver layer. Pause exactly mid-road."""
    def __init__(self, pieces, mode):
        require(mode in ("balanced", "complementary"), "Choose a receiver allocation strategy.")
        self.mode = mode
        self.preferred = [p["preferred_tool"] for p in pieces]
        self.layers = {}
        for i, piece in enumerate(pieces):
            for z, capacity in piece["layerVolumes"]:
                self.layers.setdefault(z, {})[i] = capacity
        self.levels = iter(sorted(self.layers))
        self.z = next(self.levels, None)

    def spend(self, budget, preferred):
        while budget > 1e-8:
            if self.z is None:
                require(budget < 1e-5, "Requested extrusion exceeds the measured receiver toolpaths.")
                return
            remaining = self.layers[self.z]
            ids = [i for i in remaining if preferred is not None and self.preferred[i] == preferred] or list(remaining)
            group_room = math.fsum(remaining[i] for i in ids)
            take = min(budget, group_room)
            for i in ids:
                amount = remaining[i] if take == group_room else take * remaining[i] / group_room
                remaining[i] -= amount
                if remaining[i] <= 1e-10:
                    del remaining[i]
                yield i, self.z, amount
            budget -= take
            if not remaining:
                self.z = next(self.levels, None)

    def route(self, event, take, fresh=0):
        if self.mode == "balanced":
            yield from self.spend(take+fresh, None)
        else:
            half = take/2
            spends = chain(self.spend(half, event["from"]), self.spend(take-half, event["to"]),
                           self.spend(fresh, event["to"]))
            # Both sides of the color change can land on the same last eligible
            # piece. Keep a continuous road in that case instead of retracting.
            for (i, z), group in groupby(spends, itemgetter(0, 1)):
                yield i, z, math.fsum(amount for _, _, amount in group)
