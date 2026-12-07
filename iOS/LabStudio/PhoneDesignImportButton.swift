import SwiftUI
import UniformTypeIdentifiers

struct PhoneDesignImportButton: View {
    @Environment(PhoneStudio.self) private var studio
    let connection: UUID
    let didImport: (PhoneDesignObject) -> Void
    @State private var choosing = false
    @State private var file: URL?
    @State private var issue: String?

    var body: some View {
        Button("Import STL or 3MF", systemImage: "square.and.arrow.down") { choosing = true }
            .disabled(file != nil || studio.connectionID != connection || !studio.online)
            .fileImporter(isPresented: $choosing, allowedContentTypes: Self.modelTypes) { result in
                switch result {
                case .success(let url): file = url
                case .failure(let error): issue = error.localizedDescription
                }
            }
            .task(id: file) {
                if let file { await upload(file) }
            }
            .alert("Import Model", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
                Button("OK", role: .cancel) { issue = nil }
            } message: {
                Text(issue ?? "")
            }
    }

    private func upload(_ url: URL) async {
        defer { file = nil }
        guard studio.connectionID == connection, studio.online, !studio.opening, let api = studio.api else {
            issue = "Reconnect to the original Studio to import this object."
            return
        }
        do {
            let object = try await Self.send(url, to: api.pinned(to: studio.studioID))
            try Task.checkCancellation()
            if studio.connectionID == connection && !studio.opening { didImport(object) }
        } catch where !Task.isCancelled && studio.connectionID == connection {
            issue = error.localizedDescription
        } catch {}
    }

    private static var modelTypes: [UTType] {
        [UTType(filenameExtension: "stl") ?? .data, UTType(filenameExtension: "3mf") ?? .data]
    }

    @concurrent private static func send(_ url: URL, to api: StudioAPI) async throws -> PhoneDesignObject {
        let ext = url.pathExtension.lowercased()
        guard ext == "stl" || ext == "3mf" else {
            throw StudioAPIError.http(400, "Choose an STL or 3MF file.")
        }
        let data = try await PhoneLocalFile.read(url, maximumBytes: 8 * 1024 * 1024,
                                                limitMessage: "Choose an STL or 3MF up to 8 MiB.")
        let name = String(url.deletingPathExtension().lastPathComponent.unicodeScalars.prefix(80))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        // Older hosts expect stl_base64. Current hosts accept the format-neutral field.
        let modelKey = ext == "stl" ? "stl_base64" : "model_base64"
        let body: StudioFields = ["name": .string(name.isEmpty ? "Imported object" : name),
                                  modelKey: .string(data.base64EncodedString())]
        return try await api.write("design/objects", method: "POST", body: body, timeout: 110)
    }
}
