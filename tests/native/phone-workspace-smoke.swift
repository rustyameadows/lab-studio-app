import Foundation

@main
struct PhoneWorkspaceSmoke {
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw StudioConnectionIssue.address }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let address = CommandLine.arguments[1]
        let endpoint = try StudioEndpoint(address)
        // This writes records, so reject anything except the disposable, local test server.
        guard endpoint.origin.host == "127.0.0.1", try await endpoint.probe().demo else { throw StudioConnectionIssue.demoRequired }
        let app = PhoneStudio(cacheDirectory: folder)
        try await app.connect(address)
        precondition(app.online && app.demo && app.studioID != nil)
        precondition(app.records("filaments").count == 12)
        precondition(app.records("parts").count == 7)
        precondition(app.records("devices").count == 2)
        precondition(app.records("preferences").count == 4)
        precondition(app.records("surface-profiles").count == 6)
        precondition(app.printerStatus.values.contains { $0["report"]?.object?["progress"]?.int == 42 })
        precondition(app.profileData("elegoo-card") != nil)

        try await app.save(collection: "filaments", record: nil, fields: ["name": .string("Phone test · Coral"),
                                                                      "material": .string("PLA"), "color": .string("#d56c59")])
        guard let added = app.records("filaments").first(where: { $0.title == "Phone test · Coral" }), let id = added.recordID,
              let second = app.records("filaments").first?.recordID, second != id, let api = app.api else { throw StudioAPIError.response }
        precondition(app.pending.isEmpty)
        var update = added.fields
        update["grams"] = .int(420)
        try await app.save(collection: "filaments", record: added, fields: update)
        precondition(app.records("filaments").first(where: { $0.id == added.id })?.fields["grams"]?.int == 420)

        let palette: StudioFields = ["name": .string("Phone test palette"), "focus": .string("Color"), "members": .array([
            .object(["spool_id": .int(id), "role": .string("Accent"), "parts": .int(2)]),
            .object(["spool_id": .int(second), "role": .string("Base"), "parts": .int(5)])
        ])]
        try await app.save(collection: "palettes", record: nil, fields: palette)
        guard let saved = app.records("palettes").first(where: { $0.title == "Phone test palette" }), let paletteID = saved.recordID,
              let revision = saved.version else { throw StudioAPIError.response }
        let preview: StudioFields = ["layout": .string("chip"), "parts": .array([.int(2), .int(5)])]
        let model = try await api.transfer("previews/palette", method: "POST", body: JSONEncoder().encode(preview))
        precondition(model.data.count > 84)
        let file = try await app.download("exports/palette", body: ["palette_id": .int(paletteID), "version": .int(revision), "layout": .string("chip")], fallback: "palette.3mf")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let archive = try Data(contentsOf: file)
        precondition(archive.starts(with: [0x50, 0x4B, 0x03, 0x04]))
        try await app.save(collection: "palettes", record: saved, fields: nil, deleting: true)
        precondition(!app.records("palettes").contains { $0.id == saved.id })
        print("Native iPhone data layer loaded the complete demo, saved inventory and a palette, generated STL and 3MF, and deleted the disposable palette.")
    }
}
