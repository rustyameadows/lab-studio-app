nonisolated enum StudioMarkingProof {
    struct Shape: Equatable, Sendable {
        let id: String
        let title: String
    }

    enum Lettering: Equatable, Sendable {
        case fitted(lines: [String], shortened: Bool, missing: [String])
        case unavailable(String)

        init(_ value: StudioValue?) {
            guard let fields = value?.object else {
                self = .unavailable("Studio did not return lettering for this shape.")
                return
            }
            if let error = fields["error"]?.string {
                self = .unavailable(error)
            } else if let lines = fields["lines"]?.array?.compactMap(\.string), let shortened = fields["shortened"]?.bool,
                      let missing = fields["missing"]?.array?.compactMap(\.string) {
                self = .fitted(lines: lines, shortened: shortened, missing: missing)
            } else {
                self = .unavailable("Studio returned incomplete lettering for this shape.")
            }
        }
    }

    struct Group: Identifiable, Sendable {
        let id: String
        var titles: [String]
        let lettering: Lettering
    }

    static func request(fields: StudioFields, shapes: [Shape]) -> StudioFields? {
        let hasLettering = fields["fields"]?.array.map { !$0.isEmpty } ?? (fields["label"]?.bool ?? true)
        guard hasLettering, !shapes.isEmpty else { return nil }
        var payload = fields
        payload["shapes"] = .array(shapes.map { .string($0.id) })
        return payload
    }

    static func groups(_ shapes: [Shape], response: StudioFields) -> [Group] {
        var groups: [Group] = []
        for shape in shapes {
            let lettering = Lettering(response[shape.id])
            if let index = groups.firstIndex(where: { $0.lettering == lettering }) {
                groups[index].titles.append(shape.title)
            } else {
                groups.append(Group(id: shape.id, titles: [shape.title], lettering: lettering))
            }
        }
        return groups
    }

    static func fieldTitle(_ key: String) -> String {
        switch key {
        case "brand": "Brand"
        case "material": "Material line"
        case "color": "Color name"
        case "id": "Filament ID"
        default: key
        }
    }
}
