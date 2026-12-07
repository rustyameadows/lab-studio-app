"""Rebuild the isolated tester's queue portraits using its sample part geometry."""

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from labstudio.plate_preview import portrait
from labstudio.stands import FLOOR, StandSettings, strip
from labstudio.marking_mesh import kernel


def main():
    m, _ = kernel()

    def case(w, d, r, h):
        return (
            m.CrossSection.square((w - 2 * r, d - 2 * r), center=True)
            .offset(r, circular_segments=36)
            .extrude(h)
        )

    def cylinder(h, r, r2=None):
        return m.Manifold.cylinder(h, r, r if r2 is None else r2, circular_segments=64)

    def cut(w, d, h, x, y, z):
        return m.Manifold.cube((w, d, h), center=True).translate((x, y, z))

    floor, walls, height, _ = strip(42, 3.5, 8, StandSettings(count=12))
    stand = floor.extrude(FLOOR) + walls.extrude(height).translate((0, 0, FLOOR))
    feet = cylinder(8, 11, 12) + cylinder(5, 8, 7.5).translate((0, 0, 8))
    feet -= cylinder(11, 3).translate((0, 0, 3))
    clip = (
        cylinder(10, 13)
        - cylinder(12, 8.5).translate((0, 0, -1))
        - cut(10, 15, 14, 0, -12, 5)
    )
    clip = clip.rotate((90, 0, 0)) + case(34, 14, 3, 3).translate((0, -5, -12))
    pull = case(58, 11, 4, 18) - cut(40, 20, 25, 0, 0, 0)
    tile = case(42, 42, 3, 3) - cylinder(6, 2.7).translate((-14, 14, -1))
    tray = case(64, 45, 7, 12) - case(59, 40, 5, 13).translate((0, 0, 2.5))
    fit = case(49, 24, 4, 6)
    for x, r in [(-15, 3.3), (-2, 4.5), (14, 5.8)]:
        fit -= cylinder(8, r).translate((x, 0, -1))
    frame = case(48, 60, 1.2, 3) - cut(39, 39, 8, 0, 4, 2)
    bracket = case(35, 25, 2.5, 3) + cut(35, 3, 22, 0, 11, 11)
    bracket -= cylinder(9, 2.5).translate((0, -4, -4))
    bracket -= cylinder(9, 2.5).rotate((90, 0, 0)).translate((0, 15, 13))
    for name, solid, col in [
        ("blue-tray", tray, "#a3dce7"),
        ("frame", frame, "#a3dce7"),
        ("bracket", bracket, "#333940"),
        ("stand", stand, "#96d2de"),
        ("foot", feet, "#4086b4"),
        ("clip", clip, "#4086b4"),
        ("tile", tile, "#a3dce7"),
        ("pull", pull, "#a3dce7"),
        ("tray", tray, "#c9ae83"),
        ("fit", fit, "#818883"),
    ]:
        mesh = solid.to_mesh()
        points = [tuple(map(float, p[:3])) for p in mesh.vert_properties]
        faces = [(points[a], points[b], points[c], col) for a, b, c in mesh.tri_verts]
        (ROOT / "labstudio/static" / f"demo-print-{name}.png").write_bytes(
            portrait(faces)
        )


if __name__ == "__main__":
    main()
