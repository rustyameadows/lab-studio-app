import Foundation

nonisolated struct StudioFilamentSearch {
    private static let searchableFields = [
        "name", "material", "brand", "finish", "location", "code", "color", "model", "category", "printer", "notes", "focus",
    ]
    private static let colorLimits: [(Double, String)] = [
        (15, "red"), (45, "orange"), (68, "yellow"), (160, "green"), (190, "teal cyan"),
        (258, "blue"), (300, "purple"), (345, "pink"),
    ]

    private let terms: [String]
    private let material: String

    init(_ query: String, material: String) {
        terms = Self.fold(query).unicodeScalars.split { scalar in
            scalar.properties.isWhitespace || (0x1c...0x1f).contains(scalar.value)
        }.map(String.init)
        self.material = Self.fold(material)
    }

    func filter(_ rows: [StudioRecord], catalog: StudioFields) -> [StudioRecord] {
        let candidates = material.isEmpty ? rows : rows.filter { Self.fold($0.text("material")).utf8.elementsEqual(material.utf8) }
        guard !terms.isEmpty, !candidates.isEmpty else { return candidates }
        let materials = Self.catalogTerms(catalog["materials"], ids: Set(candidates.map { $0.text("material_id") }), keys: ["maker", "name"])
        let packages = Self.catalogTerms(catalog["profiles"], ids: Set(candidates.map { $0.text("profile_id") }), keys: ["maker", "name", "format"])
        return candidates.filter { row in
            var words = Self.searchableFields.map { row.text($0) }
            words += materials[row.text("material_id"), default: []]
            words += packages[row.text("profile_id"), default: []]
            if let diameter = row.fields["diameter_mm"]?.int, diameter != 0 {
                words.append("\(diameter) mm")
            } else if let diameter = row.fields["diameter_mm"]?.number, diameter != 0 {
                words.append("\(diameter) mm")
            }
            if let family = Self.colorFamily(row.text("color")) { words.append(family) }
            let haystack = Self.fold(words.joined(separator: " "))
            return terms.allSatisfy { haystack.range(of: $0, options: .literal) != nil }
        }
    }

    private static func catalogTerms(_ items: StudioValue?, ids: Set<String>, keys: [String]) -> [String: [String]] {
        Dictionary((items?.array ?? []).compactMap { item in
            guard let row = item.object, let id = row["id"]?.string, ids.contains(id) else { return nil }
            return (id, keys.compactMap { row[$0]?.string })
        }, uniquingKeysWith: { first, _ in first })
    }

    private static func fold(_ text: String) -> String {
        text.folding(options: .caseInsensitive, locale: Locale(identifier: "en_US_POSIX"))
    }

    private static func colorFamily(_ color: String) -> String? {
        guard color.first == "#", color.utf8.count == 7, let hex = UInt32(color.dropFirst(), radix: 16) else { return nil }
        let red = Double((hex >> 16) & 255) / 255
        let green = Double((hex >> 8) & 255) / 255
        let blue = Double(hex & 255) / 255
        let maximum = max(red, green, blue)
        let minimum = min(red, green, blue)
        let lightness = (maximum + minimum) / 2
        if lightness < 0.08 { return "black" }
        if lightness > 0.94 { return "white" }

        let difference = maximum - minimum
        let saturation = difference / (lightness <= 0.5 ? maximum + minimum : 2 - maximum - minimum)
        if saturation < 0.13 { return "gray grey silver" }
        let redDistance = (maximum - red) / difference
        let greenDistance = (maximum - green) / difference
        let blueDistance = (maximum - blue) / difference
        let hue: Double
        if red == maximum { hue = blueDistance - greenDistance }
        else if green == maximum { hue = 2 + redDistance - blueDistance }
        else { hue = 4 + greenDistance - redDistance }
        let fraction = hue / 6
        let degrees = (fraction < 0 ? fraction + 1 : fraction) * 360
        if degrees < 42, lightness < 0.36, degrees > 8 { return "brown" }
        if (degrees < 20 || degrees > 310), lightness > 0.68 { return "pink" }
        return colorLimits.first(where: { degrees < $0.0 })?.1 ?? "red"
    }
}
