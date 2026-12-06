import Foundation

nonisolated enum StudioFilamentCatalogLink {
    static func catalogUpdates(material: StudioFields, option: StudioFields, shade: String?, usePackage: Bool) -> StudioFields {
        guard let id = material["id"]?.string, !id.isEmpty else { return [:] }
        var updates: StudioFields = ["material_id": .string(id), "brand": material["maker"] ?? .string(""),
                                     "material": material["material"] ?? .string(""), "finish": material["finish"] ?? .string("")]
        if let shade, StudioCatalogInspection.shades(in: option).contains(shade),
           let color = material["colors"]?.object?[shade]?.string {
            updates["name"] = .string(shade)
            updates["color"] = .string(color)
        }
        if usePackage, let profile = option["profile_id"]?.string, !profile.isEmpty,
           let diameter = option["diameter_mm"], diameter.number != nil {
            updates["profile_id"] = .string(profile)
            updates["diameter_mm"] = diameter
        }
        return updates
    }

    static func matchingSavedProducts(_ records: [StudioRecord], excluding currentID: String?, code: String, url: String) -> [StudioRecord] {
        let normalized = StudioCatalogInspection.normalizedCode(code)
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty || !url.isEmpty else { return [] }
        return records.filter { row in
            guard row.id != currentID else { return false }
            return (!normalized.isEmpty && StudioCatalogInspection.normalizedCode(row.text("code")) == normalized)
                || (!url.isEmpty && row.text("url").utf8.elementsEqual(url.utf8))
        }
    }

    static func savedProductUpdates(_ product: StudioFields) -> StudioFields {
        let keys: Set<String> = ["name", "material", "brand", "finish", "material_id", "color", "url", "code", "diameter_mm"]
        var updates = product.filter { keys.contains($0.key) }
        updates["material_id"] = updates["material_id"] ?? .string("")
        updates["diameter_mm"] = updates["diameter_mm"] ?? .null
        return updates
    }
}
