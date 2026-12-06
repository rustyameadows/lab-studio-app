import Foundation

nonisolated struct PhoneSwatchImport: Sendable {
    private struct Shape: Sendable {
        let mesh: URL
        let guide: URL?

        @concurrent func fields() async throws -> StudioFields {
            var fields: StudioFields = ["name": .string(mesh.deletingPathExtension().lastPathComponent)]
            if let guide {
                let bytes = try await PhoneLocalFile.read(guide, maximumBytes: 4 * 1024,
                                                          limitMessage: "Use a .swatch.json file up to 4 KiB.")
                guard let template = try? JSONDecoder().decode(StudioFields.self, from: bytes) else {
                    throw StudioAPIError.http(400, "The marking guide must be a valid JSON object.")
                }
                fields["template"] = .object(template)
            }
            let stl = try await PhoneLocalFile.read(mesh, limitMessage: "Choose an STL up to 2 MiB.")
            fields["stl_base64"] = .string(stl.base64EncodedString())
            return fields
        }
    }

    struct Result {
        let modelCount: Int
        var importedCount = 0
        var lastImportedShape: StudioRecord?
        var previousStyleVersions: [Int] = []
        var failures: [String]

        var lastImportedID: String? { lastImportedShape?.id }

        func advancingStyleVersion(from original: Int) -> Int {
            var version = original
            for previous in previousStyleVersions {
                // A gap belongs to another edit. Keep the draft pinned before it.
                guard previous == version, version < Int.max else { break }
                version += 1
            }
            return version
        }

        var message: String? {
            guard !failures.isEmpty else { return nil }
            let summary = modelCount == 0 ? "Select at least one STL and any matching .swatch.json files."
                : "Imported \(importedCount) of \(modelCount) custom shapes."
            return ([summary] + failures).joined(separator: "\n")
        }
    }

    private let shapes: [Shape]
    private let modelCount: Int
    private let selectionFailures: [String]

    init(_ urls: [URL]) {
        let guideSuffix = ".swatch.json"
        var meshes: [String: [URL]] = [:]
        var guides: [String: [URL]] = [:]
        var failures: [String] = []
        for url in urls {
            let filename = url.lastPathComponent.lowercased()
            if filename.hasSuffix(".stl") {
                meshes[String(filename.dropLast(4)), default: []].append(url)
            } else if filename.hasSuffix(guideSuffix) {
                guides[String(filename.dropLast(guideSuffix.count)), default: []].append(url)
            } else {
                failures.append("\(url.lastPathComponent) — Select an STL or its matching .swatch.json file.")
            }
        }

        var shapes: [Shape] = []
        for name in Set(meshes.keys).union(guides.keys).sorted() {
            let models = meshes[name, default: []]
            let templates = guides[name, default: []]
            guard let model = models.first else {
                failures += templates.map { "\($0.lastPathComponent) — Select this guide with its matching STL." }
                continue
            }
            guard models.count == 1, templates.count <= 1 else {
                failures.append("\(name) — Select at most one STL and one matching .swatch.json file with this name.")
                continue
            }
            shapes.append(Shape(mesh: model, guide: templates.first))
        }
        self.shapes = shapes
        modelCount = meshes.values.reduce(0) { $0 + $1.count }
        selectionFailures = failures.sorted()
    }

    @MainActor func upload(write: (StudioFields) async throws -> StudioRecord) async -> Result {
        var result = Result(modelCount: modelCount, failures: selectionFailures)
        for shape in shapes {
            do {
                try Task.checkCancellation()
                let fields = try await shape.fields()
                try Task.checkCancellation()
                let model = try await write(fields)
                result.importedCount += 1
                result.lastImportedShape = model
                if let previous = model.fields["previous_style_version"]?.int {
                    result.previousStyleVersions.append(previous)
                }
            } catch StudioAPIError.studioChanged {
                result.failures.append("Reconnect to the original studio before importing the remaining shapes.")
                break
            } catch is CancellationError {
                result.failures.append("The import was interrupted.")
                break
            } catch {
                result.failures.append("\(shape.mesh.lastPathComponent) — \(error.localizedDescription)")
            }
        }
        return result
    }
}

nonisolated enum PhoneLocalFile {
    @concurrent static func read(_ url: URL, maximumBytes: Int = 2 * 1024 * 1024,
                                 limitMessage: String = "Choose a file up to 2 MB.") async throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let attributes = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard attributes.isRegularFile != false else {
            throw StudioAPIError.http(400, "Choose a file.")
        }
        guard attributes.fileSize ?? 0 <= maximumBytes else {
            throw StudioAPIError.http(400, limitMessage)
        }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: maximumBytes + 1) ?? Data()
        guard data.count <= maximumBytes else {
            throw StudioAPIError.http(400, limitMessage)
        }
        return data
    }
}
