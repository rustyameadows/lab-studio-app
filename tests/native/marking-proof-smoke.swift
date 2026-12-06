import Foundation

@main struct MarkingProofSmoke {
    static func main() async throws {
        let tile = StudioMarkingProof.Shape(id: "tile", title: "Tile")
        let capsule = StudioMarkingProof.Shape(id: "capsule", title: "Capsule")
        let custom = StudioMarkingProof.Shape(id: "custom-test", title: "Custom")
        let same: StudioValue = .object(["lines": .array([.string("F-0001")]), "shortened": .bool(false), "missing": .array([])])
        let raw: StudioFields = ["tile": same, "capsule": same, "custom-test": .object(["error": .string("The marking area is too small.")])]
        let groups = StudioMarkingProof.groups([tile, capsule, custom], response: raw)
        precondition(groups.map(\.titles) == [["Tile", "Capsule"], ["Custom"]])
        precondition(groups[0].lettering == .fitted(lines: ["F-0001"], shortened: false, missing: []))
        precondition(groups[1].lettering == .unavailable("The marking area is too small."))
        precondition(StudioMarkingProof.groups([custom], response: [:]).first?.lettering == .unavailable("Studio did not return lettering for this shape."))
        let base: StudioFields = ["filament_id": .int(99), "fields": .array([.string("id")]), "mark_face": .string("back")]
        let request = StudioMarkingProof.request(fields: base, shapes: [tile, custom])
        precondition(request?["shapes"] == .array([.string("tile"), .string("custom-test")]) && request?["filament_id"] == .int(99))
        precondition(StudioMarkingProof.request(fields: ["fields": .array([]), "label": .bool(true)], shapes: [tile]) == nil)
        precondition(StudioMarkingProof.request(fields: ["label": .bool(false)], shapes: [tile]) == nil)
        precondition(StudioMarkingProof.request(fields: base, shapes: []) == nil)

        let queue = [spool("first"), spool("printed", printed: true), spool("middle"), spool("last")]
        precondition(StudioSwatchQueue.nextPending(after: "middle", in: queue) == "last")
        precondition(StudioSwatchQueue.nextPending(after: "last", in: queue) == "first")
        precondition(StudioSwatchQueue.nextPending(after: "first", in: queue) == "middle")
        precondition(StudioSwatchQueue.nextPending(after: "only", in: [spool("only"), spool("another", printed: true)]) == nil)
        print("Passed shape grouping, missing/error handling, preview payloads, and print queue advance and wrap.")

        if let address = CommandLine.arguments.dropFirst().first { try await verifyLoopback(address) }
    }

    private static func spool(_ id: String, printed: Bool = false) -> StudioRecord {
        StudioRecord(["id": .string(id), "swatched": .bool(printed)])
    }

    private static func verifyLoopback(_ address: String) async throws {
        let base = StudioAPI(origin: try StudioAPI.loopbackAddress(address))
        guard try await base.health().demo == true else { throw StudioAPIError.service }
        let snapshot: StudioSnapshot = try await base.read("sync/snapshot")
        let api = base.pinned(to: snapshot.studioID)
        guard let shape = snapshot.collections["custom-swatches"]?.first(where: { $0.title == "Switchback" }),
              let revision = snapshot.swatchStyle["version"]?.int else { throw StudioAPIError.response }
        let long: StudioRecord = try await api.write("filaments", method: "POST", body: [
            "name": StudioValue.string("Very Long Iridescent Twilight Rainstorm Over the Mountain Range Terracotta and Magenta Limited Edition"),
            "brand": .string("Independent Fabrication Materials Development Laboratory and Experimental Print Works"),
            "material": .string("PLA"), "color": .string("#7055c9"),
        ])
        let sparse: StudioRecord = try await api.write("filaments", method: "POST", body: [
            "name": StudioValue.string("Short name"), "material": .string("PLA"), "color": .string("#888888"),
        ])
        guard let longID = long.recordID, let sparseID = sparse.recordID else { throw StudioAPIError.response }
        let shapes = [StudioMarkingProof.Shape(id: "viewfinder", title: "Viewfinder"), .init(id: shape.id, title: shape.title)]
        let fields: StudioFields = ["style": .string(shape.id), "fields": .array(["brand", "material", "color", "id"].map(StudioValue.string)),
                                   "sticker": .bool(false), "mark_face": .string("back"), "mark_relief": .string("recessed"),
                                   "text_filament": .string("slicer")]
        let draft = StudioSwatchDraft(fields: fields, version: revision)
        let comparison = draft.comparison(shapes: shapes.map(\.id), filamentID: longID)
        guard let request = StudioMarkingProof.request(fields: comparison, shapes: shapes) else { throw StudioAPIError.response }
        let response: StudioFields = try await api.write("previews/markings", method: "POST", body: request)
        for item in shapes {
            guard case .fitted(let lines, let shortened, let missing) = StudioMarkingProof.Lettering(response[item.id])
            else { throw StudioAPIError.response }
            precondition(!lines.isEmpty && shortened && missing.isEmpty, "Expected fitted long lettering for \(item.title).")
        }
        let model = try await api.transfer("previews/comparison", method: "POST", body: JSONEncoder().encode(comparison))
        precondition(model.data.count > 84)
        let exported = try await api.transfer("exports/comparison", method: "POST", body: JSONEncoder().encode(comparison))
        precondition(exported.data.starts(with: [0x50, 0x4b]))

        let alternate = draft.comparison(shapes: shapes.map(\.id), filamentID: sparseID)
        guard let alternateRequest = StudioMarkingProof.request(fields: alternate, shapes: shapes) else { throw StudioAPIError.response }
        let alternateResponse: StudioFields = try await api.write("previews/markings", method: "POST", body: alternateRequest)
        for item in shapes {
            guard case .fitted(let lines, _, let missing) = StudioMarkingProof.Lettering(alternateResponse[item.id])
            else { throw StudioAPIError.response }
            precondition(!lines.isEmpty && missing == ["brand"])
        }
        let stillSaved: StudioFields = try await api.read("swatch-style")
        precondition(stillSaved == snapshot.swatchStyle)
        print("Passed stock Viewfinder and custom Switchback lettering proof for long and missing text, comparison STL/3MF, and unchanged saved style.")
    }
}
