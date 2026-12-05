"""Build Lab Studio's editable portrait models with Blender 5 in background mode.

blender -b -P tools/build_device_models.py
Coordinates in the drawing functions are millimetres. Front faces point toward -Y.
"""

import math
from pathlib import Path

import bpy
from mathutils import Vector

OUT = Path(__file__).resolve().parents[1] / "labstudio" / "static"
S = 0.001
parts = {}
materials = {}
group = "Printer"


def material(name, color, roughness=0.46, metal=0, alpha=1):
    rgb = [int(color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb]
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*linear, alpha)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    for key, value in {
        "Base Color": (*linear, 1),
        "Roughness": roughness,
        "Metallic": metal,
        "Alpha": alpha,
    }.items():
        shader.inputs[key].default_value = value
    if alpha < 1:
        mat.surface_render_method = "BLENDED"
    materials[name] = mat


def add(obj, finish, radius=0, smooth=False):
    obj.data.materials.append(materials[finish])
    if radius:
        mod = obj.modifiers.new("Edge radius", "BEVEL")
        mod.width, mod.segments = radius * S, 3
        mod.harden_normals = True
    if smooth or radius:
        for face in obj.data.polygons:
            face.use_smooth = True
        mod = obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
        mod.keep_sharp = True
    parts.setdefault(group, []).append(obj)
    return obj


def xyz(point):
    return tuple(v * S for v in point)


def box(point, size, finish, radius=0, pitch=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=xyz(point))
    obj = bpy.context.object
    for v in obj.data.vertices:
        for i in range(3):
            v.co[i] *= size[i] * S
    obj.rotation_euler.x = math.radians(pitch)
    return add(obj, finish, radius)


def tube(a, b, r, finish, sides=32):
    a, b = Vector(xyz(a)), Vector(xyz(b))
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=sides, radius=r * S, depth=(b - a).length, location=(a + b) / 2
    )
    obj = bpy.context.object
    obj.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    return add(obj, finish, smooth=True)


def prism(profile, x1, x2, finish, bevel=0):
    # The external cap of every extrusion faces +X, including the small badge facets.
    if (
        sum(a * d - c * b for (a, b), (c, d) in zip(profile, profile[1:] + profile[:1]))
        < 0
    ):
        profile = list(reversed(profile))
    n = len(profile)
    verts = [(x, y, z) for x in (x1, x2) for y, z in profile]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    faces += [(i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n)]
    mesh = bpy.data.meshes.new("Profile")
    mesh.from_pydata([xyz(v) for v in verts], [], faces)
    mesh.update()
    obj = bpy.data.objects.new("Profile", mesh)
    bpy.context.collection.objects.link(obj)
    return add(obj, finish, bevel)


def label(value, point, size, finish, side=False):
    bpy.ops.object.text_add(location=xyz(point))
    obj = bpy.context.object
    obj.data.body, obj.data.size, obj.data.align_x = value, size * S, "CENTER"
    obj.rotation_euler = (math.pi / 2, 0, math.pi / 2 if side else 0)
    bpy.ops.object.convert(target="MESH")
    add(bpy.context.object, finish)


def brand(x):
    # Separate facets follow the proportions of the side-panel badge.
    y, z = 0, 235
    for polygon in [
        [(-15, 24), (-2, 24), (-2, -1), (-15, -13)],
        [(1, 24), (14, 24), (14, 3), (1, 14)],
        [(1, 10), (14, -1), (14, -22), (1, -22)],
        [(-15, -18), (-2, -5), (-2, -22), (-15, -22)],
    ]:
        prism([(y + a, z + b) for a, b in polygon], x, x + 0.35, "Badge")
    label("Bambu Lab", (x + 0.65, y, z - 38), 12, "Badge", True)


def reel(slot, center, rear=False):
    global group
    group = slot
    x, y, z = center

    def disk(u, v, r, finish):
        if rear:
            tube((x, y + u, z), (x, y + v, z), r, finish, 64)
        else:
            tube((x + u, y, z), (x + v, y, z), r, finish, 64)

    # Winding and its closely spaced ribs share a named replaceable material.
    disk(-29, 29, 91, "Filament")
    for u in range(-27, 29, 4):
        disk(u, u + 0.7, 91.55, "Filament")
    disk(-32, -29, 99, "Carrier")
    disk(29, 32, 99, "Carrier")
    for end in (-1, 1):
        disk(end * 32, end * 32.8, 33, "Hub")
        disk(end * 32.9, end * 33.3, 20, "Rubber")
        for k in range(8):
            t = math.tau * k / 8
            a, b = math.sin(t) * 72, math.cos(t) * 72
            if rear:
                tube(
                    (x + a, y + end * 32, z + b),
                    (x + a, y + end * 32.6, z + b),
                    4,
                    "Hub",
                    12,
                )
            else:
                tube(
                    (x + end * 32, y + a, z + b),
                    (x + end * 32.6, y + a, z + b),
                    4,
                    "Hub",
                    12,
                )


