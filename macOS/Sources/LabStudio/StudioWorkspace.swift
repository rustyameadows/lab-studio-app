import AppKit
import Foundation
import Observation

@MainActor
final class StudioEngine {
    private var process: Process?
    private var launchDirectory: URL?
    var running: Bool { process?.isRunning == true }

    static var supportDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: "Lab Studio", directoryHint: .isDirectory)
    }

    func stop() {
        if let process, process.isRunning { process.terminate() }
        process = nil
        if let launchDirectory { try? FileManager.default.removeItem(at: launchDirectory) }
        launchDirectory = nil
    }

    func start(demo: Bool, database selectedDatabase: URL? = nil, localPort: Int = 0) async throws -> URL {
        stop()
        guard let executable = Bundle.main.resourceURL?.appending(path: "StudioEngine/studio-engine"),
              FileManager.default.isExecutableFile(atPath: executable.path(percentEncoded: false)) else {
            throw StudioAPIError.http(0, "The studio engine is missing. Open the packaged Lab Studio app, or connect to a running studio.")
        }
        let directory = FileManager.default.temporaryDirectory.appending(path: "LabStudio-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        launchDirectory = directory
        let outputURL = directory.appending(path: "ready")
        let errorsURL = directory.appending(path: "errors")
        try Data().write(to: outputURL)
        try Data().write(to: errorsURL)
        let output = try FileHandle(forWritingTo: outputURL)
        let errors = try FileHandle(forWritingTo: errorsURL)
        defer { try? output.close(); try? errors.close() }

        let child = Process()
        child.executableURL = executable
        let database = selectedDatabase ?? Self.supportDirectory.appending(path: "studio.sqlite3")
        child.arguments = (demo ? ["--demo"] : ["--database", database.path(percentEncoded: false)])
            + ["--parent-pid", String(ProcessInfo.processInfo.processIdentifier), "--port", String(localPort)]
        child.standardOutput = output
        child.standardError = errors
        do { try child.run() }
        catch { stop(); throw error }
        process = child
        struct Ready: Decodable { let port: Int }
        let deadline = ContinuousClock.now + .seconds(25)
        do {
            while child.isRunning && ContinuousClock.now < deadline {
                try Task.checkCancellation()
                guard process === child else { throw CancellationError() }
                if let data = try? Data(contentsOf: outputURL), let line = data.split(separator: 10).first,
                   let ready = try? JSONDecoder().decode(Ready.self, from: Data(line)) {
                    return try StudioAPI.loopbackAddress("127.0.0.1:\(ready.port)")
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw StudioAPIError.http(0, "Lab Studio could not start its local engine. Try opening the studio again.")
        } catch {
            if process === child { stop() }
            throw error
        }
    }
}

@MainActor
@Observable
final class StudioWorkspace {
    static let collections = ["filaments", "parts", "palettes", "devices", "preferences", "custom-swatches"]

    private struct LocalState: Codable {
        var snapshot: StudioSnapshot
        var pending: [StudioMutation]
    }

    private let engine = StudioEngine()
    private let cacheDirectory: URL
    private let makeAPI: (URL) -> StudioAPI
    private let bridge = StudioSSHBridge()
    private(set) var connectionID = UUID()
    private var cacheKey: String?
    private(set) var sshProfile: StudioSSHProfile?
    private(set) var nearbyGrant: StudioNearbyGrant?
    @ObservationIgnored private var nearbyLocator: StudioNearbyEndpoint?
    private var localDatabase: URL?
    private var checking = false
    private var syncing = false
    private var snapshot: StudioSnapshot?
    private(set) var api: StudioAPI?
    private(set) var pending: [StudioMutation] = []
    private(set) var conflict: StudioMutation?
    private(set) var connected = false
    private(set) var opening = false
    private(set) var mode: StudioMode?
    private(set) var message: String?
    private(set) var problem: String?
    private(set) var changedStudio = false
    private(set) var demo = false
    var printerNavigation: StudioPrinterNavigation?
    init(cacheDirectory: URL = StudioEngine.supportDirectory.appending(path: "Snapshots"),
         makeAPI: @escaping (URL) -> StudioAPI = { StudioAPI(origin: $0) }) {
        self.cacheDirectory = cacheDirectory
        self.makeAPI = makeAPI
    }

    var online: Bool { api != nil && connected }
    var reconnecting: Bool { checking && !online }
    var hasStudio: Bool { snapshot != nil }
    var studioID: String? { snapshot.flatMap { $0.studioID.isEmpty ? nil : $0.studioID } }
    var canRefresh: Bool { api != nil || sshProfile != nil || nearbyGrant != nil || mode == .local }
    var hasOfflineCopy: Bool { !demo && snapshot?.studioID.isEmpty == false }
    var swatchStyle: StudioFields { snapshot?.swatchStyle ?? [:] }
    var standStyle: StudioFields { snapshot?.standStyle ?? [:] }
    func printHistory(for spoolID: String) -> [StudioRecord]? { snapshot?.printHistory?[spoolID] }
    var usingImportedStudio: Bool { mode == .local && localDatabase != nil }

    func records(_ key: String) -> [StudioRecord] {
        var result = snapshot?.collections[key] ?? []
        for change in pending where change.collection == key {
            switch change.method {
            case "POST":
                var row = change.body ?? [:]
                row["id"] = .string(change.id.uuidString)
                row["pending"] = .bool(true)
                result.append(StudioRecord(row))
            case "PUT":
                if let index = result.firstIndex(where: { $0.recordID == change.recordID }) {
                    result[index].fields.merge(change.body ?? [:], uniquingKeysWith: { _, new in new })
                    result[index].fields["pending"] = .bool(true)
                }
            case "DELETE":
                result.removeAll(where: { $0.recordID == change.recordID })
            default: break
            }
        }
        return result
    }

    func stop() {
        connectionID = UUID()
        engine.stop()
        bridge.stop()
        sshProfile = nil
        nearbyGrant = nil
        nearbyLocator = nil
        localDatabase = nil
        api = nil
        snapshot = nil
        pending = []
        conflict = nil
        mode = nil
        cacheKey = nil
        connected = false
        opening = false
        checking = false
        syncing = false
        problem = nil
        changedStudio = false
        message = nil
        demo = false
        printerNavigation = nil
    }

    func open(_ mode: StudioMode, address: String = "", ssh: StudioSSHProfile? = nil,
              nearby: StudioNearbyGrant? = nil, acceptReplacement: Bool = false) async {
        stop()
        let current = connectionID
        self.mode = mode
        demo = mode == .demo
        opening = true
        defer { if connectionID == current { opening = false } }
        do {
            if mode == .connected, let nearby {
                nearbyGrant = nearby
                cacheKey = "nearby:" + nearby.endpoint.studioID
                loadCache()
                api = StudioAPI(nearby: nearby)
                try await update(expected: current, checkHealth: true, force: true)
                if connectionID == current { await deliverPending() }
                return
            }
            let origin: URL
            if mode == .connected, let ssh {
                sshProfile = ssh
                cacheKey = ssh.key
                loadCache()
                origin = try await bridge.start(ssh)
            } else if mode == .connected {
                origin = try StudioAPI.loopbackAddress(address)
                cacheKey = origin.absoluteString
                loadCache()
            } else {
                let selected = mode == .local
                    ? UserDefaults.standard.string(forKey: StudioArchive.localDatabasePreference).map { URL(filePath: $0) }
                    : nil
                if mode == .local {
                    localDatabase = selected
                    cacheKey = selected?.path(percentEncoded: false) ?? "This Mac"
                    loadCache()
                }
                origin = try await engine.start(demo: mode == .demo, database: selected)
            }
            guard connectionID == current else { return }
            api = makeAPI(origin)
            try await update(expected: current, checkHealth: true, force: true, acceptReplacement: acceptReplacement)
            if connectionID == current { await deliverPending() }
        } catch is CancellationError {
            return
        } catch {
            guard connectionID == current else { return }
            recordConnectionFailure(error)
        }
    }

    func noteDiscoveredStudio(_ endpoints: [StudioNearbyEndpoint]) {
        guard let grant = nearbyGrant else { return }
        let matching = endpoints.filter { $0.studioID == grant.endpoint.studioID }
        nearbyLocator = matching.contains(where: { $0.origin == grant.endpoint.origin }) ? nil : matching.first
    }

    func reportNearbySessionFailure(_ error: any Error, origin: URL) {
        guard nearbyGrant != nil, api?.origin == origin, online else { return }
        recordConnectionFailure(error)
    }

    func refresh(force: Bool = false) async {
        guard canRefresh, !opening, !checking, !syncing, force || !changedStudio else { return }
        let current = connectionID
        checking = true
        defer { if connectionID == current { checking = false } }
        do {
            if !connected, let paired = nearbyGrant, let nearbyLocator, nearbyLocator.origin != paired.endpoint.origin {
                let grant = StudioNearbyGrant(endpoint: nearbyLocator, deviceID: paired.deviceID,
                                              pin: paired.pin, accessToken: paired.accessToken)
                let moved = StudioAPI(nearby: grant)
                let remote: StudioSnapshot = try await moved.read("sync/snapshot")
                guard connectionID == current else { return }
                guard remote.studioID == paired.endpoint.studioID else { throw StudioAPIError.studioChanged }
                api = moved
                nearbyGrant = grant
            } else if !connected, let sshProfile, !bridge.running {
                let url = try await bridge.start(sshProfile, localPort: api?.origin.port)
                guard connectionID == current else { return }
                api = makeAPI(url)
            } else if !connected, mode == .local, !engine.running {
                let url = try await engine.start(demo: false, database: localDatabase, localPort: api?.origin.port ?? 0)
                guard connectionID == current else { return }
                api = makeAPI(url)
            }
            try await update(expected: current, checkHealth: !connected, force: force)
            guard connectionID == current else { return }
            checking = false
            await deliverPending()
        } catch {
            guard connectionID == current else { return }
            recordConnectionFailure(error)
        }
    }

    private func update(expected: UUID, checkHealth: Bool, force: Bool, acceptReplacement: Bool = false) async throws {
        guard let api else { throw StudioAPIError.retry }
        let current = snapshot
        let isDemo = if checkHealth || current?.studioID.isEmpty != false { try await api.health().demo } else { demo }
        guard connectionID == expected else { throw CancellationError() }
        if current?.studioID.isEmpty == false, demo != isDemo, !(acceptReplacement && pending.isEmpty) {
            throw StudioAPIError.studioChanged
        }
        if let current, !current.studioID.isEmpty, !force {
            do {
                let changes: StudioChanges = try await api.read("sync/changes", query: [
                    URLQueryItem(name: "studio_id", value: current.studioID),
                    URLQueryItem(name: "after", value: String(current.cursor))
                ])
                guard connectionID == expected else { throw CancellationError() }
                guard changes.studioID == current.studioID else { throw StudioAPIError.studioChanged }
                if !changes.reset && changes.cursor == current.cursor {
                    self.api = api.pinned(to: studioID)
                    connected = true
                    changedStudio = false
                    problem = nil
                    return
                }
            } catch let error as StudioAPIError where error.status == 404 {
                throw StudioAPIError.studioChanged
            }
        }
        let next: StudioSnapshot
        do {
            next = try await api.read("sync/snapshot")
        } catch let error as StudioAPIError where error.status == 404 {
            var contents: [String: [StudioRecord]] = [:]
            for collection in Self.collections { contents[collection] = try await api.read(collection) }
            contents["surface-profiles"] = try await legacySurfaceProfiles(api)
            let swatch: StudioFields = try await api.read("swatch-style")
            let stand: StudioFields = try await api.read("stand-style")
            next = StudioSnapshot(studioID: "", cursor: 0, collections: contents,
                                  swatchStyle: swatch, standStyle: stand)
        }
        guard connectionID == expected else { throw CancellationError() }
        if let paired = nearbyGrant, next.studioID != paired.endpoint.studioID {
            throw StudioAPIError.studioChanged
        }
        if pending.contains(where: { $0.studioID != next.studioID }) ||
            (current?.studioID.isEmpty == false && current?.studioID != next.studioID && !acceptReplacement) {
            throw StudioAPIError.studioChanged
        }
        demo = isDemo
        snapshot = next
        self.api = api.pinned(to: studioID)
        connected = true
        changedStudio = false
        problem = nil
        persistCache()
    }

    private func recordConnectionFailure(_ error: any Error) {
        guard !(error is CancellationError) else { return }
        connected = false
        if case .studioChanged = error as? StudioAPIError { changedStudio = true }
        problem = error.localizedDescription
    }

    private func legacySurfaceProfiles(_ api: StudioAPI) async throws -> [StudioRecord] {
        do { return try await api.read("surfaces/profiles") }
        catch let error as StudioAPIError where error.status == 404 { return [] }
    }

    func save(collection: String, record: StudioRecord?, fields: StudioFields?, deleting: Bool = false) async throws {
        let id = record?.recordID
        let method = deleting ? "DELETE" : id == nil ? "POST" : "PUT"
        let current = connectionID
        if record?.flag("pending") == true {
            throw StudioAPIError.http(409, "Sync the pending change before editing this record again.")
        }
        if let snapshot, !snapshot.studioID.isEmpty {
            let mutation = StudioMutation(studioID: snapshot.studioID, method: method,
                                          collection: collection, recordID: id,
                                          baseVersion: record?.version, body: StudioMutation.content(fields))
            pending.append(mutation)
            if !demo {
                do { try writeCache() }
                catch {
                    pending.removeLast()
                    throw error
                }
            }
            await deliverPending()
            if connectionID != current { return }
            if conflict?.id == mutation.id {
                throw StudioAPIError.http(409, message ?? "Review the pending change before retrying.")
            }
            message = pending.contains(where: { $0.id == mutation.id }) ? "Saved on this Mac · pending sync" : "Saved"
            return
        }
        guard online, let api else { throw StudioAPIError.retry }
        var body = fields ?? [:]
        if let version = record?.version { body["version"] = .int(version) }
        let resource = id.map { collection + "/" + String($0) } ?? collection
        if deleting {
            _ = try await api.transfer(resource, method: "DELETE", query: [
                URLQueryItem(name: "version", value: String(record?.version ?? 0))
            ])
        } else {
            let _: StudioRecord = try await api.write(resource, method: method, body: body)
        }
        guard connectionID == current else { return }
        message = "Saved"
        await refresh(force: true)
    }

    private func deliverPending() async {
        guard !checking, !syncing, conflict == nil, online, let api, let studio = snapshot?.studioID,
              !studio.isEmpty, !pending.isEmpty else { return }
        let current = connectionID
        syncing = true
        defer { if connectionID == current { syncing = false } }
        while let change = pending.first, change.studioID == studio {
            do {
                let receipt: StudioMutationReceipt = try await api.write("sync/mutations", method: "POST", body: change)
                guard receipt.studioID == studio, receipt.operationID == change.id else { throw StudioAPIError.response }
            } catch let error as StudioAPIError where [400, 404, 409, 422].contains(error.status ?? 0) {
                guard connectionID == current else { return }
                conflict = change
                message = error.localizedDescription
                if error.status == 409 { try? await update(expected: current, checkHealth: false, force: true) }
                return
            } catch {
                guard connectionID == current else { return }
                recordConnectionFailure(error)
                return
            }
            guard connectionID == current else { return }
            do {
                // Keep the operation ID if the network fails after the host has already accepted it.
                try await update(expected: current, checkHealth: false, force: true)
            } catch {
                guard connectionID == current else { return }
                recordConnectionFailure(error)
                return
            }
            pending.removeAll(where: { $0.id == change.id })
            persistCache()
        }
    }

    func discardConflict() async throws {
        guard let conflict else { return }
        let previous = pending
        pending.removeAll(where: { $0.id == conflict.id })
        do { try writeCache() }
        catch {
            pending = previous
            throw error
        }
        self.conflict = nil
        message = nil
        await refresh(force: true)
    }

    func currentRecord(for mutation: StudioMutation) -> StudioRecord? {
        snapshot?.collections[mutation.collection]?.first { $0.recordID == mutation.recordID }
    }

    func retryConflict(using fields: StudioFields) async throws {
        guard let conflict, let current = currentRecord(for: conflict), let version = current.version else {
            throw StudioAPIError.http(409, "The studio record is unavailable. Copy your edit before discarding it.")
        }
        let revised = StudioMutation(studioID: conflict.studioID, method: conflict.method,
                                     collection: conflict.collection, recordID: conflict.recordID,
                                     baseVersion: version, body: StudioMutation.content(fields))
        let oldPending = pending
        pending = pending.map { $0.id == conflict.id ? revised : $0 }
        do { try writeCache() }
        catch {
            pending = oldPending
            throw error
        }
        self.conflict = nil
        message = nil
        await deliverPending()
        if self.conflict?.id == revised.id {
            throw StudioAPIError.http(409, message ?? "Review the latest record before retrying.")
        }
    }

    private func cacheURL() -> URL? {
        guard !demo, let cacheKey else { return nil }
        let encoded = Data(cacheKey.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-")
        return cacheDirectory.appending(path: encoded + ".json")
    }

    private func loadCache() {
        guard let url = cacheURL(), let data = try? Data(contentsOf: url),
              let cached = try? JSONDecoder().decode(LocalState.self, from: data) else { return }
        if let paired = nearbyGrant, cached.snapshot.studioID != paired.endpoint.studioID { return }
        snapshot = cached.snapshot
        pending = cached.pending
    }

    private func writeCache() throws {
        guard !demo, let snapshot, !snapshot.studioID.isEmpty else { return }
        guard let url = cacheURL() else { throw StudioAPIError.service }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let state = LocalState(snapshot: snapshot, pending: pending)
        try JSONEncoder().encode(state).write(to: url, options: .atomic)
    }

    private func persistCache() {
        do { try writeCache() }
        catch { problem = "The studio is open, but the local copy could not be saved: " + error.localizedDescription }
    }
}
