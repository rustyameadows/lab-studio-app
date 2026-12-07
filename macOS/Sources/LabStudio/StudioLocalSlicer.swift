import AppKit
import Foundation

@MainActor
enum StudioLocalSlicer {
    nonisolated enum Route: String {
        case slicer = "/api/v1/slicer"
        case design = "/api/v1/design/open"

        func export(_ request: StudioFields) throws -> (resource: String, fields: StudioFields, fallback: String) {
            if self == .design { return ("design/export", request, "design.3mf") }
            var fields = request
            if let kind = fields.removeValue(forKey: "kind")?.string {
                guard ["stand", "palette", "model", "swatch", "comparison", "reusable-spool"].contains(kind) else {
                    throw StudioAPIError.http(400, "This file type cannot be opened in your slicer.")
                }
                return ("exports/" + kind, fields, kind == "reusable-spool" ? "reusable-spool.3mf" : "swatch.stl")
            }
            if fields["shapes"] != nil { return ("exports/comparison", fields, "swatch.stl") }
            fields["house_version"] = fields.removeValue(forKey: "version")
            return ("exports/swatch", fields, "swatch.stl")
        }
    }

    private struct Application {
        let url: URL
        let name: String
    }

    static var name: String? { preferred()?.name }

    private static func preferred() -> Application? {
        let options = [
            ("Bambu Studio", ["com.bambulab.bambu-studio", "com.bambulab.BambuStudio"], "BambuStudio.app"),
            ("OrcaSlicer", ["com.softfever3d.orca-slicer"], "OrcaSlicer.app"),
            ("PrusaSlicer", ["com.prusa3d.prusaslicer"], "PrusaSlicer.app")
        ]
        for (name, identifiers, file) in options {
            for id in identifiers {
                if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) {
                    return Application(url: url, name: name)
                }
            }
            let paths = [URL(filePath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appending(path: "Applications")]
            if let url = paths.map({ $0.appending(path: file) })
                .first(where: { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) }) {
                return Application(url: url, name: name)
            }
        }
        return nil
    }

    static func open(api: StudioAPI, route: Route, request: StudioFields, canOpen: () -> Bool) async throws -> String {
        let export = try route.export(request)
        let result = try await api.transfer(export.resource, method: "POST", body: JSONEncoder().encode(export.fields), timeout: 110)
        guard !Task.isCancelled, canOpen() else { throw StudioAPIError.studioChanged }
        return try await open(result.data, response: result.response, fallback: export.fallback)
    }

    static func open(_ data: Data, response: HTTPURLResponse, fallback: String = "swatch.stl") async throws -> String {
        guard let application = preferred() else {
            throw StudioAPIError.http(0, "Download the file and open it in your slicer.")
        }
        let name = (response.suggestedFilename as NSString?)?.lastPathComponent ?? fallback
        guard !name.hasPrefix("."), ["stl", "3mf"].contains((name as NSString).pathExtension.lowercased()) else {
            throw StudioAPIError.response
        }
        let folder = FileManager.default.temporaryDirectory.appending(path: "LabStudioExports")
            .appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let file = folder.appending(path: name)
        try data.write(to: file, options: .atomic)
        _ = try await NSWorkspace.shared.open([file], withApplicationAt: application.url, configuration: .init())
        return application.name
    }
}
