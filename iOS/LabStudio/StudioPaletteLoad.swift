nonisolated struct StudioPaletteLoad: Equatable, Sendable {
    enum Source: String, Sendable { case matched, recorded }

    let printer: String
    let slot: String
    let source: Source

    var title: String { "\(printer) · \(slot) (\(source.rawValue))" }

    static func assignments(devices: [StudioRecord], reports: [String: StudioFields]) -> [Int: [Self]] {
        var assignments: [Int: [Self]] = [:]
        for device in devices where device.recordID != nil {
            let recorded = device.fields["loads"]?.object ?? [:]
            let observed = reports[device.id]?["ams_matches"]?.object ?? [:]
            for slot in Set(recorded.keys).union(observed.keys).sorted() {
                guard let name = slotTitle(slot) else { continue }
                let match = observed[slot]?.object
                // An observed empty or unresolved bay supersedes any saved assignment.
                let filament = if let match { match["effective_id"]?.int } else { recorded[slot]?.int }
                guard let filament, filament > 0 else { continue }
                let source: Source = match?["state"]?.string == "confirmed" ? .matched : .recorded
                assignments[filament, default: []].append(Self(printer: device.title, slot: name, source: source))
            }
        }
        return assignments
    }

    private static func slotTitle(_ slot: String) -> String? {
        if slot == "rear" { return "rear" }
        guard slot.hasPrefix("ams"), let number = Int(slot.dropFirst(3)), number > 0 else { return nil }
        return "AMS \(number)"
    }
}
