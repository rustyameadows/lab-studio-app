"""Built-in print drafts. Diagrams are drawn top down and emitted in build-plate order."""

from .store import Missing

INKS = {
    "chalk": "#F6F6F6",
    "ink": "#16161A",
    "slate": "#757575",
    "lilac": "#AE96D4",
    "violet": "#69398E",
    "pink": "#F9C2D5",
    "ice": "#A5DAE8",
    "blue": "#338CC7",
    "pine": "#47683E",
    "mint": "#DBEBBA",
    "leaf": "#00AE42",
    "red": "#DE4343",
    "apricot": "#FFD285",
    "lemon": "#F7D959",
}


def diagram(lines):
    return [[int(ink) for ink in line] for line in reversed(lines.split())]


def study(name, shape, repeats, stretch, inks, lines):
    return dict(
        slug=name.lower().replace(" ", "-"),
        name=name,
        shape=shape,
        repeats=repeats,
        stretch=stretch,
        phase=0,
        layer=0.2,
        inks=[dict(name=k.title(), color=INKS[k]) for k in inks.split()],
        rows=diagram(lines),
    )


def optical_fade():
    # Each step has eight physical layers. Alternate short runs before the next mix.
    ramp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1]
    return " ".join(
        str(int((i * n) // 8 != ((i + 1) * n) // 8)) for n in ramp for i in range(8)
    )


def shot_silk():
    # The warp flips in and out of phase with the ground, one print layer at a time.
    rows = []
    for band in range(4):
        for layer in range(6):
            rows.append(
                "".join(
                    str(
                        (0 if layer % 2 else 1)
                        if (c + band) % 4 < 2
                        else (1 if layer % 2 else 2)
                    )
                    for c in range(8)
                )
            )
    return " ".join(rows)


def houndstooth():
    # A two-over, two-under twill with four dark and four light ends and picks.
    return " ".join(
        "".join(str(int((x < 4) if (x - y) % 4 < 2 else (y < 4))) for x in range(8))
        for y in range(8)
    )


def herringbone():
    return " ".join(
        "".join(
            str(int((y + (x if x < 4 else 7 - x) + (0 if x < 4 else 2)) % 4 < 2))
            for x in range(8)
        )
        for y in range(4)
    )


def madras():
    # Window crossings alternate the actual warp and weft colors on individual courses.
    warp = [0, 0, 2, 0, 1, 1, 3, 1]
    rows = []
    for weft, depth in [(0, 12), (3, 3), (0, 7), (2, 10), (1, 5), (2, 3)]:
        for pick in range(depth):
            rows.append("".join(str(w if pick % 2 == 0 else weft) for w in warp))
    return " ".join(rows)


STUDIES = [
    study(
        "Tidal ribbon",
        "cylinder",
        5,
        6,
        "ice ink mint",
        "00000000 00000000 01100000 12210000 20021001 00002112 00000220 00000000",
    ),
    study("Houndstooth", "cube", 3, 6, "chalk ink", houndstooth()),
    study(
        "Tulip field",
        "spindle",
        8,
        6,
        "chalk red pine",
        "00000000 01010000 01110000 01110000 00100000 20202000 02220000 00200000",
    ),
    study("Optical fade", "cylinder", 1, 1, "violet pink", optical_fade()),
    study(
        "Greek key",
        "cube",
        2,
        7,
        "ink apricot",
        "11111110 00000010 01111010 01001010 01001010 01011110 01000000 01111111",
    ),
    study(
        "Brick bond",
        "tile",
        3,
        5,
        "pink red apricot",
        "00000000 11101111 11101111 11101111 00000000 22222220 22222220 22222220",
    ),
    study(
        "Pinwheel",
        "sphere",
        6,
        7,
        "chalk ink lemon red",
        "10002222 11002220 11102200 11112000 00031111 00330111 03330011 33330001",
    ),
    study(
        "Cross stitch",
        "cylinder",
        6,
        5,
        "pine mint",
        "00000000 00100000 01110000 00100000 00000000 00000010 00000111 00000010",
    ),
    study("Racing stripe", "spindle", 3, 4, "pine chalk red", "00001221"),
    study(
        "Honeycomb",
        "cylinder",
        5,
        5,
        "ink lemon",
        "00001000 00110110 11000001 10000000 10000000 10000000 11000001 00110110 00001000 00001000 00001000 00001000",
    ),
    study(
        "Terrazzo",
        "tile",
        3,
        5,
        "apricot ink pink leaf",
        "00001100 22000100 02000000 00030002 00330022 00000000 10002000 11000030 00000033 00000000",
    ),
    study("Madras", "cube", 2, 1, "chalk red ice lemon", madras()),
    study(
        "Scallop fan",
        "spindle",
        7,
        5,
        "violet lilac chalk",
        "00111100 01022010 10200201 02000020 11000011 20100102 00011000 00022000",
    ),
    study(
        "Morse tape",
        "cylinder",
        4,
        3,
        "chalk ink red",
        "00000000 00000000 10111010 10111010 00000000 00000000 22222222 00000000",
    ),
    study(
        "Sawtooth",
        "cube",
        2,
        8,
        "ink leaf",
        "10000000 11000000 11100000 11110000 11111000 11111100 11111110 11111111",
    ),
    study("Shot silk", "spindle", 6, 1, "blue pink violet", shot_silk()),
    study(
        "Alpine dusk",
        "tile",
        2,
        5,
        "ice lemon violet pine",
        "00000000 00001100 02001100 22200002 22220022 23220222 33332332 33333333 33333333",
    ),
    study(
        "Double window",
        "cylinder",
        5,
        6,
        "ink chalk lilac",
        "00120000 00120000 11111111 22222222 00120000 00120000 00120000 00120000",
    ),
    study("Herringbone", "cube", 2, 7, "pink violet", herringbone()),
    study(
        "Eyelet",
        "sphere",
        7,
        7,
        "pine mint ink",
        "00000000 00011000 00111100 01122110 01122110 00111100 00011000 00000000",
    ),
    study(
        "Meter marks",
        "cylinder",
        4,
        3,
        "chalk ink red",
        "11111111 10001000 10000000 20000000 20000000 00000000 00000000 00000000",
    ),
    study(
        "Binary rain",
        "spindle",
        6,
        5,
        "ink mint leaf",
        "10002000 10000020 20010020 00010010 02020010 01000200 01000201 00002001",
    ),
    study(
        "Quilt star",
        "tile",
        3,
        6,
        "chalk blue pine lemon",
        "00100100 00111100 11022011 01233210 01233210 11022011 00111100 00100100",
    ),
    study(
        "Regatta",
        "cylinder",
        1,
        2,
        "chalk blue red",
        "0 0 0 0 0 0 1 0 1 0 1 1 1 1 1 1 1 1 2 2 0 0 2 2",
    ),
]


def get_study(slug):
    for item in STUDIES:
        if item["slug"] == slug:
            return item
    raise Missing()
