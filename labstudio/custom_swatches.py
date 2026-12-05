"""Import millimetre STL geometry for a studio's reusable swatch shapes."""

import base64
import hashlib
import math
import re
import struct

MAX_FILE = 2 * 1024 * 1024
FACET = struct.Struct("<12fH")
MAX_FACES = (MAX_FILE - 84) // FACET.size
CUSTOM_ID = re.compile(r"custom-[a-f0-9]{24}")


def is_custom(style):
    return isinstance(style, str) and CUSTOM_ID.fullmatch(style) is not None


def filename_stem(model):
    return re.sub(r"[^A-Za-z0-9_-]+", "-", model["name"]).strip("-") or model["id"]


def mesh_faces(mesh):
    for values in FACET.iter_unpack(memoryview(mesh)[84:]):
        yield values[3:6], values[6:9], values[9:12]


def ascii_faces(raw):
    # Solid names are free text. Within each solid the facet grammar is fixed.
    solid = False
    facet = []
    phase = 0
    for line in raw.decode("ascii").splitlines():
        words = line.lower().split()
        if not words:
            continue
        if not solid and words[0] == "solid":
            solid = True
        elif solid and phase == 0 and words[0] == "endsolid":
            solid = False
        elif solid and phase == 0 and words[:2] == ["facet", "normal"] and len(words) == 5:
            phase = 1
        elif phase == 1 and words == ["outer", "loop"]:
            phase = 2
        elif phase in (2, 3, 4) and words[0] == "vertex" and len(words) == 4:
            facet.append(tuple(map(float, words[1:])))
            phase += 1
        elif phase == 5 and words == ["endloop"]:
            phase = 6
        elif phase == 6 and words == ["endfacet"]:
            yield facet
            facet, phase = [], 0
        else:
            raise ValueError
    if solid or phase:
        raise ValueError


def import_stl(data, *, preserve_position=False):
    from .swatches import binary_stl

    name, encoded = data.get("name"), data.get("stl_base64")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100 or not name.strip().isprintable():
        raise ValueError("Give the swatch a name of up to 100 characters.")
    name = name.strip()
    if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_FILE + 2) // 3):
        raise ValueError("Choose an STL up to 2 MiB.")
    try:
        raw = base64.b64decode(encoded, validate=True)
        if not 0 < len(raw) <= MAX_FILE:
            raise ValueError
        count = struct.unpack_from("<I", raw, 80)[0] if len(raw) >= 84 else 0
        source = mesh_faces(raw) if 84 + count * FACET.size == len(raw) else ascii_faces(raw)
        faces = []
        low, high = [math.inf] * 3, [-math.inf] * 3
        for face in source:
            if len(faces) == MAX_FACES:
                raise ValueError
            for point in face:
                for axis, value in enumerate(point):
                    if not math.isfinite(value) or abs(value) > 1e7:
                        raise ValueError
                    low[axis] = min(low[axis], value)
                    high[axis] = max(high[axis], value)
            faces.append(face)
        dimensions = [hi - lo for hi, lo in zip(high, low)]
        if not faces or min(dimensions) <= 0:
            raise ValueError
        # Keep scale and orientation. Bed placement, normals and material attributes
        # are canonical so the preview, slicer and comparison plate agree.
        mesh = binary_stl(faces) if preserve_position else binary_stl(faces, transform=lambda x, y, z: (x - low[0], y - low[1], z - low[2]))
    except (ValueError, ZeroDivisionError, OverflowError, struct.error):
        raise ValueError("Choose a valid, three-dimensional binary or ASCII STL in millimeters.") from None
    digest = hashlib.sha256(name.encode() + b"\0" + mesh).hexdigest()[:24]
    return ("custom-" + digest, name, *dimensions, mesh)


def validate_areas(areas, size):
    if not isinstance(areas, dict) or any(key not in ("front","back") for key in areas):
        raise ValueError("mark_areas accepts front and back rectangles.")
    for rect in areas.values():
        if (not isinstance(rect,list) or len(rect)!=4
                or any(type(n) not in (int,float) or not math.isfinite(n) for n in rect)):
            raise ValueError("Use [x, y, width, height] in millimeters for each marking area.")
        x,y,w,h = rect
        if min(x,y)<0 or w<8 or h<3 or x+w>size[0]+1e-5 or y+h>size[1]+1e-5:
            raise ValueError("Marking areas must fit the swatch and measure at least 8 × 3 mm.")
    return areas


def template_areas(template):
    if (not isinstance(template,dict) or set(template) != {"version","mark_areas"}
            or type(template["version"]) is not int or template["version"] != 1):
        raise ValueError("Use a version 1 .swatch.json file with version and mark_areas.")
    return template["mark_areas"]
