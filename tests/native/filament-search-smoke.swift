import Foundation

@main struct FilamentSearchSmoke {
    static func main() throws {
        let path = CommandLine.arguments.dropFirst().first ?? "labstudio/spool-catalog.json"
        let bytes = try Data(contentsOf: URL(filePath: path))
        let catalog = try JSONDecoder().decode(StudioFields.self, from: bytes)
        let moss = row("1", "Deep Moss", "PETG", color: "#418443", fields: ["location": .string("Bin 3"), "code": .string("123")])
        let spare = row("2", "Deep Moss", "petg", color: "#418443", fields: ["location": .string("Bin 3")])
        let yellow = row("3", "Solar Accent", "PLA", color: "#edcd64", fields: [
            "material_id": .string("b-matte"), "profile_id": .string("bambu-refill"), "diameter_mm": .double(1.75),
            "finish": .string("Matte"), "notes": .string("Spare for the Straße cabinet."),
        ])
        let violet = row("pending", "Fixture 7", "PLA", color: "#845bb3", fields: [
            "location": .string("Établi"), "brand": .string("Sample Maker"), "pending": .bool(true),
        ])
        let rows = [moss, spare, yellow, violet,
                    row("4", "Satin", "PLA", color: "#88918f"),
                    row("5", "Cold water", "PETG", color: "#0a9fa2"),
                    row("6", "Silt", "PETG", color: "#5c351e"),
                    row("7", "Petal", "PLA", color: "#efb0bf"),
                    row("8", "Ink", "PLA", color: "#0c1110"),
                    row("9", "Snowdrift", "PLA", color: "#f6fefe"),
                    row("10", "Unknown", "PLA", color: "")]
        let cases: [(String, String, [String])] = [
            ("green bin", "PETG", ["1", "2"]),
            ("3 moss green", "petg", ["1", "2"]),
            ("123 moss", "", ["1"]),
            ("GREEN\u{001f}BIN\u{00a0}3", "", ["1", "2"]),
            ("PLA matte yellow refill 1.75 mm Bambu", "pla", ["3"]),
            ("REFILL yellow", "PETG", []),
            ("cabinet STRASSE", "", ["3"]),
            ("edcd64", "", ["3"]),
            ("Sample purple Établi", "", ["pending"]),
            ("etabli", "", []),
            ("silver grey gray", "", ["4"]),
            ("cyan teal", "", ["5"]),
            ("brown", "", ["6"]),
            ("pink", "", ["7"]),
            ("black", "", ["8"]),
            ("white", "", ["9"]),
            ("   ", "", rows.map(\.id)),
        ]
        for (query, material, expected) in cases {
            let actual = StudioFilamentSearch(query, material: material).filter(rows, catalog: catalog).map(\.id)
            precondition(actual == expected, "Filament query \(query) returned \(actual), expected \(expected).")
        }
        precondition(StudioFilamentSearch("yellow", material: "").filter(rows, catalog: [:]).map(\.id) == ["3"])
        precondition(StudioFilamentSearch("refill", material: "").filter(rows, catalog: [:]).isEmpty)
        print("Passed filament search tokens, real catalog terms, colors, diameter, Unicode and pending records.")
    }

    private static func row(_ id: String, _ name: String, _ material: String, color: String, fields: StudioFields = [:]) -> StudioRecord {
        let identity: StudioFields = ["id": .string(id), "name": .string(name), "material": .string(material), "color": .string(color)]
        return StudioRecord(identity.merging(fields, uniquingKeysWith: { _, field in field }))
    }
}
