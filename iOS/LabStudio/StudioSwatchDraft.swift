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

nonisolated enum StudioSwatchQueue {
    static func nextPending(after id: String, in rows: [StudioRecord]) -> String? {
        if let index = rows.firstIndex(where: { $0.id == id }),
           let next = rows.dropFirst(index + 1).first(where: { !$0.flag("swatched") }) {
            return next.id
        }
        return rows.first { $0.id != id && !$0.flag("swatched") }?.id
    }
}

nonisolated struct StudioStandMeasurement: Sendable {
    let dimensions: [Double]
    let layout: String
    let capacity: Int
    let filled: Int
    let stacks: Int

    init?(sizeHeader: String?, preview: StudioFields) {
        guard let sizeHeader, let stand = preview["stand"]?.object,
              let capacity = stand["capacity"]?.int, capacity > 0,
              let layout = stand["layout"]?.string else { return nil }
        let values = sizeHeader.split(separator: ",", omittingEmptySubsequences: false)
        let dimensions = values.compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard values.count == 3, dimensions.count == 3,
              dimensions.allSatisfy({ $0.isFinite && $0 > 0 }) else { return nil }

        let stacks = stand["stacks"]?.int ?? 1
        guard stacks > 0, capacity.isMultiple(of: stacks) else { return nil }
        self.dimensions = dimensions
        self.layout = layout
        self.capacity = capacity
        self.stacks = stacks
        switch preview["fill"]?.string {
        case "empty": filled = 0
        case "half": filled = capacity / 2 + capacity % 2
        default: filled = capacity
        }
    }

    var size: String {
        let labels = dimensions.map { $0.formatted(.number.precision(.fractionLength(0...1))) }
        return layout == "radial" ? "Ø \(labels[0]) × \(labels[2]) mm" : labels.joined(separator: " × ") + " mm"
    }

    var occupancy: String {
        if layout == "stacked" {
            return "\(filled) of \(capacity) swatches · \(stacks) \(stacks == 1 ? "stack" : "stacks") of \(capacity / stacks)"
        }
        return "\(filled) of \(capacity) slots filled"
    }
}
