import Foundation

nonisolated struct StudioSwatchDraft: Identifiable, Sendable {
    let id = UUID()
    let fields: StudioFields
    let version: Int

    var shape: String? { fields["style"]?.string }

    func standPreview(settings: StudioFields, samples: [Sample]) -> StudioFields {
        var body = fields
        body["house_version"] = .int(version)
        body["filament_ids"] = .array(samples.map { .int($0.filamentID) })
        if !settings.isEmpty {
            body["stand"] = .object(settings.filter { $0.key != "version" })
        }
        return body
    }

    func comparison(shapes: [String], filamentID: Int) -> StudioFields {
        var body = fields
        body["style"] = nil
        body["version"] = .int(version)
        body["filament_id"] = .int(filamentID)
        body["shapes"] = .array(shapes.map(StudioValue.string))
        return body
    }

    struct Sample: Sendable {
        let filamentID: Int
        let color: String
    }

    static func standSamples(front: StudioRecord?, library: [StudioRecord]) -> [Sample] {
        let references = ["#498bd3", "#79c9a5", "#ebcb48", "#e75947", "#cf8fad", "#9977c7"]
        let rows = front.map { [$0] + library } ?? library
        var colors: Set<String> = []
        let distinct = rows.compactMap { row -> Sample? in
            guard let id = row.recordID, let color = row.fields["color"]?.string,
                  colors.insert(color.lowercased()).inserted else { return nil }
            return Sample(filamentID: id, color: color)
        }
        return references.enumerated().map { index, fallback in
            distinct.indices.contains(index) ? distinct[index] : Sample(filamentID: 0, color: fallback)
        }
    }

    static func standColors(samples: [Sample], accent: String?) -> [String] {
        // The stand endpoint assigns STL part 1 to the holder, 2–7 to sample bodies and 8 to text.
        ["#484b4d"] + samples.map(\.color) + [accent ?? "#eeeeee"]
    }

    static func accentColor(fields: StudioFields, library: [StudioRecord]) -> String? {
        if fields["text_filament"]?.string == "slicer" { return "#eeeeee" }
        guard let id = fields["text_filament"]?.int else { return nil }
        return library.first { $0.recordID == id }?.fields["color"]?.string
    }
}
