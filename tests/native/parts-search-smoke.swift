@main struct PartsSearchSmoke {
    static func main() {
        let rows = [
            part("short", "Socket head cap screw", "M3 × 8 mm", kit: "Metric fastener kit", location: "Drawer A · A1"),
            part("long", "Socket head cap screw", "M3 × 12 mm", kit: "Metric fastener kit", location: "Drawer A · A2"),
            part("large", "Socket head cap screw", "M30 × 8 mm", kit: "Large metric kit"),
            part("insert", "Heat-set insert", "M3 · Ø 4.6 × 5 mm", kit: "Insert assortment", notes: "Brass cabinet"),
            part("fine", "Fine threaded fitting", "M3-0.5 × 8.0 mm"),
            part("imperial", "Imperial ferrule", "1/4 × 2 in"),
            part("pending", "Straße fitting", "٣×٨mm", kit: "Établi", notes: "ΠΡΟΤΥΠΟ", pending: true),
        ]
        let cases: [(String, [String])] = [
            ("M3x8", ["short"]),
            ("M3X8 screw", ["short"]),
            ("M3 × 8mm", ["short"]),
            ("m3 x 8mm", ["short"]),
            ("8 scr m3", ["short"]),
            ("m30x8", ["large"]),
            ("M3", ["short", "long", "insert"]),
            ("metric fasten A1", ["short"]),
            ("Brass cabine 4.6", ["insert"]),
            ("M3 4", []),
            ("M3-0.5 8.0", ["fine"]),
            ("M3-0.7", []),
            ("1/4", ["imperial"]),
            ("1/40", []),
            ("1/", []),
            ("STRASSE ÉTA", ["pending"]),
            ("٣x٨mm προτ", ["pending"]),
            ("etabli", []),
            ("no such kit", []),
            ("   /-×  ", rows.map(\.id)),
        ]
        for (query, expected) in cases {
            let search = StudioPartSearch(query)
            let actual = rows.filter { search.matches($0) }.map(\.id)
            precondition(actual == expected, "Parts query \(query) returned \(actual), expected \(expected).")
        }
        print("Passed Linux Parts search semantics for metric sizes, kit tokens, exact pitch and inch dimensions, Unicode, and local pending stock.")
    }

    private static func part(_ id: String, _ name: String, _ spec: String, kit: String = "", location: String = "",
                             notes: String = "", pending: Bool = false) -> StudioRecord {
        StudioRecord([
            "id": .string(id), "name": .string(name), "specification": .string(spec),
            "kit": .string(kit), "location": .string(location), "notes": .string(notes), "pending": .bool(pending),
        ])
    }
}