def enclosure(model):
    global group
    group = "Printer"
    p2 = model == "P2S"
    w, d, h = (392, 406, 478) if p2 else (389, 389, 458)
    x, y = w / 2, d / 2
    skin = "Silver" if p2 else "Graphite"
    for xx in (-x + 22, x - 22):
        for yy in (-y + 25, y - 25):
            box((xx, yy, 5), (32, 35, 10), "Rubber", 3)
    box((0, 0, 16), (w - 7, d - 7, 20), "Frame", 5)
    # Side panels wrap around the chamber and have a carrying recess at the bottom.
    profile = (
        [
            (-y, 10),
            (-y + 125, 10),
            (-y + 138, 23),
            (-y + 208, 23),
            (-y + 220, 10),
            (y, 10),
            (y, h),
            (-y, h),
        ]
        if p2
        else [(-y, 10), (y, 10), (y, h), (-y, h)]
    )
    for sign in (-1, 1):
        prism(
            profile,
            min(sign * x, sign * (x - 9)),
            max(sign * x, sign * (x - 9)),
            skin,
            2.4,
        )
    brand(x + 0.25)
    box((0, y - 5, h / 2), (w - 13, 10, h - 21), "Frame", 3)
    box((0, 0, 27), (w - 20, d - 22, 13), "Inner", 3)
    box((0, y - 12, h * 0.49), (w - 27, 8, h * 0.78), "Inner", 1)
    # Chamber air intake, bed, three lead screws, twin carbon rods and toolhead.
    for sign in (-1, 1):
        for yy in (-y + 39, y - 38):
            tube((sign * (x - 28), yy, 38), (sign * (x - 28), yy, h - 34), 3.5, "Steel")
    for xx in (-117, 117):
        box((xx, 0, 128), (14, 241, 11), "Carriage", 2)
        box((xx, 100, 100), (13, 30, 60), "Slate", 3)
    for yy in (-18, 5):
        tube((-x + 19, yy, h - 100), (x - 19, yy, h - 100), 5, "Rod")
    box((-39, -6, h - 124), (59, 45, 58), "Carriage", 4)
    box((-39, -31, h - 122), (52, 9, 46), "Carriage", 3)
    tube((-39, -36, h - 119), (-39, -38, h - 119), 16, "Rubber")
    tube((-39, -39, h - 119), (-39, -40, h - 119), 6, "Hub")
    for i in range(8):
        t = i * math.pi / 4
        box(
            (-39 + 10 * math.cos(t), -40, h - 119 + 10 * math.sin(t)),
            (3, 1, 4),
            "Slate",
            0.5,
        )
    label("Bambu Lab", (-39, -36.2, h - 141), 5, "Badge")
    # PTFE guide and the segmented cable chain above the moving carriage.
    curve = [
        (-39, -6, h - 94),
        (-47, 4, h - 65),
        (-65, 28, h - 44),
        (-91, 63, h - 38),
        (-123, 105, h - 50),
        (-139, 142, h - 80),
    ]
    for a, b in zip(curve, curve[1:]):
        tube(a, b, 2.3, "PTFE", 12)
    for i in range(14):
        t = i / 13
        box(
            (-35 + 142 * t, 15 + 70 * t, h - 91 + 18 * math.sin(t * math.pi)),
            (11, 10, 9),
            "Rod",
            2,
        )
    box((-39, -10, h - 157), (12, 15, 13), "Steel", 2)
    box((0, -3, 138), (282, 278, 13), "Frame", 4)
    box((0, -3, 146), (271, 269, 3), "Build plate", 2)
    box((0, -139, 139), (190, 7, 8), "Steel", 2)
    # Rim of the chamber fan, blade grille and a strip light inside the enclosure.
    tube((-102, y - 18, h * 0.63), (-102, y - 22, h * 0.63), 42, "Gasket", 48)
    tube((-102, y - 23, h * 0.63), (-102, y - 24, h * 0.63), 32, "Rubber", 48)
    for i in range(7):
        zz = i * 7 - 21
        box(
            (-102, y - 25, h * 0.63 + zz),
            (2 * math.sqrt(34**2 - zz**2), 2, 2.5),
            "Slate",
            1,
        )
    box((-x + 13, -29, h - 79), (8, 131, 5), "LCD ink", 2)
    for n in range(12):
        box((2 + n * 10, y - 18, h * 0.64), (5, 4, 71), "Charcoal", 1)
    for sign in (-1, 1):
        box((sign * (x - 13), -y + 4, h / 2), (24, 16, h - 22), skin, 2)
    box((0, -y + 3, 28), (w - 9, 17, 38), skin, 2.8)
    box((0, -y + 2, h - 28), (w - 7, 20, 56), skin, 3)
    for sign in (-1, 1):
        box((sign * (x - 28), -y - 1, (h - 12) / 2), (11, 6, h - 95), "Gasket", 1.8)
    for zz in (53, h - 63):
        box((0, -y - 1, zz), (w - 49, 6, 10), "Gasket", 1.3)
    box((0, -y - 3, (h - 10) / 2), (w - 63, 3, h - 128), "Door glass", 1.5)
    for zz in (63, h - 73):
        box((-x + 29, -y - 4, zz), (7, 8, 13), "Steel", 1)
    box((x - 31, -y - 12, h * 0.49), (40, 14, 10), "Handle", 3.2)
    for yy in (-y + 12, y - 12):
        box((0, yy, h - 2), (w - 10, 24, 9), "Frame", 2.3)
    for xx in (-x + 14, x - 14):
        box((xx, 0, h - 2), (24, d - 20, 9), "Frame", 2.3)
    box((0, 0, h - 4), (w - 49, d - 50, 4), "Top glass", 2)
    box((0, -y + 46, h + 1), (41, 9, 6), "Gasket", 2)
    label("Bambu Lab   " + model, (x - 77, -y - 8.4, h - 33), 11, "Marking")
    if p2:
        box((-x + 82, -y - 14, h - 11), (112, 17, 70), "Gasket", 7, -10)
        box((-x + 82, -y - 24, h - 10), (100, 5, 59), "Display", 4, -10)
        # Actual screen hierarchy in miniature: a rail, a temperature plot and status.
        for i in range(4):
            box((-x + 42, -y - 28 - i * 1.5, h + 9 - i * 10), (4, 1, 3), "LCD ink", 1)
        for i, length in enumerate((35, 24, 17)):
            box((-x + 72, -y - 27 - i, h + 6 - i * 8), (length, 1, 2), "LCD ink", 0.5)
        box((-x + 109, -y - 29, h - 15), (21, 2, 14), "Screen teal", 2)
    else:
        box((-x + 86, -y - 10, h - 13), (114, 19, 43), "Gasket", 5, -10)
        box((-x + 71, -y - 21, h - 13), (67, 3, 29), "LCD", 2, -10)
        for i in range(3):
            box(
                (-x + 65, -y - 23 - i * 0.7, h - 7 - i * 6),
                (38 - i * 7, 1, 1.6),
                "LCD ink",
            )
        tube((-x + 122, -y - 20, h - 13), (-x + 122, -y - 23, h - 13), 11, "Slate")
        box((-x + 122, -y - 24, h - 13), (13, 2, 3), "Hub", 0.6)
        box((-x + 122, -y - 24, h - 13), (3, 2, 13), "Hub", 0.6)
    # Rear utilities and projecting spool holder. A loaded reel is a separate group.
    box((0, y + 4, h * 0.77), (93, 9, 66), "Slate", 4)
    for i in range(8):
        box((-34 + i * 10, y + 10, h * 0.77), (4, 3, 46), "Rubber", 1)
    box((-x + 54, y + 4, 71), (62, 10, 29), "Gasket", 3)
    box((-x + 55, y + 11, 71), (21, 3, 12), "Display", 1)
    box((60, y + 6, h * 0.57), (29, 11, 69), "Slate", 3)
    tube((60, y + 7, h * 0.55), (60, y + 91, h * 0.55), 11, "Handle")
    box((-x + 50, y + 4, h - 90), (50, 12, 70), "Graphite", 3)
    for xx in (-x + 41, -x + 58):
        tube((xx, y + 10, h - 77), (xx, y + 17, h - 77), 4, "Gasket", 16)
    for i in range(13):
        box((x - 70 + i % 5 * 7, y + 1, 64 + i // 5 * 8), (4, 3, 4), "Gasket", 1)
    box((-75, y + 6, h - 6), (70, 13, 17), "Rubber", 3)
    reel("rear", (60, y + 51, h * 0.55), True)
    return h + 6


def feeder(base):
    global group
    group = "AMS 2 Pro"
    z = base
    box((0, 8, z + 9), (353, 253, 16), "Gasket", 5)
    box((0, 8, z + 23), (372, 280, 26), "Frame", 6)
    # Open front shows four separate first-stage feeders behind a smoked window.
    for xx in (-181, 181):
        box((xx, 8, z + 66), (10, 277, 92), "Graphite", 4)
    box((0, 142, z + 67), (360, 10, 94), "Graphite", 3)
    box((0, -128, z + 67), (356, 4, 73), "AMS glass", 2)
    box((0, -129, z + 108), (365, 10, 8), "Slate", 2)
    label("AMS 2 Pro", (111, -132, z + 88), 10, "Marking")
    for i, xx in enumerate((-127.5, -42.5, 42.5, 127.5), 1):
        for yy in (-61, 69):
            tube((xx - 32, yy, z + 40), (xx + 32, yy, z + 40), 10, "Hub")
        box((xx, -99, z + 50), (44, 39, 48), "Slate", 6, -12)
        box((xx, -106, z + 79), (34, 30, 18), "Charcoal", 4, -12)
        box((xx, -110, z + 87), (17, 11, 6), "Amber", 2)
        tube((xx, -121, z + 68), (xx, -125, z + 68), 5, "Steel", 20)
        label(str(i), (xx, -120, z + 48), 10, "Marking")
        reel("ams" + str(i), (xx, 12, z + 119))
        group = "AMS 2 Pro"
    # Thermoformed barrel lid, separate end caps and retaining lips.
    arc = [
        (
            12 + 120 * math.cos(t * math.pi / 48),
            z + 108 + 118 * math.sin(t * math.pi / 48),
        )
        for t in range(49)
    ]
    shell = arc + [
        (12 + (y - 12) * 0.985, z + 108 + (zz - z - 108) * 0.985)
        for y, zz in reversed(arc)
    ]
    prism(shell, -175, 175, "AMS glass")
    for xx in (-177, 175):
        prism(arc, xx, xx + 2, "End cap")
        prism(shell, xx - 2, xx + 3, "Slate")
    for xx in (-98, 98):
        box((xx, -114, z + 113), (27, 14, 8), "Handle", 2)


def build(model):
    global group
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parts.clear()
    materials.clear()
    for args in [
        ("Silver", "777977"),
        ("Graphite", "494c4d"),
        ("Frame", "373a3a"),
        ("Slate", "505558"),
        ("Charcoal", "242728"),
        ("Inner", "292d2d"),
        ("Rubber", "1b1e1e"),
        ("Gasket", "252829"),
        ("Hub", "696d6c"),
        ("Rod", "4b5050", 0.25, 0.55),
        ("Steel", "adb3b4", 0.24, 0.68),
        ("Handle", "afb0ab", 0.32, 0.38),
        ("Badge", "292b2b"),
        ("Marking", "b6b8b3"),
        ("Carriage", "c2c4bd"),
        ("Build plate", "696451", 0.68, 0.33),
        ("PTFE", "d7d7cd"),
        ("Door glass", "233033", 0.1, 0.12, 0.33),
        ("Top glass", "344141", 0.14, 0.12, 0.54),
        ("AMS glass", "526066", 0.13, 0.17, 0.14),
        ("End cap", "3c4445", 0.22, 0.12, 0.58),
        ("Amber", "c07f40"),
        ("LCD", "607e8b"),
        ("LCD ink", "c3d4cd"),
        ("Display", "242c30", 0.2),
        ("Screen teal", "52756c"),
        ("Filament", "6795ad", 0.46),
        ("Carrier", "bebfb8"),
    ]:
        material(*args)
    if model == "ams-2-pro":
        feeder(0)
    else:
        enclosure(model)
    # Bake mesh transforms into metres so other clients can address parts by name
    # and draw the small GLBs directly, without a Blender runtime.
    for name, objects in parts.items():
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.convert(target="MESH")
        bpy.ops.object.join()
        obj = bpy.context.object
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        obj.name = name
    bpy.ops.export_scene.gltf(
        filepath=str(OUT / (model.lower() + ".glb")),
        export_format="GLB",
        export_texcoords=False,
        export_cameras=False,
        export_animations=False,
        export_yup=True,
        export_normals=True,
    )


for model in ("P1S", "P2S", "ams-2-pro"):
    build(model)
