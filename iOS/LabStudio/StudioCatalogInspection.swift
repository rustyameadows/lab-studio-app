import Foundation

nonisolated struct StudioCatalogInspection {
    struct Source: Identifiable {
        let id: String
        let title: String
        let url: URL
    }

    struct Selection {
        let option: Int
        let shade: String?
    }

    let colorEvidence: String?
    let colorComponents: [String]
    let codes: [String]
    let packagePhoto: Source?
    let packageSpecification: Source?
    let unverifiedPackage: Bool
    let optionNote: String?
    let familyColors: [String]
    let familySource: Source?
    let printSettings: StudioFields?
    let usesListingSettings: Bool
    let sources: [Source]

    init(material: StudioFields, option: StudioFields, shade: String, references: StudioFields) {
        let namedShade = Self.shades(in: option).contains(shade) ? shade : nil
        let basis = namedShade.map { material["color_origins"]?.object?[$0]?.string ?? material["color_basis"]?.string ?? "" } ?? "custom"
        colorEvidence = Self.colorEvidence[basis]
        colorComponents = namedShade.map { Self.strings(material["color_components"]?.object?[$0]) } ?? []
        codes = namedShade.map { Self.strings(option["codes"]?.object?[$0]) } ?? []
        optionNote = option["note"]?.string

        let listings = option["listings"]?.object ?? [:]
        let ids = Self.unique(Self.strings(material["sources"]) + listings.keys.sorted())
        let matching = ids.filter { id in
            guard let colors = listings[id] else { return false }
            return namedShade.map { Self.strings(colors).contains($0) } ?? true
        }
        let links = Self.unique([material["guide_source"]?.string].compactMap { $0 } + matching)
        sources = links.compactMap { Self.source($0, references: references) }

        let packageReferences = option["package_references"]?.object ?? [:]
        let evidence = matching.compactMap { packageReferences[$0]?.object }
        let pictured = evidence.first { Self.httpsURL($0["photo"]?.string) != nil }
        if let pictured, let url = Self.httpsURL(pictured["photo"]?.string) {
            let title = Self.packageEvidence[pictured["basis"]?.string ?? ""] ?? "Manufacturer’s package reference"
            packagePhoto = Source(id: url.absoluteString, title: title, url: url)
        } else {
            packagePhoto = nil
        }
        packageSpecification = pictured?["source"]?.string.flatMap { Self.source($0, references: references) }
        unverifiedPackage = pictured == nil && evidence.contains { $0["basis"]?.string == "unverified" }

        let family = material["family_reference"]?.object
        familyColors = family?["colors"]?.object?.keys.sorted() ?? []
        familySource = family?["source"]?.string.flatMap { Self.source($0, references: references) }

        let listed = matching.map { references[$0]?.object?["print_settings"]?.object }
        let first = listed.first ?? nil
        let agreed = first.flatMap { settings in listed.allSatisfy { $0 == settings } ? settings : nil }
        usesListingSettings = agreed != nil
        printSettings = agreed ?? material["print_settings"]?.object
    }

    static func selection(options: [StudioFields], candidates: [Int], query: String, matchesMaterial: Bool) -> Selection? {
        guard let first = candidates.first else { return nil }
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return Selection(option: first, shade: nil) }

        let code = normalizedCode(query)
        if !code.isEmpty {
            let coded = options.indices.compactMap { index -> Selection? in
                let option = options[index]
                let codes = option["codes"]?.object ?? [:]
                guard let shade = shades(in: option).first(where: { shade in
                    strings(codes[shade]).contains { normalizedCode($0) == code }
                }) else { return nil }
                return Selection(option: index, shade: shade)
            }
            if !coded.isEmpty { return coded.first { candidates.contains($0.option) } }
        }

        for index in candidates {
            if let shade = shades(in: options[index]).first(where: { $0.localizedStandardContains(query) }) {
                return Selection(option: index, shade: shade)
            }
        }
        return matchesMaterial ? Selection(option: first, shade: nil) : nil
    }

    static func normalizedCode(_ value: String) -> String { value.lowercased().filter { $0.isLetter || $0.isNumber } }
    static func shades(in option: StudioFields) -> [String] { strings(option["colors"]) }

    private static func strings(_ value: StudioValue?) -> [String] { value?.array?.compactMap(\.string) ?? [] }

    private static func source(_ id: String, references: StudioFields) -> Source? {
        guard let row = references[id]?.object, let url = httpsURL(row["url"]?.string) else { return nil }
        return Source(id: id, title: row["title"]?.string ?? "Manufacturer source", url: url)
    }

    private static func httpsURL(_ input: String?) -> URL? {
        guard let input, let url = URL(string: input), url.scheme?.lowercased() == "https", url.host() != nil else { return nil }
        return url
    }

    private static func unique(_ entries: [String]) -> [String] {
        var seen: Set<String> = []
        return entries.filter { seen.insert($0).inserted }
    }

    private static let colorEvidence = [
        "manufacturer": "Manufacturer color chip",
        "sampled": "Preview sampled from the manufacturer’s swatch",
        "estimate": "Manufacturer-listed color · approximate preview",
        "unavailable": "Manufacturer-listed color · neutral preview",
        "sample": "Generic sample color",
        "custom": "Custom display color",
    ]

    private static let packageEvidence = [
        "product-photo": "Manufacturer’s package photo",
        "specified-family": "Manufacturer’s spool design",
        "family-reference": "Spool family reference",
        "listing-family": "Package shown on the listing",
    ]
}
