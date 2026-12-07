"""One per-filament design used for individual meshes, kits, batches and plates."""

from dataclasses import dataclass

from .custom_swatches import filename_stem, mesh_faces
from .marking_mesh import marked_faces, marking_box
from .markings import (
    BOXES,
    Inscription,
    CHANNEL_MARGIN,
    channel_text_box,
    inscription,
    marking_placement,
)
from .swatches import BASE, CONFIGS, RELIEF, binary_stl, join_stls, swatch_faces


@dataclass
class SwatchDesign:
    style: str
    custom: dict | None
    mark: str | Inscription
    sticker: bool
    face: str
    relief: str

    @property
    def name(self):
        return self.custom["name"] if self.custom else self.style.title()

    @property
    def stem(self):
        return filename_stem(self.custom) if self.custom else self.style

    @property
    def size(self):
        if self.custom:
            return self.custom["width"], self.custom["depth"], self.custom["thickness"]
        return (*CONFIGS[self.style], BASE)

    @property
    def raised(self):
        return bool(self.mark) and self.relief == "raised"

    def faces(self, part="whole"):
        """Print coordinates: front up, with the lowest point on the build plate."""
        faces = self._faces_from_lettered_side(part)
        if self.face == "front" or not self.mark:
            return faces

        # The lettering kernel works face-up so glyphs are readable from that
        # side. Restore the authored orientation for every part of the assembly.
        width, _, thickness = self.size
        top = thickness + (RELIEF if self.raised else 0)
        return (tuple((width - x, y, top - z) for x, y, z in f) for f in faces)

    def _faces_from_lettered_side(self, part):
        if not self.custom and (
            not self.mark or (self.face, self.relief) == ("front", "raised")
        ):
            return swatch_faces(self.style, self.mark, self.sticker, part)
        mesh = (
            self.custom["mesh"]
            if self.custom
            else binary_stl(
                swatch_faces(
                    self.style,
                    self.mark if self.face == "front" else "",
                    self.sticker,
                    "body",
                )
            )
        )
        if not self.mark:
            return mesh_faces(mesh)
        return marked_faces(mesh, self.mark, self.face, self.relief, part)

    def preview(self, body=0, text=0, transform=None, shade_recess=False):
        width, _, thickness = self.size
        back = self.face == "back"
        face_z = 0 if back else thickness
        if text and self.mark and self.relief == "recessed":
            # The body already has the pocket. Only the flush caps of the
            # inlay are visible from the selected side.
            caps = (
                f
                for f in self.faces("text")
                if all(abs(z - face_z) < 1e-5 for _, _, z in f)
            )
            return join_stls(
                [
                    binary_stl(self.faces("body"), body, transform),
                    binary_stl(caps, text, transform),
                ]
            )

        color = body
        if text and self.raised:

            def color(f):
                if back:
                    return text if any(z < RELIEF - 1e-5 for _, _, z in f) else body
                return text if any(z > thickness + 1e-5 for _, _, z in f) else body

        if shade_recess and isinstance(self.mark, Inscription) and self.mark:
            # Facet colors here affect only the preview. A little ambient shade
            # keeps the floor of a narrow engraving legible in a single filament.
            mark = self.mark
            right = mark.left + (max(map(len, mark.lines)) * 4 - 1) * mark.pixel
            top = mark.bottom + ((len(mark.lines) - 1) * 7 + 5.5) * mark.pixel

            margin = CHANNEL_MARGIN if self.relief == "channel" else 0
            floor_z = RELIEF if back else thickness - RELIEF

            def color(f):
                if all(abs(z - floor_z) < 1e-5 for _, _, z in f):
                    x, y = (sum(p[i] for p in f) / 3 for i in (0, 1))
                    if back:
                        x = width - x
                    if (
                        mark.left - margin <= x <= right + margin
                        and mark.bottom - margin <= y <= top + margin
                    ):
                        return 3 if text else 2
                return body

        if text and self.mark and self.relief == "channel":
            # Include visible letter walls. Omit their hidden contact faces at
            # the bottom of the pocket, where the body already supplies a floor.
            floor = RELIEF if back else thickness - RELIEF
            letters = (
                f
                for f in self.faces("text")
                if not all(abs(z - floor) < 1e-5 for _, _, z in f)
            )
            return join_stls(
                [
                    binary_stl(self.faces("body"), color, transform),
                    binary_stl(letters, text, transform),
                ]
            )
        return binary_stl(self.faces(), color, transform)


def make_design(style, custom, row, fields, sticker, data, literal=None):
    face, relief = marking_placement(data)
    if fields and style in ("index", "tag") and (face, relief) != ("front", "raised"):
        raise ValueError(
            "Choose a current stock or custom shape to change the lettering face or relief."
        )
    box = None
    if fields and custom:
        specified = (custom.get("mark_areas") or {}).get(face)
        box = marking_box(
            custom["mesh"], face, relief, tuple(specified) if specified else None
        )
    elif fields and style in BOXES and (face, relief) != ("front", "raised"):
        box = BOXES[style][int(sticker and face == "front")]
        if face == "back":
            width = CONFIGS[style][0]
            left, bottom, right, top = box
            box = (width - right, bottom, width - left, top)
        if relief == "channel":
            box = channel_text_box(box)
    if literal is not None and box is not None:
        # Explicit sample labels use the same fit machinery as filament names.
        mark = inscription(
            style,
            {"id": 0, "name": literal},
            ["color"] if literal else [],
            sticker,
            box,
        )
    else:
        mark = (
            literal
            if literal is not None
            else inscription(style, row, fields, sticker, box)
        )
    return SwatchDesign(style, custom, mark, sticker, face, relief)
