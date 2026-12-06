import Foundation

@main struct SwatchDraftSmoke {
    static func main() async throws {
        let first = spool(1, "#aabbcc")
        let second = spool(2, "#7e381b")
        let duplicateColor = spool(3, "#AABBCC")
        let request: StudioFields = [
            "style": .string("tile"), "mark_face": .string("back"), "mark_relief": .string("recessed"),
            "fields": .array([.string("id")]), "label": .bool(true), "sticker": .bool(false),
            "text_filament": .int(2), "filament_id": .int(1),
        ]
        let draft = StudioSwatchDraft(fields: request, version: 7)
        let samples = StudioSwatchDraft.standSamples(front: first, library: [duplicateColor, second, first])
        precondition(samples.map(\.filamentID) == [1, 2, 0, 0, 0, 0])
        let colors = StudioSwatchDraft.standColors(samples: samples, accent: StudioSwatchDraft.accentColor(fields: request, library: [second]))
        precondition(colors.count == 8 && colors[1] == "#aabbcc" && colors[7] == "#7e381b")

        let stand = draft.standPreview(settings: ["layout": .string("radial"), "count": .int(6), "version": .int(3)], samples: samples)
        precondition(stand["house_version"] == .int(7) && stand["style"] == .string("tile"))
        precondition(stand["stand"]?.object == ["layout": .string("radial"), "count": .int(6)])
        precondition(stand["filament_ids"]?.array?.compactMap(\.int) == [1, 2, 0, 0, 0, 0])

        let comparison = draft.comparison(shapes: ["tile", "capsule"], filamentID: 3)
        precondition(comparison["style"] == nil && comparison["version"] == .int(7) && comparison["filament_id"] == .int(3))
        precondition(comparison["shapes"]?.array?.compactMap(\.string) == ["tile", "capsule"])
        for key in ["mark_face", "mark_relief", "fields", "label", "sticker", "text_filament"] {
            precondition(comparison[key] == request[key] && stand[key] == request[key])
        }
        let stacked: StudioFields = ["stand": .object(["layout": .string("stacked"), "capacity": .int(12), "stacks": .int(3)]),
                                     "fill": .string("half")]
        let size = StudioStandMeasurement(sizeHeader: "52.34, 81.00, 12.03", preview: stacked)
        precondition(size?.dimensions == [52.34, 81, 12.03] && size?.filled == 6 && size?.occupancy == "6 of 12 swatches · 3 stacks of 4")
        precondition(StudioStandMeasurement(sizeHeader: "52,nan,12", preview: stacked) == nil)
        precondition(StudioStandMeasurement(sizeHeader: "52,,12", preview: stacked) == nil)
        let radial: StudioFields = ["stand": .object(["layout": .string("radial"), "capacity": .int(13)]),
                                    "fill": .string("half")]
        let round = StudioStandMeasurement(sizeHeader: "81,81,14", preview: radial)
        precondition(round?.filled == 7 && round?.size.hasPrefix("Ø") == true)
        print("Passed swatch draft payloads, saved stand settings, filament order, and draft comparison fields.")

        if let address = CommandLine.arguments.dropFirst().first {
            try await verifyLoopback(address, request: request)
        }
    }

    private static func spool(_ id: Int, _ color: String) -> StudioRecord {
        StudioRecord(["id": .int(id), "color": .string(color)])
    }

    private static func verifyLoopback(_ address: String, request: StudioFields) async throws {
        let api = StudioAPI(origin: try StudioAPI.loopbackAddress(address))
        guard try await api.health().demo == true else { throw StudioAPIError.service }
        let snapshot: StudioSnapshot = try await api.read("sync/snapshot")
        let connected = api.pinned(to: snapshot.studioID)
        let original = snapshot.swatchStyle
        let rows = snapshot.collections["filaments"] ?? []
        guard let revision = original["version"]?.int, let selected = rows.first, let accent = rows.dropFirst().first,
              let accentID = accent.recordID, let selectedID = selected.recordID else { throw StudioAPIError.response }
        var request = request
        request["text_filament"] = .int(accentID)
        request["filament_id"] = .int(selectedID)
        precondition(request["style"] != original["style"] && request["mark_face"] != original["mark_face"])
        let draft = StudioSwatchDraft(fields: request, version: revision)
        let stand = draft.standPreview(settings: snapshot.standStyle, samples: StudioSwatchDraft.standSamples(front: selected, library: rows))
        let standMesh = try await connected.transfer("previews/stand", method: "POST", body: JSONEncoder().encode(stand))
        precondition(Set([1, 2, 8]).isSubset(of: stlParts(standMesh.data)))
        var standReview: StudioFields = ["stand": .object(["layout": .string("radial"), "capacity": .int(12),
                                                             "spacing_mm": .double(4), "clearance_mm": .double(0.5)]),
                                         "house_version": .int(revision), "fill": .string("half")]
        standReview["filament_ids"] = stand["filament_ids"]
        let standReviewMesh = try await connected.transfer("previews/stand", method: "POST", body: JSONEncoder().encode(standReview))
        let measurement = StudioStandMeasurement(sizeHeader: standReviewMesh.response.value(forHTTPHeaderField: "X-Stand-Size"),
                                                 preview: standReview)
        precondition(measurement?.dimensions.count == 3 && measurement?.occupancy == "6 of 12 slots filled")
        precondition(stlParts(standReviewMesh.data).contains(1))

        let comparison = draft.comparison(shapes: ["tile", "capsule"], filamentID: selectedID)
        let comparisonMesh = try await connected.transfer("previews/comparison", method: "POST", body: JSONEncoder().encode(comparison))
        precondition(stlParts(comparisonMesh.data) == [1, 2])
        let comparison3MF = try await connected.transfer("exports/comparison", method: "POST", body: JSONEncoder().encode(comparison))
        precondition(comparison3MF.response.value(forHTTPHeaderField: "Content-Type") == "model/3mf")
        precondition(comparison3MF.data.starts(with: [0x50, 0x4b]))
        let stillSaved: StudioFields = try await connected.read("swatch-style")
        let stillStand: StudioFields = try await connected.read("stand-style")
        precondition(stillSaved == original && stillStand == snapshot.standStyle)
        print("Passed draft stand STL, comparison STL and 3MF against a disposable Studio without saving the draft.")
    }

    private static func stlParts(_ data: Data) -> Set<Int> {
        precondition(data.count >= 84 && (data.count - 84) % 50 == 0)
        return data.withUnsafeBytes { bytes in
            let count = Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: 80, as: UInt32.self)))
            precondition(data.count == 84 + count * 50)
            return Set((0..<count).map { Int(UInt16(littleEndian: bytes.loadUnaligned(fromByteOffset: 132 + $0 * 50, as: UInt16.self))) })
        }
    }
}
