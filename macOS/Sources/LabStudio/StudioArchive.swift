import AppKit
import Foundation
import UniformTypeIdentifiers

@MainActor
enum StudioArchive {
    static let localDatabasePreference = "labStudioLocalDatabase"

    static func export(from studio: StudioWorkspace) async {
        guard studio.online, !studio.demo, let api = studio.api else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "lab-studio-backup.sqlite3"
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let location = panel.url else { return }
        do {
            let result = try await api.transfer("backup")
            try result.data.write(to: location, options: .atomic)
        } catch let error as StudioAPIError where error.status == 404 {
            alert(StudioAPIError.http(404, "This host needs the Lab Studio update that adds studio backups."))
        } catch { alert(error) }
    }

    static func importBackup(into studio: StudioWorkspace) async {
        let panel = NSOpenPanel()
        panel.message = "The backup opens as a new local studio."
        panel.canChooseDirectories = false
        panel.allowedContentTypes = ["sqlite3", "sqlite", "db"].compactMap { UTType(filenameExtension: $0) }
        guard panel.runModal() == .OK, let source = panel.url else { return }
        do {
            let path = try await restore(source)
            UserDefaults.standard.set(path.path(percentEncoded: false), forKey: localDatabasePreference)
            UserDefaults.standard.set(StudioMode.local.rawValue, forKey: "lastLabStudioMode")
            await studio.open(.local)
        } catch { alert(error) }
    }

    private static func restore(_ source: URL) async throws -> URL {
        guard let executable = Bundle.main.resourceURL?.appending(path: "StudioEngine/studio-engine"),
              FileManager.default.isExecutableFile(atPath: executable.path(percentEncoded: false)) else {
            throw StudioAPIError.service
        }
        let id = UUID().uuidString
        let destinationFolder = StudioEngine.supportDirectory.appending(path: "Imported Studios").appending(path: id)
        try FileManager.default.createDirectory(at: destinationFolder, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let destination = destinationFolder.appending(path: "studio.sqlite3")
        let process = Process()
        let pipe = Pipe()
        process.executableURL = executable
        process.arguments = ["--backup-tool", "restore", source.path(percentEncoded: false),
                             destination.path(percentEncoded: false)]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = pipe
        do {
            try process.run()
            while process.isRunning {
                do { try await Task.sleep(for: .milliseconds(100)) }
                catch {
                    if process.isRunning { process.terminate() }
                    throw error
                }
            }
            guard process.terminationStatus == 0, FileManager.default.fileExists(atPath: destination.path(percentEncoded: false))
            else {
                let data = try? pipe.fileHandleForReading.readToEnd()
                let detail = data.flatMap { String(data: $0, encoding: .utf8) }?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                throw StudioAPIError.http(400, detail.flatMap { $0.isEmpty ? nil : $0 } ?? "Lab Studio could not open this backup.")
            }
        } catch {
            if !process.isRunning { try? FileManager.default.removeItem(at: destinationFolder) }
            throw error
        }
        return destination
    }

    static func alert(_ error: any Error) {
        NSAlert(error: error).runModal()
    }
}
