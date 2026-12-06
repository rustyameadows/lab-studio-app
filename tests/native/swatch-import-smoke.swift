import Foundation

@main struct SwatchImportSmoke {
    @MainActor static func main() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }

        func file(_ name: String, _ data: Data = Data([42])) throws -> URL {
            let url = folder.appending(path: name)
            try data.write(to: url)
            return url
        }

        let alpha = try file("Alpha.STL")
        let guide = try file("alpha.SWATCH.JSON", Data(#"{"version":1,"mark_areas":{"front":[0,0,8,3]}}"#.utf8))
        let beta = try file("beta.stl")
        let gamma = try file("gamma.stl")
        let unmatched = try file("unmatched.swatch.json")
        let ambiguous = try file("conflict.stl")
        let duplicate = try file("conflict.swatch.json")
        let nested = folder.appending(path: "other")
        try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
        let secondGuide = try file("other/conflict.swatch.json")
        let huge = try file("oversize.stl", Data(count: 2 * 1024 * 1024 + 1))
        let bigGuideSTL = try file("too-big.stl")
        let bigGuide = try file("too-big.swatch.json", Data(count: 4097))
        let malformedSTL = try file("invalid.stl")
        let malformed = try file("invalid.swatch.json", Data("[]".utf8))

        var attempted: [String] = []
        let input = [gamma, duplicate, beta, guide, huge, malformedSTL, unmatched, bigGuideSTL,
                     alpha, secondGuide, bigGuide, ambiguous, malformed]
        let mixed = await PhoneSwatchImport(input).upload { fields in
            guard let name = fields["name"]?.string else { preconditionFailure("Missing shape name.") }
            attempted.append(name)
            precondition(fields["stl_base64"]?.string == "Kg==")
            if name == "Alpha" {
                precondition(fields["template"]?.object?["version"]?.int == 1)
                precondition(fields["template"]?.object?["mark_areas"]?.object?["front"]?.array?.count == 4)
            } else {
                precondition(fields["template"] == nil)
            }
            if name == "beta" { throw StudioAPIError.http(422, "Fixture STL rejected by host.") }
            return StudioRecord(["id": .string("saved-\(name)"), "previous_style_version": .int(name == "Alpha" ? 7 : 8)])
        }
        precondition(attempted == ["Alpha", "beta", "gamma"])
        precondition(mixed.importedCount == 2 && mixed.lastImportedID == "saved-gamma")
        precondition(mixed.advancingStyleVersion(from: 7) == 9)
        precondition(mixed.advancingStyleVersion(from: 6) == 6)
        let message = mixed.message ?? ""
        precondition(message.hasPrefix("Imported 2 of 7 custom shapes."))
        for entry in ["unmatched.swatch.json", "beta.stl", "Fixture STL rejected by host.", "conflict",
                      "oversize.stl", "2 MiB", "too-big.stl", "4 KiB", "invalid.stl", "valid JSON object"] {
            precondition(message.contains(entry), "Batch report omitted \(entry).")
        }

        attempted = []
        let changed = await PhoneSwatchImport([gamma, beta, alpha]).upload { fields in
            guard let name = fields["name"]?.string else { preconditionFailure("Missing shape name.") }
            attempted.append(name)
            if name == "beta" { throw StudioAPIError.studioChanged }
            return StudioRecord(["id": .string("saved-\(name)")])
        }
        precondition(attempted == ["Alpha", "beta"])
        precondition(changed.importedCount == 1 && changed.message?.contains("original studio") == true)

        let gap = await PhoneSwatchImport([gamma, beta, alpha]).upload { fields in
            let previous: Int
            switch fields["name"]?.string {
            case "Alpha": previous = 7
            case "beta": previous = 9
            default: previous = 8
            }
            return StudioRecord(["id": fields["name"] ?? .null, "previous_style_version": .int(previous)])
        }
        precondition(gap.advancingStyleVersion(from: 7) == 8)

        let guideOnly = await PhoneSwatchImport([guide]).upload { _ in preconditionFailure("Guide uploaded alone.") }
        precondition(guideOnly.message?.contains("at least one STL") == true)
        let limit = 2 * 1024 * 1024
        let atLimit = try file("exact-limit.stl", Data(count: limit))
        let read = try await PhoneLocalFile.read(atLimit)
        precondition(read.count == limit)
        print("Passed swatch batch validation, partial success, connection changes, file limits and contiguous style revision receipts.")

        if let address = CommandLine.arguments.dropFirst().first { try await verifyDraftImport(address, folder: folder) }
    }

    @MainActor private static func verifyDraftImport(_ address: String, folder: URL) async throws {
        let base = StudioAPI(origin: try StudioAPI.loopbackAddress(address))
        guard try await base.health().demo == true else { throw StudioAPIError.service }
        let snapshot: StudioSnapshot = try await base.read("sync/snapshot")
        let api = base.pinned(to: snapshot.studioID)
        guard let original = snapshot.collections["custom-swatches"]?.first(where: { $0.title == "Switchback" })
        else { throw StudioAPIError.response }
        var house = snapshot.swatchStyle
        house["style"] = .string(original.id)
        house = try await api.write("swatch-style", method: "PUT", body: house)
        guard let startingVersion = house["version"]?.int else { throw StudioAPIError.response }

        let source = URL(filePath: "examples/switchback/Switchback.stl")
        let switchback = folder.appending(path: "Switchback.STL")
        let last = folder.appending(path: "Zeta.stl")
        let guide = folder.appending(path: "switchback.swatch.json")
        let bad = folder.appending(path: "Rejected.stl")
        let revisedTemplate = Data(#"{"version":1,"mark_areas":{"front":[7,10,33,20],"back":[7,10,33,20]}}"#.utf8)
        try FileManager.default.copyItem(at: source, to: switchback)
        try FileManager.default.copyItem(at: source, to: last)
        try revisedTemplate.write(to: guide)
        try Data("This is not an STL.".utf8).write(to: bad)
        let batch = await PhoneSwatchImport([last, guide, bad, switchback]).upload { fields in
            try await api.write("custom-swatches", method: "POST", body: fields)
        }
        precondition(batch.importedCount == 2 && batch.lastImportedShape?.title == "Zeta" && batch.message != nil)
        precondition(batch.previousStyleVersions == [startingVersion])
        let adoptedVersion = batch.advancingStyleVersion(from: startingVersion)
        precondition(adoptedVersion == startingVersion + 1)
        let thenSaved: StudioFields = try await api.read("swatch-style")
        precondition(thenSaved["style"] == .string(original.id) && thenSaved["version"] == .int(adoptedVersion))
        precondition(thenSaved["mark_face"] == house["mark_face"] && thenSaved["fields"] == house["fields"])

        guard let lastID = batch.lastImportedID else { throw StudioAPIError.response }
        let draft: StudioFields = ["style": .string(lastID), "version": .int(adoptedVersion), "fields": .array([.string("id")]),
                                   "mark_face": .string("back"), "mark_relief": .string("recessed"), "text_filament": .string("slicer"),
                                   "sticker": .bool(true)]
        let saved: StudioFields = try await api.write("swatch-style", method: "PUT", body: draft)
        for key in ["style", "fields", "mark_face", "mark_relief", "text_filament", "sticker"] { precondition(saved[key] == draft[key]) }

        guard let stale = saved["version"]?.int else { throw StudioAPIError.response }
        var anotherClient = saved
        anotherClient["mark_face"] = .string("front")
        let newer: StudioFields = try await api.write("swatch-style", method: "PUT", body: anotherClient)
        let lastGuide = folder.appending(path: "Zeta.swatch.json")
        try revisedTemplate.write(to: lastGuide)
        let concurrent = await PhoneSwatchImport([last, lastGuide]).upload { fields in
            try await api.write("custom-swatches", method: "POST", body: fields)
        }
        precondition(concurrent.previousStyleVersions == [newer["version"]?.int].compactMap { $0 })
        precondition(concurrent.advancingStyleVersion(from: stale) == stale)
        var staleDraft = draft
        staleDraft["version"] = .int(stale)
        do {
            let _: StudioFields = try await api.write("swatch-style", method: "PUT", body: staleDraft)
            preconditionFailure("The retained draft overwrote another client’s style.")
        } catch let error as StudioAPIError where error.status == 409 {}
        print("Passed partial draft import, last shape selection, exact sidecar receipt, draft save, and stale conflict on a disposable Studio.")
    }
}
