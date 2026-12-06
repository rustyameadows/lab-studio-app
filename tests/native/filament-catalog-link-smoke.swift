import Foundation

@main struct FilamentCatalogLinkSmoke {
    @MainActor static func main() async throws {
        let catalogPath = CommandLine.arguments.dropFirst().first ?? "labstudio/spool-catalog.json"
        let data = try Data(contentsOf: URL(filePath: catalogPath))
        let catalog = try JSONDecoder().decode(StudioFields.self, from: data)
        let materials = catalog["materials"]?.array?.compactMap(\.object) ?? []
        guard let material = materials.first(where: { $0["id"]?.string == "hatch-pla" }),
              let option = material["options"]?.array?.compactMap(\.object).first(where: {
                  $0["profile_id"]?.string == "hatch-refill" && $0["diameter_mm"]?.number == 1.75
              }) else { throw StudioAPIError.response }

        let identity = StudioFilamentCatalogLink.catalogUpdates(material: material, option: option, shade: nil, usePackage: false)
        precondition(identity["material_id"] == .string("hatch-pla") && identity["brand"] == .string("HATCHBOX"))
        for field in ["diameter_mm", "profile_id", "name", "color", "grams", "location", "photo", "notes", "code", "url"] {
            precondition(identity[field] == nil)
        }
        let desired = StudioFilamentCatalogLink.catalogUpdates(material: material, option: option, shade: "Black", usePackage: true)
        precondition(desired["name"] == .string("Black") && desired["color"] == material["colors"]?.object?["Black"])
        precondition(desired["profile_id"] == .string("hatch-refill") && desired["diameter_mm"]?.number == 1.75)
        let unknown = StudioFilamentCatalogLink.catalogUpdates(material: material, option: option, shade: "Unverified shade", usePackage: false)
        precondition(unknown == identity)

        let exact = "https://example.com/spool?sku=Black"
        let donor = StudioRecord(["id": .int(1), "name": .string("Catalog donor"), "code": .string("AB-123"), "url": .string(exact),
                                  "material": .string("PLA"), "profile_id": .string("bambu-refill"), "location": .string("Other shelf"),
                                  "photo": .string("new label"), "notes": .string("other stock")])
        let copies = StudioFilamentCatalogLink.matchingSavedProducts([donor], excluding: nil, code: "", url: " \(exact)\n")
        precondition(copies.map(\.id) == [donor.id])
        precondition(StudioFilamentCatalogLink.matchingSavedProducts([donor], excluding: donor.id, code: "AB-123", url: exact).isEmpty)
        precondition(StudioFilamentCatalogLink.matchingSavedProducts([donor], excluding: nil, code: "", url: exact.lowercased()).isEmpty)
        precondition(StudioFilamentCatalogLink.matchingSavedProducts([donor], excluding: nil, code: "ab123", url: "").map(\.id) == [donor.id])
        let reused = StudioFilamentCatalogLink.savedProductUpdates(donor.fields)
        precondition(reused["diameter_mm"] == .null && reused["material_id"] == .string(""))
        for field in ["profile_id", "location", "photo", "notes", "id"] { precondition(reused[field] == nil) }
        print("Passed real catalog identity, optional verified shade and package, exact URL and barcode matching, and unknown values.")

        if CommandLine.arguments.count == 3 {
            try await verifySave(CommandLine.arguments[2], link: identity, variant: desired)
        }
    }

    @MainActor private static func verifySave(_ address: String, link: StudioFields, variant: StudioFields) async throws {
        let endpoint = try StudioEndpoint(address)
        guard endpoint.origin.host == "127.0.0.1", try await endpoint.probe().demo else { throw StudioConnectionIssue.demoRequired }
        let cache = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: cache) }
        let app = PhoneStudio(cacheDirectory: cache, pairingStore: StudioPairingStore(read: { _ in nil }, write: { _, _ in }))
        _ = try await app.connect(address)
        guard let api = app.api, let seed = app.records("filaments").first(where: { $0.title == "Ice Blue" }),
              let id = seed.recordID else { throw StudioAPIError.response }
        let existingHistory: [StudioRecord] = try await api.read("filaments/\(id)/prints")
        precondition(!existingHistory.isEmpty)
        let fixture: StudioFields = ["diameter_mm": .null, "grams": .int(418), "location": .string("Drawer 3"),
                                     "photo": .string("data:image/jpeg;base64,/9j/2Q=="), "notes": .string("Owned spool notes")]
        try await app.save(collection: "filaments", record: seed, fields: seed.fields.merging(fixture) { _, value in value })
        guard let original = app.records("filaments").first(where: { $0.id == seed.id }) else { throw StudioAPIError.response }

        try await app.save(collection: "filaments", record: original, fields: original.fields.merging(link) { _, value in value })
        guard let linked = app.records("filaments").first(where: { $0.id == seed.id }) else { throw StudioAPIError.response }
        precondition(linked.text("material_id") == "hatch-pla" && linked.fields["diameter_mm"] == .null)
        precondition(linked.fields["profile_id"] == original.fields["profile_id"] && linked.title == original.title)
        try await app.save(collection: "filaments", record: linked, fields: linked.fields.merging(variant) { _, value in value })
        guard let updated = app.records("filaments").first(where: { $0.id == seed.id }) else { throw StudioAPIError.response }
        precondition(updated.title == "Black" && updated.text("profile_id") == "hatch-refill")
        precondition(updated.fields["diameter_mm"]?.number == 1.75)

        let url = "https://example.com/spool?sku=Blue"
        try await app.save(collection: "filaments", record: nil, fields: ["name": .string("URL lookup test"), "material": .string("PETG"),
            "color": .string("#336699"), "url": .string(url), "profile_id": .string("bambu-abs"), "diameter_mm": .null])
        guard let sameProduct = StudioFilamentCatalogLink.matchingSavedProducts(app.records("filaments"), excluding: updated.id,
                                                                               code: "", url: url).first
        else { throw StudioAPIError.response }
        try await app.save(collection: "filaments", record: updated,
                           fields: updated.fields.merging(StudioFilamentCatalogLink.savedProductUpdates(sameProduct.fields)) { _, value in value })
        guard let saved = app.records("filaments").first(where: { $0.id == seed.id }) else { throw StudioAPIError.response }
        let history: [StudioRecord] = try await api.read("filaments/\(id)/prints")
        let photo = try await api.transfer("filaments/\(id)/photo")
        precondition(saved.title == "URL lookup test" && saved.text("profile_id") == "hatch-refill")
        precondition(saved.fields["diameter_mm"] == .null && saved.fields["grams"] == .int(418))
        precondition(saved.text("location") == "Drawer 3" && saved.text("notes") == "Owned spool notes")
        precondition(saved.flag("has_photo") && photo.data == Data([0xff, 0xd8, 0xff, 0xd9]) && history == existingHistory)
        print("Passed native save against a disposable Studio with the spool ID, inventory, label, and print history preserved.")
    }
}
