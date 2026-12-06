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
            return StudioRecord(["id": .string("saved-\(name)")])
        }
        precondition(attempted == ["Alpha", "beta", "gamma"])
        precondition(mixed.importedCount == 2 && mixed.lastImportedID == "saved-gamma")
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

        let guideOnly = await PhoneSwatchImport([guide]).upload { _ in preconditionFailure("Guide uploaded alone.") }
        precondition(guideOnly.message?.contains("at least one STL") == true)
        let limit = 2 * 1024 * 1024
        let atLimit = try file("exact-limit.stl", Data(count: limit))
        let read = try await PhoneLocalFile.read(atLimit)
        precondition(read.count == limit)
        print("Passed swatch batch pairing, per-file validation, partial success, host changes, and exact file limits.")
    }
}
