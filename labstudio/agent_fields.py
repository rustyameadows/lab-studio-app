"""Writable fields exposed to MCP clients; omitted fields survive partial edits."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

RecordKind = Literal["filaments", "devices", "preferences", "palettes", "parts"]
Slot = Literal["rear", "ams1", "ams2", "ams3", "ams4"]
Shape = Literal["medallion", "viewfinder", "tile", "capsule"] | Annotated[str, Field(pattern=r"^custom-[a-f0-9]{24}$")]
Mark = Literal["brand", "material", "color", "id"]
Id = Annotated[int, Field(gt=0, lt=10**18, strict=True)]
TextFilament = Literal["same", "slicer"] | Id


class PurgePlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    percent: int = Field(100, ge=0, le=100, description="Percentage of the profile's directional flush volumes.")
    pairs: dict[str, int] = Field(default_factory=dict, description='Per-direction percentages keyed by 1-based channel IDs, e.g. {"1>2": 50}.')
    bead_height: float | None = Field(None, gt=0, description="Add a drilled recovery bead of this height in mm.")
    bead_diameter: float | None = Field(None, ge=8, le=32, description="Outer diameter of the bead in mm.")


class StandOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    layout: Literal["strip", "radial", "stacked"] = "strip"
    capacity: Literal[6, 12, 24, 48] | None = Field(None, description="Total swatches for any stand. Stacked distributes the total across wells.")
    count: int | None = Field(None, ge=1, le=48, description="Legacy slot count or swatches per stack. Use capacity for a preset.")
    stacks: int | None = Field(None, ge=1, le=4, description="Optional equal wells. Presets default to at most twelve chips per well.")
    spacing_mm: float | None = Field(None, ge=1.2, le=15, description="Gap in mm. Radial defaults to 1.2, strip to 4 (minimum 2).")
    clearance_mm: float = Field(0.6, ge=0.2, le=2, description="Total additional fit clearance.")


class Editable(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = ""
    notes: str = ""


class Part(Editable):
    kind: Literal["parts"]
    category: str = Field(default="Other", description="Part type, e.g. Screws & bolts, Nuts, Washers or Threaded inserts.")
    specification: str = Field(default="", description="Size and measured or labeled dimensions, with units. Keep the original thread designation.")
    material: str = ""
    quantity: int | None = Field(default=None, ge=0, le=2**53 - 1, strict=True, description="Current count for this exact variant. Null means uncounted; zero means out of stock.")
    kit: str = Field(default="", description="Name of the source kit or assortment.")
    location: str = ""


class Filament(Editable):
    kind: Literal["filaments"]
    material: str = ""
    brand: str = ""
    finish: str = ""
    color: str = Field(default="", description="Display color in #RRGGBB.")
    material_id: str = Field(
        default="", description="Material line ID from find_catalog_materials."
    )
    profile_id: str = Field(
        default="", description="Physical carrier or refill ID from the catalog."
    )
    diameter_mm: float | None = None
    location: str = ""
    code: str = ""
    url: str = ""
    grams: int | None = None
    swatched: bool = False
    photo: str | None = Field(
        default=None,
        description="JPEG data URL, up to 900 KB decoded. Null clears the label photo.",
    )


class Printer(Editable):
    kind: Literal["devices"]
    model: str = ""
    location: str = ""
    accessory: Literal["", "ams-2-pro"] = ""
    status: Literal["", "Ready", "Printing", "Paused", "Maintenance", "Offline"] = ""
    last_used: str = Field(default="", description="Recorded date YYYY-MM-DD or empty.")
    loads: dict[Slot, Id] = Field(
        default_factory=dict,
        description="Full replacement slot map. Use set_filament_load for a single slot.",
    )


class PrintProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    machine: Literal["P1S", "P2S"]
    preset: str = Field(description="Installed Bambu Studio process name from list_process_presets.")
    plate: str = "Textured PEI Plate"
    layer_height: float | None = Field(None, ge=0.05, le=0.32)
    supports: Literal["preset", "off", "normal", "tree"] = "preset"


class Preference(Editable):
    print_profile: PrintProfile | None = None
    kind: Literal["preferences"]
    category: Literal["Slicer", "Supports", "Material", "Other"] = "Other"
    material: str = ""
    printer: str = ""


class Member(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spool_id: Id
    role: str = ""
    parts: int = Field(default=1, ge=1, le=99)


class Palette(Editable):
    kind: Literal["palettes"]
    focus: Literal["Color", "Material", "Color & material"] = "Color"
    members: list[Member] = Field(
        default_factory=list,
        description="Two to 32 distinct owned filaments, in display order.",
    )


Record = Annotated[
    Filament | Printer | Preference | Palette | Part, Field(discriminator="kind")
]
